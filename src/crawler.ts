import { AbortedError, ApiError, type MastoAccount, type MastoStatus, type MastodonClient } from './api'
import {
  accountKey,
  db,
  listMetaKey,
  type AccountRow,
  type ListMeta,
  type ListName,
  type Post,
  type PostsRow,
} from './db'

const MAX_POSTS = 600 // per account
const PAGE_SIZE = 40
const POSTS_STALE_MS = 6 * 3600_000
const LIST_STALE_MS = 1 * 3600_000

export type Stage = 'followers' | 'following' | 'me'

export interface CrawlState {
  phase: 'starting' | 'list' | 'posts' | 'done' | 'error'
  stage?: Stage
  message?: string
  current?: string // acct being fetched
  processed: number
  total: number
  remainingRequests?: number // estimated API calls left in the whole analysis
}

export class AuthExpiredError extends Error {}

type Report = (s: Partial<CrawlState>) => void

/** Estimated API calls still needed for one account (an upper bound: boosts count in statuses_count). */
export function estimateRequests(f: AccountRow, row?: PostsRow): number {
  const stale = !!row && Date.now() - row.refreshedAt > POSTS_STALE_MS
  if (row?.complete) return stale ? 1 : 0
  const have = row?.posts.length ?? 0
  const target = f.statusesCount === undefined ? 100 : Math.min(f.statusesCount, MAX_POSTS)
  const backfill = Math.ceil(Math.max(0, target - have) / PAGE_SIZE) + (target < MAX_POSTS ? 1 : 0) // +1: empty last page
  return Math.max(1, backfill) + (stale && have > 0 ? 1 : 0)
}

const UNKNOWN_ACCOUNT_REQUESTS = 4 // a typical account: ~100 posts = 3 pages + the empty last page
const LIST_PAGE_SIZE = 80

/**
 * Estimated API calls left for the whole analysis: posts of known accounts, pages of lists not loaded yet,
 * and posts of accounts we know exist (from the follower/following counts) but haven't seen yet.
 */
export async function estimateAll(instance: string): Promise<number> {
  const accounts = await db.accounts.where('instance').equals(instance).toArray()
  const rows = await db.posts.bulkGet(accounts.map((a) => a.key))
  let total = accounts.reduce((sum, a, i) => sum + estimateRequests(a, rows[i]), 0)

  const me = accounts.find((a) => a.me)
  if (!me) return total

  for (const list of ['followers', 'following'] as const) {
    const expected = list === 'followers' ? me.followersCount : me.followingCount
    if (expected === undefined) continue
    const meta = (await db.meta.get(listMetaKey(instance, list)))?.value as ListMeta | undefined
    if (meta?.complete && Date.now() - meta.updatedAt < LIST_STALE_MS) continue

    const known = accounts.filter((a) => a[FLAG[list]]).length
    const resuming = !!meta && !meta.complete && !!meta.nextUrl
    const missing = Math.max(0, expected - (resuming ? known : 0))
    total += Math.max(1, Math.ceil(missing / LIST_PAGE_SIZE))
    total += Math.max(0, expected - known) * UNKNOWN_ACCOUNT_REQUESTS
  }
  return total
}

const toRow = (instance: string, a: MastoAccount): Omit<AccountRow, 'follower' | 'following' | 'me'> => ({
  key: accountKey(instance, a.id),
  instance,
  id: a.id,
  acct: a.acct,
  displayName: a.display_name || a.username,
  avatar: a.avatar_static || a.avatar,
  url: a.url,
  followersCount: a.followers_count,
  followingCount: a.following_count,
  statusesCount: a.statuses_count,
  bot: a.bot,
})

const FLAG = { followers: 'follower', following: 'following', me: 'me' } as const
const inStage = (a: AccountRow, stage: Stage) => !!a[FLAG[stage]]

/** Inserts or updates accounts, keeping the flags that other lists already set on them. */
async function upsert(instance: string, accounts: MastoAccount[], stage: Stage) {
  const rows = accounts.map((a) => toRow(instance, a))
  const existing = await db.accounts.bulkGet(rows.map((r) => r.key))
  await db.accounts.bulkPut(rows.map((r, i) => ({ ...existing[i], ...r, [FLAG[stage]]: true })))
}

export async function crawl(client: MastodonClient, instance: string, signal: AbortSignal, report: Report) {
  try {
    // Show an estimate from the cache right away, even if the first request is rate limited.
    report({ remainingRequests: await estimateAll(instance) })

    report({ phase: 'starting', stage: undefined, message: 'Verifying account…' })
    const me = (await client.get<MastoAccount>('/api/v1/accounts/verify_credentials')).data
    await upsert(instance, [me], 'me')
    report({ remainingRequests: await estimateAll(instance) }) // now knows how many followers/following to expect

    await crawlList(client, instance, me.id, 'followers', report)
    await crawlPosts(client, instance, signal, report, 'followers')
    await crawlList(client, instance, me.id, 'following', report)
    await crawlPosts(client, instance, signal, report, 'following')
    await crawlPosts(client, instance, signal, report, 'me')

    report({ phase: 'done', stage: undefined, message: undefined, current: undefined })
  } catch (e) {
    if (e instanceof AbortedError) return
    if (e instanceof ApiError && e.status === 401) throw new AuthExpiredError()
    report({ phase: 'error', message: (e as Error).message, current: undefined })
  }
}

async function crawlList(client: MastodonClient, instance: string, myId: string, list: ListName, report: Report) {
  const metaKey = listMetaKey(instance, list)
  const meta = (await db.meta.get(metaKey))?.value as ListMeta | undefined

  let url: string
  let startedFromScratch = false
  if (meta && !meta.complete && meta.nextUrl) {
    url = meta.nextUrl // resume where the previous run stopped
  } else if (meta?.complete && Date.now() - meta.updatedAt < LIST_STALE_MS) {
    return
  } else {
    url = `/api/v1/accounts/${myId}/${list}?limit=80`
    startedFromScratch = true
  }

  const seen = new Set<string>()
  let loaded = 0
  for (;;) {
    report({ phase: 'list', stage: list, message: `Loading ${list}… ${loaded || ''}`, current: undefined })
    const { data, next } = await client.get<MastoAccount[]>(url)
    await upsert(instance, data, list)
    data.forEach((a) => seen.add(accountKey(instance, a.id)))
    loaded += data.length
    await db.meta.put({
      key: metaKey,
      value: { nextUrl: next, complete: !next, updatedAt: Date.now() } satisfies ListMeta,
    })
    if (!next) break
    url = next
    report({ remainingRequests: await estimateAll(instance) })
  }

  if (startedFromScratch) {
    // Drop accounts that left this list; forget them entirely if they are on no list at all.
    const flag = FLAG[list]
    const all = await db.accounts.where('instance').equals(instance).toArray()
    for (const a of all) {
      if (!a[flag] || seen.has(a.key)) continue
      const updated = { ...a, [flag]: false }
      if (!updated.follower && !updated.following && !updated.me) {
        await db.accounts.delete(a.key)
        await db.posts.delete(a.key)
      } else {
        await db.accounts.put(updated)
      }
    }
  }
}

async function crawlPosts(client: MastodonClient, instance: string, signal: AbortSignal, report: Report, stage: Stage) {
  const all = await db.accounts.where('instance').equals(instance).toArray()
  const accounts = all.filter((a) => inStage(a, stage)).sort((a, b) => b.followersCount - a.followersCount)
  const total = accounts.length
  let processed = 0

  const rows = await db.posts.bulkGet(accounts.map((f) => f.key))
  const est = accounts.map((f, i) => estimateRequests(f, rows[i]))
  // Everything outside this stage: other accounts, lists not loaded yet, accounts not discovered yet.
  const othersEst = Math.max(0, (await estimateAll(instance)) - est.reduce((a, b) => a + b, 0))
  const suffix = new Array<number>(total + 1).fill(othersEst) // suffix[i] = requests needed from account i on
  for (let i = total - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + est[i]
  report({ phase: 'posts', stage, current: undefined, message: undefined, processed: 0, total })

  for (const [i, f] of accounts.entries()) {
    if (signal.aborted) throw new AbortedError()
    const existing = await db.posts.get(f.key)
    const stale = !existing || Date.now() - existing.refreshedAt > POSTS_STALE_MS
    if (existing?.complete && !stale) {
      report({ processed: ++processed, total })
      continue
    }
    report({ phase: 'posts', stage, message: undefined, current: f.acct, processed, total, remainingRequests: suffix[i] })
    try {
      await crawlAccountPosts(client, instance, f, existing, (own) =>
        report({ remainingRequests: own + suffix[i + 1] }),
      )
    } catch (e) {
      if (e instanceof AbortedError) throw e
      if (e instanceof ApiError && e.status === 401) throw e
      const row = (await db.posts.get(f.key)) ?? emptyRow(instance, f.key)
      await db.posts.put({ ...row, error: (e as Error).message })
    }
    report({ processed: ++processed, total, remainingRequests: suffix[i + 1] })
  }
}

const emptyRow = (instance: string, key: string): PostsRow => ({
  key,
  instance,
  posts: [],
  complete: false,
  refreshedAt: Date.now(),
})

async function crawlAccountPosts(
  client: MastodonClient,
  instance: string,
  f: AccountRow,
  existing: PostsRow | undefined,
  onRemaining: (own: number) => void,
) {
  let row: PostsRow = existing ?? emptyRow(instance, f.key)
  row = { ...row, error: undefined }
  const base = `/api/v1/accounts/${f.id}/statuses?limit=${PAGE_SIZE}&exclude_reblogs=true`
  const known = new Set(row.posts.map((p) => p.id))

  const merge = (page: MastoStatus[]) => {
    const fresh: Post[] = page.filter((s) => !known.has(s.id)).map((s) => ({ id: s.id, t: Date.parse(s.created_at) }))
    fresh.forEach((p) => known.add(p.id))
    if (fresh.length) row = { ...row, posts: row.posts.concat(fresh) }
    return fresh.length
  }

  // 1. Pick up new posts since the last visit (newest first, stop once we reach known ones).
  if (existing && existing.posts.length) {
    let maxId: string | undefined
    for (let pages = 0; pages < 10; pages++) {
      const { data } = await client.get<MastoStatus[]>(base + (maxId ? `&max_id=${maxId}` : ''))
      if (!data.length) break
      const added = merge(data)
      await db.posts.put(row)
      onRemaining(estimateRequests(f, row))
      if (added < data.length) break
      maxId = data[data.length - 1].id
    }
    row = { ...row, refreshedAt: Date.now() }
    await db.posts.put(row)
  } else {
    row = { ...row, refreshedAt: Date.now() }
  }

  // 2. Continue the backfill into the past from the persisted cursor.
  while (!row.complete) {
    const { data } = await client.get<MastoStatus[]>(base + (row.oldestId ? `&max_id=${row.oldestId}` : ''))
    if (data.length) {
      merge(data)
      row = { ...row, oldestId: data[data.length - 1].id }
    }
    if (!data.length || row.posts.length >= MAX_POSTS) row = { ...row, complete: true }
    await db.posts.put(row) // UI updates live after every page
    onRemaining(estimateRequests(f, row))
  }
}

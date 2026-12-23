import { AbortedError, ApiError, type MastoAccount, type MastoStatus, type MastodonClient } from './api'
import {
  accountKey,
  db,
  listMetaKey,
  type AccountRow,
  type ListMeta,
  type ListName,
  type Post,
  type StatsRow,
} from './db'
import { computeStats } from './hours'
import { findPredecessors, predecessorsStale } from './migration'

const MAX_POSTS = 1000 // per account
const PAGE_SIZE = 40
const POSTS_STALE_MS = 24 * 3600_000
const LIST_STALE_MS = 1 * 3600_000

// Lists cached by older versions have no startedAt, so removed followers can't be told apart: reload them once.
const listFresh = (meta: ListMeta | undefined, force = false) =>
  !force && !!meta?.complete && meta.startedAt !== undefined && Date.now() - meta.updatedAt < LIST_STALE_MS
const UNKNOWN_ACCOUNT_REQUESTS = 4 // a typical account: ~100 posts = 3 pages + the empty last page
const LIST_PAGE_SIZE = 80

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
export function estimateRequests(f: AccountRow, st?: StatsRow): number {
  const stale = !!st && Date.now() - st.refreshedAt > POSTS_STALE_MS
  if (st?.complete) return stale ? 1 : 0
  const have = st?.count ?? 0
  const target = f.statusesCount === undefined ? 100 : Math.min(f.statusesCount, MAX_POSTS)
  const backfill = Math.ceil(Math.max(0, target - have) / PAGE_SIZE) + (target < MAX_POSTS ? 1 : 0) // +1: empty last page
  return Math.max(1, backfill) + (stale && have > 0 ? 1 : 0)
}

const FLAG = { followers: 'follower', following: 'following', me: 'me' } as const
const isListed = (a: AccountRow) => !!(a.follower || a.following || a.me)
const inStage = (a: AccountRow, stage: Stage) => !!a[FLAG[stage]]

/**
 * Estimated API calls left for the whole analysis: posts of known accounts, pages of lists not loaded yet,
 * and posts of accounts we know exist (from the follower/following counts) but haven't seen yet.
 */
export async function estimateAll(instance: string): Promise<number> {
  const accounts = await db.accounts.where('instance').equals(instance).toArray()
  const stats = await db.stats.bulkGet(accounts.map((a) => a.key))
  let total = accounts.reduce((sum, a, i) => sum + (isListed(a) ? estimateRequests(a, stats[i]) : 0), 0)

  const me = accounts.find((a) => a.me)
  if (!me) return total

  for (const list of ['followers', 'following'] as const) {
    const expected = list === 'followers' ? me.followersCount : me.followingCount
    if (expected === undefined) continue
    const meta = (await db.meta.get(listMetaKey(instance, list)))?.value as ListMeta | undefined
    if (listFresh(meta)) continue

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

/** Inserts or updates accounts, keeping the flags that other lists already set on them. */
async function upsert(instance: string, accounts: MastoAccount[], stage: Stage, seen?: number) {
  const rows = accounts.map((a) => toRow(instance, a))
  const existing = await db.accounts.bulkGet(rows.map((r) => r.key))
  await db.accounts.bulkPut(
    rows.map((r, i) => {
      const row: AccountRow = { ...existing[i], ...r, [FLAG[stage]]: true }
      if (seen !== undefined && stage !== 'me') row.seenIn = { ...row.seenIn, [stage]: seen }
      if (stage === 'followers') delete row.lostAt
      return row
    }),
  )
}

export async function crawl(
  client: MastodonClient,
  instance: string,
  signal: AbortSignal,
  report: Report,
  force = false,
) {
  try {
    // Show an estimate from the cache right away, even if the first request is rate limited.
    report({ remainingRequests: await estimateAll(instance) })

    report({ phase: 'starting', stage: undefined, message: 'Verifying account…' })
    const me = (await client.get<MastoAccount>('/api/v1/accounts/verify_credentials')).data
    await upsert(instance, [me], 'me')
    report({ remainingRequests: await estimateAll(instance) }) // now knows how many followers/following to expect

    await crawlList(client, instance, me.id, 'followers', report, force)
    await crawlPosts(client, instance, signal, report, 'followers')
    await crawlList(client, instance, me.id, 'following', report, force)
    await crawlPosts(client, instance, signal, report, 'following')
    await crawlPosts(client, instance, signal, report, 'me')

    report({ phase: 'done', stage: undefined, message: undefined, current: undefined })
  } catch (e) {
    if (e instanceof AbortedError) return
    if (e instanceof ApiError && e.status === 401) throw new AuthExpiredError()
    report({ phase: 'error', message: (e as Error).message, current: undefined })
  }
}

async function crawlList(
  client: MastodonClient,
  instance: string,
  myId: string,
  list: ListName,
  report: Report,
  force: boolean,
) {
  const metaKey = listMetaKey(instance, list)
  const meta = (await db.meta.get(metaKey))?.value as ListMeta | undefined

  let url: string
  let startedAt: number | undefined
  if (meta && !meta.complete && meta.nextUrl) {
    url = meta.nextUrl // resume where the previous run stopped
    startedAt = meta.startedAt
  } else if (listFresh(meta, force)) {
    return
  } else {
    url = `/api/v1/accounts/${myId}/${list}?limit=${LIST_PAGE_SIZE}`
    startedAt = Date.now()
  }

  let loaded = 0
  for (;;) {
    report({ phase: 'list', stage: list, message: `Loading ${list}… ${loaded || ''}`, current: undefined })
    const { data, next } = await client.get<MastoAccount[]>(url)
    await upsert(instance, data, list, startedAt)
    loaded += data.length
    await db.meta.put({
      key: metaKey,
      value: { nextUrl: next, complete: !next, updatedAt: Date.now(), startedAt } satisfies ListMeta,
    })
    if (!next) break
    url = next
    report({ remainingRequests: await estimateAll(instance) })
  }

  // Everyone on this list that no page of this crawl (even one resumed after a reload) has seen has left it.
  if (startedAt !== undefined) {
    const flag = FLAG[list]
    const all = await db.accounts.where('instance').equals(instance).toArray()
    for (const a of all) {
      if (!a[flag] || a.seenIn?.[list] === startedAt) continue
      const updated: AccountRow = { ...a, [flag]: false }
      if (list === 'followers') updated.lostAt = Date.now()
      if (!isListed(updated) && !updated.lostAt) {
        await db.accounts.delete(a.key)
        await db.posts.delete(a.key)
        await db.stats.delete(a.key)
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

  // Only the small stats rows are read here; the raw posts are loaded just for accounts that need fetching.
  const stats = await db.stats.bulkGet(accounts.map((f) => f.key))
  const est = accounts.map((f, i) => estimateRequests(f, stats[i]))
  // Everything outside this stage: other accounts, lists not loaded yet, accounts not discovered yet.
  const othersEst = Math.max(0, (await estimateAll(instance)) - est.reduce((a, b) => a + b, 0))
  const suffix = new Array<number>(total + 1).fill(othersEst) // suffix[i] = requests needed from account i on
  for (let i = total - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + est[i]

  report({ phase: 'posts', stage, current: undefined, message: undefined, processed: 0, total })

  for (const [i, f] of accounts.entries()) {
    if (signal.aborted) throw new AbortedError()
    const existing = stats[i]
    if (predecessorsStale(f.prevCheckedAt)) {
      report({ phase: 'posts', stage, message: undefined, current: f.acct, processed, total, remainingRequests: suffix[i] })
      f.prev = await findPredecessors(client, signal, f.url)
      f.prevCheckedAt = Date.now()
      await db.accounts.update(f.key, { prev: f.prev, prevCheckedAt: f.prevCheckedAt })
    }
    const stale = !existing || Date.now() - existing.refreshedAt > POSTS_STALE_MS
    const prevPending = !!f.prev?.some((p) => !existing?.prev?.[p.key]?.complete)
    if (existing?.complete && !stale && !prevPending) {
      processed++
      if (processed % 50 === 0) report({ processed, total })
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
      const st = (await db.stats.get(f.key)) ?? emptyStats(instance, f.key)
      await db.stats.put({ ...st, error: (e as Error).message })
    }
    report({ processed: ++processed, total, remainingRequests: suffix[i + 1] })
  }
  report({ processed, total })
}

const emptyStats = (instance: string, key: string): StatsRow => ({
  key,
  instance,
  ...computeStats([]),
  complete: false,
  refreshedAt: Date.now(),
})

async function crawlAccountPosts(
  client: MastodonClient,
  instance: string,
  f: AccountRow,
  existing: StatsRow | undefined,
  onRemaining: (own: number) => void,
) {
  let st: StatsRow = { ...(existing ?? emptyStats(instance, f.key)), error: undefined }
  let posts: Post[] = (await db.posts.get(f.key))?.posts ?? []
  const base = `/api/v1/accounts/${f.id}/statuses?limit=${PAGE_SIZE}&exclude_reblogs=true`
  const known = new Set(posts.map((p) => p.id))

  // Posts of old accounts have ids prefixed with their account key, so they never count against this account's cap.
  const ownCount = () => posts.reduce((n, p) => n + (p.id.includes('|') ? 0 : 1), 0)

  const merge = (page: MastoStatus[]) => {
    const fresh: Post[] = page.filter((s) => !known.has(s.id)).map((s) => ({ id: s.id, t: Date.parse(s.created_at) }))
    fresh.forEach((p) => known.add(p.id))
    if (fresh.length) posts = posts.concat(fresh)
    return fresh.length
  }

  const save = async () => {
    st = { ...st, ...computeStats(posts) }
    await db.transaction('rw', db.posts, db.stats, async () => {
      await db.posts.put({ key: f.key, instance, posts })
      await db.stats.put(st) // UI updates live after every page
    })
    onRemaining(estimateRequests(f, st))
  }

  // 1. Pick up new posts since the last visit (newest first, stop once we reach known ones).
  if (posts.length) {
    let maxId: string | undefined
    for (let pages = 0; pages < 10; pages++) {
      const { data } = await client.get<MastoStatus[]>(base + (maxId ? `&max_id=${maxId}` : ''))
      if (!data.length) break
      const added = merge(data)
      await save()
      if (added < data.length) break
      maxId = data[data.length - 1].id
    }
  }
  st = { ...st, refreshedAt: Date.now() }
  await save()

  // 2. Continue the backfill into the past from the persisted cursor.
  while (!st.complete) {
    const { data } = await client.get<MastoStatus[]>(base + (st.oldestId ? `&max_id=${st.oldestId}` : ''))
    if (data.length) {
      merge(data)
      st = { ...st, oldestId: data[data.length - 1].id }
    }
    if (!data.length || ownCount() >= MAX_POSTS) st = { ...st, complete: true }
    await save()
  }

  // 3. Posts from the accounts this one migrated from (they no longer change, so each is fetched once).
  for (const p of f.prev ?? []) {
    if (st.prev?.[p.key]?.complete) continue
    const old = client.anonymous(p.instance)
    const oldBase = `/api/v1/accounts/${p.id}/statuses?limit=${PAGE_SIZE}&exclude_reblogs=true`
    let cur = st.prev?.[p.key] ?? { complete: false }
    let fetched = posts.filter((x) => x.id.startsWith(`${p.key}|`)).length
    while (!cur.complete) {
      let data: MastoStatus[] = []
      try {
        data = (await old.get<MastoStatus[]>(oldBase + (cur.oldestId ? `&max_id=${cur.oldestId}` : ''))).data
      } catch (e) {
        if (!(e instanceof ApiError)) throw e
        cur = { ...cur, complete: true } // gone, suspended or requires login: retrying won't help
        st = { ...st, prev: { ...st.prev, [p.key]: cur } }
        await save()
        break
      }
      const fresh: Post[] = data
        .filter((s) => !known.has(`${p.key}|${s.id}`))
        .map((s) => ({ id: `${p.key}|${s.id}`, t: Date.parse(s.created_at) }))
      fresh.forEach((x) => known.add(x.id))
      posts = posts.concat(fresh)
      fetched += fresh.length
      cur = {
        oldestId: data.length ? data[data.length - 1].id : cur.oldestId,
        complete: !data.length || fetched >= MAX_POSTS,
      }
      st = { ...st, prev: { ...st.prev, [p.key]: cur } }
      await save()
    }
  }
}

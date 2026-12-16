import { AbortedError, ApiError, type MastoAccount, type MastoStatus, type MastodonClient } from './api'
import { db, followerKey, type FollowerRow, type FollowersMeta, type Post, type PostsRow } from './db'

const MAX_POSTS = 600 // per follower
const PAGE_SIZE = 40
const POSTS_STALE_MS = 6 * 3600_000
const FOLLOWERS_STALE_MS = 1 * 3600_000

export interface CrawlState {
  phase: 'starting' | 'followers' | 'posts' | 'done' | 'error'
  message?: string
  current?: string // acct being fetched
  processed: number
  total: number
  remainingRequests?: number // estimated API calls left in the whole analysis
}

export class AuthExpiredError extends Error {}

type Report = (s: Partial<CrawlState>) => void

/** Estimated API calls still needed for one follower (an upper bound: boosts count in statuses_count). */
export function estimateRequests(f: FollowerRow, row?: PostsRow): number {
  const stale = !!row && Date.now() - row.refreshedAt > POSTS_STALE_MS
  if (row?.complete) return stale ? 1 : 0
  const have = row?.posts.length ?? 0
  const target = f.statusesCount === undefined ? 100 : Math.min(f.statusesCount, MAX_POSTS)
  const backfill = Math.ceil(Math.max(0, target - have) / PAGE_SIZE) + (target < MAX_POSTS ? 1 : 0) // +1: empty last page
  return Math.max(1, backfill) + (stale && have > 0 ? 1 : 0)
}

const toRow = (instance: string, a: MastoAccount): FollowerRow => ({
  key: followerKey(instance, a.id),
  instance,
  id: a.id,
  acct: a.acct,
  displayName: a.display_name || a.username,
  avatar: a.avatar_static || a.avatar,
  url: a.url,
  followersCount: a.followers_count,
  statusesCount: a.statuses_count,
  bot: a.bot,
})

export async function crawl(client: MastodonClient, instance: string, signal: AbortSignal, report: Report) {
  try {
    // Show an estimate from the cache right away, even if the first request is rate limited.
    const cached = await db.followers.where('instance').equals(instance).toArray()
    if (cached.length) {
      const rows = await db.posts.bulkGet(cached.map((f) => f.key))
      const remaining = cached.reduce((sum, f, i) => sum + estimateRequests(f, rows[i]), 0)
      report({ remainingRequests: remaining, total: cached.length })
    }
    report({ phase: 'starting', message: 'Verifying account…' })
    const me = (await client.get<MastoAccount>('/api/v1/accounts/verify_credentials')).data
    await crawlFollowers(client, instance, me.id, report)
    await crawlPosts(client, instance, signal, report)
    report({ phase: 'done', message: undefined, current: undefined })
  } catch (e) {
    if (e instanceof AbortedError) return
    if (e instanceof ApiError && e.status === 401) throw new AuthExpiredError()
    report({ phase: 'error', message: (e as Error).message, current: undefined })
  }
}

async function crawlFollowers(client: MastodonClient, instance: string, myId: string, report: Report) {
  const metaKey = `${instance}|followers`
  const meta = (await db.meta.get(metaKey))?.value as FollowersMeta | undefined
  const count = () => db.followers.where('instance').equals(instance).count()

  let url: string
  let startedFromScratch = false
  if (meta && !meta.complete && meta.nextUrl) {
    url = meta.nextUrl // resume where the previous run stopped
  } else if (meta?.complete && Date.now() - meta.updatedAt < FOLLOWERS_STALE_MS) {
    return
  } else {
    url = `/api/v1/accounts/${myId}/followers?limit=80`
    startedFromScratch = true
  }

  const seen = new Set<string>()
  for (;;) {
    report({ phase: 'followers', message: 'Loading followers…', processed: 0, total: 0, current: undefined })
    const { data, next } = await client.get<MastoAccount[]>(url)
    const rows = data.map((a) => toRow(instance, a))
    rows.forEach((r) => seen.add(r.key))
    await db.followers.bulkPut(rows)
    await db.meta.put({
      key: metaKey,
      value: { nextUrl: next, complete: !next, updatedAt: Date.now() } satisfies FollowersMeta,
    })
    report({ message: `Loading followers… ${await count()} so far` })
    if (!next) break
    url = next
  }

  if (startedFromScratch) {
    // Drop people who unfollowed since the last full crawl.
    const stale = (await db.followers.where('instance').equals(instance).primaryKeys()).filter((k) => !seen.has(k))
    if (stale.length) {
      await db.followers.bulkDelete(stale)
      await db.posts.bulkDelete(stale)
    }
  }
}

async function crawlPosts(client: MastodonClient, instance: string, signal: AbortSignal, report: Report) {
  const followers = (await db.followers.where('instance').equals(instance).toArray()).sort(
    (a, b) => b.followersCount - a.followersCount,
  )
  const total = followers.length
  let processed = 0

  const rows = await db.posts.bulkGet(followers.map((f) => f.key))
  const est = followers.map((f, i) => estimateRequests(f, rows[i]))
  const suffix = new Array<number>(total + 1).fill(0) // suffix[i] = requests needed after follower i-1
  for (let i = total - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + est[i]

  for (const [i, f] of followers.entries()) {
    if (signal.aborted) throw new AbortedError()
    const existing = await db.posts.get(f.key)
    const stale = !existing || Date.now() - existing.refreshedAt > POSTS_STALE_MS
    if (existing?.complete && !stale) {
      report({ processed: ++processed, total })
      continue
    }
    report({ phase: 'posts', message: undefined, current: f.acct, processed, total, remainingRequests: suffix[i] })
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
  f: FollowerRow,
  existing: PostsRow | undefined,
  onRemaining: (own: number) => void,
) {
  let row: PostsRow = existing ?? emptyRow(instance, f.key)
  row = { ...row, error: undefined }
  const base = `/api/v1/accounts/${f.id}/statuses?limit=40&exclude_reblogs=true`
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

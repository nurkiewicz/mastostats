import type { AccountRow, PostsRow } from './db'

export const INACTIVE_MS = 365 * 24 * 3600_000 // 12 months

export type Activity = 'pending' | 'empty' | 'inactive' | 'active'

export const latestPost = (row?: PostsRow) => row?.posts.reduce((m, p) => Math.max(m, p.t), 0) ?? 0

/**
 * pending: not enough data yet; empty: no posts at all; inactive: last post 12+ months ago.
 * Posts are fetched newest first, so the latest known post is right after the first page.
 */
export function classify(a: AccountRow, row: PostsRow | undefined, now = Date.now()): Activity {
  if (a.statusesCount === 0) return 'empty'
  const latest = latestPost(row)
  if (latest > 0) return now - latest > INACTIVE_MS ? 'inactive' : 'active'
  if (row?.complete && !row.error) return 'empty'
  return 'pending'
}

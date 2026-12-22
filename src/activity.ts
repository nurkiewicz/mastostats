import type { AccountRow, StatsRow } from './db'

export const INACTIVE_MS = 365 * 24 * 3600_000 // 12 months

export type Activity = 'pending' | 'empty' | 'inactive' | 'active'

/**
 * pending: not enough data yet; empty: no posts at all; inactive: last post 12+ months ago.
 * Posts are fetched newest first, so the latest known post is right after the first page.
 */
export function classify(a: AccountRow, stats: StatsRow | undefined, now = Date.now()): Activity {
  if (a.statusesCount === 0) return 'empty'
  const latest = stats?.latest ?? 0
  if (latest > 0) return now - latest > INACTIVE_MS ? 'inactive' : 'active'
  if (stats?.complete && !stats.error) return 'empty'
  return 'pending'
}

/** Posts per day over the fetched period: from the oldest fetched post until now (at least one day). */
export function postsPerDay(stats: StatsRow | undefined, now = Date.now()): number {
  if (!stats?.count || !stats.oldest) return 0
  return stats.count / Math.max(1, (now - stats.oldest) / 86_400_000)
}

/** "12 posts/day" for 10+, one decimal below that. */
export function formatPostsPerDay(rate: number): string {
  return `${rate >= 10 ? Math.round(rate) : rate.toFixed(1)} posts/day`
}

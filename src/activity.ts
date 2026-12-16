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

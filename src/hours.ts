import type { Post } from './db'

export type Zone = 'utc' | 'local'
export type View = 'hour' | 'day'

const DAY_MS = 86_400_000

/** Posts per calendar day, keyed by whole days since the epoch (calendar date in the chosen zone). */
export type DayCounts = Record<number, number>

export function bucketByDay(posts: Post[], zone: Zone): DayCounts {
  const out: DayCounts = {}
  for (const p of posts) {
    const d = new Date(p.t)
    const day = zone === 'utc' ? Math.floor(p.t / DAY_MS) : Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS)
    out[day] = (out[day] ?? 0) + 1
  }
  return out
}

export const dayLabel = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10)

export function dayBounds(maps: (DayCounts | undefined)[]): [number, number] | undefined {
  let lo = Infinity
  let hi = -Infinity
  for (const m of maps) {
    for (const k in m) {
      const d = Number(k)
      if (d < lo) lo = d
      if (d > hi) hi = d
    }
  }
  return lo <= hi ? [lo, hi] : undefined
}

const BIN_SIZES = [1, 7, 30, 91, 365] // days: day, week, ~month, ~quarter, ~year

/** Smallest bucket size (in days) that keeps a range of `len` days within `maxBars` bars. */
export function binSize(len: number, maxBars: number): number {
  return BIN_SIZES.find((s) => Math.ceil(len / s) <= maxBars) ?? BIN_SIZES[BIN_SIZES.length - 1]
}

/** Counts per bucket of `size` days, starting at day `from` and covering days up to `to`. */
export function dayCountsArray(m: DayCounts | undefined, from: number, to: number, size = 1): number[] {
  const out = new Array<number>(Math.floor((to - from) / size) + 1).fill(0)
  for (const k in m) {
    const d = Number(k)
    if (d >= from && d <= to) out[Math.floor((d - from) / size)] += m[k as unknown as number]
  }
  return out
}

export const binName = (size: number) => (size === 1 ? 'day' : size === 7 ? 'week' : size === 30 ? 'month' : size === 91 ? 'quarter' : 'year')

export const HOURS = Array.from({ length: 24 }, (_, i) => i)

export function bucketByHour(posts: Post[], zone: Zone): number[] {
  const out = new Array<number>(24).fill(0)
  for (const p of posts) {
    const d = new Date(p.t)
    out[zone === 'utc' ? d.getUTCHours() : d.getHours()]++
  }
  return out
}

export const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`

export function computeStats(posts: Post[]) {
  return {
    count: posts.length,
    latest: posts.reduce((m, p) => Math.max(m, p.t), 0),
    oldest: posts.length ? posts.reduce((m, p) => Math.min(m, p.t), Infinity) : 0,
    utc: bucketByHour(posts, 'utc'),
    local: bucketByHour(posts, 'local'), // in the time zone of this browser
    daysUtc: bucketByDay(posts, 'utc'),
    daysLocal: bucketByDay(posts, 'local'),
  }
}

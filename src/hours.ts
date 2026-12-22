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

export type Unit = 'day' | 'week' | 'month' | 'quarter' | 'year'

const UNITS: [Unit, number][] = [['day', 1], ['week', 7], ['month', 30], ['quarter', 91], ['year', 365]]

/** Smallest calendar unit that keeps a range of `len` days within roughly `maxBars` bars. */
export function binUnit(len: number, maxBars: number): Unit {
  return (UNITS.find(([, days]) => Math.ceil(len / days) + 1 <= maxBars) ?? UNITS[UNITS.length - 1])[0]
}

/** First day of the bucket containing `day`: Monday for weeks, the 1st for months/quarters/years. */
export function binStart(day: number, unit: Unit): number {
  if (unit === 'day') return day
  if (unit === 'week') return day - ((day + 3) % 7) // 1970-01-01 was a Thursday
  const d = new Date(day * DAY_MS)
  const y = d.getUTCFullYear()
  const m = d.getUTCMonth()
  const month = unit === 'month' ? m : unit === 'quarter' ? m - (m % 3) : 0
  return Date.UTC(y, month, 1) / DAY_MS
}

function nextBinStart(start: number, unit: Unit): number {
  if (unit === 'day') return start + 1
  if (unit === 'week') return start + 7
  const d = new Date(start * DAY_MS)
  const step = unit === 'month' ? 1 : unit === 'quarter' ? 3 : 12
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + step, 1) / DAY_MS
}

/** Start days of every bucket covering days from..to. */
export function binStarts(from: number, to: number, unit: Unit): number[] {
  const out: number[] = []
  for (let s = binStart(from, unit); s <= to; s = nextBinStart(s, unit)) out.push(s)
  return out
}

/** Counts per bucket; `starts` comes from binStarts. */
export function dayCountsArray(m: DayCounts | undefined, starts: number[], unit: Unit): number[] {
  const out = new Array<number>(starts.length).fill(0)
  const index = new Map(starts.map((s, i) => [s, i]))
  for (const k in m) {
    const i = index.get(binStart(Number(k), unit))
    if (i !== undefined) out[i] += m[k as unknown as number]
  }
  return out
}

export const binName = (unit: Unit) => unit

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

import type { Post } from './db'

export type Zone = 'utc' | 'local'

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
    utc: bucketByHour(posts, 'utc'),
    local: bucketByHour(posts, 'local'), // in the time zone of this browser
  }
}

import type { RateInfo } from './api'

const WINDOW_MS = 5 * 60 * 1000
const RESET_PAD_MS = 1000 // the client waits this long past the reset

export interface Eta {
  ms: number
  pauses: number // rate-limit sleeps still expected
}

/** Time to make `requests` more calls given the current rate-limit window and observed latency. */
export function estimateEta(requests: number, rate: RateInfo, now: number): Eta {
  let { remaining, resetAt } = rate
  if (resetAt <= now) {
    remaining = rate.limit // the window has already rolled over
    resetAt = now + WINDOW_MS
  }
  const lat = rate.avgLatencyMs
  if (requests <= remaining - 1) return { ms: requests * lat, pauses: 0 }

  const usable = Math.max(remaining - 1, 0) // the client stops at 1 remaining
  const perWindow = Math.max(rate.limit - 1, 1)
  const extra = requests - usable
  const windows = Math.ceil(extra / perWindow)
  const untilReset = Math.max(resetAt - now, usable * lat) + RESET_PAD_MS
  const lastBatch = extra - (windows - 1) * perWindow
  const ms = untilReset + (windows - 1) * (WINDOW_MS + RESET_PAD_MS) + lastBatch * lat
  return { ms, pauses: windows }
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  return `${h}h ${String(m % 60).padStart(2, '0')}min`
}

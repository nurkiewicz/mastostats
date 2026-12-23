import { originOf } from './auth'

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export class AbortedError extends Error {
  constructor() {
    super('Aborted')
  }
}

export interface WaitInfo {
  until: number // epoch ms
  reason: string
}

export interface MastoAccount {
  id: string
  username: string
  acct: string
  display_name: string
  avatar: string
  avatar_static: string
  url: string
  followers_count: number
  following_count?: number
  statuses_count: number
  bot: boolean
  moved?: { url: string; uri?: string } | null // set on an old account that migrated away
}

export interface MastoStatus {
  id: string
  created_at: string
}

export interface RateInfo {
  limit: number
  remaining: number
  resetAt: number // epoch ms; 0 = unknown
  avgLatencyMs: number
}

const MAX_WAIT_MS = 5 * 60 * 1000 // Mastodon rate limit windows are 5 minutes
const MAX_RETRIES = 4

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new AbortedError())
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(new AbortedError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export class MastodonClient {
  private origin: string
  private notBefore = 0
  private others = new Map<string, MastodonClient>()
  rate: RateInfo = { limit: 300, remaining: 300, resetAt: 0, avgLatencyMs: 500 }

  constructor(
    host: string,
    private token: string,
    private signal: AbortSignal,
    private onWait: (w: WaitInfo | null) => void,
    private onRequest: (r: RateInfo) => void = () => {},
    private maxRetries = MAX_RETRIES,
  ) {
    this.origin = originOf(host)
  }

  /** Token-less client for the public API of another server (e.g. where an account lived before it migrated). */
  anonymous(host: string): MastodonClient {
    let c = this.others.get(host)
    if (!c) {
      c = new MastodonClient(host, '', this.signal, this.onWait, () => {}, 2)
      this.others.set(host, c)
    }
    return c
  }

  private async wait(until: number, reason: string) {
    const ms = Math.min(Math.max(until - Date.now(), 0), MAX_WAIT_MS)
    if (ms <= 0) return
    this.onWait({ until: Date.now() + ms, reason })
    try {
      await sleep(ms, this.signal)
    } finally {
      this.onWait(null)
    }
  }

  /** Accepts an API path ("/api/v1/...") or an absolute URL (e.g. from a Link header) on the same origin. */
  async get<T>(pathOrUrl: string): Promise<{ data: T; next?: string }> {
    const url = pathOrUrl.startsWith('/') ? this.origin + pathOrUrl : pathOrUrl
    // Never send the token anywhere except the instance the user logged in to.
    if (new URL(url).origin !== this.origin) throw new Error('Refusing to call a foreign origin')

    for (let attempt = 0; ; attempt++) {
      if (this.signal.aborted) throw new AbortedError()
      await this.wait(this.notBefore, 'Rate limit reached')

      let res: Response
      const started = performance.now()
      try {
        res = await fetch(url, {
          headers: this.token ? { Authorization: `Bearer ${this.token}` } : {},
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          signal: this.signal,
        })
      } catch (e) {
        if (this.signal.aborted) throw new AbortedError()
        if (attempt >= this.maxRetries) throw new Error(`Network error: ${(e as Error).message}`)
        await this.wait(Date.now() + 2000 * 2 ** attempt, 'Network problem, retrying')
        continue
      }

      this.noteRateLimit(res, performance.now() - started)
      this.onRequest({ ...this.rate }) // also on 429, so the estimate reflects the pause

      if (res.status === 429) {
        const reset = Date.parse(res.headers.get('X-RateLimit-Reset') ?? '')
        const until = Number.isNaN(reset) ? Date.now() + 60_000 : reset + 1000
        this.notBefore = Math.max(this.notBefore, until)
        await this.wait(this.notBefore, 'Rate limited by server (429)')
        continue
      }
      if (res.status >= 500) {
        if (attempt >= this.maxRetries) throw new ApiError(res.status, `Server error ${res.status}`)
        await this.wait(Date.now() + 2000 * 2 ** attempt, `Server error ${res.status}, retrying`)
        continue
      }
      if (!res.ok) {
        let msg = `HTTP ${res.status}`
        try {
          msg = (await res.json()).error ?? msg
        } catch {
          /* ignore */
        }
        throw new ApiError(res.status, msg)
      }

      const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('Link') ?? '')?.[1]
      return { data: (await res.json()) as T, next }
    }
  }

  private noteRateLimit(res: Response, latencyMs: number) {
    const remaining = Number(res.headers.get('X-RateLimit-Remaining'))
    const reset = Date.parse(res.headers.get('X-RateLimit-Reset') ?? '')
    const limit = Number(res.headers.get('X-RateLimit-Limit'))
    this.rate = {
      limit: limit > 0 ? limit : this.rate.limit,
      remaining: res.headers.get('X-RateLimit-Remaining') !== null ? remaining : this.rate.remaining,
      resetAt: Number.isNaN(reset) ? this.rate.resetAt : reset,
      avgLatencyMs: this.rate.avgLatencyMs * 0.8 + latencyMs * 0.2,
    }
    if (res.headers.get('X-RateLimit-Remaining') !== null && remaining <= 1 && !Number.isNaN(reset)) {
      this.notBefore = Math.max(this.notBefore, reset + 1000)
    }
  }
}

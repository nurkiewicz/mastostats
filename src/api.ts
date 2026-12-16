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
  bot: boolean
}

export interface MastoStatus {
  id: string
  created_at: string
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

  constructor(
    host: string,
    private token: string,
    private signal: AbortSignal,
    private onWait: (w: WaitInfo | null) => void,
  ) {
    this.origin = originOf(host)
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
      try {
        res = await fetch(url, {
          headers: { Authorization: `Bearer ${this.token}` },
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          signal: this.signal,
        })
      } catch (e) {
        if (this.signal.aborted) throw new AbortedError()
        if (attempt >= MAX_RETRIES) throw new Error(`Network error: ${(e as Error).message}`)
        await this.wait(Date.now() + 2000 * 2 ** attempt, 'Network problem, retrying')
        continue
      }

      this.noteRateLimit(res)

      if (res.status === 429) {
        const reset = Date.parse(res.headers.get('X-RateLimit-Reset') ?? '')
        const until = Number.isNaN(reset) ? Date.now() + 60_000 : reset + 1000
        this.notBefore = Math.max(this.notBefore, until)
        await this.wait(this.notBefore, 'Rate limited by server (429)')
        continue
      }
      if (res.status >= 500) {
        if (attempt >= MAX_RETRIES) throw new ApiError(res.status, `Server error ${res.status}`)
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

  private noteRateLimit(res: Response) {
    const remaining = Number(res.headers.get('X-RateLimit-Remaining'))
    const reset = Date.parse(res.headers.get('X-RateLimit-Reset') ?? '')
    if (res.headers.get('X-RateLimit-Remaining') !== null && remaining <= 1 && !Number.isNaN(reset)) {
      this.notBefore = Math.max(this.notBefore, reset + 1000)
    }
  }
}

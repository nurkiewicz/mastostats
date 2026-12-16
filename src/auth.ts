// OAuth (authorization code + PKCE) for any Mastodon server, entirely in the browser.
//
// Secret handling:
// - The access token and the per-browser app credentials live in sessionStorage only
//   (not shared across tabs, wiped when the tab closes, never written to IndexedDB/localStorage).
// - Scopes are read-only (read:accounts, read:statuses).
// - The token is only ever sent to https://<host> of the instance the user logged in to.
// - PKCE + `state` protect the redirect; the `code` is removed from the URL immediately.

const SCOPES = 'read:accounts read:statuses'
const SESSION_KEY = 'mfa.session'
const PENDING_KEY = 'mfa.pending'

export interface Session {
  host: string
  token: string
  clientId: string
  clientSecret: string
}

interface Pending {
  host: string
  clientId: string
  clientSecret: string
  verifier: string
  state: string
  redirectUri: string
}

const HOST_RE = /^(?=.{1,253}(?::\d+)?$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}(?::\d{1,5})?$/

export function normalizeHost(input: string): string {
  let v = input.trim().toLowerCase()
  v = v.replace(/^https?:\/\//, '')
  v = v.replace(/^@?[^@/]*@/, '') // allow pasting user@host or @user@host
  v = v.split(/[/?#]/)[0]
  if (!HOST_RE.test(v)) throw new Error('Enter a valid server name, e.g. mastodon.social')
  return v
}

export const originOf = (host: string) => `https://${host}`

const redirectUri = () => location.origin + location.pathname

function b64url(bytes: Uint8Array): string {
  let s = ''
  bytes.forEach((b) => (s += String.fromCharCode(b)))
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const randomString = (n: number) => b64url(crypto.getRandomValues(new Uint8Array(n)))

async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return b64url(new Uint8Array(digest))
}

async function postForm<T>(url: string, body: Record<string, string>): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    body: new URLSearchParams(body),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  })
  if (!res.ok) {
    let detail = ''
    try {
      const j = await res.json()
      detail = j.error_description || j.error || ''
    } catch {
      /* ignore */
    }
    throw new Error(`${new URL(url).pathname} failed (${res.status}) ${detail}`.trim())
  }
  return res.json() as Promise<T>
}

export async function startLogin(rawHost: string): Promise<void> {
  const host = normalizeHost(rawHost)
  const origin = originOf(host)
  const redirect = redirectUri()

  const app = await postForm<{ client_id: string; client_secret: string }>(`${origin}/api/v1/apps`, {
    client_name: 'Follower activity (client-side)',
    redirect_uris: redirect,
    scopes: SCOPES,
  })

  const verifier = randomString(64)
  const state = randomString(24)
  const pending: Pending = {
    host,
    clientId: app.client_id,
    clientSecret: app.client_secret,
    verifier,
    state,
    redirectUri: redirect,
  }
  sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending))
  localStorage.setItem('mfa.lastHost', host) // not a secret

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: app.client_id,
    redirect_uri: redirect,
    scope: SCOPES,
    state,
    code_challenge: await challengeFor(verifier),
    code_challenge_method: 'S256',
  })
  location.assign(`${origin}/oauth/authorize?${params}`)
}

/** Completes the login if the page was loaded as an OAuth redirect. Returns the session if one results. */
export async function completeLoginIfRedirected(): Promise<Session | null> {
  const url = new URL(location.href)
  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  const error = url.searchParams.get('error')
  if (!code && !error) return null

  // Remove the one-time code from the address bar / history right away.
  history.replaceState(null, '', location.pathname)

  const raw = sessionStorage.getItem(PENDING_KEY)
  sessionStorage.removeItem(PENDING_KEY)
  if (!raw) throw new Error('No login in progress. Please start again.')
  const pending = JSON.parse(raw) as Pending

  if (error) throw new Error(url.searchParams.get('error_description') || error)
  if (!code || state !== pending.state) throw new Error('Login failed: state mismatch.')

  const tok = await postForm<{ access_token: string }>(`${originOf(pending.host)}/oauth/token`, {
    grant_type: 'authorization_code',
    code,
    client_id: pending.clientId,
    client_secret: pending.clientSecret,
    redirect_uri: pending.redirectUri,
    code_verifier: pending.verifier,
    scope: SCOPES,
  })

  const session: Session = {
    host: pending.host,
    token: tok.access_token,
    clientId: pending.clientId,
    clientSecret: pending.clientSecret,
  }
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session))
  return session
}

export function loadSession(): Session | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const s = JSON.parse(raw) as Session
    return s.host && s.token ? s : null
  } catch {
    return null
  }
}

export async function logout(session: Session): Promise<void> {
  sessionStorage.removeItem(SESSION_KEY)
  sessionStorage.removeItem(PENDING_KEY)
  try {
    await postForm(`${originOf(session.host)}/oauth/revoke`, {
      client_id: session.clientId,
      client_secret: session.clientSecret,
      token: session.token,
    })
  } catch {
    /* best effort: token is already forgotten locally */
  }
}

export function discardSession() {
  sessionStorage.removeItem(SESSION_KEY)
}

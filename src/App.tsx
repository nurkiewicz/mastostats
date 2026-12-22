import { useCallback, useEffect, useState } from 'react'
import { completeLoginIfRedirected, loadSession, startLogin, type Session } from './auth'
import { Dashboard } from './Dashboard'

function Login({ error }: { error?: string }) {
  const [host, setHost] = useState(localStorage.getItem('mfa.lastHost') ?? '')
  const [err, setErr] = useState(error)
  const [busy, setBusy] = useState(false)

  return (
    <form
      className="login"
      onSubmit={async (e) => {
        e.preventDefault()
        setBusy(true)
        setErr(undefined)
        try {
          await startLogin(host)
        } catch (ex) {
          setErr((ex as Error).message)
          setBusy(false)
        }
      }}
    >
      <h1>Follower activity</h1>
      <p className="muted">
        Everything is local to your browser: all processing and cached data stay on your device, and nothing is sent
        to or stored on any third-party server. Read-only access; your token stays in this tab&apos;s session storage
        and is only sent to your own Mastodon server.
      </p>
      <input
        value={host}
        onChange={(e) => setHost(e.target.value)}
        placeholder="mastodon.social"
        autoFocus
        autoCapitalize="off"
        spellCheck={false}
      />
      <button disabled={busy || !host.trim()}>{busy ? 'Redirecting…' : 'Log in'}</button>
      {err && <p className="error-text">{err}</p>}
    </form>
  )
}

export function App() {
  const [session, setSession] = useState<Session | null>(() => loadSession())
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    completeLoginIfRedirected()
      .then((s) => s && setSession(s))
      .catch((e) => setError((e as Error).message))
      .finally(() => setReady(true))
  }, [])

  const onLoggedOut = useCallback(() => setSession(null), [])

  if (!ready) return null
  return (
    <>
      {session ? <Dashboard session={session} onLoggedOut={onLoggedOut} /> : <Login error={error} />}
      <p className="muted disclaimer">
        No data leaves your browser and nothing is stored on any server: all fetched data is cached locally in your
        browser only.
      </p>
    </>
  )
}

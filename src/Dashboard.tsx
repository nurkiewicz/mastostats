import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { AbortedError, MastodonClient, type RateInfo, type WaitInfo } from './api'
import { discardSession, logout, type Session } from './auth'
import { AuthExpiredError, crawl, type CrawlState } from './crawler'
import { clearInstanceCache, db } from './db'
import { estimateEta, formatDuration } from './eta'
import { FollowerCard } from './FollowerCard'
import type { Zone } from './hours'
import { OverallChart } from './OverallChart'

function Countdown({ until }: { until: number }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(t)
  }, [])
  const s = Math.max(0, Math.ceil((until - now) / 1000))
  const m = Math.floor(s / 60)
  return <strong>{m > 0 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`}</strong>
}

const DEFAULT_RATE: RateInfo = { limit: 300, remaining: 300, resetAt: 0, avgLatencyMs: 500 }

function EtaLine({ requests, rate }: { requests: number; rate: RateInfo }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const eta = estimateEta(requests, rate, now)
  return (
    <div className="eta">
      Estimated time left: <strong>~{formatDuration(eta.ms)}</strong> (about {requests.toLocaleString()} requests
      {eta.pauses > 0 && `, incl. ${eta.pauses} rate-limit pause${eta.pauses > 1 ? 's' : ''} of up to 5 min`};{' '}
      {rate.remaining.toLocaleString()}/{rate.limit} requests left in the current window). Updated after every request.
    </div>
  )
}

export function Dashboard({ session, onLoggedOut }: { session: Session; onLoggedOut: () => void }) {
  const [zone, setZone] = useState<Zone>('utc')
  const [wait, setWait] = useState<WaitInfo | null>(null)
  const [state, setState] = useState<CrawlState>({ phase: 'starting', processed: 0, total: 0 })
  const [rate, setRate] = useState<RateInfo>(DEFAULT_RATE)
  const [runId, setRunId] = useState(0)

  useEffect(() => {
    const ac = new AbortController()
    const client = new MastodonClient(session.host, session.token, ac.signal, setWait, setRate)
    crawl(client, session.host, ac.signal, (p) => setState((s) => ({ ...s, ...p }))).catch((e) => {
      if (e instanceof AuthExpiredError) {
        discardSession()
        onLoggedOut()
      } else if (!(e instanceof AbortedError)) {
        setState((s) => ({ ...s, phase: 'error', message: (e as Error).message }))
      }
    })
    return () => ac.abort()
  }, [session, onLoggedOut, runId])

  const followers = useLiveQuery(() => db.followers.where('instance').equals(session.host).toArray(), [session.host])
  const sorted = useMemo(
    () => (followers ?? []).slice().sort((a, b) => b.followersCount - a.followersCount),
    [followers],
  )

  const busy = state.phase !== 'done' && state.phase !== 'error'

  return (
    <div className="app">
      <header className="top">
        <h1>Follower activity on {session.host}</h1>
        <div className="controls">
          <label>
            Hours in{' '}
            <select value={zone} onChange={(e) => setZone(e.target.value as Zone)}>
              <option value="utc">UTC</option>
              <option value="local">my local time</option>
            </select>
          </label>
          <button onClick={() => setRunId((n) => n + 1)} disabled={busy}>
            Refresh
          </button>
          <button
            onClick={async () => {
              if (confirm('Delete all cached data for this server?')) {
                await clearInstanceCache(session.host)
                setRunId((n) => n + 1)
              }
            }}
          >
            Clear cache
          </button>
          <button
            onClick={async () => {
              await logout(session)
              onLoggedOut()
            }}
          >
            Log out
          </button>
        </div>
      </header>

      <div className={`status ${wait ? 'waiting' : state.phase === 'error' ? 'error' : ''}`} role="status">
        {wait ? (
          <>
            ⏳ {wait.reason}. Waiting <Countdown until={wait.until} /> before continuing; progress is saved.
          </>
        ) : state.phase === 'error' ? (
          <>⚠️ {state.message}</>
        ) : state.phase === 'done' ? (
          <>✅ All {state.total.toLocaleString()} followers fetched and cached.</>
        ) : state.phase === 'posts' ? (
          <>
            Fetching posts of <strong>@{state.current}</strong> ({state.processed.toLocaleString()} /{' '}
            {state.total.toLocaleString()} followers done)
          </>
        ) : (
          <>{state.message ?? 'Starting…'}</>
        )}
        {state.phase !== 'done' && state.phase !== 'error' && (
          state.remainingRequests !== undefined ? (
            <EtaLine requests={state.remainingRequests} rate={rate} />
          ) : (
            <div className="eta">Time estimate appears once the follower list has loaded.</div>
          )
        )}
        {state.total > 0 && <progress max={state.total} value={state.processed} />}
      </div>

      <OverallChart instance={session.host} zone={zone} />

      <section className="grid">
        {sorted.map((f) => (
          <FollowerCard key={f.key} f={f} zone={zone} active={state.phase === 'posts' && state.current === f.acct && !wait} />
        ))}
      </section>
      {followers && sorted.length === 0 && <p className="muted">No followers loaded yet.</p>}
    </div>
  )
}

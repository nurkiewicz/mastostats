import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { AbortedError, MastodonClient, type RateInfo, type WaitInfo } from './api'
import { postsPerDay } from './activity'
import { AccountCard } from './AccountCard'
import { discardSession, logout, type Session } from './auth'
import { AuthExpiredError, crawl, type CrawlState, type Stage } from './crawler'
import { clearInstanceCache, db } from './db'
import { estimateEta, formatDuration } from './eta'
import type { View, Zone } from './hours'
import { MeTab } from './MeTab'
import { OverallChart } from './OverallChart'
import { StorageInfo } from './StorageInfo'
import { useThrottledLive } from './useThrottledLive'

type Sort = 'followers' | 'activity'
type Tab = 'followers' | 'following' | 'me'

const STAGE_LABEL: Record<Stage, string> = { followers: 'followers', following: 'following', me: 'my posts' }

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
  const finishAt = new Date(now + eta.ms)
  const sameDay = finishAt.toDateString() === new Date(now).toDateString()
  const wall = sameDay
    ? finishAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : finishAt.toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })
  return (
    <div className="eta">
      Estimated time left: <strong>~{formatDuration(eta.ms)}</strong>, done around <strong>{wall}</strong> (about{' '}
      {requests.toLocaleString()} requests
      {eta.pauses > 0 && `, incl. ${eta.pauses} rate-limit pause${eta.pauses > 1 ? 's' : ''} of up to 5 min`};{' '}
      {rate.remaining.toLocaleString()}/{rate.limit} requests left in the current window).
    </div>
  )
}

export function Dashboard({ session, onLoggedOut }: { session: Session; onLoggedOut: () => void }) {
  const [tab, setTab] = useState<Tab>('followers')
  const [zone, setZone] = useState<Zone>('local')
  const [view, setView] = useState<View>('day')
  const [sort, setSort] = useState<Sort>('followers')
  const [hideInactive, setHideInactive] = useState(() => localStorage.getItem('mfa.hideInactive') === '1')
  const [wait, setWait] = useState<WaitInfo | null>(null)
  const [state, setState] = useState<CrawlState>({ phase: 'starting', processed: 0, total: 0 })
  const [rate, setRate] = useState<RateInfo>(DEFAULT_RATE)
  const [runId, setRunId] = useState(0)

  useEffect(() => {
    const ac = new AbortController()
    const client = new MastodonClient(session.host, session.token, ac.signal, setWait, setRate)

    // Progress is reported very often (thousands of times for a cached run); render at most every 250 ms.
    let buffer: Partial<CrawlState> = {}
    let timer: ReturnType<typeof setTimeout> | undefined
    const flush = () => {
      timer = undefined
      const b = buffer
      buffer = {}
      setState((s) => ({ ...s, ...b }))
    }
    const report = (p: Partial<CrawlState>) => {
      Object.assign(buffer, p)
      if (p.phase === 'done' || p.phase === 'error') {
        clearTimeout(timer)
        flush()
      } else if (!timer) {
        timer = setTimeout(flush, 250)
      }
    }

    crawl(client, session.host, ac.signal, report, runId > 0).catch((e) => {
      if (e instanceof AuthExpiredError) {
        discardSession()
        onLoggedOut()
      } else if (!(e instanceof AbortedError)) {
        report({ phase: 'error', message: (e as Error).message })
      }
    })
    return () => {
      ac.abort()
      clearTimeout(timer)
    }
  }, [session, onLoggedOut, runId])

  const statsRows = useThrottledLive(() => db.stats.where('instance').equals(session.host).toArray(), [session.host], 700)
  const statsByKey = useMemo(() => new Map((statsRows ?? []).map((s) => [s.key, s])), [statsRows])
  const accounts = useLiveQuery(() => db.accounts.where('instance').equals(session.host).toArray(), [session.host])
  const lists = useMemo(() => {
    const now = Date.now()
    const rate = (key: string) => postsPerDay(statsByKey.get(key), now)
    const compare =
      sort === 'activity'
        ? (a: { key: string; followersCount: number }, b: { key: string; followersCount: number }) =>
            rate(b.key) - rate(a.key) || b.followersCount - a.followersCount
        : (a: { followersCount: number }, b: { followersCount: number }) => b.followersCount - a.followersCount
    const all = accounts ?? []
    return {
      followers: all.filter((a) => a.follower).sort(compare),
      following: all.filter((a) => a.following).sort(compare),
    }
  }, [accounts, sort, statsByKey])

  const me = useMemo(() => (accounts ?? []).find((a) => a.me), [accounts])
  const tabLabel = (name: string, loaded: number, expected?: number) =>
    expected !== undefined && loaded < expected
      ? `${name} (${loaded.toLocaleString()} / ${expected.toLocaleString()})`
      : `${name} (${loaded.toLocaleString()})`

  const busy = state.phase !== 'done' && state.phase !== 'error'
  const stageName = state.stage ? STAGE_LABEL[state.stage] : ''

  return (
    <div className="app">
      <header className="top">
        <h1>Activity on {session.host}</h1>
        <div className="controls">
          <label>
            Hours in{' '}
            <select value={zone} onChange={(e) => setZone(e.target.value as Zone)}>
              <option value="utc">UTC</option>
              <option value="local">my local time</option>
            </select>
          </label>
          <label>
            Posts by{' '}
            <select value={view} onChange={(e) => setView(e.target.value as View)}>
              <option value="hour">hour of day</option>
              <option value="day">day (timeline)</option>
            </select>
          </label>
          <label>
            Sort by{' '}
            <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              <option value="followers">followers</option>
              <option value="activity">activity (posts/day)</option>
            </select>
          </label>
          <label className="hide-inactive">
            <input
              type="checkbox"
              checked={hideInactive}
              onChange={(e) => {
                setHideInactive(e.target.checked)
                localStorage.setItem('mfa.hideInactive', e.target.checked ? '1' : '0')
              }}
            />{' '}
            Hide inactive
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
          <>✅ Everything is fetched and cached.</>
        ) : state.phase === 'posts' ? (
          <>
            Fetching posts of {stageName}
            {state.current && (
              <>
                : <strong>@{state.current}</strong>
              </>
            )}{' '}
            ({state.processed.toLocaleString()} / {state.total.toLocaleString()} done)
          </>
        ) : (
          <>{state.message ?? 'Starting…'}</>
        )}
        {state.phase !== 'done' &&
          state.phase !== 'error' &&
          (state.remainingRequests !== undefined ? (
            <EtaLine requests={state.remainingRequests} rate={rate} />
          ) : (
            <div className="eta">Time estimate appears once the follower list has loaded.</div>
          ))}
        {state.phase === 'posts' && state.total > 0 && <progress max={state.total} value={state.processed} />}
      </div>

      <nav className="tabs" role="tablist">
        {(
          [
            ['followers', tabLabel('Followers', lists.followers.length, me?.followersCount)],
            ['following', tabLabel('Following', lists.following.length, me?.followingCount)],
            ['me', 'Me'],
          ] as const
        ).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'tab on' : 'tab'} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </nav>

      {tab === 'me' ? (
        <MeTab instance={session.host} zone={zone} view={view} />
      ) : (
        <>
          <OverallChart
            instance={session.host}
            zone={zone}
            view={view}
            group={tab === 'followers' ? 'follower' : 'following'}
            noun={tab === 'followers' ? 'followers' : 'accounts I follow'}
          />
          <section className="grid">
            {lists[tab].map((f) => (
              <AccountCard
                key={f.key}
                f={f}
                stats={statsByKey.get(f.key)}
                zone={zone}
                view={view}
                hideInactive={hideInactive}
                active={state.phase === 'posts' && state.current === f.acct && !wait}
              />
            ))}
          </section>
          {accounts && lists[tab].length === 0 && (
            <p className="muted">{busy ? 'Not loaded yet…' : 'Nobody here.'}</p>
          )}
        </>
      )}
      <StorageInfo refreshKey={runId} />
    </div>
  )
}

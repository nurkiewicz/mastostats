import { memo } from 'react'
import { classify, formatPostsPerDay, postsPerDay } from './activity'
import type { AccountRow, StatsRow } from './db'
import { binStarts, binUnit, dayBounds, dayCountsArray, dayLabel, HOURS, hourLabel, type View, type Zone } from './hours'

const W = 240
const H = 56

const MAX_BARS = 60

export const safeUrl = (u: string) => (u.startsWith('https://') ? u : undefined)

/** Profile link on the logged-in server, which resolves remote accounts as @user@domain. */
export const homeProfileUrl = (instance: string, acct: string) => `https://${instance}/@${acct}`

interface Props {
  f: AccountRow
  stats?: StatsRow
  zone: Zone
  view: View
  active: boolean
  hideInactive: boolean
}

function AccountCardImpl({ f, stats, zone, view, active, hideInactive }: Props) {
  const activity = classify(f, stats)
  const inactive = activity === 'inactive' || activity === 'empty'
  if (inactive && hideInactive) return null

  const days = zone === 'utc' ? stats?.daysUtc : stats?.daysLocal
  const bounds = view === 'day' ? dayBounds([days]) : undefined
  const unit = bounds ? binUnit(bounds[1] - bounds[0] + 1, MAX_BARS) : 'day'
  const starts = bounds ? binStarts(bounds[0], bounds[1], unit) : []
  const counts =
    view === 'day'
      ? bounds
        ? dayCountsArray(days, starts, unit)
        : []
      : ((zone === 'utc' ? stats?.utc : stats?.local) ?? new Array<number>(24).fill(0))
  const n = Math.max(counts.length, 1)
  const slot = W / (view === 'day' ? n : 24)
  const max = Math.max(...counts, 1)
  const total = stats?.count ?? 0

  let status = 'Queued'
  if (stats?.error) status = `Error: ${stats.error}`
  else if (active) status = 'Fetching…'
  else if (stats?.complete) status = ''
  else if (stats) status = 'Partially fetched'

  return (
    <article className={inactive ? 'card inactive' : 'card'}>
      <header>
        <img
          src={safeUrl(f.avatar)}
          alt=""
          width={48}
          height={48}
          loading="lazy"
          referrerPolicy="no-referrer"
        />
        <div className="who">
          <div className="name">
            <a href={homeProfileUrl(f.instance, f.acct)} target="_blank" rel="noopener noreferrer">
              {f.displayName}
            </a>
            {!!f.prev?.length && (
            <span
              className="moved"
              title={`Moved from:\n${f.prev.map((p) => `@${p.acct}`).join('\n')}`}
              aria-label={`Moved from ${f.prev.map((p) => `@${p.acct}`).join(', ')}`}
            >
              🕘
            </span>
          )}
          {f.follower && f.following && (
              <span className="mutual" title="Mutuals: you follow each other" aria-label="Mutuals">
                🔄
              </span>
            )}
          </div>
          <span className="muted">@{f.acct}</span>
        </div>
        <div className="stat">
          <strong>{f.followersCount.toLocaleString()}</strong>
          <span className="muted">followers</span>
        </div>
      </header>
      <svg viewBox={`0 0 ${W} ${H + 14}`} className="chart-svg" role="img" aria-label={`Posts per ${view} for @${f.acct}`}>
        {counts.map((c, i) => {
          const bh = (c / max) * H
          const gap = view === 'day' ? Math.min(1, slot * 0.2) : 2
          return (
            <rect
              key={i}
              x={i * slot + gap / 2}
              y={H - bh}
              width={Math.max(slot - gap, 0.2)}
              height={bh}
              fill={active ? '#e4572e' : '#6364ff'}
            >
              <title>{`${view === 'day' && bounds ? dayLabel(starts[i]) : hourLabel(HOURS[i])}: ${c} posts`}</title>
            </rect>
          )
        })}
        {view === 'day' && bounds ? (
          <>
            <text x={0} y={H + 11} className="axis">
              {dayLabel(starts[0])}
            </text>
            <text x={W} y={H + 11} className="axis" textAnchor="end">
              {dayLabel(starts[starts.length - 1])}
            </text>
          </>
        ) : (
          view === 'hour' &&
          [0, 6, 12, 18].map((h) => (
            <text key={h} x={h * slot + slot / 2} y={H + 11} className="axis" textAnchor="middle">
              {h}
            </text>
          ))
        )}
      </svg>
      <footer className="muted">
        {total.toLocaleString()} posts{total > 0 && ` · ${formatPostsPerDay(postsPerDay(stats))}`}{status && ` · ${status}`}
        {f.lostAt && !f.follower && ` · unfollowed ${new Date(f.lostAt).toLocaleDateString()}`}
        {activity === 'empty'
          ? ' · never posted'
          : inactive &&
            ` · inactive since ${new Date(stats?.latest ?? 0).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}`}
      </footer>
    </article>
  )
}

// Cards only re-render when something they display changed (the live query hands out fresh objects every time).
export const AccountCard = memo(
  AccountCardImpl,
  (a, b) =>
    a.zone === b.zone &&
    a.view === b.view &&
    a.active === b.active &&
    a.hideInactive === b.hideInactive &&
    a.f.key === b.f.key &&
    a.f.followersCount === b.f.followersCount &&
    a.f.displayName === b.f.displayName &&
    a.f.avatar === b.f.avatar &&
    a.f.statusesCount === b.f.statusesCount &&
    a.f.lostAt === b.f.lostAt &&
    a.f.follower === b.f.follower &&
    a.f.following === b.f.following &&
    a.f.prev?.length === b.f.prev?.length &&
    a.f.prev?.[0]?.key === b.f.prev?.[0]?.key &&
    a.stats?.count === b.stats?.count &&
    a.stats?.latest === b.stats?.latest &&
    a.stats?.oldest === b.stats?.oldest &&
    a.stats?.complete === b.stats?.complete &&
    a.stats?.error === b.stats?.error,
)

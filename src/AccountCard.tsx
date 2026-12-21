import { memo } from 'react'
import { classify } from './activity'
import type { AccountRow, StatsRow } from './db'
import { HOURS, hourLabel, type Zone } from './hours'

const W = 240
const H = 56
const slot = W / 24

export const safeUrl = (u: string) => (u.startsWith('https://') ? u : undefined)

/** Profile link on the logged-in server, which resolves remote accounts as @user@domain. */
export const homeProfileUrl = (instance: string, acct: string) => `https://${instance}/@${acct}`

interface Props {
  f: AccountRow
  stats?: StatsRow
  zone: Zone
  active: boolean
  hideInactive: boolean
}

function AccountCardImpl({ f, stats, zone, active, hideInactive }: Props) {
  const activity = classify(f, stats)
  const inactive = activity === 'inactive' || activity === 'empty'
  if (inactive && hideInactive) return null

  const counts = (zone === 'utc' ? stats?.utc : stats?.local) ?? new Array<number>(24).fill(0)
  const max = Math.max(...counts, 1)
  const total = stats?.count ?? 0

  let status = 'Queued'
  if (stats?.error) status = `Error: ${stats.error}`
  else if (active) status = 'Fetching…'
  else if (stats?.complete) status = 'Done'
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
          <a href={homeProfileUrl(f.instance, f.acct)} target="_blank" rel="noopener noreferrer">
            {f.displayName}
          </a>
          <span className="muted">@{f.acct}</span>
        </div>
        <div className="stat">
          <strong>{f.followersCount.toLocaleString()}</strong>
          <span className="muted">followers</span>
        </div>
      </header>
      <svg viewBox={`0 0 ${W} ${H + 14}`} className="chart-svg" role="img" aria-label={`Posts per hour for @${f.acct}`}>
        {HOURS.map((h) => {
          const bh = (counts[h] / max) * H
          return (
            <rect
              key={h}
              x={h * slot + 1}
              y={H - bh}
              width={slot - 2}
              height={bh}
              fill={active ? '#e4572e' : '#6364ff'}
            >
              <title>{`${hourLabel(h)}: ${counts[h]} posts`}</title>
            </rect>
          )
        })}
        {[0, 6, 12, 18].map((h) => (
          <text key={h} x={h * slot + slot / 2} y={H + 11} className="axis" textAnchor="middle">
            {h}
          </text>
        ))}
      </svg>
      <footer className="muted">
        {total.toLocaleString()} posts · {status}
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
    a.active === b.active &&
    a.hideInactive === b.hideInactive &&
    a.f.key === b.f.key &&
    a.f.followersCount === b.f.followersCount &&
    a.f.displayName === b.f.displayName &&
    a.f.avatar === b.f.avatar &&
    a.f.statusesCount === b.f.statusesCount &&
    a.f.lostAt === b.f.lostAt &&
    a.f.follower === b.f.follower &&
    a.stats?.count === b.stats?.count &&
    a.stats?.latest === b.stats?.latest &&
    a.stats?.complete === b.stats?.complete &&
    a.stats?.error === b.stats?.error,
)

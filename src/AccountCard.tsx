import { useLiveQuery } from 'dexie-react-hooks'
import { classify, latestPost } from './activity'
import { db, type AccountRow } from './db'
import { bucketByHour, HOURS, hourLabel, type Zone } from './hours'

const W = 240
const H = 56
const slot = W / 24

export const safeUrl = (u: string) => (u.startsWith('https://') ? u : undefined)

export function AccountCard({
  f,
  zone,
  active,
  hideInactive,
}: {
  f: AccountRow
  zone: Zone
  active: boolean
  hideInactive: boolean
}) {
  const row = useLiveQuery(() => db.posts.get(f.key), [f.key])
  const activity = classify(f, row)
  const inactive = activity === 'inactive' || activity === 'empty'
  if (inactive && hideInactive) return null

  const counts = bucketByHour(row?.posts ?? [], zone)
  const max = Math.max(...counts, 1)
  const total = row?.posts.length ?? 0
  const latest = latestPost(row)

  let status = 'Queued'
  if (row?.error) status = `Error: ${row.error}`
  else if (active) status = 'Fetching…'
  else if (row?.complete) status = 'Done'
  else if (row) status = 'Partially fetched'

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
          <a href={safeUrl(f.url)} target="_blank" rel="noopener noreferrer">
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
        {activity === 'empty'
          ? ' · never posted'
          : inactive &&
            ` · inactive since ${new Date(latest).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}`}
      </footer>
    </article>
  )
}

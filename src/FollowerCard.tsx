import { useLiveQuery } from 'dexie-react-hooks'
import { db, type FollowerRow } from './db'
import { bucketByHour, HOURS, hourLabel, type Zone } from './hours'

const W = 240
const H = 56
const slot = W / 24
const INACTIVE_MS = 182 * 24 * 3600_000 // ~6 months

const safeUrl = (u: string) => (u.startsWith('https://') ? u : undefined)

export function FollowerCard({ f, zone, active }: { f: FollowerRow; zone: Zone; active: boolean }) {
  const row = useLiveQuery(() => db.posts.get(f.key), [f.key])
  const counts = bucketByHour(row?.posts ?? [], zone)
  const max = Math.max(...counts, 1)
  const total = row?.posts.length ?? 0

  // Known to have no posts: the profile says so, or the full fetch found none.
  const empty = f.statusesCount === 0 || (row?.complete === true && total === 0 && !row.error)
  if (empty) return null

  const latest = row?.posts.reduce((m, p) => Math.max(m, p.t), 0) ?? 0
  const inactive = latest > 0 && Date.now() - latest > INACTIVE_MS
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
        {inactive && ` · inactive since ${new Date(latest).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}`}
      </footer>
    </article>
  )
}

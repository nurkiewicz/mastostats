import { classify, formatPostsPerDay, postsPerDay, type Activity } from './activity'
import { db } from './db'
import { binName, binStarts, binUnit, dayBounds, dayCountsArray, dayLabel, hourLabel, type View, type Zone } from './hours'
import { AccountCard, homeProfileUrl, safeUrl } from './AccountCard'
import { useLiveQuery } from 'dexie-react-hooks'
import { useThrottledLive } from './useThrottledLive'

type Group = 'follower' | 'following'
type Counts = Record<Activity, number>

async function loadStats(instance: string): Promise<Record<Group, Counts>> {
  const [accounts, rows] = await Promise.all([
    db.accounts.where('instance').equals(instance).toArray(),
    db.stats.where('instance').equals(instance).toArray(),
  ])
  const byKey = new Map(rows.map((r) => [r.key, r]))
  const now = Date.now()
  const out = {} as Record<Group, Counts>
  for (const g of ['follower', 'following'] as const) {
    const c: Counts = { pending: 0, empty: 0, inactive: 0, active: 0 }
    for (const a of accounts) if (a[g]) c[classify(a, byKey.get(a.key), now)]++
    out[g] = c
  }
  return out
}

const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : '–')

function StatsRow({ label, c }: { label: string; c: Counts }) {
  const total = c.pending + c.empty + c.inactive + c.active
  const analysed = total - c.pending
  const inactiveAll = c.inactive + c.empty
  return (
    <tr>
      <th scope="row">{label}</th>
      <td>{total.toLocaleString()}</td>
      <td>
        <strong>{inactiveAll.toLocaleString()}</strong> <span className="muted">({pct(inactiveAll, analysed)})</span>
      </td>
      <td>{c.inactive.toLocaleString()}</td>
      <td>{c.empty.toLocaleString()}</td>
      <td>{c.active.toLocaleString()}</td>
      <td>{c.pending.toLocaleString()}</td>
    </tr>
  )
}

const W = 900
const H = 220
const M = { top: 12, right: 12, bottom: 28, left: 44 }

export function MeTab({ instance, zone, view }: { instance: string; zone: Zone; view: View }) {
  const me = useLiveQuery(() => db.accounts.where('instance').equals(instance).filter((a) => !!a.me).first(), [instance])
  const stats1 = useLiveQuery(() => (me ? db.stats.get(me.key) : undefined), [me?.key])
  const stats = useThrottledLive(() => loadStats(instance), [instance])

  const unfollowed = useLiveQuery(
    async () => {
      const rows = await db.accounts
        .where('instance')
        .equals(instance)
        .filter((a) => !a.follower && !!a.lostAt)
        .toArray()
      rows.sort((a, b) => (b.lostAt ?? 0) - (a.lostAt ?? 0))
      const recent = rows.slice(0, 50)
      const st = await db.stats.bulkGet(recent.map((a) => a.key))
      return recent.map((a, i) => ({ a, st: st[i] }))
    },
    [instance],
  )

  const days = zone === 'utc' ? stats1?.daysUtc : stats1?.daysLocal
  const bounds = view === 'day' ? dayBounds([days]) : undefined
  const unit = bounds ? binUnit(bounds[1] - bounds[0] + 1, 120) : 'day'
  const starts = bounds ? binStarts(bounds[0], bounds[1], unit) : []
  const counts =
    view === 'day'
      ? bounds
        ? dayCountsArray(days, starts, unit)
        : []
      : ((zone === 'utc' ? stats1?.utc : stats1?.local) ?? new Array<number>(24).fill(0))
  const label = (i: number) => (bounds ? dayLabel(starts[i]) : hourLabel(i))
  const max = Math.max(...counts, 1)
  const plotW = W - M.left - M.right
  const plotH = H - M.top - M.bottom
  const slot = plotW / (view === 'day' ? Math.max(counts.length, 1) : 24)
  const y = (v: number) => M.top + plotH - (v / max) * plotH

  return (
    <div className="me">
      {me && (
        <section className="overall me-head">
          <img src={safeUrl(me.avatar)} alt="" width={64} height={64} referrerPolicy="no-referrer" />
          <div>
            <a href={homeProfileUrl(me.instance, me.acct)} target="_blank" rel="noopener noreferrer">
              <strong>{me.displayName}</strong>
            </a>
            <div className="muted">@{me.acct}</div>
            <div className="muted">
              {me.followersCount.toLocaleString()} followers · {(me.statusesCount ?? 0).toLocaleString()} posts
              {stats1?.count ? ` · ${formatPostsPerDay(postsPerDay(stats1))}` : ''}
            </div>
          </div>
        </section>
      )}

      <section className="overall">
        <h2>My posts per {view === 'day' ? binName(unit) : 'hour'} ({zone === 'utc' ? 'UTC' : 'your local time'})</h2>
        <p className="muted">
          {(stats1?.count ?? 0).toLocaleString()} posts analysed{stats1 && !stats1.complete && ' (still loading)'}.
        </p>
        <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="img" aria-label="My posts per hour of day">
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line x1={M.left} x2={W - M.right} y1={y(max * f)} y2={y(max * f)} stroke="#e3e5ea" />
              <text x={M.left - 6} y={y(max * f) + 4} textAnchor="end" className="axis">
                {Math.round(max * f)}
              </text>
            </g>
          ))}
          {counts.map((_, h) => (
            <g key={h}>
              <rect
                x={M.left + h * slot + slot * 0.11}
                y={y(counts[h])}
                width={Math.max(slot * 0.78, 0.3)}
                height={y(0) - y(counts[h])}
                fill="#6364ff"
              >
                <title>{`${label(h)}: ${counts[h]} posts`}</title>
              </rect>
              {view === 'hour' && h % 3 === 0 && (
                <text x={M.left + h * slot + slot / 2} y={H - 10} textAnchor="middle" className="axis">
                  {h}
                </text>
              )}
            </g>
          ))}
          {bounds && (
            <>
              <text x={M.left} y={H - 10} className="axis">
                {dayLabel(starts[0])}
              </text>
              <text x={W - M.right} y={H - 10} textAnchor="end" className="axis">
                {dayLabel(starts[starts.length - 1])}
              </text>
            </>
          )}
        </svg>
      </section>

      <section className="overall">
        <h2>Inactive accounts</h2>
        <p className="muted">
          Inactive = last post 12+ months ago, or no posts at all. The percentage is out of accounts analysed so far.
        </p>
        <table className="stats">
          <thead>
            <tr>
              <th />
              <th>Total</th>
              <th>Inactive</th>
              <th>Last post 12+ mo ago</th>
              <th>Never posted</th>
              <th>Active</th>
              <th>Not analysed yet</th>
            </tr>
          </thead>
          <tbody>
            {stats ? (
              <>
                <StatsRow label="Followers" c={stats.follower} />
                <StatsRow label="Following" c={stats.following} />
              </>
            ) : (
              <tr>
                <td colSpan={7}>Loading…</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      {!!unfollowed?.length && (
        <section className="overall">
          <h2>Recently unfollowed me</h2>
          <p className="muted">Detected when the followers list is refreshed; most recent first (up to 50).</p>
          <div className="grid">
            {unfollowed.map(({ a, st }) => (
              <AccountCard key={a.key} f={a} stats={st} zone={zone} view={view} hideInactive={false} active={false} />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

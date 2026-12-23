import { useMemo } from 'react'
import { db, type AccountRow } from './db'
import { binName, binStarts, binUnit, dayBounds, dayCountsArray, dayLabel, hourLabel, type DayCounts, type Unit, type View, type Zone } from './hours'
import { useThrottledLive } from './useThrottledLive'

const TOP_N = 8
const COLORS = ['#6364ff', '#e4572e', '#17bebb', '#ffc914', '#76b041', '#c44dff', '#ff8fab', '#2e86ab']
const OTHERS_COLOR = '#9aa0ad'

type Group = 'follower' | 'following'

interface Segment {
  label: string
  color: string
  counts: number[]
}

interface Aggregate {
  segments: Segment[]
  totals: number[]
  totalPosts: number
  accountsWithData: number
  from: number // first day of the timeline (day view only)
  unit: Unit // bar width (day view only)
  starts: number[] // first day of each bar (day view only)
}

const EMPTY: Aggregate = { segments: [], totals: [], totalPosts: 0, accountsWithData: 0, from: 0, unit: 'day', starts: [] }

type Loaded = { name: string; utc: number[]; local: number[]; daysUtc?: DayCounts; daysLocal?: DayCounts; total: number }[]

const normAcct = (acct: string, instance: string) => (acct.includes('@') ? acct : `${acct}@${instance}`).toLowerCase()

async function loadGroup(instance: string, group: Group): Promise<Loaded> {
  const [rows, all] = await Promise.all([
    db.stats.where('instance').equals(instance).toArray(),
    db.accounts.where('instance').equals(instance).toArray(),
  ])
  const byKey = new Map(all.map((a) => [a.key, a]))
  const stats = new Map(rows.map((r) => [r.key, r]))

  // An account that migrated is known by its successors; the longest chain belongs to the current profile.
  const headOf = new Map<string, AccountRow>()
  for (const x of all) {
    for (const p of x.prev ?? []) {
      const k = normAcct(p.acct, p.instance)
      const cur = headOf.get(k)
      if (!cur || x.prev!.length > cur.prev!.length) headOf.set(k, x)
    }
  }

  const out: Loaded = []
  for (const r of rows) {
    const a = byKey.get(r.key)
    if (!a || !a[group] || !r.count) continue
    const head = headOf.get(normAcct(a.acct, a.instance))
    let name = a.acct
    if (head && head.key !== a.key) {
      name = head.acct
      // The head's own stats already include this profile's posts once they were fetched: don't count them twice.
      const p = head.prev!.find((x) => normAcct(x.acct, x.instance) === normAcct(a.acct, a.instance))
      if (head[group] && p && stats.get(head.key)?.prev?.[p.key]?.complete) continue
    }
    out.push({ name, utc: r.utc, local: r.local, daysUtc: r.daysUtc, daysLocal: r.daysLocal, total: r.count })
  }
  return out
}

function aggregate(rows: Loaded, zone: Zone, view: View): Aggregate {
  let from = 0
  let len = 24
  let unit: Unit = 'day'
  let starts: number[] = []
  if (view === 'day') {
    const bounds = dayBounds(rows.map((r) => (zone === 'utc' ? r.daysUtc : r.daysLocal)))
    if (!bounds) return EMPTY
    from = bounds[0]
    unit = binUnit(bounds[1] - from + 1, 150)
    starts = binStarts(from, bounds[1], unit)
    len = starts.length
  }
  const merged = new Map<string, { name: string; counts: number[]; total: number }>()
  for (const r of rows) {
    const counts =
      view === 'day'
        ? dayCountsArray(zone === 'utc' ? r.daysUtc : r.daysLocal, starts, unit)
        : zone === 'utc'
          ? r.utc
          : r.local
    const m = merged.get(r.name)
    if (!m) merged.set(r.name, { name: r.name, counts: [...counts], total: r.total })
    else {
      counts.forEach((c, i) => (m.counts[i] += c))
      m.total += r.total
    }
  }
  const per = [...merged.values()].sort((a, b) => b.total - a.total)

  const totals = new Array<number>(len).fill(0)
  const segments: Segment[] = per.slice(0, TOP_N).map((p, i) => ({
    label: `@${p.name}`,
    color: COLORS[i % COLORS.length],
    counts: p.counts,
  }))
  const others = new Array<number>(len).fill(0)
  per.forEach((p, i) => {
    for (let h = 0; h < len; h++) {
      totals[h] += p.counts[h]
      if (i >= TOP_N) others[h] += p.counts[h]
    }
  })
  if (per.length > TOP_N) {
    segments.push({ label: `Others (${per.length - TOP_N})`, color: OTHERS_COLOR, counts: others })
  }
  return { segments, totals, totalPosts: totals.reduce((a, b) => a + b, 0), accountsWithData: per.length, from, unit, starts }
}

const W = 900
const H = 260
const M = { top: 12, right: 12, bottom: 28, left: 44 }

function niceMax(v: number) {
  if (v <= 5) return 5
  const mag = 10 ** Math.floor(Math.log10(v))
  return Math.ceil(v / mag) * mag
}

export function OverallChart({
  instance,
  zone,
  view,
  group,
  noun,
}: {
  instance: string
  zone: Zone
  view: View
  group: Group
  noun: string // "followers" / "accounts you follow"
}) {
  const loaded = useThrottledLive(() => loadGroup(instance, group), [instance, group])
  const agg = useMemo(() => (loaded ? aggregate(loaded, zone, view) : EMPTY), [loaded, zone, view])

  const max = niceMax(agg.totals.reduce((m, v) => Math.max(m, v), 1))
  const plotW = W - M.left - M.right
  const plotH = H - M.top - M.bottom
  const slot = plotW / (view === 'day' ? Math.max(agg.totals.length, 1) : 24)
  const barW = Math.max(slot * 0.78, 0.3)
  const label = (h: number) => (view === 'day' ? dayLabel(agg.starts[h]) : hourLabel(h))
  const y = (v: number) => M.top + plotH - (v / max) * plotH
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f))

  const legendCols = 3
  const legendRows = Math.ceil(agg.segments.length / legendCols)

  return (
    <section className="overall">
      <h2>
        All {noun}: posts per {view === 'day' ? binName(agg.unit) : 'hour'} ({zone === 'utc' ? 'UTC' : 'your local time'})
      </h2>
      <p className="muted">
        {agg.totalPosts.toLocaleString()} posts from {agg.accountsWithData.toLocaleString()} accounts so far. Stacked
        by the {TOP_N} most active.
      </p>
      <svg
        viewBox={`0 0 ${W} ${H + legendRows * 18 + 8}`}
        className="chart-svg"
        role="img"
        aria-label="Stacked bar chart of posts per hour of day or per day"
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={M.left} x2={W - M.right} y1={y(t)} y2={y(t)} stroke="#e3e5ea" />
            <text x={M.left - 6} y={y(t) + 4} textAnchor="end" className="axis">
              {t.toLocaleString()}
            </text>
          </g>
        ))}
        {agg.totals.map((_, h) => {
          const x = M.left + h * slot + (slot - barW) / 2
          let acc = 0
          return (
            <g key={h}>
              {agg.segments.map((s) => {
                const v = s.counts[h]
                if (!v) return null
                const top = y(acc + v)
                const height = y(acc) - top
                acc += v
                return (
                  <rect key={s.label} x={x} y={top} width={barW} height={height} fill={s.color}>
                    <title>{`${label(h)} · ${s.label}: ${v}`}</title>
                  </rect>
                )
              })}
              <title>{`${label(h)} · total ${agg.totals[h]}`}</title>
              {view === 'hour' && h % 3 === 0 && (
                <text x={x + barW / 2} y={H - 10} textAnchor="middle" className="axis">
                  {h}
                </text>
              )}
            </g>
          )
        })}
        {view === 'day' && agg.totals.length > 0 && (
          <>
            <text x={M.left} y={H - 10} className="axis">
              {dayLabel(agg.starts[0])}
            </text>
            <text x={W - M.right} y={H - 10} textAnchor="end" className="axis">
              {dayLabel(agg.starts[agg.starts.length - 1])}
            </text>
          </>
        )}
        {agg.segments.map((s, i) => {
          const col = i % legendCols
          const row = Math.floor(i / legendCols)
          const lx = M.left + col * (plotW / legendCols)
          const ly = H + row * 18
          return (
            <g key={s.label}>
              <rect x={lx} y={ly} width={10} height={10} fill={s.color} />
              <text x={lx + 16} y={ly + 9} className="axis">
                {s.label}
              </text>
            </g>
          )
        })}
      </svg>
    </section>
  )
}

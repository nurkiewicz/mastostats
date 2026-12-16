import { useMemo } from 'react'
import { db } from './db'
import { HOURS, hourLabel, type Zone } from './hours'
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
}

const EMPTY: Aggregate = { segments: [], totals: new Array(24).fill(0), totalPosts: 0, accountsWithData: 0 }

type Loaded = { name: string; utc: number[]; local: number[]; total: number }[]

async function loadGroup(instance: string, group: Group): Promise<Loaded> {
  const [rows, accounts] = await Promise.all([
    db.stats.where('instance').equals(instance).toArray(),
    db.accounts.where('instance').equals(instance).filter((a) => !!a[group]).toArray(),
  ])
  const names = new Map(accounts.map((a) => [a.key, a.acct]))
  return rows
    .filter((r) => r.count && names.has(r.key))
    .map((r) => ({ name: names.get(r.key)!, utc: r.utc, local: r.local, total: r.count }))
}

function aggregate(rows: Loaded, zone: Zone): Aggregate {
  const per = rows
    .map((r) => ({ name: r.name, counts: zone === 'utc' ? r.utc : r.local, total: r.total }))
    .sort((a, b) => b.total - a.total)

  const totals = new Array<number>(24).fill(0)
  const segments: Segment[] = per.slice(0, TOP_N).map((p, i) => ({
    label: `@${p.name}`,
    color: COLORS[i % COLORS.length],
    counts: p.counts,
  }))
  const others = new Array<number>(24).fill(0)
  per.forEach((p, i) => {
    HOURS.forEach((h) => {
      totals[h] += p.counts[h]
      if (i >= TOP_N) others[h] += p.counts[h]
    })
  })
  if (per.length > TOP_N) {
    segments.push({ label: `Others (${per.length - TOP_N})`, color: OTHERS_COLOR, counts: others })
  }
  return { segments, totals, totalPosts: totals.reduce((a, b) => a + b, 0), accountsWithData: per.length }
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
  group,
  noun,
}: {
  instance: string
  zone: Zone
  group: Group
  noun: string // "followers" / "accounts you follow"
}) {
  const loaded = useThrottledLive(() => loadGroup(instance, group), [instance, group])
  const agg = useMemo(() => (loaded ? aggregate(loaded, zone) : EMPTY), [loaded, zone])

  const max = niceMax(Math.max(...agg.totals, 1))
  const plotW = W - M.left - M.right
  const plotH = H - M.top - M.bottom
  const slot = plotW / 24
  const barW = slot * 0.78
  const y = (v: number) => M.top + plotH - (v / max) * plotH
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f))

  const legendCols = 3
  const legendRows = Math.ceil(agg.segments.length / legendCols)

  return (
    <section className="overall">
      <h2>
        All {noun}: posts per hour ({zone === 'utc' ? 'UTC' : 'your local time'})
      </h2>
      <p className="muted">
        {agg.totalPosts.toLocaleString()} posts from {agg.accountsWithData.toLocaleString()} accounts so far. Stacked
        by the {TOP_N} most active.
      </p>
      <svg
        viewBox={`0 0 ${W} ${H + legendRows * 18 + 8}`}
        className="chart-svg"
        role="img"
        aria-label="Stacked bar chart of posts per hour of day"
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={M.left} x2={W - M.right} y1={y(t)} y2={y(t)} stroke="#e3e5ea" />
            <text x={M.left - 6} y={y(t) + 4} textAnchor="end" className="axis">
              {t.toLocaleString()}
            </text>
          </g>
        ))}
        {HOURS.map((h) => {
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
                    <title>{`${hourLabel(h)} · ${s.label}: ${v}`}</title>
                  </rect>
                )
              })}
              <title>{`${hourLabel(h)} · total ${agg.totals[h]}`}</title>
              {h % 3 === 0 && (
                <text x={x + barW / 2} y={H - 10} textAnchor="middle" className="axis">
                  {h}
                </text>
              )}
            </g>
          )
        })}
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

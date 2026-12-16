import { useEffect, useState } from 'react'
import { liveQuery } from 'dexie'
import { db } from './db'
import { bucketByHour, HOURS, hourLabel, type Zone } from './hours'

const TOP_N = 8
const COLORS = ['#6364ff', '#e4572e', '#17bebb', '#ffc914', '#76b041', '#c44dff', '#ff8fab', '#2e86ab']
const OTHERS_COLOR = '#9aa0ad'

interface Segment {
  label: string
  color: string
  counts: number[]
}

interface Aggregate {
  segments: Segment[]
  totals: number[]
  totalPosts: number
  followersWithData: number
}

const EMPTY: Aggregate = { segments: [], totals: new Array(24).fill(0), totalPosts: 0, followersWithData: 0 }

/** Recomputes at most once per second so thousands of followers don't thrash the UI during a crawl. */
function useAggregate(instance: string, zone: Zone): Aggregate {
  const [agg, setAgg] = useState<Aggregate>(EMPTY)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let latest: { posts: Awaited<ReturnType<typeof loadAll>> } | undefined
    let lastRun = 0

    const run = () => {
      timer = undefined
      lastRun = Date.now()
      if (latest) setAgg(aggregate(latest.posts, zone))
    }

    const sub = liveQuery(() => loadAll(instance)).subscribe((posts) => {
      latest = { posts }
      if (timer) return
      const wait = Math.max(0, 1000 - (Date.now() - lastRun))
      timer = setTimeout(run, wait)
    })
    return () => {
      sub.unsubscribe()
      if (timer) clearTimeout(timer)
    }
  }, [instance, zone])

  return agg
}

async function loadAll(instance: string) {
  const [rows, followers] = await Promise.all([
    db.posts.where('instance').equals(instance).toArray(),
    db.followers.where('instance').equals(instance).toArray(),
  ])
  const names = new Map(followers.map((f) => [f.key, f.acct]))
  return rows.filter((r) => r.posts.length).map((r) => ({ name: names.get(r.key) ?? r.key, posts: r.posts }))
}

function aggregate(rows: Awaited<ReturnType<typeof loadAll>>, zone: Zone): Aggregate {
  const per = rows
    .map((r) => ({ name: r.name, counts: bucketByHour(r.posts, zone), total: r.posts.length }))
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
  return {
    segments,
    totals,
    totalPosts: totals.reduce((a, b) => a + b, 0),
    followersWithData: per.length,
  }
}

const W = 900
const H = 260
const M = { top: 12, right: 12, bottom: 28, left: 44 }

function niceMax(v: number) {
  if (v <= 5) return 5
  const mag = 10 ** Math.floor(Math.log10(v))
  return Math.ceil(v / mag) * mag
}

export function OverallChart({ instance, zone }: { instance: string; zone: Zone }) {
  const agg = useAggregate(instance, zone)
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
        All followers: posts per hour ({zone === 'utc' ? 'UTC' : 'your local time'})
      </h2>
      <p className="muted">
        {agg.totalPosts.toLocaleString()} posts from {agg.followersWithData.toLocaleString()} followers so far. Stacked
        by the {TOP_N} most active followers.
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

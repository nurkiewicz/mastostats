import { useEffect, useState } from 'react'
import { liveQuery } from 'dexie'
import { db } from './db'

const formatBytes = (n: number) =>
  n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MiB` : `${Math.max(1, Math.round(n / 1024))} KiB`

/**
 * Footer showing the size and record count of the local IndexedDB cache.
 * Shown on load and whenever `refreshKey` changes; afterwards only ~1% of DB changes update it,
 * since estimating storage can be costly.
 */
export function StorageInfo({ refreshKey }: { refreshKey: number }) {
  const [counts, setCounts] = useState<{ accounts: number; posts: number; stats: number; meta: number }>()
  const [bytes, setBytes] = useState<number>()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let first = true
    const sub = liveQuery(async () => {
      const [accounts, posts, stats, meta] = await Promise.all([
        db.accounts.count(),
        db.posts.count(),
        db.stats.count(),
        db.meta.count(),
      ])
      return { accounts, posts, stats, meta }
    }).subscribe((c) => {
      if (!first && !(Math.random() > 0.99)) return
      first = false
      setCounts(c)
      navigator.storage?.estimate?.().then((e) => setBytes(e.usage))
    })
    return () => sub.unsubscribe()
  }, [refreshKey])

  const records = counts ? counts.accounts + counts.posts + counts.stats + counts.meta : undefined

  if (!counts || records === undefined) return null
  return (
    <footer className="storage muted">
      No data leaves your browser and nothing is stored on any server: all fetched data is cached locally in your
      browser only.{' '}
      <button className="info" aria-label="Local cache info" aria-expanded={open} onClick={() => setOpen(!open)}>
        ⓘ
      </button>
      {open && (
        <div>
          Local cache: {bytes !== undefined ? `${formatBytes(bytes)}, ` : ''}
          {records.toLocaleString()} records ({counts.accounts.toLocaleString()} accounts,{' '}
          {counts.posts.toLocaleString()} post sets, {counts.stats.toLocaleString()} summaries).
        </div>
      )}
    </footer>
  )
}

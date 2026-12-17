import { useEffect, useState } from 'react'
import { db } from './db'
import { useThrottledLive } from './useThrottledLive'

const formatBytes = (n: number) =>
  n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MiB` : `${Math.max(1, Math.round(n / 1024))} KiB`

/** Footer showing the size and record count of the local IndexedDB cache. */
export function StorageInfo() {
  const counts = useThrottledLive(
    async () => {
      const [accounts, posts, stats, meta] = await Promise.all([
        db.accounts.count(),
        db.posts.count(),
        db.stats.count(),
        db.meta.count(),
      ])
      return { accounts, posts, stats, meta }
    },
    [],
    5000,
  )
  const [bytes, setBytes] = useState<number>()
  const records = counts ? counts.accounts + counts.posts + counts.stats + counts.meta : undefined

  useEffect(() => {
    navigator.storage?.estimate?.().then((e) => setBytes(e.usage))
  }, [records])

  if (!counts || records === undefined) return null
  return (
    <footer className="storage muted">
      Local cache: {bytes !== undefined ? `${formatBytes(bytes)}, ` : ''}
      {records.toLocaleString()} records ({counts.accounts.toLocaleString()} accounts, {counts.posts.toLocaleString()} post
      sets, {counts.stats.toLocaleString()} summaries). Size is the browser's estimate for this site's storage.
    </footer>
  )
}

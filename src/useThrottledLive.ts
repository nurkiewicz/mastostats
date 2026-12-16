import { useEffect, useRef, useState } from 'react'
import { liveQuery } from 'dexie'

/** Live IndexedDB query whose results are delivered at most once per `ms`, so heavy aggregations don't thrash the UI. */
export function useThrottledLive<T>(query: () => Promise<T>, deps: unknown[], ms = 1000): T | undefined {
  const [value, setValue] = useState<T>()
  const queryRef = useRef(query)
  queryRef.current = query

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let latest: { v: T } | undefined
    let lastRun = 0

    const flush = () => {
      timer = undefined
      lastRun = Date.now()
      if (latest) setValue(latest.v)
    }

    const sub = liveQuery(() => queryRef.current()).subscribe((v) => {
      latest = { v }
      if (!timer) timer = setTimeout(flush, Math.max(0, ms - (Date.now() - lastRun)))
    })
    return () => {
      sub.unsubscribe()
      if (timer) clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)

  return value
}

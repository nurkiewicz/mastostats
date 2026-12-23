import { AbortedError, type MastoAccount, type MastodonClient } from './api'
import type { PrevAccount } from './db'

const MAX_CHAIN = 6 // how many successive moves to follow
const CHECK_STALE_MS = 7 * 24 * 3600_000

export const predecessorsStale = (checkedAt?: number) => !checkedAt || Date.now() - checkedAt > CHECK_STALE_MS

interface Actor {
  id: string
  url?: string
  alsoKnownAs: string[]
}

async function fetchActor(url: string, signal: AbortSignal): Promise<Actor | null> {
  try {
    if (new URL(url).protocol !== 'https:') return null
    const res = await fetch(url, {
      headers: { Accept: 'application/activity+json' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal,
    })
    if (!res.ok) return null
    const d = await res.json()
    if (typeof d?.id !== 'string') return null
    const aka: unknown = d.alsoKnownAs
    return {
      id: d.id,
      url: typeof d.url === 'string' ? d.url : undefined,
      alsoKnownAs: (Array.isArray(aka) ? aka : [aka]).filter((x): x is string => typeof x === 'string'),
    }
  } catch (e) {
    if (signal.aborted) throw new AbortedError()
    return null
  }
}

/** The alias is only a real predecessor if its own server says it moved to this actor (aliases alone prove nothing). */
async function verifyMoved(client: MastodonClient, alias: string, actor: Actor): Promise<MastoAccount | null> {
  let u: URL
  try {
    u = new URL(alias)
  } catch {
    return null
  }
  const name = /^\/(?:users\/|@)([^/]+)\/?$/.exec(u.pathname)?.[1]
  if (u.protocol !== 'https:' || u.username || u.password || !name) return null
  try {
    const { data } = await client.anonymous(u.host).get<MastoAccount>(`/api/v1/accounts/lookup?acct=${encodeURIComponent(name)}`)
    const m = data.moved
    return m && (m.uri === actor.id || (!!actor.url && m.url === actor.url)) ? data : null
  } catch (e) {
    if (e instanceof AbortedError) throw e
    return null
  }
}

/** Follows the chain of verified moves backwards: A ← B ← C ..., nearest predecessor first. */
export async function findPredecessors(client: MastodonClient, signal: AbortSignal, profileUrl: string) {
  const chain: PrevAccount[] = []
  const visited = new Set<string>()
  let url = profileUrl
  while (chain.length < MAX_CHAIN) {
    const actor = await fetchActor(url, signal)
    if (!actor) break
    visited.add(actor.id)
    let next: MastoAccount | null = null
    let instance = ''
    for (const alias of actor.alsoKnownAs) {
      if (visited.has(alias)) continue
      next = await verifyMoved(client, alias, actor)
      if (next) {
        visited.add(alias)
        instance = new URL(alias).host
        break
      }
    }
    if (!next) break
    chain.push({ key: `${instance}|${next.id}`, instance, id: next.id, acct: next.acct.includes('@') ? next.acct : `${next.acct}@${instance}` })
    url = next.url
  }
  return chain
}

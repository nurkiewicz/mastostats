import Dexie, { type EntityTable } from 'dexie'
import { computeStats, type DayCounts } from './hours'

/** One Mastodon account. Shared by every list, so someone you follow who also follows you is stored once. */
export interface AccountRow {
  key: string // `${instance}|${id}`
  instance: string
  id: string
  acct: string
  displayName: string
  avatar: string
  url: string
  followersCount: number
  followingCount?: number // only known for me
  statusesCount?: number // absent in rows cached by older versions
  bot: boolean
  follower?: boolean // follows me
  following?: boolean // I follow them
  me?: boolean
  seenIn?: Partial<Record<ListName, number>> // start time of the list crawl that last saw them
  lostAt?: number // epoch ms when they were noticed to have unfollowed me
  prev?: PrevAccount[] // accounts they migrated from, nearest first (follows the whole chain of moves)
  prevCheckedAt?: number
}

export interface PrevAccount {
  key: string // `${instance}|${id}` of the old account
  instance: string
  id: string
  acct: string
}

export interface Post {
  id: string
  t: number // epoch ms
}

export interface PostsRow {
  key: string // same as AccountRow.key
  instance: string
  posts: Post[] // large; only the crawler reads this
}

/** Small per-account summary, so the UI and the resume logic never have to load the raw posts. */
export interface StatsRow {
  key: string
  instance: string
  count: number
  latest: number // epoch ms of the newest known post, 0 if none
  utc: number[] // posts per hour of day, 24 buckets
  local: number[]
  oldest?: number // epoch ms of the oldest known post, 0 if none
  daysUtc?: DayCounts // absent in data cached by older versions until migrated
  daysLocal?: DayCounts
  oldestId?: string // cursor for continuing the backfill after a reload
  prev?: Record<string, { oldestId?: string; complete: boolean }> // same, per old account (PrevAccount.key)
  complete: boolean
  refreshedAt: number
  error?: string
}

export interface MetaRow {
  key: string
  value: unknown
}

export interface ListMeta {
  nextUrl?: string // resume point of the list crawl
  startedAt?: number // start of the crawl this list is being loaded by; absent in data from older versions
  complete: boolean
  updatedAt: number
}

class AppDb extends Dexie {
  accounts!: EntityTable<AccountRow, 'key'>
  posts!: EntityTable<PostsRow, 'key'>
  stats!: EntityTable<StatsRow, 'key'>
  meta!: EntityTable<MetaRow, 'key'>

  constructor() {
    super('mastodon-follower-activity')
    this.version(1).stores({
      followers: 'key, instance',
      posts: 'key, instance',
      meta: 'key',
    })
    // v2: one shared accounts table; previously cached rows were all followers.
    this.version(2)
      .stores({ accounts: 'key, instance' })
      .upgrade(async (tx) => {
        const old = await tx.table('followers').toArray()
        await tx.table('accounts').bulkPut(old.map((r) => ({ ...r, follower: true })))
      })
    this.version(3).stores({ followers: null })
    // v4: split small summaries out of the big posts rows.
    this.version(4)
      .stores({ stats: 'key, instance' })
      .upgrade(async (tx) => {
        const rows = await tx.table('posts').toArray()
        await tx.table('stats').bulkPut(
          rows.map((r) => ({
            key: r.key,
            instance: r.instance,
            ...computeStats(r.posts),
            oldestId: r.oldestId,
            complete: !!r.complete,
            refreshedAt: r.refreshedAt ?? 0,
            error: r.error,
          })),
        )
      })
    // v5: per-day counts and the oldest post, derived from the cached posts.
    this.version(5)
      .stores({})
      .upgrade(async (tx) => {
        const rows = await tx.table('posts').toArray()
        const stats = tx.table('stats')
        for (const r of rows) {
          const { oldest, daysUtc, daysLocal } = computeStats(r.posts)
          await stats.update(r.key, { oldest, daysUtc, daysLocal })
        }
      })
  }
}

export const db = new AppDb()

export const accountKey = (instance: string, id: string) => `${instance}|${id}`

export type ListName = 'followers' | 'following'

export const listMetaKey = (instance: string, list: ListName) => `${instance}|${list}`

export async function clearInstanceCache(instance: string) {
  await db.transaction('rw', [db.accounts, db.posts, db.stats, db.meta], async () => {
    await db.accounts.where('instance').equals(instance).delete()
    await db.posts.where('instance').equals(instance).delete()
    await db.stats.where('instance').equals(instance).delete()
    await db.meta.bulkDelete([listMetaKey(instance, 'followers'), listMetaKey(instance, 'following')])
  })
}

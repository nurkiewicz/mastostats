import Dexie, { type EntityTable } from 'dexie'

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
}

export interface Post {
  id: string
  t: number // epoch ms
}

export interface PostsRow {
  key: string // same as AccountRow.key
  instance: string
  posts: Post[]
  oldestId?: string // cursor for continuing the backfill after a reload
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
  complete: boolean
  updatedAt: number
}

class AppDb extends Dexie {
  accounts!: EntityTable<AccountRow, 'key'>
  posts!: EntityTable<PostsRow, 'key'>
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
  }
}

export const db = new AppDb()

export const accountKey = (instance: string, id: string) => `${instance}|${id}`

export type ListName = 'followers' | 'following'

export const listMetaKey = (instance: string, list: ListName) => `${instance}|${list}`

export async function clearInstanceCache(instance: string) {
  await db.transaction('rw', db.accounts, db.posts, db.meta, async () => {
    await db.accounts.where('instance').equals(instance).delete()
    await db.posts.where('instance').equals(instance).delete()
    await db.meta.bulkDelete([listMetaKey(instance, 'followers'), listMetaKey(instance, 'following')])
  })
}

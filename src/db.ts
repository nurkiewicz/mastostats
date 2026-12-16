import Dexie, { type EntityTable } from 'dexie'

export interface FollowerRow {
  key: string // `${instance}|${id}`
  instance: string
  id: string
  acct: string
  displayName: string
  avatar: string
  url: string
  followersCount: number
  statusesCount?: number // absent in rows cached by older versions
  bot: boolean
}

export interface Post {
  id: string
  t: number // epoch ms
}

export interface PostsRow {
  key: string // same as FollowerRow.key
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

export interface FollowersMeta {
  nextUrl?: string // resume point of the follower list crawl
  complete: boolean
  updatedAt: number
}

class AppDb extends Dexie {
  followers!: EntityTable<FollowerRow, 'key'>
  posts!: EntityTable<PostsRow, 'key'>
  meta!: EntityTable<MetaRow, 'key'>

  constructor() {
    super('mastodon-follower-activity')
    this.version(1).stores({
      followers: 'key, instance',
      posts: 'key, instance',
      meta: 'key',
    })
  }
}

export const db = new AppDb()

export const followerKey = (instance: string, id: string) => `${instance}|${id}`

export async function clearInstanceCache(instance: string) {
  await db.transaction('rw', db.followers, db.posts, db.meta, async () => {
    await db.followers.where('instance').equals(instance).delete()
    await db.posts.where('instance').equals(instance).delete()
    await db.meta.delete(`${instance}|followers`)
  })
}

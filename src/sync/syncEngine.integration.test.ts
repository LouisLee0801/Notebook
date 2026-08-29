import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 這支測試守的是最危險的一段：initialSync 會刪本地資料。
// 要確保只刪「曾經同步成功、現在雲端不見了」的列，其餘一律保留。

const remote: Record<string, Record<string, unknown>[]> = {}
const uploaded: { table: string; id: unknown }[] = []
const deleted: { table: string; key: unknown }[] = []

vi.mock('./supabaseClient', () => ({
  supabase: {
    from: (name: string) => ({
      select: () => ({
        order: () => ({
          range: (from: number) =>
            Promise.resolve({ data: from === 0 ? (remote[name] ?? []) : [], error: null }),
        }),
      }),
      upsert: (payload: Record<string, unknown>) => {
        uploaded.push({ table: name, id: payload.id })
        return Promise.resolve({ error: null })
      },
      delete: () => ({
        match: (key: unknown) => {
          deleted.push({ table: name, key })
          return Promise.resolve({ error: null })
        },
      }),
    }),
    channel: () => ({ on() { return this }, subscribe() { return this } }),
    removeChannel: () => Promise.resolve('ok'),
  },
}))

const localStore = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => localStore.get(k) ?? null,
  setItem: (k: string, v: string) => void localStore.set(k, String(v)),
  removeItem: (k: string) => void localStore.delete(k),
})
vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} })
vi.stubGlobal('navigator', { onLine: true })

const { db } = await import('../db/database')
const { syncEngine } = await import('./syncEngine')

const session = { user: { id: 'user-1' } } as never
const edge = (id: string) => ({
  id,
  whiteboardId: 'b1',
  fromInstanceId: 'a',
  toInstanceId: 'b',
  label: null,
  arrow: 'forward' as const,
})

describe('initialSync 的刪除傳播', () => {
  beforeEach(async () => {
    for (const t of db.tables) await t.clear()
    localStore.clear()
    remote.boardEdges = []
    uploaded.length = 0
    deleted.length = 0
  })

  afterEach(() => syncEngine.stop())

  it('別台電腦刪掉的連線，這台開啟時會跟著消失', async () => {
    await db.boardEdges.bulkPut([edge('synced-then-deleted'), edge('created-offline')])
    await db.syncedKeys.put({ k: 'boardEdges:{"id":"synced-then-deleted"}' })
    localStore.set('notebook-synced-user', 'user-1') // 同一個帳號，印記才有效

    await syncEngine.start(session)

    const ids = (await db.boardEdges.toArray()).map((e) => e.id)
    expect(ids).toEqual(['created-offline'])
  })

  it('沒同步過的本地連線會補傳，不會被誤刪', async () => {
    await db.boardEdges.put(edge('created-offline'))

    await syncEngine.start(session)

    expect(await db.boardEdges.get('created-offline')).toBeTruthy()
    expect(uploaded).toContainEqual({ table: 'boardEdges', id: 'created-offline' })
  })

  it('雲端還在的連線會拉下來並留下同步印記', async () => {
    remote.boardEdges = [{ ...edge('from-cloud'), user_id: 'user-1', client_id: 'other' }]

    await syncEngine.start(session)

    const row = await db.boardEdges.get('from-cloud')
    expect(row).toBeTruthy()
    expect(row).not.toHaveProperty('user_id')
    expect(await db.syncedKeys.get('boardEdges:{"id":"from-cloud"}')).toBeTruthy()
  })

  it('換帳號登入會清掉印記，避免把新帳號的資料誤判成已刪除', async () => {
    await db.boardEdges.put(edge('mine'))
    await db.syncedKeys.put({ k: 'boardEdges:{"id":"mine"}' })
    localStore.set('notebook-synced-user', 'somebody-else')

    await syncEngine.start(session)

    expect(await db.boardEdges.get('mine')).toBeTruthy()
  })
})

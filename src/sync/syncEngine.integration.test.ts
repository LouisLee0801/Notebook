import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeSupabase } from './testing/fakeSupabase'

// 同步引擎的整合測試：用記憶體裡的假 Supabase 重現真實會出事的情境。
// 最重要的是「不能把本地資料刪光」與「不能用舊資料蓋掉雲端較新的版本」。

const holder = vi.hoisted(() => ({ fake: null as FakeSupabase | null }))

vi.mock('./supabaseClient', async () => {
  const { FakeSupabase } = await import('./testing/fakeSupabase')
  holder.fake = new FakeSupabase({
    cards: ['id'],
    whiteboards: ['id'],
    cardInstances: ['id'],
    boardEdges: ['id'],
    sections: ['id'],
    boardNotes: ['id'],
    tags: ['id'],
    cardTags: ['cardId', 'tagId'],
    cardLinks: ['fromCardId', 'toCardId'],
    journal: ['date'],
    folders: ['id'],
  })
  return { supabase: holder.fake.client(), syncConfigured: true }
})

const localStore = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => localStore.get(k) ?? null,
  setItem: (k: string, v: string) => void localStore.set(k, String(v)),
  removeItem: (k: string) => void localStore.delete(k),
})
vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} })
vi.stubGlobal('navigator', { onLine: true })

const { db } = await import('../db/database')
const { SyncEngine, useSyncStatus } = await import('./syncEngine')
const { createEmptyCard } = await import('../types')
const fake = holder.fake!

type Row = Record<string, unknown>
const USER = 'user-1'
const session = () => ({ access_token: fake.session!.access_token, user: { id: USER } }) as never

const card = (id: string, updatedAt: number, extra: Row = {}) => ({
  ...createEmptyCard(1),
  id,
  title: `卡片 ${id}`,
  updatedAt,
  ...extra,
})
/** 雲端上的列：多了 user_id、client_id（另一台電腦寫的） */
const cloud = (row: Row) => ({ ...row, user_id: USER, client_id: 'other-device' })
const instance = (id: string, cardId: string) => ({
  id,
  whiteboardId: 'b1',
  cardId,
  x: 0,
  y: 0,
  width: 280,
  height: 0,
  color: null,
  sectionId: null,
  collapsed: false,
})
const mark = (table: string, key: Row) => ({ k: `${table}:${JSON.stringify(key)}` })

let engine: InstanceType<typeof SyncEngine>

beforeEach(async () => {
  for (const t of db.tables) await t.clear()
  fake.reset()
  fake.signIn(USER)
  localStore.clear()
  localStore.set('notebook-synced-user', USER) // 同一個帳號，印記有效
  useSyncStatus.setState({ state: 'off', lastSyncedAt: null, problems: [], pushProblem: null, pending: 0, heldDeletions: 0 })
  engine = new SyncEngine()
})

afterEach(() => engine.dispose())

/** 等推送、Realtime 這類背景工作跑完 */
const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms))

describe('不能因為下載出問題就把本地資料刪掉', () => {
  it('登入狀態失效（續期失敗）：這次不同步，什麼都不刪，並說明原因', async () => {
    await db.cards.bulkAdd([card('c1', 10), card('c2', 10)])
    await db.syncedKeys.bulkPut([mark('cards', { id: 'c1' }), mark('cards', { id: 'c2' })])
    const s = session()
    fake.session = null // 拿不到登入狀態：supabase-js 會退回公開金鑰，查詢回傳「零筆」
    await engine.start(s)
    expect(await db.cards.count()).toBe(2)
    expect(useSyncStatus.getState().state).toBe('problem')
    expect(useSyncStatus.getState().problems[0]).toContain('登入狀態失效')
  })

  it('同步途中登入狀態消失：仍用開始時的權杖下載，不會讀到「空的雲端」而刪資料', async () => {
    fake.seed('cards', [cloud(card('c1', 10)), cloud(card('c2', 10))])
    await db.cards.bulkAdd([card('c1', 10), card('c2', 10)])
    await db.syncedKeys.bulkPut([mark('cards', { id: 'c1' }), mark('cards', { id: 'c2' })])
    const s = session()
    let first = true
    fake.failWith = () => {
      if (first) {
        first = false
        fake.session = null // 第一個請求之後，登入狀態就沒了
      }
      return null
    }
    await engine.start(s)
    expect((await db.cards.toArray()).map((c) => c.id).sort()).toEqual(['c1', 'c2'])
    expect(fake.log.every((q) => q.token !== fake.anonKey)).toBe(true) // 沒有任何請求退回公開金鑰
  })

  it('權杖過期：那張表跳過，不刪任何資料', async () => {
    await db.cards.bulkAdd([card('c1', 10)])
    await db.syncedKeys.bulkPut([mark('cards', { id: 'c1' })])
    const s = session()
    fake.expired.add(fake.session!.access_token)
    await engine.start(s)
    expect(await db.cards.count()).toBe(1)
    expect(useSyncStatus.getState().problems.join()).toContain('JWT expired')
  })

  it('雲端清單不完整（伺服器限制每次回傳筆數）：不套用刪除', async () => {
    fake.maxRows = 3 // 比我們的分頁小：第一頁就被截斷，看起來像是「到底了」
    const ids = ['a', 'b', 'c', 'd', 'e', 'f']
    fake.seed('cards', ids.map((id) => cloud(card(id, 10))))
    await db.cards.bulkAdd(ids.map((id) => card(id, 10)))
    await db.syncedKeys.bulkPut(ids.map((id) => mark('cards', { id })))
    await engine.start(session())
    expect(await db.cards.count()).toBe(6)
    expect(useSyncStatus.getState().problems.join()).toContain('清單不完整')
  })

  it('雲端一次少了一大半：先不跟著刪，並說明原因', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `c${i}`)
    fake.seed('cards', ids.slice(0, 5).map((id) => cloud(card(id, 10))))
    await db.cards.bulkAdd(ids.map((id) => card(id, 10)))
    await db.syncedKeys.bulkPut(ids.map((id) => mark('cards', { id })))
    await engine.start(session())
    expect(await db.cards.count()).toBe(30)
    expect(useSyncStatus.getState().problems.join()).toContain('為了安全先不跟著刪')
    expect(useSyncStatus.getState().heldDeletions).toBe(25)

    // 使用者確認「確實是另一台刪的」之後才套用
    expect(await engine.applyHeldDeletions()).toBe(25)
    expect(await db.cards.count()).toBe(5)
    expect(useSyncStatus.getState()).toMatchObject({ heldDeletions: 0, state: 'ok' })
  })

  it('正常情況：別台刪掉的少數幾筆，本地會跟著刪', async () => {
    fake.seed('boardEdges', [cloud({ id: 'e1', whiteboardId: 'b1', fromInstanceId: 'i1', toInstanceId: 'i2', label: null, arrow: 'forward' })])
    await db.boardEdges.bulkAdd([
      { id: 'e1', whiteboardId: 'b1', fromInstanceId: 'i1', toInstanceId: 'i2', label: null, arrow: 'forward' },
      { id: 'e2', whiteboardId: 'b1', fromInstanceId: 'i2', toInstanceId: 'i3', label: null, arrow: 'forward' },
    ])
    await db.syncedKeys.bulkPut([mark('boardEdges', { id: 'e1' }), mark('boardEdges', { id: 'e2' })])
    await engine.start(session())
    expect((await db.boardEdges.toArray()).map((e) => e.id)).toEqual(['e1'])
    expect(useSyncStatus.getState().state).toBe('ok')
  })

  it('沒同步過的本地資料（離線新增）會補傳，不會被刪', async () => {
    await db.cards.add(card('offline', 10))
    await engine.start(session())
    await settle()
    expect(await db.cards.get('offline')).toBeTruthy()
    expect(fake.get('cards', { id: 'offline' })).toBeTruthy()
  })
})

describe('卡片先下載清單，只抓有變動的內容', () => {
  it('只下載雲端較新或本地沒有的卡片', async () => {
    fake.seed('cards', [
      cloud(card('same', 10)),
      cloud(card('newer', 20)),
      cloud(card('fresh', 5)),
    ])
    await db.cards.bulkAdd([card('same', 10), card('newer', 10)])
    await engine.start(session())
    const fullFetches = fake.log.filter((q) => q.table === 'cards' && q.method === 'select' && q.cols === '*')
    const fetchedIds = fullFetches.flatMap((q) => q.filters.flatMap((f) => (f.kind === 'in' ? f.values : [])))
    expect(fetchedIds.sort()).toEqual(['fresh', 'newer'])
    expect((await db.cards.get('newer'))!.updatedAt).toBe(20)
    expect(await db.cards.get('fresh')).toBeTruthy()
  })

  it('帶大圖的卡片讓整批下載逾時：自動縮小批次，其餘照常下載；真的太大的那張下次再試', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `c${String(i).padStart(2, '0')}`)
    fake.seed('cards', ids.map((id) => cloud(card(id, 10))))
    fake.failWith = (q) => {
      if (q.table !== 'cards' || q.method !== 'select' || q.cols !== '*') return null
      const asked = q.filters.flatMap((f) => (f.kind === 'in' ? f.values : []))
      // 一次超過 3 張就逾時；c05 單獨抓也會逾時（內容太大）
      if (asked.length > 3 || asked.includes('c05')) {
        return { status: 500, message: 'canceling statement due to statement timeout', code: '57014' }
      }
      return null
    }
    await engine.start(session())
    const local = (await db.cards.toArray()).map((c) => c.id).sort()
    expect(local).toEqual(ids.filter((id) => id !== 'c05'))
    expect(useSyncStatus.getState().problems.join()).toContain('有 1 筆下載失敗')
  })

  it('白板上的卡片位置與卡片內容分開下載：內容下載失敗時，位置照樣同步，卡片之後補上', async () => {
    fake.seed('cards', [cloud(card('big', 10))])
    fake.seed('cardInstances', [cloud(instance('i1', 'big'))])
    fake.failWith = (q) =>
      q.table === 'cards' && q.cols === '*' ? { status: 500, message: 'statement timeout' } : null
    await engine.start(session())
    expect(await db.cardInstances.get('i1')).toBeTruthy()
    expect(await db.cards.get('big')).toBeUndefined()

    // 下次同步（例如圖片已搬出去、卡片變小了）就補上
    fake.failWith = null
    await engine.syncNow()
    expect(await db.cards.get('big')).toBeTruthy()
  })
})

describe('不用舊資料蓋掉雲端較新的版本', () => {
  it('本地是舊版（別台已刪除）時推送：雲端維持刪除，本地改成雲端的版本', async () => {
    fake.seed('cards', [cloud(card('x', 200, { deletedAt: 150 }))])
    await db.cards.add(card('x', 100)) // 本地還是「沒刪除」的舊版
    await db.outbox.add({ table: 'cards', op: 'upsert', key: { id: 'x' } })
    await engine.start(session())
    await settle()
    expect(fake.get('cards', { id: 'x' })!.deletedAt).toBe(150)
    expect((await db.cards.get('x'))!.deletedAt).toBe(150)
  })

  it('本地比雲端新（例如當時推送失敗）：同步時補推上去', async () => {
    fake.seed('cards', [cloud(card('x', 100, { title: '舊標題' }))])
    await db.cards.add(card('x', 300, { title: '新標題' }))
    await engine.start(session())
    await settle()
    expect(fake.get('cards', { id: 'x' })!.title).toBe('新標題')
  })

  it('雲端被還沒更新的另一台電腦寫成舊版本：收到即時更新時把本地較新的推回去', async () => {
    fake.seed('cards', [cloud(card('x', 300, { deletedAt: 250 }))])
    await db.cards.add(card('x', 300, { deletedAt: 250 }))
    await engine.start(session())
    // 舊版 App 用「沒刪除」的舊資料整列覆蓋雲端
    fake.remoteWrite('cards', cloud(card('x', 100)))
    await vi.waitFor(() => expect(fake.get('cards', { id: 'x' })!.deletedAt).toBe(250))
    expect((await db.cards.get('x'))!.deletedAt).toBe(250)
  })
})

describe('即時更新', () => {
  it('超過大小上限的卡片只帶小欄位：改抓整列，本地內容不會被洗掉', async () => {
    fake.maxRecordBytes = 2000
    const big = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '圖'.repeat(3000) }] }] }
    fake.seed('cards', [cloud(card('x', 10, { content: big }))])
    await db.cards.add(card('x', 10, { content: big }))
    await engine.start(session())

    fake.remoteWrite('cards', cloud(card('x', 20, { content: big, title: '別台改了標題' })))
    await vi.waitFor(async () => expect((await db.cards.get('x'))!.updatedAt).toBe(20))
    const local = (await db.cards.get('x'))!
    expect(local.title).toBe('別台改了標題')
    expect(JSON.stringify(local.content)).toContain('圖圖圖')
  })

  it('別台刪除的列即時套用', async () => {
    fake.seed('boardEdges', [cloud({ id: 'e1', whiteboardId: 'b1', fromInstanceId: 'a', toInstanceId: 'b', label: null, arrow: 'forward' })])
    await engine.start(session())
    expect(await db.boardEdges.get('e1')).toBeTruthy()
    fake.remoteDelete('boardEdges', { id: 'e1' })
    await vi.waitFor(async () => expect(await db.boardEdges.get('e1')).toBeUndefined())
  })
})

describe('同步寫入本地時，不會吞掉同一時間使用者自己的編輯', () => {
  type WithApply = { applyRemote: (tables: string[], fn: () => Promise<void>) => Promise<void> }

  it('同步正在寫入卡片時，使用者在白板上移動卡片：這個修改照樣會推上去', async () => {
    await engine.start(session())
    const { default: Dexie } = await import('dexie')
    let userWrite: Promise<unknown> = Promise.resolve()
    await (engine as unknown as WithApply).applyRemote(['cards'], async () => {
      await db.cards.put(card('from-cloud', 10))
      // 同一時間、在同步的交易之外，使用者動了白板上的卡片（不在交易裡等它，交易才不會提早結束）
      userWrite = Dexie.ignoreTransaction(() => db.cardInstances.put(instance('mine', 'from-cloud')))
      // 同步還在繼續寫
      for (let i = 0; i < 30; i += 1) await db.cards.put(card(`from-cloud-${i}`, 10))
    })
    await userWrite
    await vi.waitFor(() => expect(fake.get('cardInstances', { id: 'mine' })).toBeTruthy())
    // 同步自己寫進本地的資料不會被當成本地修改再推回去
    expect(fake.get('cards', { id: 'from-cloud' })).toBeUndefined()
  })
})

describe('啟動', () => {
  it('同一個帳號重複呼叫 start 只會同步一次', async () => {
    fake.seed('cards', [cloud(card('c1', 10))])
    const s = session()
    await Promise.all([engine.start(s), engine.start(s), engine.start(s)])
    const indexPulls = fake.log.filter((q) => q.table === 'cards' && q.cols === 'id,updatedAt')
    expect(indexPulls).toHaveLength(1)
  })

  it('換帳號登入會清掉印記，避免把新帳號的資料誤判成已刪除', async () => {
    await db.cards.add(card('mine', 10))
    await db.syncedKeys.put(mark('cards', { id: 'mine' }))
    localStore.set('notebook-synced-user', 'somebody-else')
    await engine.start(session())
    expect(await db.cards.get('mine')).toBeTruthy()
  })
})

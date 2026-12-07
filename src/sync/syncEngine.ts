// 雲端同步引擎（Plan A+，docs/development-plans.md）
//
// 策略：Dexie（IndexedDB）維持是 UI 的工作儲存，離線完全可用；
// 本檔把每筆本地變更記進 outbox 佇列推上 Supabase（LWW），
// 並透過 Realtime 訂閱把其他裝置的變更套回本地。
//
// 幾條保命的規則（每一條都對應過實際會出事的情境）：
//
// 1. 下載一律帶著「這次同步開始時的登入權杖」。
//    supabase-js 在拿不到登入狀態時會默默改用公開金鑰，資料庫的權限規則
//    就回傳「零筆、沒有錯誤」——看起來像雲端什麼都沒有。固定帶權杖的話，
//    權杖失效會得到明確的錯誤，這次就整張表跳過。
// 2. 只有「確定拿到完整清單」（筆數對得上）才套用「雲端沒有＝別台刪掉」，
//    而且一次要刪掉本地超過一半的資料時先停下來，不自動照做。
// 3. 有 updatedAt 的表（卡片、白板、資料夾）先下載輕量清單（id＋updatedAt），
//    只把有變動的列分批抓完整內容。卡片可能夾帶大量圖片，整張表一次抓會逾時，
//    結果新卡片永遠下載不到，白板上卻已經有它的位置。
// 4. 推送不覆蓋雲端較新的版本（條件式更新）；雲端較新就改把它拉回來。
//    反過來，發現雲端拿到的是舊版本時，把本地較新的推回去，讓各台收斂。
// 5. Realtime 對超過 1MB 的列只送小欄位（大欄位如卡片內容會被拿掉），
//    直接寫進本地會把內容洗掉——遇到時改用 id 重新抓整列。
// 6. 同步自己寫進本地的資料，用 Dexie 交易標記辨識，不記進 outbox；
//    同一時間使用者自己的編輯照常記錄（以前用一個全域開關，同步期間的編輯會被漏掉）。
//
// 刪除的傳播：hook 會把刪除記進 outbox 推成遠端 delete；若對方電腦當下沒開著，
// 就靠啟動時的 initialSync —— 每列同步成功後會留下 syncedKeys 印記，
// 「本地有、雲端沒有」時用印記分辨是別台刪掉的（本地跟著刪）還是本地離線新增的（補傳）。

import { create } from 'zustand'
import type { RealtimePostgresChangesPayload, Session } from '@supabase/supabase-js'
import type { Transaction } from 'dexie'
import { db } from '../db/database'
import { supabase } from './supabaseClient'
import { useCardStore } from '../store/useCardStore'
import { useWhiteboardStore } from '../store/useWhiteboardStore'
import { useTagStore } from '../store/useTagStore'
import { useJournalStore } from '../store/useJournalStore'
import { useFolderStore } from '../store/useFolderStore'
import { useBoardNotesStore } from '../store/useBoardNotesStore'

interface TableSpec {
  name: string
  keys: string[]
  /** 有此欄位的表以 last-write-wins 解衝突 */
  lww?: 'updatedAt'
}

const TABLES: TableSpec[] = [
  { name: 'cards', keys: ['id'], lww: 'updatedAt' },
  { name: 'whiteboards', keys: ['id'], lww: 'updatedAt' },
  { name: 'cardInstances', keys: ['id'] },
  { name: 'boardEdges', keys: ['id'] },
  { name: 'sections', keys: ['id'] },
  { name: 'boardNotes', keys: ['id'] },
  { name: 'tags', keys: ['id'] },
  { name: 'cardTags', keys: ['cardId', 'tagId'] },
  { name: 'cardLinks', keys: ['fromCardId', 'toCardId'] },
  { name: 'journal', keys: ['date'] },
  { name: 'folders', keys: ['id'], lww: 'updatedAt' },
]

const specByName = new Map(TABLES.map((t) => [t.name, t]))

/** 給人看的資料表名稱（同步狀態的說明用） */
const TABLE_LABEL: Record<string, string> = {
  cards: '卡片',
  whiteboards: '白板',
  cardInstances: '白板上的卡片位置',
  boardEdges: '連線',
  sections: '區域',
  boardNotes: '便利貼',
  tags: '標籤',
  cardTags: '卡片的標籤',
  cardLinks: '卡片連結',
  journal: '日誌',
  folders: '資料夾',
}

/** 輕量清單（只有 id、updatedAt）每頁筆數 */
const INDEX_PAGE = 1000
/** 沒有 updatedAt 的表（列都很小）整列下載的每頁筆數 */
const ROW_PAGE = 500
/** 有 updatedAt 的表每次抓幾筆完整內容；逾時會自動縮小 */
const FULL_BATCH = 20
/** 一次刪掉本地這張表超過這個比例、且超過 MASS_DELETE_MIN 筆，就先不照做 */
const MASS_DELETE_RATIO = 0.5
const MASS_DELETE_MIN = 20

function getClientId(): string {
  const KEY = 'notebook-client-id'
  let id = localStorage.getItem(KEY)
  if (!id) {
    id = crypto.randomUUID()
    localStorage.setItem(KEY, id)
  }
  return id
}

type Row = Record<string, unknown>
type Key = Record<string, string>

function keyOf(spec: TableSpec, row: Row): Key {
  return Object.fromEntries(spec.keys.map((k) => [k, String(row[k])]))
}

/** Dexie 主鍵（單一欄位是字串、複合鍵是陣列）→ 鍵物件 */
function keyFromPrimary(spec: TableSpec, pk: unknown): Key {
  if (spec.keys.length === 1) return { [spec.keys[0]]: String(pk) }
  const parts = pk as unknown[]
  return Object.fromEntries(spec.keys.map((k, i) => [k, String(parts[i])]))
}

function dexieKey(spec: TableSpec, key: Key): string | string[] {
  return spec.keys.length === 1 ? key[spec.keys[0]] : spec.keys.map((k) => key[k])
}

/** syncedKeys / outbox 共用的字串鍵 */
function markKey(table: string, key: Key): string {
  return `${table}:${JSON.stringify(key)}`
}

/** 雲端回來的列去掉只屬於雲端的欄位 */
function stripRemote(raw: Row): Row {
  const row = { ...raw }
  delete row.user_id
  delete row.client_id
  return row
}

/**
 * 「本地有、雲端沒有」的列該怎麼處理：
 *   * 本地還有沒推上去的修改 → 以本地為準，補傳
 *   * 曾經同步成功過（有印記） → 是別台電腦刪掉的，本地跟著刪
 *   * 從沒同步過 → 離線期間新增的，補傳
 *
 * 抽成純函式方便測試；沒有印記時一律補傳，所以升級後的第一次同步不會誤刪任何東西。
 */
export function classifyMissing<T>(
  rows: T[],
  markOf: (row: T) => string,
  isPending: (mark: string) => boolean,
  wasSynced: (mark: string) => boolean,
): { toUpload: T[]; toDeleteLocally: T[] } {
  const toUpload: T[] = []
  const toDeleteLocally: T[] = []
  for (const row of rows) {
    const mark = markOf(row)
    if (isPending(mark)) toUpload.push(row)
    else if (wasSynced(mark)) toDeleteLocally.push(row)
    else toUpload.push(row)
  }
  return { toUpload, toDeleteLocally }
}

/**
 * 這次要跟著刪掉的數量合不合理。
 * 別台電腦清空垃圾桶、刪掉整塊白板時，確實會一次刪很多；但「雲端忽然少了一大半」
 * 更常是下載出了問題。寧可這次先不刪（之後手動處理即可），也不要把資料刪光。
 */
export function deletionLooksSafe(localCount: number, toDelete: number): boolean {
  if (toDelete < MASS_DELETE_MIN) return true
  return toDelete <= localCount * MASS_DELETE_RATIO
}

export interface SyncStatus {
  /** off：未登入｜syncing：同步中｜ok：正常｜problem：有狀況（見 problems） */
  state: 'off' | 'syncing' | 'ok' | 'problem'
  /** 上次完整同步結束的時間 */
  lastSyncedAt: number | null
  /** 上次完整同步遇到的狀況（給人看的說明） */
  problems: string[]
  /** 推送失敗的原因（還留在佇列裡的變更會自動重試） */
  pushProblem: string | null
  /** 還沒推上雲端的變更筆數 */
  pending: number
  /** 因為「一次刪太多」而暫停、等使用者確認的刪除筆數 */
  heldDeletions: number
}

export const useSyncStatus = create<SyncStatus>(() => ({
  state: 'off',
  lastSyncedAt: null,
  problems: [],
  pushProblem: null,
  pending: 0,
  heldDeletions: 0,
}))

/** 同步自己寫入本地用的交易：hook 看到這些交易就不記進 outbox */
const remoteTransactions = new WeakSet<Transaction>()

/** 雲端回應的錯誤是不是「縮小請求就可能成功」的那種（逾時、伺服器忙） */
function shrinkMightHelp(status: number, message: string): boolean {
  if (status === 401 || status === 403) return false // 權杖問題，縮小也沒用
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false
  return status === 0 || status >= 500 || /timeout|canceling statement|too large/i.test(message)
}

interface QueryResult<T> {
  data: T | null
  error: { message: string; code?: string } | null
  status?: number
  count?: number | null
}

export class SyncEngine {
  private session: Session | null = null
  private clientId = ''
  private unhooks: (() => void)[] = []
  private pendingHookEntries: { table: string; op: 'upsert' | 'delete'; key: Key }[] = []
  private hookFlushScheduled = false
  private flushing = false
  private reflush = false
  private syncing: Promise<void> | null = null
  private starting: Promise<void> | null = null
  private startedFor: string | null = null
  private channel: ReturnType<typeof supabase.channel> | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private notifyTimer: ReturnType<typeof setTimeout> | null = null
  /** 這次同步暫停、等使用者確認的刪除 */
  private held: { spec: TableSpec; keys: Key[] }[] = []

  /** 開始把本地變更記進 outbox */
  registerHooks() {
    if (this.unhooks.length > 0) return
    this.clientId = getClientId()
    for (const spec of TABLES) {
      const table = db.table(spec.name)
      const creating = (_pk: unknown, obj: Row, tx: Transaction) => {
        if (!remoteTransactions.has(tx)) this.queueFromHook(spec, 'upsert', obj)
      }
      const updating = (_mods: unknown, _pk: unknown, obj: Row, tx: Transaction) => {
        if (!remoteTransactions.has(tx)) this.queueFromHook(spec, 'upsert', obj)
      }
      const deleting = (_pk: unknown, obj: Row, tx: Transaction) => {
        if (!remoteTransactions.has(tx)) this.queueFromHook(spec, 'delete', obj)
      }
      table.hook('creating', creating)
      table.hook('updating', updating)
      table.hook('deleting', deleting)
      this.unhooks.push(() => {
        table.hook('creating').unsubscribe(creating)
        table.hook('updating').unsubscribe(updating)
        table.hook('deleting').unsubscribe(deleting)
      })
    }
  }

  /** 拆掉 hook（測試用；app 不會呼叫） */
  dispose() {
    this.stop()
    for (const off of this.unhooks.splice(0)) off()
  }

  private queueFromHook(spec: TableSpec, op: 'upsert' | 'delete', row: Row) {
    this.pendingHookEntries.push({ table: spec.name, op, key: keyOf(spec, row) })
    if (this.hookFlushScheduled) return
    this.hookFlushScheduled = true
    // hook 在 Dexie 交易內執行，不能直接寫 outbox（不在交易範圍）；移到交易外
    setTimeout(() => {
      this.hookFlushScheduled = false
      const entries = this.pendingHookEntries.splice(0)
      void db.outbox
        .bulkAdd(entries.map((e) => ({ table: e.table, op: e.op, key: e.key })))
        .then(() => this.flush())
    }, 0)
  }

  /** 把一筆變更排進推送佇列並推送 */
  private async queueUpsert(table: string, key: Key) {
    await db.outbox.add({ table, op: 'upsert', key })
    void this.flush()
  }

  /**
   * 以「同步自己的寫入」身分改本地資料：不會被當成本地變更再推回去。
   * fn 裡只能做 Dexie 操作（中間等網路會讓交易提早結束）。
   */
  private applyRemote<T>(tables: string[], fn: () => Promise<T>): Promise<T> {
    return db.transaction('rw', tables, async (tx) => {
      remoteTransactions.add(tx)
      return fn()
    })
  }

  /** 登入後呼叫；同一個帳號重複呼叫只會跑一次，回傳的 promise 在第一次完整同步後結束 */
  start(session: Session): Promise<void> {
    if (this.starting && this.startedFor === session.user.id) return this.starting
    this.session = session
    this.startedFor = session.user.id
    this.starting = this.run(session)
    return this.starting
  }

  private async run(session: Session) {
    this.registerHooks()
    await this.resetMarksOnAccountChange(session)
    if (typeof window !== 'undefined') window.addEventListener('online', this.onOnline)
    this.timer ??= setInterval(() => void this.flush(), 30_000)
    await this.syncNow()
    if (this.session?.user.id !== session.user.id) return // 同步途中登出了
    this.subscribeRealtime()
  }

  stop() {
    this.session = null
    this.starting = null
    this.startedFor = null
    if (typeof window !== 'undefined') window.removeEventListener('online', this.onOnline)
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.channel) void supabase.removeChannel(this.channel)
    this.channel = null
    this.held = []
    useSyncStatus.setState({ state: 'off', problems: [], pushProblem: null, heldDeletions: 0 })
  }

  /**
   * 使用者確認後，套用因為「一次刪太多」而暫停的刪除
   * （例如在另一台電腦刪了一整塊白板、清空了很多張卡片的垃圾桶）。
   */
  async applyHeldDeletions(): Promise<number> {
    const held = this.held.splice(0)
    let count = 0
    for (const { spec, keys } of held) {
      const table = db.table(spec.name)
      await this.applyRemote([spec.name, 'syncedKeys'], async () => {
        for (const key of keys) {
          await table.delete(dexieKey(spec, key))
          await db.syncedKeys.delete(markKey(spec.name, key))
          count += 1
        }
      })
    }
    useSyncStatus.setState({ heldDeletions: 0 })
    this.notifyStores()
    // 重新同步一次，讓狀態說明回到最新
    await this.syncNow()
    return count
  }

  private onOnline = () => void this.flush()

  /** 完整同步一次（初次登入、按「立即同步」）；同時只會有一輪 */
  syncNow(): Promise<void> {
    this.syncing ??= (async () => {
      try {
        await this.initialSync()
        await this.flush()
      } finally {
        this.syncing = null
      }
    })()
    return this.syncing
  }

  /**
   * 換帳號登入時清掉同步印記：印記是對「上一個帳號的雲端」才成立的，
   * 留著會把新帳號雲端沒有的本地資料誤判成「已被刪除」。
   */
  private async resetMarksOnAccountChange(session: Session) {
    const KEY = 'notebook-synced-user'
    let previous: string | null = null
    try {
      previous = localStorage.getItem(KEY)
    } catch {
      // 隱私模式讀不到就當作沒同步過
    }
    if (previous !== session.user.id) {
      await db.syncedKeys.clear()
      try {
        localStorage.setItem(KEY, session.user.id)
      } catch {
        // 寫不進去頂多下次再清一次，不影響正確性
      }
    }
  }

  /**
   * 目前登入者的權杖。拿不到（已登出、續期失敗、換了帳號）就回傳 null，
   * 呼叫端應放棄這次的雲端讀寫——絕不能退回公開金鑰去讀，那會讀到「空的雲端」。
   */
  private async currentToken(): Promise<string | null> {
    const expected = this.session?.user.id
    if (!expected) return null
    try {
      const { data } = await supabase.auth.getSession()
      const s = data.session
      if (!s || s.user.id !== expected) return null
      return s.access_token
    } catch {
      return null
    }
  }

  // ------------------------------------------------------------ 下載 ----

  /** 分頁下載整張表（沒有 updatedAt、列都很小的表），並以筆數確認完整 */
  private async pullRows(
    spec: TableSpec,
    token: string,
  ): Promise<{ rows: Row[]; complete: boolean } | { error: string }> {
    const rows = new Map<string, Row>()
    let total: number | null = null
    for (let from = 0; ; from += ROW_PAGE) {
      let query = supabase.from(spec.name).select('*', { count: 'exact' })
      for (const k of spec.keys) query = query.order(k, { ascending: true })
      const res = (await query
        .range(from, from + ROW_PAGE - 1)
        .setHeader('Authorization', `Bearer ${token}`)) as QueryResult<Row[]>
      if (res.error) return { error: res.error.message }
      const batch = res.data ?? []
      if (typeof res.count === 'number') total = res.count
      for (const raw of batch) rows.set(JSON.stringify(keyOf(spec, raw)), raw)
      if (batch.length < ROW_PAGE) break
    }
    return { rows: [...rows.values()], complete: total !== null && rows.size === total }
  }

  /** 下載輕量清單（id → updatedAt），並以筆數確認完整 */
  private async pullIndex(
    spec: TableSpec,
    token: string,
  ): Promise<{ index: Map<string, number>; complete: boolean } | { error: string }> {
    const index = new Map<string, number>()
    let total: number | null = null
    for (let from = 0; ; from += INDEX_PAGE) {
      const res = (await supabase
        .from(spec.name)
        .select('id,updatedAt', { count: 'exact' })
        .order('id', { ascending: true })
        .range(from, from + INDEX_PAGE - 1)
        .setHeader('Authorization', `Bearer ${token}`)) as QueryResult<Row[]>
      if (res.error) return { error: res.error.message }
      const batch = res.data ?? []
      if (typeof res.count === 'number') total = res.count
      for (const raw of batch) index.set(String(raw.id), Number(raw.updatedAt))
      if (batch.length < INDEX_PAGE) break
    }
    return { index, complete: total !== null && index.size === total }
  }

  /**
   * 依 id 分批抓完整的列。帶大量圖片的卡片可能讓請求逾時：
   * 失敗就把批次縮小重試，縮到一筆還失敗就先跳過那一筆（下次再試）。
   */
  private async fetchFullRows(
    spec: TableSpec,
    ids: string[],
    token: string,
  ): Promise<{ rows: Row[]; failed: string[]; aborted: string | null }> {
    const rows: Row[] = []
    const failed: string[] = []
    let size = FULL_BATCH
    let i = 0
    while (i < ids.length) {
      const chunk = ids.slice(i, i + size)
      const res = (await supabase
        .from(spec.name)
        .select('*')
        .in('id', chunk)
        .setHeader('Authorization', `Bearer ${token}`)) as QueryResult<Row[]>
      if (res.error) {
        const status = res.status ?? 0
        if (!shrinkMightHelp(status, res.error.message)) {
          return { rows, failed: [...failed, ...ids.slice(i)], aborted: res.error.message }
        }
        if (size > 1) {
          size = Math.max(1, Math.floor(size / 4))
          continue
        }
        failed.push(chunk[0])
        i += 1
        if (failed.length >= 20) {
          return { rows, failed: [...failed, ...ids.slice(i)], aborted: res.error.message }
        }
        continue
      }
      rows.push(...(res.data ?? []))
      i += chunk.length
      if (size < FULL_BATCH) size = Math.min(FULL_BATCH, size * 2)
    }
    return { rows, failed, aborted: null }
  }

  /** 首次/每次登入：拉雲端資料合併進本地，補傳本地新增或較新的、並套用別台的刪除 */
  private async initialSync() {
    useSyncStatus.setState({ state: 'syncing' })
    const problems: string[] = []
    this.held = []
    const token = await this.currentToken()
    if (!token) {
      useSyncStatus.setState({
        state: 'problem',
        problems: ['登入狀態失效，這次沒有同步。請重新整理頁面，必要時重新登入。'],
      })
      return
    }

    const pending = await db.outbox.toArray()
    const pendingKeys = new Set(pending.map((p) => markKey(p.table, p.key)))
    const syncedKeys = new Set((await db.syncedKeys.toArray()).map((r) => r.k))

    for (const spec of TABLES) {
      if (this.session === null) return // 同步途中登出
      try {
        if (spec.lww) await this.syncLwwTable(spec, token, pendingKeys, syncedKeys, problems)
        else await this.syncPlainTable(spec, token, pendingKeys, syncedKeys, problems)
      } catch (err) {
        problems.push(`${TABLE_LABEL[spec.name]}：同步時發生錯誤（${(err as Error).message}）`)
      }
    }
    this.notifyStores()
    useSyncStatus.setState({
      state: problems.length > 0 ? 'problem' : 'ok',
      lastSyncedAt: Date.now(),
      problems,
      heldDeletions: this.held.reduce((n, h) => n + h.keys.length, 0),
    })
  }

  /** 有 updatedAt 的表：先比清單，只抓有變動的列 */
  private async syncLwwTable(
    spec: TableSpec,
    token: string,
    pendingKeys: Set<string>,
    syncedKeys: Set<string>,
    problems: string[],
  ) {
    const label = TABLE_LABEL[spec.name]
    const idx = await this.pullIndex(spec, token)
    if ('error' in idx) {
      problems.push(`${label}：雲端清單下載失敗（${idx.error}），這次沒有更新`)
      return
    }
    const table = db.table(spec.name)
    // 只讀主鍵與 updatedAt 索引，不把（可能很大的）內容整批讀進記憶體
    const localUpdated = new Map<string, number>()
    await table.orderBy('updatedAt').eachKey((updatedAt, cursor) => {
      localUpdated.set(String(cursor.primaryKey), Number(updatedAt))
    })
    const localIds = (await table.toCollection().primaryKeys()).map(String)

    const toFetch: string[] = []
    const toPush: string[] = []
    for (const [id, remoteUpdated] of idx.index) {
      if (pendingKeys.has(markKey(spec.name, { id }))) continue // 本地有未推送的修改，交給推送處理
      const local = localUpdated.get(id)
      // local 為 undefined：本地沒有、或本地那筆的 updatedAt 壞了 → 以雲端為準
      if (local === undefined || remoteUpdated > local) toFetch.push(id)
      else if (local > remoteUpdated) toPush.push(id)
    }

    const fetched = await this.fetchFullRows(spec, toFetch, token)
    if (fetched.aborted) {
      problems.push(`${label}：下載中斷（${fetched.aborted}），還有 ${fetched.failed.length} 筆下次再試`)
    } else if (fetched.failed.length > 0) {
      problems.push(`${label}：有 ${fetched.failed.length} 筆下載失敗（內容可能太大），下次會再試`)
    }
    if (fetched.rows.length > 0) {
      await this.applyRemote([spec.name], async () => {
        for (const raw of fetched.rows) {
          const row = stripRemote(raw)
          const local = (await table.get(String(row.id))) as Row | undefined
          // 等下載的期間本地可能剛被編輯過：以較新的為準
          if (local && Number(local.updatedAt) > Number(row.updatedAt)) continue
          await table.put(row)
        }
      })
    }

    const marks = [...idx.index.keys()].map((id) => markKey(spec.name, { id }))
    await db.syncedKeys.bulkPut(marks.map((k) => ({ k })))
    for (const k of marks) syncedKeys.add(k)

    // 本地比雲端新：雲端停在舊版本（例如當時推送失敗、或被別台的舊資料蓋掉），補推上去
    for (const id of toPush) await db.outbox.add({ table: spec.name, op: 'upsert', key: { id } })

    const missing = localIds.filter((id) => !idx.index.has(id))
    await this.settleMissing(
      spec,
      missing.map((id) => ({ id })),
      localIds.length,
      idx.complete,
      pendingKeys,
      syncedKeys,
      problems,
    )
  }

  /** 沒有 updatedAt 的表（列都很小）：整張下載後合併 */
  private async syncPlainTable(
    spec: TableSpec,
    token: string,
    pendingKeys: Set<string>,
    syncedKeys: Set<string>,
    problems: string[],
  ) {
    const label = TABLE_LABEL[spec.name]
    const pulled = await this.pullRows(spec, token)
    if ('error' in pulled) {
      problems.push(`${label}：下載失敗（${pulled.error}），這次沒有更新`)
      return
    }
    const table = db.table(spec.name)
    const remoteKeys = new Set<string>()
    const marks: string[] = []
    await this.applyRemote([spec.name], async () => {
      for (const raw of pulled.rows) {
        const row = stripRemote(raw)
        const key = keyOf(spec, row)
        remoteKeys.add(JSON.stringify(key))
        marks.push(markKey(spec.name, key))
        if (pendingKeys.has(markKey(spec.name, key))) continue // 本地有未推送修改
        await table.put(row)
      }
    })
    await db.syncedKeys.bulkPut(marks.map((k) => ({ k })))
    for (const k of marks) syncedKeys.add(k)

    const localKeys = (await table.toCollection().primaryKeys()).map((pk) => keyFromPrimary(spec, pk))
    const missing = localKeys.filter((key) => !remoteKeys.has(JSON.stringify(key)))
    await this.settleMissing(spec, missing, localKeys.length, pulled.complete, pendingKeys, syncedKeys, problems)
  }

  /** 本地有、雲端沒有的列：分辨「別台刪掉的」與「本地新增的」，並在可信時才刪 */
  private async settleMissing(
    spec: TableSpec,
    missing: Key[],
    localCount: number,
    complete: boolean,
    pendingKeys: Set<string>,
    syncedKeys: Set<string>,
    problems: string[],
  ) {
    const label = TABLE_LABEL[spec.name]
    const { toUpload, toDeleteLocally } = classifyMissing(
      missing,
      (key) => markKey(spec.name, key),
      (mark) => pendingKeys.has(mark),
      (mark) => syncedKeys.has(mark),
    )

    if (toDeleteLocally.length > 0) {
      if (!complete) {
        problems.push(`${label}：雲端清單不完整，這次先不套用別台的刪除`)
      } else if (!deletionLooksSafe(localCount, toDeleteLocally.length)) {
        this.held.push({ spec, keys: toDeleteLocally })
        problems.push(
          `${label}：雲端少了 ${toDeleteLocally.length} 筆（超過這台的一半），為了安全先不跟著刪；` +
            '若確實是在另一台電腦刪的，可以在下方確認套用',
        )
      } else {
        const table = db.table(spec.name)
        await this.applyRemote([spec.name, 'syncedKeys'], async () => {
          for (const key of toDeleteLocally) {
            await table.delete(dexieKey(spec, key))
            await db.syncedKeys.delete(markKey(spec.name, key))
          }
        })
      }
    }
    if (toUpload.length > 0) {
      await db.outbox.bulkAdd(toUpload.map((key) => ({ table: spec.name, op: 'upsert' as const, key })))
    }
  }

  /** 用鍵重新抓雲端的一列並寫進本地（以較新的為準）；抓不到回傳 false */
  private async refetchInto(spec: TableSpec, key: Key, token: string): Promise<boolean> {
    const res = (await supabase
      .from(spec.name)
      .select('*')
      .match(key)
      .setHeader('Authorization', `Bearer ${token}`)) as QueryResult<Row[]>
    const raw = res.data?.[0]
    if (res.error || !raw) return false
    const row = stripRemote(raw)
    const table = db.table(spec.name)
    await this.applyRemote([spec.name, 'syncedKeys'], async () => {
      await db.syncedKeys.put({ k: markKey(spec.name, key) })
      if (spec.lww) {
        const local = (await table.get(dexieKey(spec, key))) as Row | undefined
        if (local && Number(local.updatedAt) > Number(row.updatedAt)) return
      }
      await table.put(row)
    })
    this.notifyStores()
    return true
  }

  // ------------------------------------------------------------ 推送 ----

  /** 依序把 outbox 推上 Supabase；單筆失敗只留下它自己，之後重試 */
  async flush() {
    if (!this.session || (typeof navigator !== 'undefined' && navigator.onLine === false)) return
    if (this.flushing) {
      this.reflush = true // 推送中又有新變更：這輪結束後再推一次
      return
    }
    this.flushing = true
    try {
      do {
        this.reflush = false
        await this.flushOnce()
      } while (this.reflush && this.session)
    } finally {
      this.flushing = false
    }
  }

  private async flushOnce() {
    const token = await this.currentToken()
    if (!token) {
      useSyncStatus.setState({ pending: await db.outbox.count() })
      return
    }
    const entries = await db.outbox.orderBy('seq').toArray()
    let firstError: string | null = null
    for (const entry of entries) {
      const spec = specByName.get(entry.table)
      if (!spec) {
        await db.outbox.delete(entry.seq!)
        continue
      }
      try {
        if (entry.op === 'delete') {
          const res = (await supabase
            .from(spec.name)
            .delete()
            .match(entry.key)
            .setHeader('Authorization', `Bearer ${token}`)) as QueryResult<null>
          if (res.error) throw new Error(res.error.message)
          await db.syncedKeys.delete(markKey(entry.table, entry.key))
        } else {
          const row = (await db.table(spec.name).get(dexieKey(spec, entry.key))) as Row | undefined
          if (row) await this.pushRow(spec, entry.key, row, token)
        }
        await db.outbox.delete(entry.seq!)
      } catch (err) {
        // 保留此筆，下次再試（30 秒後、重新上線、或下次有變更時）
        if (!firstError) firstError = `${TABLE_LABEL[entry.table] ?? entry.table}：${(err as Error).message}`
      }
    }
    useSyncStatus.setState({ pushProblem: firstError, pending: await db.outbox.count() })
    if (firstError) console.warn('[sync] 部分變更稍後重試：', firstError)
  }

  /**
   * 推一列上雲端。有 updatedAt 的表不覆蓋雲端較新的版本：
   * 雲端較新代表別台有更新的修改（例如已經刪除），改把它拉回來，而不是用舊資料蓋掉。
   */
  private async pushRow(spec: TableSpec, key: Key, row: Row, token: string) {
    const payload = { ...row, user_id: this.session!.user.id, client_id: this.clientId }
    const auth = `Bearer ${token}`
    if (!spec.lww) {
      const res = (await supabase
        .from(spec.name)
        .upsert(payload, {
          onConflict: spec.keys.length === 1 ? spec.keys[0] : `user_id,${spec.keys.join(',')}`,
        })
        .setHeader('Authorization', auth)) as QueryResult<null>
      if (res.error) throw new Error(res.error.message)
      await db.syncedKeys.put({ k: markKey(spec.name, key) })
      return
    }

    const updatedAt = Number(row.updatedAt)
    // 1) 雲端那筆不比我新，才更新
    const updated = (await supabase
      .from(spec.name)
      .update(payload)
      .eq('id', String(row.id))
      .lte('updatedAt', updatedAt)
      .select('id')
      .setHeader('Authorization', auth)) as QueryResult<Row[]>
    if (updated.error) throw new Error(updated.error.message)
    if ((updated.data ?? []).length === 0) {
      // 2) 雲端沒有這筆就新增；有的話（代表雲端較新）什麼都不做
      const inserted = (await supabase
        .from(spec.name)
        .upsert(payload, { onConflict: 'id', ignoreDuplicates: true })
        .select('id')
        .setHeader('Authorization', auth)) as QueryResult<Row[]>
      if (inserted.error) throw new Error(inserted.error.message)
      if ((inserted.data ?? []).length === 0) {
        // 3) 雲端較新：拉回來
        await this.refetchInto(spec, key, token)
        return
      }
    }
    await db.syncedKeys.put({ k: markKey(spec.name, key) })
  }

  // ------------------------------------------------------- 即時更新 ----

  private subscribeRealtime() {
    if (this.channel) return
    this.channel = supabase
      .channel('notebook-sync')
      .on('postgres_changes', { event: '*', schema: 'public' }, (payload) => {
        void this.applyRealtime(payload as RealtimePostgresChangesPayload<Row>).catch((err) => {
          console.warn('[sync] 套用即時更新失敗：', err)
        })
      })
      .subscribe()
  }

  /** 處理一筆即時更新（測試會直接呼叫） */
  async applyRealtime(payload: RealtimePostgresChangesPayload<Row>) {
    const spec = specByName.get(payload.table)
    if (!spec || !this.session) return
    const table = db.table(spec.name)

    if (payload.eventType === 'DELETE') {
      const old = payload.old as Row
      if (old.client_id === this.clientId) return
      const key = keyOf(spec, old)
      await this.applyRemote([spec.name, 'syncedKeys'], async () => {
        await table.delete(dexieKey(spec, key))
        await db.syncedKeys.delete(markKey(spec.name, key))
      })
      this.notifyStores()
      return
    }

    const incoming = payload.new as Row
    if (incoming.client_id === this.clientId) return
    const key = keyOf(spec, incoming)

    // 超過大小上限的列只會帶小欄位（卡片內容會被拿掉）：不能直接寫，改抓整列
    const errors = (payload as { errors?: unknown }).errors
    const truncated =
      (Array.isArray(errors) && errors.length > 0) || (spec.name === 'cards' && !('content' in incoming))
    if (truncated) {
      const token = await this.currentToken()
      if (token) await this.refetchInto(spec, key, token)
      return
    }

    const row = stripRemote(incoming)
    let localIsNewer = false
    await this.applyRemote([spec.name, 'syncedKeys'], async () => {
      await db.syncedKeys.put({ k: markKey(spec.name, key) })
      if (spec.lww) {
        const local = (await table.get(dexieKey(spec, key))) as Row | undefined
        if (local && Number(local.updatedAt) > Number(row.updatedAt)) {
          localIsNewer = true
          return
        }
      }
      await table.put(row)
    })
    // 雲端剛被寫成舊版本（例如還沒更新的另一台電腦）：把本地較新的推回去
    if (localIsNewer) await this.queueUpsert(spec.name, key)
    else this.notifyStores()
  }

  /** 遠端變更套用後，讓各 store 重新載入（debounce 合併連續事件） */
  private notifyStores() {
    if (this.notifyTimer) clearTimeout(this.notifyTimer)
    this.notifyTimer = setTimeout(() => {
      void useCardStore.getState().load()
      void useWhiteboardStore.getState().load()
      void useTagStore.getState().load()
      void useJournalStore.getState().load()
      void useFolderStore.getState().load()
      void useBoardNotesStore.getState().load()
    }, 300)
  }
}

export const syncEngine = new SyncEngine()

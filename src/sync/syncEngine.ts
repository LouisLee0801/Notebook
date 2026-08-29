// 雲端同步引擎（Plan A+，docs/development-plans.md）
//
// 策略：Dexie（IndexedDB）維持是 UI 的工作儲存，離線完全可用；
// 本檔把每筆本地變更記進 outbox 佇列推上 Supabase（LWW），
// 並透過 Realtime 訂閱把其他裝置的變更套回本地。
//
// 刪除的傳播：hook 會把刪除記進 outbox 推成遠端 delete；若對方電腦當下沒開著，
// 就靠啟動時的 initialSync —— 每列同步成功後會留下 syncedKeys 印記，
// 「本地有、雲端沒有」時用印記分辨是別台刪掉的（本地跟著刪）還是本地離線新增的（補傳）。
//
// 已知限制（單人量級可接受）：outbox 記的是「鍵」，推送時讀當下整列；
// hook 與 outbox 寫入之間若剛好關閉分頁，該筆變更會等下次啟動的
// 首次同步補傳（僅補「遠端沒有的列」；同鍵較新的本地修改需再編輯一次）。

import type { RealtimePostgresChangesPayload, Session } from '@supabase/supabase-js'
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

function keyOf(spec: TableSpec, row: Row): Record<string, string> {
  return Object.fromEntries(spec.keys.map((k) => [k, String(row[k])]))
}

function dexieKey(spec: TableSpec, key: Record<string, string>): string | string[] {
  return spec.keys.length === 1 ? key[spec.keys[0]] : spec.keys.map((k) => key[k])
}

/** syncedKeys / outbox 共用的字串鍵 */
function markKey(table: string, key: Record<string, string>): string {
  return `${table}:${JSON.stringify(key)}`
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

class SyncEngine {
  private session: Session | null = null
  private clientId = ''
  private hooksRegistered = false
  private applyingRemote = false
  private pendingHookEntries: { table: string; op: 'upsert' | 'delete'; key: Record<string, string> }[] = []
  private hookFlushScheduled = false
  private flushing = false
  private channel: ReturnType<typeof supabase.channel> | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private notifyTimer: ReturnType<typeof setTimeout> | null = null

  /** app 啟動即呼叫：開始把本地變更記進 outbox（未登入也先累積） */
  registerHooks() {
    if (this.hooksRegistered) return
    this.hooksRegistered = true
    this.clientId = getClientId()
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const engine = this
    for (const spec of TABLES) {
      const table = db.table(spec.name)
      table.hook('creating', function (_, obj) {
        engine.queueFromHook(spec, 'upsert', obj as Row)
      })
      table.hook('updating', function (_, __, obj) {
        engine.queueFromHook(spec, 'upsert', obj as Row)
      })
      table.hook('deleting', function (_, obj) {
        engine.queueFromHook(spec, 'delete', obj as Row)
      })
    }
  }

  private queueFromHook(spec: TableSpec, op: 'upsert' | 'delete', row: Row) {
    if (this.applyingRemote) return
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

  async start(session: Session) {
    this.session = session
    this.registerHooks()
    await this.resetMarksOnAccountChange(session)
    window.addEventListener('online', this.onOnline)
    this.timer ??= setInterval(() => void this.flush(), 30_000)
    await this.initialSync()
    this.subscribeRealtime()
    await this.flush()
  }

  stop() {
    this.session = null
    window.removeEventListener('online', this.onOnline)
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.channel) void supabase.removeChannel(this.channel)
    this.channel = null
  }

  private onOnline = () => void this.flush()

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

  /** 一次拉完一張表（Supabase 單次 select 上限 1000 列，一定要分頁，否則會誤判成被刪除） */
  private async pullAll(spec: TableSpec): Promise<{ rows: Row[]; error: string | null }> {
    const PAGE = 1000
    const rows: Row[] = []
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from(spec.name)
        .select('*')
        .order(spec.keys[0], { ascending: true })
        .range(from, from + PAGE - 1)
      if (error) return { rows: [], error: error.message }
      const batch = (data ?? []) as Row[]
      rows.push(...batch)
      if (batch.length < PAGE) return { rows, error: null }
    }
  }

  /** 首次/每次登入：拉全部資料合併進本地，補傳本地新增的、並套用別台的刪除 */
  private async initialSync() {
    const pending = await db.outbox.toArray()
    const pendingKeys = new Set(pending.map((p) => markKey(p.table, p.key)))
    const syncedKeys = new Set((await db.syncedKeys.toArray()).map((r) => r.k))

    for (const spec of TABLES) {
      const { rows: remoteRows, error } = await this.pullAll(spec)
      if (error) {
        // 拉不完整就什麼都不做：半套資料會把還在雲端的列誤判成被刪除
        console.warn(`[sync] pull ${spec.name} 失敗：`, error)
        continue
      }
      const table = db.table(spec.name)
      const remoteKeys = new Set<string>()
      const marks: string[] = []
      this.applyingRemote = true
      try {
        for (const raw of remoteRows) {
          const row = { ...raw }
          delete row.user_id
          delete row.client_id
          const key = keyOf(spec, row)
          remoteKeys.add(JSON.stringify(key))
          marks.push(markKey(spec.name, key))
          if (pendingKeys.has(markKey(spec.name, key))) continue // 本地有未推送修改
          if (spec.lww) {
            const local = (await table.get(dexieKey(spec, key))) as Row | undefined
            if (local && Number(local[spec.lww]) > Number(row[spec.lww])) continue
          }
          await table.put(row)
        }
      } finally {
        this.applyingRemote = false
      }
      await db.syncedKeys.bulkPut(marks.map((k) => ({ k })))
      for (const k of marks) syncedKeys.add(k)

      // 本地有、遠端沒有：可能是別台刪掉的，也可能是本地離線新增還沒上傳
      const locals = (await table.toArray()) as Row[]
      const missing = locals.filter((row) => !remoteKeys.has(JSON.stringify(keyOf(spec, row))))
      const { toUpload, toDeleteLocally } = classifyMissing(
        missing,
        (row) => markKey(spec.name, keyOf(spec, row)),
        (mark) => pendingKeys.has(mark),
        (mark) => syncedKeys.has(mark),
      )

      if (toDeleteLocally.length > 0) {
        this.applyingRemote = true
        try {
          for (const row of toDeleteLocally) {
            const key = keyOf(spec, row)
            await table.delete(dexieKey(spec, key))
            await db.syncedKeys.delete(markKey(spec.name, key))
          }
        } finally {
          this.applyingRemote = false
        }
      }
      if (toUpload.length > 0) {
        await db.outbox.bulkAdd(
          toUpload.map((row) => ({ table: spec.name, op: 'upsert' as const, key: keyOf(spec, row) })),
        )
      }
    }
    this.notifyStores()
  }

  /** 依序把 outbox 推上 Supabase；失敗即停，之後重試 */
  private async flush() {
    if (this.flushing || !this.session || !navigator.onLine) return
    this.flushing = true
    try {
      // 一次取快照逐筆處理：某一筆失敗（例如某張表還沒跑遷移、缺欄位）只留下它自己，
      // 其餘照推，避免單一壞掉的變更卡住整個佇列。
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
            const { error } = await supabase.from(spec.name).delete().match(entry.key)
            if (error) throw error
            await db.syncedKeys.delete(markKey(entry.table, entry.key))
          } else {
            const row = (await db.table(spec.name).get(dexieKey(spec, entry.key))) as Row | undefined
            if (row) {
              const payload = { ...row, user_id: this.session.user.id, client_id: this.clientId }
              const { error } = await supabase.from(spec.name).upsert(payload, {
                onConflict: spec.keys.length === 1 ? spec.keys[0] : `user_id,${spec.keys.join(',')}`,
              })
              if (error) throw error
              // 推上去了才留印記：之後若雲端不見了，就知道是別台刪的
              await db.syncedKeys.put({ k: markKey(entry.table, entry.key) })
            }
          }
          await db.outbox.delete(entry.seq!)
        } catch (err) {
          // 保留此筆，下次再試（30 秒後或重新上線時）
          if (!firstError) firstError = `${entry.table}: ${(err as Error).message}`
        }
      }
      if (firstError) console.warn('[sync] 部分變更稍後重試：', firstError)
    } finally {
      this.flushing = false
    }
  }

  private subscribeRealtime() {
    if (this.channel) return
    this.channel = supabase
      .channel('notebook-sync')
      .on('postgres_changes', { event: '*', schema: 'public' }, (payload) => {
        void this.applyRealtime(payload)
      })
      .subscribe()
  }

  private async applyRealtime(payload: RealtimePostgresChangesPayload<Row>) {
    const spec = specByName.get(payload.table)
    if (!spec) return
    const table = db.table(spec.name)
    this.applyingRemote = true
    try {
      if (payload.eventType === 'DELETE') {
        const old = payload.old as Row
        if (old.client_id === this.clientId) return
        const key = keyOf(spec, old)
        await table.delete(dexieKey(spec, key))
        await db.syncedKeys.delete(markKey(spec.name, key))
      } else {
        const row = { ...(payload.new as Row) }
        if (row.client_id === this.clientId) return
        delete row.user_id
        delete row.client_id
        const key = keyOf(spec, row)
        await db.syncedKeys.put({ k: markKey(spec.name, key) })
        if (spec.lww) {
          const local = (await table.get(dexieKey(spec, key))) as Row | undefined
          if (local && Number(local[spec.lww]) > Number(row[spec.lww])) return
        }
        await table.put(row)
      }
    } finally {
      this.applyingRemote = false
    }
    this.notifyStores()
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

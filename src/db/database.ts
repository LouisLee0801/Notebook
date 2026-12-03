import Dexie, { type EntityTable, type Table } from 'dexie'
import type {
  BoardEdge,
  BoardNote,
  Card,
  CardInstance,
  CardLink,
  CardTag,
  Folder,
  JournalEntry,
  Section,
  Tag,
  Whiteboard,
} from '../types'

// 本地持久化（IndexedDB）。Plan A+ 中此層日後將成為 Supabase 的本地快取，
// UI 一律透過 repository 存取，不直接碰這裡。
export const db = new Dexie('notebook') as Dexie & {
  cards: EntityTable<Card, 'id'>
  whiteboards: EntityTable<Whiteboard, 'id'>
  cardInstances: EntityTable<CardInstance, 'id'>
  boardEdges: EntityTable<BoardEdge, 'id'>
  cardLinks: Table<CardLink, [string, string]> // 複合主鍵 [fromCardId+toCardId]
  journal: EntityTable<JournalEntry, 'date'>
  tags: EntityTable<Tag, 'id'>
  cardTags: Table<CardTag, [string, string]> // 複合主鍵 [cardId+tagId]
  sections: EntityTable<Section, 'id'>
  boardNotes: EntityTable<BoardNote, 'id'>
  folders: EntityTable<Folder, 'id'>
  outbox: EntityTable<OutboxEntry, 'seq'>
  syncedKeys: EntityTable<SyncedKey, 'k'>
  assets: EntityTable<AssetRecord, 'id'>
}

// 待同步佇列：本地變更先記在這，登入且連線時依序推上 Supabase
export interface OutboxEntry {
  seq?: number
  table: string
  op: 'upsert' | 'delete'
  key: Record<string, string>
}

// 「這一列曾經同步成功過」的印記（key 形如 `boardEdges:{"id":"…"}`）。
// 用途：啟動時若某列本地有、雲端沒有，可以分辨是
//   (a) 另一台電腦刪掉了它 → 本地也要刪
//   (b) 本地離線新增、還沒上傳 → 要補傳
// 沒有這個印記的話兩者無法區分，舊版一律當成 (b) 補傳，
// 於是別台刪掉的東西會被這台「復活」，看起來就像刪除沒有同步。
export interface SyncedKey {
  k: string
}

// 圖片與附件的檔案本體（卡片內容裡只留 `asset:<id>` 參照，見 src/assets）。
// 這是本機快取：離線也看得到圖；雲端另有一份（Supabase Storage）。
export interface AssetRecord {
  /** 內容的 SHA-256：同一個檔案在哪台電腦算都一樣 */
  id: string
  data: ArrayBuffer
  mime: string
  size: number
  /** 已確認上傳到哪個帳號的雲端空間；null 代表目前只在這台電腦 */
  uploadedBy: string | null
}

db.version(1).stores({
  cards: 'id, updatedAt, createdAt, deletedAt',
})

db.version(2).stores({
  cards: 'id, updatedAt, createdAt, deletedAt',
  whiteboards: 'id, updatedAt, name',
  cardInstances: 'id, whiteboardId, cardId',
  boardEdges: 'id, whiteboardId, fromInstanceId, toInstanceId',
})

db.version(3).stores({
  cards: 'id, updatedAt, createdAt, deletedAt',
  whiteboards: 'id, updatedAt, name',
  cardInstances: 'id, whiteboardId, cardId',
  boardEdges: 'id, whiteboardId, fromInstanceId, toInstanceId',
  cardLinks: '[fromCardId+toCardId], fromCardId, toCardId',
  journal: 'date, cardId',
})

db.version(4).stores({
  cards: 'id, updatedAt, createdAt, deletedAt',
  whiteboards: 'id, updatedAt, name',
  cardInstances: 'id, whiteboardId, cardId',
  boardEdges: 'id, whiteboardId, fromInstanceId, toInstanceId',
  cardLinks: '[fromCardId+toCardId], fromCardId, toCardId',
  journal: 'date, cardId',
  tags: 'id, name',
  cardTags: '[cardId+tagId], cardId, tagId',
})

db.version(5).stores({
  cards: 'id, updatedAt, createdAt, deletedAt',
  whiteboards: 'id, updatedAt, name',
  cardInstances: 'id, whiteboardId, cardId',
  boardEdges: 'id, whiteboardId, fromInstanceId, toInstanceId',
  cardLinks: '[fromCardId+toCardId], fromCardId, toCardId',
  journal: 'date, cardId',
  tags: 'id, name',
  cardTags: '[cardId+tagId], cardId, tagId',
  sections: 'id, whiteboardId',
  boardNotes: 'id, whiteboardId',
})

db.version(6).stores({
  cards: 'id, updatedAt, createdAt, deletedAt',
  whiteboards: 'id, updatedAt, name',
  cardInstances: 'id, whiteboardId, cardId',
  boardEdges: 'id, whiteboardId, fromInstanceId, toInstanceId',
  cardLinks: '[fromCardId+toCardId], fromCardId, toCardId',
  journal: 'date, cardId',
  tags: 'id, name',
  cardTags: '[cardId+tagId], cardId, tagId',
  sections: 'id, whiteboardId',
  boardNotes: 'id, whiteboardId',
  outbox: '++seq',
})

db.version(7).stores({
  cards: 'id, updatedAt, createdAt, deletedAt, folderId',
  whiteboards: 'id, updatedAt, name',
  cardInstances: 'id, whiteboardId, cardId',
  boardEdges: 'id, whiteboardId, fromInstanceId, toInstanceId',
  cardLinks: '[fromCardId+toCardId], fromCardId, toCardId',
  journal: 'date, cardId',
  tags: 'id, name',
  cardTags: '[cardId+tagId], cardId, tagId',
  sections: 'id, whiteboardId',
  boardNotes: 'id, whiteboardId',
  folders: 'id, updatedAt, name',
  outbox: '++seq',
})

db.version(8).stores({
  cards: 'id, updatedAt, createdAt, deletedAt, folderId',
  whiteboards: 'id, updatedAt, name, folderId',
  cardInstances: 'id, whiteboardId, cardId',
  boardEdges: 'id, whiteboardId, fromInstanceId, toInstanceId',
  cardLinks: '[fromCardId+toCardId], fromCardId, toCardId',
  journal: 'date, cardId',
  tags: 'id, name',
  cardTags: '[cardId+tagId], cardId, tagId',
  sections: 'id, whiteboardId',
  boardNotes: 'id, whiteboardId',
  folders: 'id, updatedAt, name, kind',
  outbox: '++seq',
})

db.version(9).stores({
  cards: 'id, updatedAt, createdAt, deletedAt, folderId',
  whiteboards: 'id, updatedAt, name, folderId',
  cardInstances: 'id, whiteboardId, cardId',
  boardEdges: 'id, whiteboardId, fromInstanceId, toInstanceId',
  cardLinks: '[fromCardId+toCardId], fromCardId, toCardId',
  journal: 'date, cardId',
  tags: 'id, name',
  cardTags: '[cardId+tagId], cardId, tagId',
  sections: 'id, whiteboardId',
  boardNotes: 'id, whiteboardId',
  folders: 'id, updatedAt, name, kind',
  outbox: '++seq',
  syncedKeys: 'k',
})

db.version(10).stores({
  cards: 'id, updatedAt, createdAt, deletedAt, folderId',
  whiteboards: 'id, updatedAt, name, folderId',
  cardInstances: 'id, whiteboardId, cardId',
  boardEdges: 'id, whiteboardId, fromInstanceId, toInstanceId',
  cardLinks: '[fromCardId+toCardId], fromCardId, toCardId',
  journal: 'date, cardId',
  tags: 'id, name',
  cardTags: '[cardId+tagId], cardId, tagId',
  sections: 'id, whiteboardId',
  boardNotes: 'id, whiteboardId',
  folders: 'id, updatedAt, name, kind',
  outbox: '++seq',
  syncedKeys: 'k',
  assets: 'id',
})

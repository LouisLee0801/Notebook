import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../db/database'
import { createEmptyCard } from '../types'
import { decodeDataUrl, sha256Hex } from '../assets/assetRefs'
import { loadLocalAsset, saveLocalAsset } from '../assets/assetStore'
import { BACKUP_TABLES, createBackup, parseBackup, restoreBackup, summarize } from './backup'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='

async function clearAll() {
  for (const name of BACKUP_TABLES) await db.table(name).clear()
  await db.assets.clear()
}

/** 建一份涵蓋所有表的小資料庫，回傳圖片的 id */
async function seed(): Promise<string> {
  const file = decodeDataUrl(PNG)
  const assetId = await sha256Hex(file.bytes)
  await saveLocalAsset(assetId, file.bytes, file.mime, 'user-1')

  await db.cards.bulkAdd([
    {
      ...createEmptyCard(1000),
      id: 'c1',
      title: 'HVDC',
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: '內文' }] },
          { type: 'image', attrs: { src: `asset:${assetId}` } },
        ],
      },
    },
    { ...createEmptyCard(2000), id: 'c2', title: '換流站' },
    { ...createEmptyCard(3000), id: 'c3', title: '已刪除', deletedAt: 3500 },
  ])
  await db.whiteboards.add({ id: 'b1', name: '研究', createdAt: 1, updatedAt: 1500, folderId: null } as never)
  await db.cardInstances.bulkAdd([
    { id: 'i1', whiteboardId: 'b1', cardId: 'c1', x: 10, y: 20, width: 280, height: 0, color: 'blue', sectionId: null, collapsed: true },
    { id: 'i2', whiteboardId: 'b1', cardId: 'c2', x: 400, y: 20, width: 280, height: 0, color: null, sectionId: null, collapsed: false },
  ])
  await db.boardEdges.add({ id: 'e1', whiteboardId: 'b1', fromInstanceId: 'i1', toInstanceId: 'i2', label: '需要', arrow: 'forward' })
  await db.sections.add({ id: 's1', whiteboardId: 'b1', name: '區域', x: 0, y: 0, width: 800, height: 400 } as never)
  await db.boardNotes.add({ id: 'n1', whiteboardId: 'b1', text: '<p>便利貼</p>', x: 5, y: 5, width: 200, height: 200 })
  await db.tags.add({ id: 't1', name: '電力' } as never)
  await db.cardTags.add({ cardId: 'c1', tagId: 't1', values: {}, sortOrder: 1 } as never)
  await db.cardLinks.add({ fromCardId: 'c1', toCardId: 'c2' } as never)
  await db.journal.add({ date: '2026-01-01', cardId: 'c2' })
  await db.folders.add({ id: 'f1', name: '資料夾', kind: 'card', createdAt: 1, updatedAt: 1200 } as never)
  return assetId
}

async function snapshot() {
  const out: Record<string, unknown[]> = {}
  for (const name of BACKUP_TABLES) out[name] = await db.table(name).toArray()
  return out
}

/** 比對時忽略 updatedAt（還原會把它改成現在） */
const withoutUpdatedAt = (snap: Record<string, unknown[]>) =>
  JSON.parse(JSON.stringify(snap, (key, value) => (key === 'updatedAt' ? undefined : value)))

beforeEach(clearAll)

describe('匯出', () => {
  it('包含全部資料表與圖片本體', async () => {
    const assetId = await seed()
    const { backup, missingAssets } = await createBackup(new Date('2026-12-03T00:00:00Z'))
    expect(backup.format).toBe('notebook-backup')
    expect(backup.exportedAt).toBe('2026-12-03T00:00:00.000Z')
    for (const name of BACKUP_TABLES) expect(backup.tables[name].length).toBeGreaterThan(0)
    expect(backup.assets[assetId]).toBe(PNG)
    expect(missingAssets).toEqual([])
    expect(summarize(backup)).toEqual({ cards: 2, boards: 1, tags: 1, assets: 1 }) // 垃圾桶裡的不計入張數
  })

  it('拿不到本體的圖片會列出來，不會默默漏掉', async () => {
    await seed()
    await db.assets.clear()
    const { backup, missingAssets } = await createBackup()
    expect(Object.keys(backup.assets)).toEqual([])
    expect(missingAssets).toHaveLength(1)
  })
})

describe('還原', () => {
  it('清空後還原：卡片、白板排版、連線、便利貼、標籤、日誌、圖片全部回來', async () => {
    const assetId = await seed()
    const before = await snapshot()
    const text = JSON.stringify((await createBackup()).backup)

    await clearAll()
    await restoreBackup(parseBackup(text), 50_000)

    expect(withoutUpdatedAt(await snapshot())).toEqual(withoutUpdatedAt(before))
    // 白板上的位置、顏色、收合狀態、連線標籤都在
    expect(await db.cardInstances.get('i1')).toMatchObject({ x: 10, y: 20, color: 'blue', collapsed: true })
    expect((await db.boardEdges.get('e1'))?.label).toBe('需要')
    // 圖片本體回到本機，等登入後補傳
    expect((await loadLocalAsset(assetId))?.uploadedBy).toBeNull()
  })

  it('還原後的內容算是最新的（別台電腦才會跟著回到這個版本），且先後順序不變', async () => {
    await seed()
    const backup = (await createBackup()).backup
    await restoreBackup(backup, 50_000)
    const cards = await db.cards.orderBy('updatedAt').toArray()
    expect(cards.map((c) => c.id)).toEqual(['c1', 'c2', 'c3'])
    expect(cards.every((c) => c.updatedAt > 40_000 && c.updatedAt <= 50_000)).toBe(true)
  })

  it('備份之後改壞的內容會回到備份當時的樣子', async () => {
    await seed()
    const backup = (await createBackup()).backup
    await db.cards.update('c1', { title: '被改壞了', updatedAt: 9000 })
    await db.boardEdges.delete('e1')
    await restoreBackup(backup, 50_000)
    expect((await db.cards.get('c1'))?.title).toBe('HVDC')
    expect(await db.boardEdges.get('e1')).toBeTruthy()
  })

  it('備份之後才新增的東西不會被刪掉', async () => {
    await seed()
    const backup = (await createBackup()).backup
    await db.cards.add({ ...createEmptyCard(8000), id: 'new', title: '之後才寫的' })
    await restoreBackup(backup, 50_000)
    expect((await db.cards.get('new'))?.title).toBe('之後才寫的')
  })
})

describe('檢查備份檔', () => {
  it('不是 JSON', () => {
    expect(() => parseBackup('這不是 JSON')).toThrow('不是備份檔')
  })

  it('別的程式的 JSON', () => {
    expect(() => parseBackup('{"hello":1}')).toThrow('不是 Notebook 的備份檔')
  })

  it('較新版本匯出的備份：拒絕並提示更新', () => {
    expect(() => parseBackup(JSON.stringify({ format: 'notebook-backup', version: 99, tables: {} }))).toThrow('較新版本')
  })

  it('資料表格式不對', () => {
    expect(() => parseBackup(JSON.stringify({ format: 'notebook-backup', version: 1, tables: { cards: 'x' } }))).toThrow('格式不對')
  })

  it('缺少的資料表視為空的（舊版備份沒有後來才加的表）', () => {
    const parsed = parseBackup(JSON.stringify({ format: 'notebook-backup', version: 1, tables: { cards: [] } }))
    expect(parsed.tables.folders).toEqual([])
    expect(parsed.assets).toEqual({})
  })
})

import { db } from '../db/database'
import { collectAssetIds, decodeDataUrl } from '../assets/assetRefs'
import { assetAsDataUrl, loadLocalAsset, saveLocalAsset } from '../assets/assetStore'

// 完整備份：一個檔案帶走全部——卡片、白板的排版與連線、便利貼、區域、
// 標籤、日誌、資料夾，以及圖片與附件。
// （Markdown 匯出只有卡片文字，白板怎麼擺、誰連到誰都不在裡面。）

export const BACKUP_FORMAT = 'notebook-backup'
export const BACKUP_VERSION = 1

/** 備份涵蓋的資料表（同步佇列、同步印記這類裝置自己的狀態不備份） */
export const BACKUP_TABLES = [
  'cards',
  'whiteboards',
  'cardInstances',
  'boardEdges',
  'sections',
  'boardNotes',
  'tags',
  'cardTags',
  'cardLinks',
  'journal',
  'folders',
] as const
export type BackupTable = (typeof BACKUP_TABLES)[number]

/** 有 updatedAt、跨裝置以「較新者為準」的表 */
const LWW_TABLES: BackupTable[] = ['cards', 'whiteboards', 'folders']

type Row = Record<string, unknown>

export interface BackupFile {
  format: typeof BACKUP_FORMAT
  version: number
  exportedAt: string
  tables: Record<BackupTable, Row[]>
  /** 圖片與附件本體：檔案 id → data URL */
  assets: Record<string, string>
}

export interface BackupResult {
  backup: BackupFile
  /** 卡片有引用、但目前拿不到本體的檔案（離線且這台電腦沒看過） */
  missingAssets: string[]
}

export async function createBackup(now = new Date()): Promise<BackupResult> {
  const tables = {} as Record<BackupTable, Row[]>
  for (const name of BACKUP_TABLES) tables[name] = (await db.table(name).toArray()) as Row[]

  const ids = new Set<string>()
  for (const card of tables.cards) for (const id of collectAssetIds(card.content)) ids.add(id)
  const assets: Record<string, string> = {}
  const missingAssets: string[] = []
  for (const id of ids) {
    const dataUrl = await assetAsDataUrl(id)
    if (dataUrl) assets[id] = dataUrl
    else missingAssets.push(id)
  }

  return {
    backup: { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: now.toISOString(), tables, assets },
    missingAssets,
  }
}

/** 讀入備份檔的文字並檢查格式；不是這個 App 的備份就丟出說明原因的錯誤 */
export function parseBackup(text: string): BackupFile {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('這不是備份檔（內容不是 JSON）')
  }
  const file = data as Partial<BackupFile> | null
  if (!file || file.format !== BACKUP_FORMAT) throw new Error('這不是 Notebook 的備份檔')
  if (typeof file.version !== 'number' || file.version > BACKUP_VERSION) {
    throw new Error('這份備份是較新版本的 App 匯出的，請先更新 App 再還原')
  }
  if (!file.tables || typeof file.tables !== 'object') throw new Error('備份檔內容不完整（缺少資料）')
  const tables = {} as Record<BackupTable, Row[]>
  for (const name of BACKUP_TABLES) {
    const rows = (file.tables as Record<string, unknown>)[name]
    if (rows !== undefined && !Array.isArray(rows)) throw new Error(`備份檔內容不完整（${name} 格式不對）`)
    tables[name] = (rows as Row[] | undefined) ?? []
  }
  return {
    format: BACKUP_FORMAT,
    version: file.version,
    exportedAt: typeof file.exportedAt === 'string' ? file.exportedAt : '',
    tables,
    assets: file.assets && typeof file.assets === 'object' ? file.assets : {},
  }
}

/** 備份檔裡有些什麼（還原前給人確認用） */
export function summarize(backup: BackupFile): { cards: number; boards: number; tags: number; assets: number } {
  return {
    cards: backup.tables.cards.filter((c) => c.deletedAt == null).length,
    boards: backup.tables.whiteboards.length,
    tags: backup.tables.tags.length,
    assets: Object.keys(backup.assets).length,
  }
}

/**
 * 還原：備份裡的每一筆都回到備份當時的內容；備份之後才新增的東西不動（不會刪除任何資料）。
 *
 * 有 updatedAt 的表會把時間改成現在（並保持原本的先後順序）：
 * 跨裝置同步是「較新者為準」，還原回來的內容必須是最新的，別台電腦才會跟著回到這個版本，
 * 否則只有這台電腦還原、其他裝置還停在舊狀態。
 */
export async function restoreBackup(backup: BackupFile, now = Date.now()): Promise<void> {
  // 先把檔案本體放回本機，卡片還原後才顯示得出圖
  for (const [id, dataUrl] of Object.entries(backup.assets)) {
    if (await loadLocalAsset(id)) continue
    try {
      const file = decodeDataUrl(dataUrl)
      // uploadedBy 留空：登入後會自動補傳到目前帳號的雲端空間
      await saveLocalAsset(id, file.bytes, file.mime, null)
    } catch {
      // 單一檔案壞掉不影響其餘資料的還原
    }
  }

  await db.transaction('rw', BACKUP_TABLES.map((name) => db.table(name)), async () => {
    for (const name of BACKUP_TABLES) {
      let rows = backup.tables[name]
      if (rows.length === 0) continue
      if (LWW_TABLES.includes(name)) {
        const ordered = [...rows].sort((a, b) => Number(a.updatedAt ?? 0) - Number(b.updatedAt ?? 0))
        rows = ordered.map((row, i) => ({ ...row, updatedAt: now - (ordered.length - 1 - i) }))
      }
      await db.table(name).bulkPut(rows)
    }
  })
}

export function backupFilename(now = new Date(), prefix = 'notebook-backup'): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`
  return `${prefix}-${stamp}.json`
}

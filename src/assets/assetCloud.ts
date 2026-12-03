import { supabase } from '../sync/supabaseClient'
import type { DecodedFile } from './assetRefs'

// 雲端儲存空間（Supabase Storage）的薄包裝。
// 路徑是 `<使用者 id>/<檔案 id>`；資料庫端的政策只允許每個人存取自己的資料夾
// （見 supabase/migrations/007_asset_storage.sql）。

export const ASSET_BUCKET = 'assets'

const pathOf = (userId: string, id: string) => `${userId}/${id}`

interface StorageErrorLike {
  message?: string
  statusCode?: string | number
  status?: number
}

function describe(error: unknown): string {
  const e = error as StorageErrorLike
  return e?.message ?? String(error)
}

/** 檔案已經在雲端（內容定址，同名就是同一份）→ 視為成功 */
function isDuplicate(error: unknown): boolean {
  const e = error as StorageErrorLike
  return String(e?.statusCode ?? e?.status ?? '') === '409' || /already exists|duplicate/i.test(e?.message ?? '')
}

/** 儲存空間還沒建好、或政策沒設定：不是暫時性的錯，重試也沒用 */
export function isSetupProblem(message: string): boolean {
  return /bucket not found|row-level security|not authorized|unauthorized|permission/i.test(message)
}

/** 上傳；已存在視為成功。失敗時丟出帶原因的 Error */
export async function uploadAsset(userId: string, id: string, file: DecodedFile): Promise<void> {
  const body = new Blob([file.bytes as BlobPart], { type: file.mime })
  const { error } = await supabase.storage
    .from(ASSET_BUCKET)
    .upload(pathOf(userId, id), body, { contentType: file.mime, upsert: false })
  if (error && !isDuplicate(error)) throw new Error(describe(error))
}

/** 下載；雲端沒有或抓不到都丟出 Error（呼叫端自行決定要不要當成「沒有」） */
export async function downloadAsset(userId: string, id: string): Promise<DecodedFile> {
  const { data, error } = await supabase.storage.from(ASSET_BUCKET).download(pathOf(userId, id))
  if (error || !data) throw new Error(error ? describe(error) : '下載失敗')
  return { bytes: new Uint8Array(await data.arrayBuffer()), mime: data.type || 'application/octet-stream' }
}

import { backupFilename, createBackup } from './backup'

function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  // 稍後再回收，避免有些瀏覽器還沒開始下載網址就失效
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** 匯出一份完整備份並下載；回傳拿不到本體的圖片數 */
export async function exportBackup(prefix?: string): Promise<number> {
  const { backup, missingAssets } = await createBackup()
  downloadJson(backupFilename(new Date(), prefix), backup)
  return missingAssets.length
}

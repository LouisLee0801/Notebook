/** 檔案大小的顯示文字（附件節點用），例如「 · 1.2 MB」；0 回傳空字串 */
export function formatSize(bytes: number): string {
  if (!bytes) return ''
  if (bytes < 1024) return ` · ${bytes} B`
  if (bytes < 1024 * 1024) return ` · ${(bytes / 1024).toFixed(0)} KB`
  return ` · ${(bytes / 1024 / 1024).toFixed(1)} MB`
}

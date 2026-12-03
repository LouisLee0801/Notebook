import { useRef, useState } from 'react'
import { parseBackup, restoreBackup, summarize } from '../backup/backup'
import { exportBackup } from '../backup/exportBackup'
import { useCardStore } from '../store/useCardStore'
import { useWhiteboardStore } from '../store/useWhiteboardStore'
import { useTagStore } from '../store/useTagStore'
import { useJournalStore } from '../store/useJournalStore'
import { useFolderStore } from '../store/useFolderStore'
import { useBoardNotesStore } from '../store/useBoardNotesStore'
import { useInstanceStore } from '../store/useInstanceStore'

async function reloadEverything(): Promise<void> {
  await Promise.all([
    useCardStore.getState().load(),
    useWhiteboardStore.getState().load(),
    useTagStore.getState().load(),
    useJournalStore.getState().load(),
    useFolderStore.getState().load(),
    useBoardNotesStore.getState().load(),
    useInstanceStore.getState().load(),
  ])
}

// 完整備份與還原：一個檔案帶走全部（含白板排版、連線與圖片）。
// 沒登入的離線使用者資料只在這台電腦，更需要它，所以不論是否登入都顯示。
export function BackupSection() {
  const fileRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const handleExport = async () => {
    setBusy(true)
    setMsg(null)
    try {
      const missing = await exportBackup()
      setMsg(
        missing > 0
          ? {
              ok: false,
              text: `備份已下載，但有 ${missing} 個圖片／附件目前拿不到本體，沒有包含在內。請連上網路並登入後再匯出一次。`,
            }
          : { ok: true, text: '備份已下載。請把檔案收在這台電腦以外的地方。' },
      )
    } catch (err) {
      setMsg({ ok: false, text: `匯出失敗：${(err as Error).message}` })
    } finally {
      setBusy(false)
    }
  }

  const handleRestore = async (file: File) => {
    setBusy(true)
    setMsg(null)
    try {
      const backup = parseBackup(await file.text())
      const s = summarize(backup)
      const when = backup.exportedAt ? new Date(backup.exportedAt).toLocaleString('zh-TW') : '未知時間'
      const ok = window.confirm(
        `這份備份建立於 ${when}，內含 ${s.cards} 張卡片、${s.boards} 塊白板、${s.tags} 個標籤、${s.assets} 個圖片／附件。\n\n` +
          '還原後：\n' +
          '・備份裡有的項目會回到備份當時的內容\n' +
          '・備份之後才新增的項目不受影響（不會刪除任何資料）\n' +
          '・還原前會先自動下載一份「目前狀態」的備份，以防萬一\n\n' +
          '確定要還原嗎？',
      )
      if (!ok) return
      await exportBackup('notebook-before-restore')
      await restoreBackup(backup)
      await reloadEverything()
      setMsg({ ok: true, text: `已還原 ${s.cards} 張卡片、${s.boards} 塊白板。登入中的話會自動同步到其他裝置。` })
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message })
    } finally {
      setBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  return (
    <section className="mb-8 rounded-xl border border-gray-200 bg-white p-5" data-backup>
      <h2 className="mb-3 text-sm font-semibold text-gray-500">完整備份</h2>
      <p className="mb-3 text-sm leading-relaxed text-gray-600">
        把全部資料存成一個檔案：卡片、白板的排版與連線、便利貼、標籤、日誌，以及圖片與附件。
        （「匯出 Markdown」只有卡片文字，白板怎麼擺並不在裡面。）
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleExport()}
          className="rounded-md bg-gray-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-40"
        >
          {busy ? '處理中…' : '匯出完整備份'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
          className="rounded-md border border-gray-300 px-4 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-40"
        >
          從備份還原…
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          aria-label="選擇備份檔"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void handleRestore(file)
          }}
        />
      </div>
      {msg && (
        <p className={`mt-3 text-sm leading-relaxed ${msg.ok ? 'text-green-700' : 'text-amber-700'}`} role="status">
          {msg.text}
        </p>
      )}
    </section>
  )
}

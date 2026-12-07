import { useState } from 'react'
import { syncEngine, useSyncStatus } from '../sync/syncEngine'

function formatTime(ts: number | null): string {
  if (!ts) return '尚未完成'
  return new Date(ts).toLocaleString('zh-TW', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

// 同步狀態：讓人看得出「有沒有在同步、最近一次是否完整」，出狀況時看得到原因。
// 同步是背景在跑的，沒有這一塊的話，「另一台電腦的卡片沒過來」只能靠猜。
export function SyncStatusSection() {
  const status = useSyncStatus()
  const [busy, setBusy] = useState(false)

  const hasProblem = status.state === 'problem' || status.pushProblem !== null
  const headline =
    status.state === 'syncing' || busy
      ? '同步中…'
      : hasProblem
        ? '最近一次同步有狀況（下方是原因；多半會在下次同步時自動恢復）'
        : status.state === 'ok'
          ? '正常：這台電腦已和雲端一致'
          : '尚未開始同步'

  return (
    <section className="mb-8 rounded-xl border border-gray-200 bg-white p-5" data-sync-status={status.state}>
      <h2 className="mb-3 text-sm font-semibold text-gray-500">同步狀態</h2>
      <p className={`text-sm leading-relaxed ${hasProblem ? 'text-amber-700' : 'text-gray-700'}`}>{headline}</p>
      <dl className="mt-3 space-y-1 text-xs text-gray-500">
        <div className="flex justify-between gap-4">
          <dt>上次完整同步</dt>
          <dd>{formatTime(status.lastSyncedAt)}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt>等待上傳的變更</dt>
          <dd>{status.pending} 筆</dd>
        </div>
      </dl>
      {(status.problems.length > 0 || status.pushProblem) && (
        <ul className="mt-3 list-disc space-y-1 pl-5 text-xs leading-relaxed text-amber-700" data-sync-problems>
          {status.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
          {status.pushProblem && <li>上傳暫時失敗，會自動重試：{status.pushProblem}</li>}
        </ul>
      )}
      {status.heldDeletions > 0 && (
        <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-800" data-held-deletions>
          <p>
            雲端少了 {status.heldDeletions} 筆資料，像是在另一台電腦一次刪掉的（例如刪除整塊白板、清空垃圾桶）。
            一次刪這麼多也可能是下載出了問題，所以這台電腦先沒有跟著刪。
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (
                !window.confirm(
                  `確定這 ${status.heldDeletions} 筆是你在另一台電腦刪掉的嗎？\n確認後這台電腦也會刪除它們。`,
                )
              )
                return
              setBusy(true)
              void syncEngine.applyHeldDeletions().finally(() => setBusy(false))
            }}
            className="mt-2 rounded-md border border-amber-300 bg-white px-3 py-1 text-xs text-amber-800 hover:bg-amber-100 disabled:opacity-40"
          >
            確實是我刪的，這台也跟著刪
          </button>
        </div>
      )}
      <button
        type="button"
        disabled={busy || status.state === 'syncing' || status.state === 'off'}
        onClick={() => {
          setBusy(true)
          void syncEngine.syncNow().finally(() => setBusy(false))
        }}
        className="mt-3 rounded-md border border-gray-300 px-3 py-1 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-40"
      >
        {busy ? '同步中…' : '立即同步'}
      </button>
    </section>
  )
}

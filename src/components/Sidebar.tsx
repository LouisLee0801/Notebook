import { useEffect, useMemo, useState } from 'react'
import type { Card, Folder, Whiteboard } from '../types'
import { useCardStore } from '../store/useCardStore'
import { goBack, useWhiteboardStore } from '../store/useWhiteboardStore'
import { useJournalStore } from '../store/useJournalStore'
import { useTagStore } from '../store/useTagStore'
import { useFolderStore } from '../store/useFolderStore'
import { useBoardNotesStore } from '../store/useBoardNotesStore'
import { isLibraryDeleteTarget } from './deleteGuard'
import { lastPointerTarget } from './lastPointer'
import { useSyncStatus } from '../sync/syncEngine'
import { useCardSelectionStore } from '../store/useCardSelectionStore'
import { useAuthStore } from '../store/useAuthStore'
import { syncConfigured } from '../sync/supabaseClient'
import { tagColor } from './tagColors'
import { stripHtml } from '../editor/text'
import { useInstanceStore } from '../store/useInstanceStore'
import { locateCards } from '../search/boardSearch'

const CARD_DND = 'application/x-notebook-card' // 單張（白板上板用）
const CARD_MULTI_DND = 'application/x-notebook-cards' // 多張（資料夾批量移動用，逗號分隔）
const BOARD_DND = 'application/x-notebook-board' // 白板（拖進白板資料夾用，#1）


function AccountRow() {
  const session = useAuthStore((s) => s.session)
  const unskip = useAuthStore((s) => s.unskip)
  const openAccount = useWhiteboardStore((s) => s.openAccount)
  // 同步出狀況時在這裡提示，點了到「帳號」頁看原因
  const syncState = useSyncStatus((s) => s.state)
  const syncTrouble = useSyncStatus((s) => s.state === 'problem' || s.pushProblem !== null)

  return (
    <div className="flex items-center justify-between gap-2 border-t border-gray-200 px-4 py-2">
      {session ? (
        <>
          <button
            type="button"
            onClick={openAccount}
            className="min-w-0 flex-1 truncate text-left text-[11px] text-gray-500 hover:text-gray-800"
            title={`${session.user.email}（點擊管理帳號）`}
          >
            ☁️ {session.user.email}
          </button>
          <button
            type="button"
            onClick={openAccount}
            data-sync-indicator={syncTrouble ? 'problem' : syncState}
            title={syncTrouble ? '同步有狀況，點擊查看原因' : '管理帳號與同步'}
            className={`shrink-0 text-[11px] ${
              syncTrouble ? 'text-amber-600 hover:text-amber-800' : 'text-gray-400 hover:text-gray-700'
            }`}
          >
            {syncTrouble ? '⚠ 同步有狀況' : syncState === 'syncing' ? '同步中…' : '管理'}
          </button>
        </>
      ) : (
        <>
          <span className="text-[11px] text-gray-400">尚未同步（離線模式）</span>
          <button
            type="button"
            onClick={unskip}
            className="shrink-0 text-[11px] text-blue-500 hover:text-blue-700"
          >
            登入同步
          </button>
        </>
      )}
    </div>
  )
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-TW', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function CardItem({ card }: { card: Card }) {
  const selectedId = useCardStore((s) => s.selectedId)
  const deleteCard = useCardStore((s) => s.deleteCard)
  const view = useWhiteboardStore((s) => s.view)
  const openCardInLibrary = useWhiteboardStore((s) => s.openCard)
  const multiSelected = useCardSelectionStore((s) => s.selected.has(card.id))
  const toggle = useCardSelectionStore((s) => s.toggle)
  const replace = useCardSelectionStore((s) => s.replace)
  const clearSel = useCardSelectionStore((s) => s.clear)

  return (
    <li className="group relative">
      <button
        type="button"
        draggable
        onDragStart={(e) => {
          // 拖的是已多選集合中的一張 → 帶整批；否則只帶這張（並把選取設為這張）
          const sel = useCardSelectionStore.getState().selected
          const ids = sel.has(card.id) && sel.size > 1 ? [...sel] : [card.id]
          if (!sel.has(card.id)) replace([card.id])
          e.dataTransfer.setData(CARD_DND, card.id) // 白板上板取單張
          e.dataTransfer.setData(CARD_MULTI_DND, ids.join(','))
          e.dataTransfer.effectAllowed = 'copyMove'
        }}
        onClick={(e) => {
          // Ctrl/⌘ 點選 → 加入/移除多選；一般點選 → 開卡並清空多選
          if (e.metaKey || e.ctrlKey) {
            toggle(card.id)
            return
          }
          clearSel()
          openCardInLibrary(card.id)
        }}
        className={`block w-full cursor-grab rounded-md px-3 py-2 text-left hover:bg-gray-200 ${
          multiSelected
            ? 'bg-blue-100 ring-1 ring-blue-300'
            : view.type === 'library' && card.id === selectedId
              ? 'bg-gray-200'
              : ''
        }`}
      >
        <span className="block truncate pr-6 text-sm font-medium text-gray-800">
          {card.title || '未命名卡片'}
        </span>
        <span className="block text-xs text-gray-400">{formatTime(card.updatedAt)}</span>
      </button>
      <button
        type="button"
        aria-label="刪除卡片"
        onClick={() => {
          if (window.confirm('要刪除這張卡片嗎？（會移到垃圾桶）')) void deleteCard(card.id)
        }}
        className="absolute top-2 right-2 hidden rounded px-1.5 text-xs text-gray-400 hover:bg-gray-300 hover:text-gray-700 group-hover:block"
      >
        ✕
      </button>
    </li>
  )
}

// 可拖入卡片的容器：拖曳卡片放進來會設定其 folderId
function DropZone({
  folderId,
  className = '',
  children,
}: {
  folderId: string | null
  className?: string
  children: React.ReactNode
}) {
  const [over, setOver] = useState(false)
  const moveCardsToFolder = useCardStore((s) => s.moveCardsToFolder)
  const clearSel = useCardSelectionStore((s) => s.clear)

  return (
    <div
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(CARD_DND)) {
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          setOver(true)
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        const multi = e.dataTransfer.getData(CARD_MULTI_DND)
        const ids = multi ? multi.split(',').filter(Boolean) : [e.dataTransfer.getData(CARD_DND)].filter(Boolean)
        setOver(false)
        if (ids.length) {
          e.preventDefault()
          void moveCardsToFolder(ids, folderId)
          clearSel()
        }
      }}
      className={`${className} ${over ? 'rounded-md bg-blue-50 ring-1 ring-blue-300' : ''}`}
    >
      {children}
    </div>
  )
}

function FolderGroup({ folder, cards }: { folder: Folder; cards: Card[] }) {
  // 展開/收合存在資料夾本身，換電腦也保留
  const open = !folder.collapsed
  const setFolderCollapsed = useFolderStore((s) => s.setFolderCollapsed)
  const renameFolder = useFolderStore((s) => s.renameFolder)
  const deleteFolder = useFolderStore((s) => s.deleteFolder)
  const createCard = useCardStore((s) => s.createCard)
  const openLibrary = useWhiteboardStore((s) => s.openLibrary)

  return (
    <DropZone folderId={folder.id} className="mb-0.5">
      <div className="group flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-gray-100">
        <button
          type="button"
          aria-label={`${open ? '收合' : '展開'}資料夾 ${folder.name}`}
          onClick={() => void setFolderCollapsed(folder.id, open, 'card')}
          className="flex min-w-0 flex-1 items-center gap-1 text-left text-sm text-gray-700"
        >
          <span className="w-3 shrink-0 text-xs text-gray-400">{open ? '▾' : '▸'}</span>
          <span>📁</span>
          <span className="truncate">{folder.name}</span>
          <span className="text-xs text-gray-400">{cards.length}</span>
        </button>
        <button
          type="button"
          aria-label={`在 ${folder.name} 新增卡片`}
          onClick={() => {
            openLibrary()
            void createCard(folder.id)
          }}
          className="hidden shrink-0 rounded px-1 text-xs text-gray-400 hover:bg-gray-200 hover:text-gray-700 group-hover:block"
        >
          ＋
        </button>
        <button
          type="button"
          aria-label={`重新命名資料夾 ${folder.name}`}
          onClick={() => {
            const name = window.prompt('資料夾名稱', folder.name)
            if (name?.trim()) void renameFolder(folder.id, name.trim())
          }}
          className="hidden shrink-0 rounded px-1 text-xs text-gray-400 hover:bg-gray-200 hover:text-gray-700 group-hover:block"
        >
          ✎
        </button>
        <button
          type="button"
          aria-label={`刪除資料夾 ${folder.name}`}
          onClick={() => {
            if (window.confirm(`刪除資料夾「${folder.name}」？裡面的卡片會移到未分類。`))
              void deleteFolder(folder.id)
          }}
          className="hidden shrink-0 rounded px-1 text-xs text-gray-400 hover:bg-gray-200 hover:text-red-500 group-hover:block"
        >
          ✕
        </button>
      </div>
      {open && (
        <ul className="ml-3 border-l border-gray-200 pl-1">
          {cards.length === 0 && (
            <li className="px-2 py-1 text-[11px] text-gray-300">拖曳卡片到這裡</li>
          )}
          {cards.map((card) => (
            <CardItem key={card.id} card={card} />
          ))}
        </ul>
      )}
    </DropZone>
  )
}

// ---- 白板資料夾（#1）----

// 單一白板列（可拖曳到資料夾）
function BoardItem({ board }: { board: Whiteboard }) {
  const view = useWhiteboardStore((s) => s.view)
  const openBoard = useWhiteboardStore((s) => s.openBoard)
  const renameBoard = useWhiteboardStore((s) => s.renameBoard)
  const deleteBoard = useWhiteboardStore((s) => s.deleteBoard)

  return (
    <li className="group relative">
      <button
        type="button"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(BOARD_DND, board.id)
          e.dataTransfer.effectAllowed = 'move'
        }}
        onClick={() => openBoard(board.id)}
        onDoubleClick={() => {
          const name = window.prompt('白板名稱', board.name)
          if (name?.trim()) void renameBoard(board.id, name.trim())
        }}
        className={`block w-full cursor-grab truncate rounded-md px-3 py-1.5 pr-7 text-left text-sm text-gray-800 hover:bg-gray-200 ${
          view.type === 'board' && view.boardId === board.id ? 'bg-gray-200 font-medium' : ''
        }`}
      >
        <span className="board-icon">▦</span> {board.name}
      </button>
      <button
        type="button"
        aria-label="刪除白板"
        onClick={() => {
          if (window.confirm(`要刪除白板「${board.name}」嗎？卡片會保留在卡片庫。`))
            void deleteBoard(board.id)
        }}
        className="absolute top-1.5 right-1.5 hidden rounded px-1.5 text-xs text-gray-400 hover:bg-gray-300 hover:text-gray-700 group-hover:block"
      >
        ✕
      </button>
    </li>
  )
}

// 可拖入白板的容器
function BoardDropZone({
  folderId,
  className = '',
  children,
}: {
  folderId: string | null
  className?: string
  children: React.ReactNode
}) {
  const [over, setOver] = useState(false)
  const moveBoardsToFolder = useWhiteboardStore((s) => s.moveBoardsToFolder)

  return (
    <div
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(BOARD_DND)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        const id = e.dataTransfer.getData(BOARD_DND)
        setOver(false)
        if (!id) return
        e.preventDefault()
        void moveBoardsToFolder([id], folderId)
      }}
      className={`${className} ${over ? 'rounded-md bg-blue-50 ring-1 ring-blue-300' : ''}`}
    >
      {children}
    </div>
  )
}

function BoardFolderGroup({ folder, boards }: { folder: Folder; boards: Whiteboard[] }) {
  const open = !folder.collapsed
  const setFolderCollapsed = useFolderStore((s) => s.setFolderCollapsed)
  const renameFolder = useFolderStore((s) => s.renameFolder)
  const deleteFolder = useFolderStore((s) => s.deleteFolder)
  const createBoard = useWhiteboardStore((s) => s.createBoard)

  return (
    <BoardDropZone folderId={folder.id} className="mb-0.5">
      <div className="group flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-gray-100">
        <button
          type="button"
          aria-label={`${open ? '收合' : '展開'}白板資料夾 ${folder.name}`}
          onClick={() => void setFolderCollapsed(folder.id, open, 'board')}
          className="flex min-w-0 flex-1 items-center gap-1 text-left text-sm text-gray-700"
        >
          <span className="w-3 shrink-0 text-xs text-gray-400">{open ? '▾' : '▸'}</span>
          <span>📁</span>
          <span className="truncate">{folder.name}</span>
          <span className="text-xs text-gray-400">{boards.length}</span>
        </button>
        <button
          type="button"
          aria-label={`在 ${folder.name} 新增白板`}
          onClick={() => void createBoard(folder.id)}
          className="hidden shrink-0 rounded px-1 text-xs text-gray-400 hover:bg-gray-200 hover:text-gray-700 group-hover:block"
        >
          ＋
        </button>
        <button
          type="button"
          aria-label={`重新命名白板資料夾 ${folder.name}`}
          onClick={() => {
            const name = window.prompt('資料夾名稱', folder.name)
            if (name?.trim()) void renameFolder(folder.id, name.trim(), 'board')
          }}
          className="hidden shrink-0 rounded px-1 text-xs text-gray-400 hover:bg-gray-200 hover:text-gray-700 group-hover:block"
        >
          ✎
        </button>
        <button
          type="button"
          aria-label={`刪除白板資料夾 ${folder.name}`}
          onClick={() => {
            if (window.confirm(`刪除資料夾「${folder.name}」？裡面的白板會移到未分類。`))
              void deleteFolder(folder.id, 'board')
          }}
          className="hidden shrink-0 rounded px-1 text-xs text-gray-400 hover:bg-gray-200 hover:text-red-500 group-hover:block"
        >
          ✕
        </button>
      </div>
      {open && (
        <ul className="ml-3 border-l border-gray-200 pl-1">
          {boards.length === 0 && (
            <li className="px-2 py-1 text-[11px] text-gray-300">拖曳白板到這裡</li>
          )}
          {boards.map((board) => (
            <BoardItem key={board.id} board={board} />
          ))}
        </ul>
      )}
    </BoardDropZone>
  )
}

// 快捷鍵提示：Mac 顯示 ⌘K，其餘顯示 Ctrl K
const SEARCH_SHORTCUT =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'

export function Sidebar({ onOpenSearch }: { onOpenSearch: () => void }) {
  const allCards = useCardStore((s) => s.cards)
  const journalCardIds = useJournalStore((s) => s.journalCardIds)
  // 日誌卡片不佔卡片庫列表（它們住在日誌時間軸裡）
  const libraryCards = allCards.filter((c) => !journalCardIds.has(c.id))

  // 「未上白板」篩選：先隨手記、之後再整理——這份清單就是還沒整理的卡片
  const instances = useInstanceStore((s) => s.instances)
  const allBoards = useWhiteboardStore((s) => s.boards)
  const placed = useMemo(() => locateCards(instances, allBoards), [instances, allBoards])
  const [onlyUnplaced, setOnlyUnplaced] = useState(false)
  const unplacedCards = libraryCards.filter((c) => !placed.has(c.id))
  const cards = onlyUnplaced ? unplacedCards : libraryCards
  const createCard = useCardStore((s) => s.createCard)

  const folders = useFolderStore((s) => s.folders)
  const createFolder = useFolderStore((s) => s.createFolder)

  const notes = useBoardNotesStore((s) => s.notes)
  const loadNotes = useBoardNotesStore((s) => s.load)

  const multiSelected = useCardSelectionStore((s) => s.selected)
  const clearSelection = useCardSelectionStore((s) => s.clear)
  const deleteCards = useCardStore((s) => s.deleteCards)

  // Delete 鍵批量刪除已多選卡片（焦點不在輸入/編輯器時才觸發）。
  // 也要排除「人在白板上」的情況：在白板按 Delete 是要刪白板上的東西，
  // 不該順手把卡片庫裡勾選的卡片丟進垃圾桶。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Delete') return
      if (useCardSelectionStore.getState().selected.size === 0) return
      const el = document.activeElement as HTMLElement | null
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return
      if (!isLibraryDeleteTarget(lastPointerTarget())) return
      const ids = [...useCardSelectionStore.getState().selected]
      if (window.confirm(`要刪除選取的 ${ids.length} 張卡片嗎？（會移到垃圾桶）`)) {
        void deleteCards(ids)
        clearSelection()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [deleteCards, clearSelection])

  const boards = useWhiteboardStore((s) => s.boards)
  const view = useWhiteboardStore((s) => s.view)
  const openLibrary = useWhiteboardStore((s) => s.openLibrary)
  const openBoard = useWhiteboardStore((s) => s.openBoard)
  const openJournal = useWhiteboardStore((s) => s.openJournal)
  const openTag = useWhiteboardStore((s) => s.openTag)
  const openTrash = useWhiteboardStore((s) => s.openTrash)
  const openAccount = useWhiteboardStore((s) => s.openAccount)
  const tags = useTagStore((s) => s.tags)
  const deleteTag = useTagStore((s) => s.deleteTag)
  const createBoard = useWhiteboardStore((s) => s.createBoard)

  // 切換檢視時刷新便利貼總表（離開白板後即反映最新編輯）
  useEffect(() => {
    void loadNotes()
  }, [view, loadNotes])

  const canGoBack = useWhiteboardStore((s) => s.history.length > 0)
  const boardFolders = useFolderStore((s) => s.boardFolders)
  const boardFolderIds = new Set(boardFolders.map((f) => f.id))
  // 沒有資料夾、或資料夾已被刪掉的白板都算未分類
  const unfiledBoards = boards.filter((b) => !b.folderId || !boardFolderIds.has(b.folderId))

  const unfiled = cards.filter((c) => !c.folderId)
  const cardsOf = (folderId: string) => cards.filter((c) => c.folderId === folderId)

  return (
    <aside className="flex h-full w-72 shrink-0 flex-col border-r border-gray-200 bg-gray-50">
      <div className="flex items-center gap-2 border-b border-gray-200 px-3 py-3">
        {/* #5 上一頁：回到剛才的標籤／白板／卡片 */}
        <button
          type="button"
          aria-label="上一頁"
          title={canGoBack ? '上一頁' : '沒有可返回的頁面'}
          disabled={!canGoBack}
          onClick={goBack}
          className="rounded-md px-1.5 py-0.5 text-sm text-gray-500 hover:bg-gray-200 disabled:opacity-30 disabled:hover:bg-transparent"
        >
          ←
        </button>
        <h1 className="text-sm font-bold text-gray-800">Notebook</h1>
      </div>

      {/* 搜尋入口：看起來像輸入框，點了開啟搜尋面板（等同 Ctrl/⌘+K，手機沒有鍵盤也能用） */}
      <button
        type="button"
        aria-label="搜尋"
        title="搜尋卡片、白板（輸入文字即可）"
        onClick={onOpenSearch}
        className="mx-2 mt-2 flex items-center gap-2 rounded-md border border-gray-200 bg-white px-3 py-1.5 text-left text-sm text-gray-400 hover:border-gray-300 hover:text-gray-500"
      >
        <span aria-hidden="true">🔍</span>
        <span className="min-w-0 flex-1 truncate">搜尋卡片、白板…</span>
        <kbd className="shrink-0 rounded border border-gray-200 px-1 text-[10px] text-gray-400">
          {SEARCH_SHORTCUT}
        </kbd>
      </button>

      {/* 日誌：開啟直達今日 */}
      <button
        type="button"
        onClick={openJournal}
        className={`mx-2 mt-2 rounded-md px-3 py-1.5 text-left text-sm hover:bg-gray-200 ${
          view.type === 'journal' ? 'bg-gray-200 font-medium text-gray-900' : 'text-gray-700'
        }`}
      >
        📅 日誌
      </button>

      {/* 白板列表（含資料夾，#1）*/}
      <div className="flex items-center justify-between px-4 pt-3 pb-1">
        <h2 className="text-xs font-semibold tracking-wide text-gray-500">白板</h2>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            aria-label="新增白板資料夾"
            title="新增白板資料夾"
            onClick={() => {
              const name = window.prompt('白板資料夾名稱')
              if (name?.trim()) void createFolder(name.trim(), 'board')
            }}
            className="rounded px-1.5 text-sm text-gray-500 hover:bg-gray-200"
          >
            📁
          </button>
          <button
            type="button"
            aria-label="新增白板"
            onClick={() => void createBoard()}
            className="rounded px-1.5 text-sm text-gray-500 hover:bg-gray-200"
          >
            ＋
          </button>
        </div>
      </div>
      <div className="max-h-64 overflow-y-auto px-2">
        {boardFolders.map((folder) => (
          <BoardFolderGroup
            key={folder.id}
            folder={folder}
            boards={boards.filter((b) => b.folderId === folder.id)}
          />
        ))}
        {/* 未分類：拖到這裡即可移出資料夾 */}
        <BoardDropZone folderId={null}>
          <ul>
            {boards.length === 0 && <li className="px-3 py-2 text-xs text-gray-400">還沒有白板</li>}
            {unfiledBoards.map((board) => (
              <BoardItem key={board.id} board={board} />
            ))}
            {boardFolders.length > 0 && unfiledBoards.length === 0 && boards.length > 0 && (
              <li className="px-3 py-1 text-[11px] text-gray-300">（未分類的白板會列在這裡）</li>
            )}
          </ul>
        </BoardDropZone>
      </div>

      {/* 便利貼總表（#2）：跨白板列出，點擊開啟所在白板 */}
      {notes.length > 0 && (
        <>
          <div className="flex items-center justify-between border-t border-gray-200 px-4 pt-3 pb-1">
            <h2 className="text-xs font-semibold tracking-wide text-gray-500">便利貼</h2>
          </div>
          <ul className="max-h-32 overflow-y-auto px-2">
            {notes.map((note) => {
              const board = boards.find((b) => b.id === note.whiteboardId)
              const preview = stripHtml(note.text) || '（空白便利貼）'
              return (
                <li key={note.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => openBoard(note.whiteboardId)}
                    className="block w-full rounded-md px-3 py-1 pr-7 text-left hover:bg-gray-200"
                  >
                    <span className="block truncate text-sm text-gray-700">📝 {preview}</span>
                    {board && (
                      <span className="block truncate text-[11px] text-gray-400">{board.name}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    aria-label="從清單刪除便利貼"
                    onClick={() => {
                      // 用 store.remove：同時更新總表並通知開著的白板即時移除該節點（#3）
                      if (window.confirm('要刪除這張便利貼嗎？'))
                        void useBoardNotesStore.getState().remove(note.id)
                    }}
                    className="absolute top-1.5 right-1.5 hidden rounded px-1.5 text-xs text-gray-400 hover:bg-gray-300 hover:text-red-500 group-hover:block"
                  >
                    ✕
                  </button>
                </li>
              )
            })}
          </ul>
        </>
      )}

      {/* 標籤 */}
      {tags.length > 0 && (
        <>
          <div className="flex items-center justify-between border-t border-gray-200 px-4 pt-3 pb-1">
            <h2 className="text-xs font-semibold tracking-wide text-gray-500">標籤</h2>
          </div>
          <ul className="max-h-28 overflow-y-auto px-2">
            {tags.map((tag) => (
              <li key={tag.id} className="group relative">
                <button
                  type="button"
                  onClick={() => openTag(tag.id)}
                  className={`flex w-full items-center gap-1.5 truncate rounded-md px-3 py-1 pr-7 text-left text-sm text-gray-700 hover:bg-gray-200 ${
                    view.type === 'tag' && view.tagId === tag.id ? 'bg-gray-200 font-medium' : ''
                  }`}
                >
                  <span
                    className="inline-block h-2 w-2 shrink-0 rounded-full"
                    style={{ background: tagColor(tag.color).dot }}
                  />
                  <span className="truncate">{tag.name}</span>
                </button>
                <button
                  type="button"
                  aria-label={`刪除標籤 ${tag.name}`}
                  onClick={() => {
                    if (window.confirm(`刪除標籤「${tag.name}」？會從所有卡片移除此標籤。`))
                      void deleteTag(tag.id)
                  }}
                  className="absolute top-1 right-1.5 hidden rounded px-1.5 text-xs text-gray-400 hover:bg-gray-300 hover:text-red-500 group-hover:block"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {/* 卡片庫（含資料夾）*/}
      <div className="mt-2 flex items-center justify-between border-t border-gray-200 px-4 pt-3 pb-1">
        <button
          type="button"
          onClick={openLibrary}
          className={`text-xs font-semibold tracking-wide hover:text-gray-800 ${
            view.type === 'library' ? 'text-gray-800' : 'text-gray-500'
          }`}
        >
          卡片庫
        </button>
        <div className="flex items-center gap-0.5">
          {/* 只看還沒放到任何白板的卡片 */}
          <button
            type="button"
            aria-pressed={onlyUnplaced}
            title="只顯示還沒放到任何白板的卡片"
            onClick={() => setOnlyUnplaced((v) => !v)}
            className={`mr-1 rounded-full border px-2 py-0.5 text-[11px] ${
              onlyUnplaced
                ? 'border-blue-400 bg-blue-50 text-blue-700'
                : 'border-gray-200 text-gray-500 hover:bg-gray-200'
            }`}
          >
            未上白板 {unplacedCards.length}
          </button>
          <button
            type="button"
            aria-label="新增資料夾"
            title="新增資料夾"
            onClick={() => {
              const name = window.prompt('資料夾名稱')
              if (name?.trim()) void createFolder(name.trim(), 'card')
            }}
            className="rounded px-1.5 text-sm text-gray-500 hover:bg-gray-200"
          >
            📁
          </button>
          <button
            type="button"
            aria-label="新增卡片"
            title="新增卡片"
            onClick={() => {
              openLibrary()
              void createCard()
            }}
            className="rounded px-1.5 text-sm text-gray-500 hover:bg-gray-200"
          >
            ＋
          </button>
        </div>
      </div>
      {/* 多選批量列（#8）：Ctrl/⌘ 點卡片可多選 */}
      {multiSelected.size > 0 && (
        <div className="mx-2 mt-1 flex items-center gap-2 rounded-md bg-blue-50 px-2 py-1 text-xs text-blue-700">
          <span className="flex-1">已選 {multiSelected.size} 張（拖到資料夾／按 Delete）</span>
          <button
            type="button"
            onClick={() => {
              const ids = [...multiSelected]
              if (window.confirm(`要刪除選取的 ${ids.length} 張卡片嗎？（會移到垃圾桶）`)) {
                void deleteCards(ids)
                clearSelection()
              }
            }}
            className="rounded px-1.5 py-0.5 text-red-600 hover:bg-blue-100"
          >
            刪除
          </button>
          <button
            type="button"
            onClick={clearSelection}
            className="rounded px-1.5 py-0.5 text-gray-500 hover:bg-blue-100"
          >
            取消
          </button>
        </div>
      )}
      <div className="flex-1 overflow-y-auto p-2">
        {cards.length === 0 && folders.length === 0 && !onlyUnplaced && (
          <p className="px-3 py-8 text-center text-xs text-gray-400">還沒有卡片，點「＋」開始</p>
        )}
        {onlyUnplaced && cards.length === 0 && (
          <p className="px-3 py-8 text-center text-xs text-gray-400">所有卡片都已放到白板上</p>
        )}
        {folders
          // 篩選時不顯示沒有符合卡片的資料夾，清單才夠短
          .filter((folder) => !onlyUnplaced || cardsOf(folder.id).length > 0)
          .map((folder) => (
            <FolderGroup key={folder.id} folder={folder} cards={cardsOf(folder.id)} />
          ))}
        {/* 未分類卡片：也是一個放置區（把卡片拖出資料夾）*/}
        <DropZone folderId={null} className="mt-1">
          {folders.length > 0 && unfiled.length > 0 && (
            <div className="px-1.5 py-1 text-[11px] font-semibold tracking-wide text-gray-400">
              未分類
            </div>
          )}
          <ul>
            {unfiled.map((card) => (
              <CardItem key={card.id} card={card} />
            ))}
          </ul>
        </DropZone>
      </div>

      <div className="flex items-center justify-between border-t border-gray-200 px-2 py-1.5">
        <button
          type="button"
          onClick={openTrash}
          className={`rounded-md px-2 py-1 text-xs hover:bg-gray-200 ${
            view.type === 'trash' ? 'bg-gray-200 text-gray-800' : 'text-gray-500'
          }`}
        >
          🗑 垃圾桶
        </button>
        <button
          type="button"
          onClick={openAccount}
          className={`rounded-md px-2 py-1 text-xs hover:bg-gray-200 ${
            view.type === 'account' ? 'bg-gray-200 text-gray-800' : 'text-gray-500'
          }`}
        >
          ⚙️ 帳號
        </button>
      </div>
      {syncConfigured && <AccountRow />}
      <p className="border-t border-gray-200 px-4 py-2 text-[11px] leading-relaxed text-gray-400">
        拖卡片到資料夾可分類；拖到白板可上板
      </p>
    </aside>
  )
}

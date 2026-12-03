import { useEffect, useState } from 'react'
import { Sidebar } from './components/Sidebar'
import { CardEditor } from './components/CardEditor'
import { WhiteboardView } from './components/WhiteboardView'
import { JournalView } from './components/JournalView'
import { TagView } from './components/TagView'
import { TrashView } from './components/TrashView'
import { AccountView } from './components/AccountView'
import { CommandPalette } from './components/CommandPalette'
import { LoginView } from './components/LoginView'
import { RecoveryView } from './components/RecoveryView'
import { syncConfigured } from './sync/supabaseClient'
import { useAuthStore } from './store/useAuthStore'
import { useCardStore } from './store/useCardStore'
import { handlePopState, useWhiteboardStore } from './store/useWhiteboardStore'
import { useJournalStore } from './store/useJournalStore'
import { useTagStore } from './store/useTagStore'
import { useFolderStore } from './store/useFolderStore'
import { useBoardNotesStore } from './store/useBoardNotesStore'
import { useInstanceStore } from './store/useInstanceStore'

export default function App() {
  const loadCards = useCardStore((s) => s.load)
  const cardsLoaded = useCardStore((s) => s.loaded)
  const cards = useCardStore((s) => s.cards)
  const selectedId = useCardStore((s) => s.selectedId)
  const loadBoards = useWhiteboardStore((s) => s.load)
  const loadJournal = useJournalStore((s) => s.load)
  const loadTags = useTagStore((s) => s.load)
  const loadFolders = useFolderStore((s) => s.load)
  const loadNotes = useBoardNotesStore((s) => s.load)
  const loadInstances = useInstanceStore((s) => s.load)
  const view = useWhiteboardStore((s) => s.view)
  const selected = cards.find((c) => c.id === selectedId) ?? null
  const [paletteOpen, setPaletteOpen] = useState(false)

  const authReady = useAuthStore((s) => s.ready)
  const session = useAuthStore((s) => s.session)
  const skipped = useAuthStore((s) => s.skipped)
  const recovering = useAuthStore((s) => s.recovering)
  const initAuth = useAuthStore((s) => s.init)

  useEffect(() => {
    initAuth()
  }, [initAuth])

  useEffect(() => {
    void loadCards()
    void loadBoards()
    void loadJournal()
    void loadTags()
    void loadFolders()
    void loadNotes()
    void loadInstances()
  }, [loadCards, loadBoards, loadJournal, loadTags, loadFolders, loadNotes, loadInstances])

  // #5 瀏覽器／手機的「上一頁」回到前一個畫面（例如從標籤點進卡片後退回標籤）
  useEffect(() => {
    const onPop = () => handlePopState()
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  // Cmd+K / Ctrl+K 快速開啟（features.md 模組 7，P0）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  if (syncConfigured && !authReady) return null
  if (syncConfigured && recovering) return <RecoveryView />
  if (syncConfigured && !session && !skipped) return <LoginView />

  return (
    <div className="flex h-screen bg-white text-gray-900">
      <Sidebar onOpenSearch={() => setPaletteOpen(true)} />
      <main className="min-w-0 flex-1">
        {view.type === 'board' ? (
          <WhiteboardView boardId={view.boardId} />
        ) : view.type === 'journal' ? (
          <JournalView />
        ) : view.type === 'tag' ? (
          <TagView tagId={view.tagId} />
        ) : view.type === 'trash' ? (
          <TrashView />
        ) : view.type === 'account' ? (
          <AccountView />
        ) : !cardsLoaded ? null : selected ? (
          <CardEditor key={selected.id} card={selected} />
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-gray-400">
            從左側選一張卡片，或建立新卡片（點左上角的搜尋框，或按 Ctrl/⌘+K 搜尋）
          </div>
        )}
      </main>
      {paletteOpen && <CommandPalette onClose={() => setPaletteOpen(false)} />}
    </div>
  )
}

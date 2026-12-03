import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { CardInstance } from '../types'
import { highlightSegments, matchesAll, searchCards, tokenize } from '../editor/text'
import {
  describeBoardHit,
  focusTargetOf,
  locateCards,
  searchBoards,
  type CardLocation,
} from '../search/boardSearch'
import { boardItemsRepository } from '../db/whiteboardRepository'
import { useBoardNotesStore } from '../store/useBoardNotesStore'
import { cardToMarkdown, downloadMarkdown } from '../editor/markdown'
import { useCardStore } from '../store/useCardStore'
import { useWhiteboardStore } from '../store/useWhiteboardStore'
import { useJournalStore } from '../store/useJournalStore'
import { useTagStore } from '../store/useTagStore'
import { matchTags, tagsOfCard } from './cardTags'
import { todayString } from '../db/journalRepository'

type Kind = '卡片' | '白板' | '指令' | '標籤'

interface PaletteItem {
  key: string
  kind: Kind
  title: string
  snippet?: string
  /** 卡片所在的白板：可直接跳到白板上的那張卡片 */
  locations?: CardLocation[]
  /** 白板名稱本身就符合（要找的多半就是它，排在最前面） */
  nameHit?: boolean
  run: () => void
}

/** 結果篩選：全部，或只看卡片／白板 */
type Scope = '全部' | '卡片' | '白板'
const SCOPES: Scope[] = ['全部', '卡片', '白板']

// 「全部」每類先列前幾筆；切到單一類別時列更多
const LIMIT = { 卡片: { all: 20, only: 60 }, 白板: { all: 8, only: 40 } }

/** 把符合關鍵字的片段標亮 */
function Highlighted({ text, tokens }: { text: string; tokens: string[] }) {
  if (tokens.length === 0) return <>{text}</>
  return (
    <>
      {highlightSegments(text, tokens).map((seg, i) =>
        seg.hit ? (
          <mark key={i} className="search-hit">
            {seg.text}
          </mark>
        ) : (
          <Fragment key={i}>{seg.text}</Fragment>
        ),
      )}
    </>
  )
}

// 搜尋 / 快速開啟（features.md 模組 7，P0）：側邊欄搜尋框或 Ctrl/⌘+K 開啟。
// 輸入文字可找到卡片（標題、內文、標籤）與白板（名稱、上面的卡片與便利貼）。
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [scope, setScope] = useState<Scope>('全部')
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)

  const cards = useCardStore((s) => s.cards)
  const boards = useWhiteboardStore((s) => s.boards)
  const journalCardIds = useJournalStore((s) => s.journalCardIds)
  const tags = useTagStore((s) => s.tags)
  const cardTags = useTagStore((s) => s.cardTags)

  const notes = useBoardNotesStore((s) => s.notes)
  // 卡片放在哪些白板上：開啟面板時讀一次即可
  const [instances, setInstances] = useState<CardInstance[]>([])

  useEffect(() => inputRef.current?.focus(), [])

  useEffect(() => {
    let cancelled = false
    void boardItemsRepository.listAllInstances().then((all) => {
      if (!cancelled) setInstances(all)
    })
    // 便利貼總表可能還停在切換畫面前的內容，開啟搜尋時更新一次
    void useBoardNotesStore.getState().load()
    return () => {
      cancelled = true
    }
  }, [])

  const tokens = useMemo(() => tokenize(query), [query])

  const { items, counts } = useMemo(() => {
    const q = tokens.length > 0
    const openCard = (id: string) => useWhiteboardStore.getState().openCard(id)
    const where = locateCards(instances, boards)

    const allCommands: PaletteItem[] = [
      {
        key: 'cmd-new-card',
        kind: '指令',
        title: '新增卡片',
        run: () => {
          useWhiteboardStore.getState().openLibrary()
          void useCardStore.getState().createCard()
        },
      },
      {
        key: 'cmd-new-board',
        kind: '指令',
        title: '新增白板',
        run: () => void useWhiteboardStore.getState().createBoard(),
      },
      {
        key: 'cmd-journal',
        kind: '指令',
        title: '開啟今日日誌',
        run: () => useWhiteboardStore.getState().openJournal(),
      },
      {
        key: 'cmd-export-all',
        kind: '指令',
        title: '匯出全部卡片（Markdown）',
        run: () => {
          const all = useCardStore.getState().cards
          const markdown = all.map((c) => cardToMarkdown(c)).join('\n\n---\n\n')
          downloadMarkdown(`notebook-export-${todayString()}.md`, markdown)
        },
      },
    ]
    const commands = allCommands.filter((c) => !q || matchesAll(c.title, tokens))

    // #1 標籤本身可被搜尋，點了直接開該標籤的頁面
    const matched = q ? matchTags(tags, query.trim().toLowerCase()) : []
    const tagItems: PaletteItem[] = matched.slice(0, 5).map((t) => ({
      key: `tag-${t.id}`,
      kind: '標籤',
      title: `#${t.name}`,
      snippet: `${cardTags.filter((ct) => ct.tagId === t.id).length} 張卡片`,
      run: () => useWhiteboardStore.getState().openTag(t.id),
    }))

    // 日誌不是一般卡片：不出現在 Cmd+K 的卡片結果（#7）
    const nonJournal = cards.filter((c) => !journalCardIds.has(c.id))

    // #1 卡片也能用標籤找：標題／內文沒中，但掛著符合的標籤一樣列出來
    const matchedTagIds = new Set(matched.map((t) => t.id))
    const byTag = q
      ? nonJournal.filter((c) =>
          cardTags.some((ct) => ct.cardId === c.id && matchedTagIds.has(ct.tagId)),
        )
      : []

    // 全部卡片（含日誌）都比對一次：白板上若放了符合的卡片，也要能找到那塊白板
    const allTextHits = q ? searchCards(cards, query, Infinity) : []
    const textHits = allTextHits.filter((r) => !journalCardIds.has(r.id))
    const textHitIds = new Set(textHits.map((r) => r.id))
    const tagOnlyItems: PaletteItem[] = byTag
      .filter((c) => !textHitIds.has(c.id))
      .map((c) => ({
        key: `card-${c.id}`,
        kind: '卡片',
        title: c.title || '未命名卡片',
        snippet: tagsOfCard(c.id, cardTags, tags)
          .filter((t) => matchedTagIds.has(t.id))
          .map((t) => `#${t.name}`)
          .join(' '),
        locations: where.get(c.id),
        run: () => openCard(c.id),
      }))

    const allCardItems: PaletteItem[] = q
      ? [
          ...textHits.map((r) => ({
            key: `card-${r.id}`,
            kind: '卡片' as const,
            title: r.title || '未命名卡片',
            snippet: r.snippet,
            locations: where.get(r.id),
            run: () => openCard(r.id),
          })),
          ...tagOnlyItems,
        ]
      : nonJournal.slice(0, 8).map((c) => ({
          key: `card-${c.id}`,
          kind: '卡片',
          title: c.title || '未命名卡片',
          run: () => openCard(c.id),
        }))

    // 白板：名稱符合，或上面有符合的卡片／便利貼（開啟後直接定位到那個項目）
    const allBoardItems: PaletteItem[] = q
      ? searchBoards({ boards, instances, notes }, allTextHits, query, Infinity).map((hit) => ({
          key: `board-${hit.id}`,
          kind: '白板' as const,
          title: hit.name,
          snippet: describeBoardHit(hit),
          nameHit: hit.nameHit,
          run: () => useWhiteboardStore.getState().openBoard(hit.id, focusTargetOf(hit)),
        }))
      : boards.slice(0, 5).map((b) => ({
          key: `board-${b.id}`,
          kind: '白板',
          title: b.name,
          run: () => useWhiteboardStore.getState().openBoard(b.id),
        }))

    const counts = { 卡片: allCardItems.length, 白板: allBoardItems.length }
    const cardItems = allCardItems.slice(0, scope === '卡片' ? LIMIT.卡片.only : LIMIT.卡片.all)
    const boardItems = allBoardItems.slice(0, scope === '白板' ? LIMIT.白板.only : LIMIT.白板.all)

    const items =
      scope === '卡片'
        ? cardItems
        : scope === '白板'
          ? boardItems
          : [
              ...tagItems,
              // 名稱就符合的白板為數不多，放前面才不會被一長串卡片擠到下面
              ...boardItems.filter((b) => b.nameHit),
              ...cardItems,
              ...boardItems.filter((b) => !b.nameHit),
              ...commands,
            ]
    return { items, counts }
  }, [query, tokens, scope, cards, boards, journalCardIds, tags, cardTags, instances, notes])

  // 鍵盤上下移動時，讓選到的那一列保持在可視範圍
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [index])

  const runItem = (item: PaletteItem | undefined) => {
    if (!item) return
    item.run()
    onClose()
  }

  const hasQuery = tokens.length > 0

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 px-3 pt-16 sm:pt-24"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="搜尋"
        className="w-full max-w-xl rounded-xl border border-gray-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setIndex(0)
          }}
          onKeyDown={(e) => {
            // 注音／倉頡選字中：方向鍵是選字、Enter 是確認、Esc 是取消選字，都不該作用在結果上
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') onClose()
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setIndex((i) => Math.min(i + 1, items.length - 1))
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault()
              setIndex((i) => Math.max(i - 1, 0))
            }
            if (e.key === 'Enter') runItem(items[index])
          }}
          placeholder="搜尋卡片、標籤、白板，或執行指令…"
          className="w-full border-b border-gray-100 bg-transparent px-4 py-3 text-sm outline-none"
        />
        {hasQuery && (
          <div className="flex items-center gap-1 border-b border-gray-100 px-3 py-1.5" role="tablist">
            {SCOPES.map((sc) => (
              <button
                key={sc}
                type="button"
                role="tab"
                aria-selected={scope === sc}
                onClick={() => {
                  setScope(sc)
                  setIndex(0)
                  inputRef.current?.focus()
                }}
                className={`rounded-full px-2.5 py-0.5 text-xs ${
                  scope === sc ? 'bg-gray-900 text-white' : 'text-gray-500 hover:bg-gray-100'
                }`}
              >
                {sc}
                {sc !== '全部' && <span className="ml-1 opacity-70">{counts[sc]}</span>}
              </button>
            ))}
          </div>
        )}
        <ul ref={listRef} className="max-h-[60vh] overflow-y-auto p-1 sm:max-h-96">
          {items.length === 0 && (
            <li className="px-3 py-6 text-center text-xs text-gray-400">
              {hasQuery ? `找不到符合「${query.trim()}」的${scope === '全部' ? '結果' : scope}` : '沒有符合的結果'}
            </li>
          )}
          {items.map((item, i) => (
            <li
              key={item.key}
              data-active={i === index}
              onMouseEnter={() => setIndex(i)}
              className={`rounded-md ${i === index ? 'bg-gray-100' : ''}`}
            >
              <button
                type="button"
                onClick={() => runItem(item)}
                className="flex w-full items-baseline gap-2 px-3 py-2 text-left"
              >
                <span className="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-500">
                  {item.kind}
                </span>
                <span className="max-w-[60%] shrink-0 truncate text-sm text-gray-800">
                  <Highlighted text={item.title} tokens={tokens} />
                </span>
                {item.snippet && (
                  <span className="min-w-0 flex-1 truncate text-xs text-gray-400">
                    <Highlighted text={item.snippet} tokens={tokens} />
                  </span>
                )}
              </button>
              {item.locations && item.locations.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 px-3 pb-2 pl-12 text-[11px] text-gray-400">
                  在白板
                  {item.locations.map((loc) => (
                    <button
                      key={loc.boardId}
                      type="button"
                      title={`開啟白板「${loc.boardName}」並定位到這張卡片`}
                      onClick={() => {
                        useWhiteboardStore.getState().openBoard(loc.boardId, loc.instanceId)
                        onClose()
                      }}
                      className="search-location"
                    >
                      ▦ {loc.boardName}
                    </button>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
        <p className="border-t border-gray-100 px-4 py-2 text-[11px] text-gray-400">
          ↑↓ 選擇．Enter 開啟．Esc 關閉．多個關鍵字用空白分隔
        </p>
      </div>
    </div>
  )
}

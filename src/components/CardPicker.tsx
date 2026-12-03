import { useEffect, useMemo, useRef, useState } from 'react'
import { extractText, searchCards, tokenize } from '../editor/text'
import { useCardStore } from '../store/useCardStore'
import { useJournalStore } from '../store/useJournalStore'
import { Highlighted } from './Highlighted'

// 在白板上加入既有卡片：搜尋後點一下就放到畫面中央，可連續加入多張。
// 卡片一多，從側邊欄清單找出來再拖曳就太慢了。
export function CardPicker({
  placed,
  onAdd,
  onLocate,
  onClose,
}: {
  /** 已在這塊白板上的卡片（cardId → 節點 id） */
  placed: Map<string, string>
  onAdd: (cardId: string) => void
  /** 卡片已在白板上：改為定位到它 */
  onLocate: (nodeId: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const allCards = useCardStore((s) => s.cards)
  const journalCardIds = useJournalStore((s) => s.journalCardIds)

  useEffect(() => inputRef.current?.focus(), [])

  // Esc 掛在整個視窗：點過結果後焦點不在輸入框，也要關得掉
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const tokens = useMemo(() => tokenize(query), [query])
  const items = useMemo(() => {
    const cards = allCards.filter((c) => !journalCardIds.has(c.id))
    if (tokens.length > 0) return searchCards(cards, query, 40)
    // 還沒輸入：列出最近更新的卡片
    return cards.slice(0, 30).map((c) => ({
      id: c.id,
      title: c.title,
      snippet: extractText(c.content).replace(/\n/g, ' ').slice(0, 50),
    }))
  }, [allCards, journalCardIds, query, tokens])

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [index])

  const choose = (cardId: string | undefined) => {
    if (!cardId) return
    const nodeId = placed.get(cardId)
    if (nodeId) {
      onLocate(nodeId)
      onClose()
    } else {
      onAdd(cardId)
      inputRef.current?.focus() // 回到輸入框，接著找下一張
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 px-3 pt-16 sm:pt-24"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="加入既有卡片"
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
            if (e.nativeEvent.isComposing) return
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setIndex((i) => Math.min(i + 1, items.length - 1))
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault()
              setIndex((i) => Math.max(i - 1, 0))
            }
            if (e.key === 'Enter') choose(items[index]?.id)
          }}
          placeholder="搜尋要加到這塊白板的卡片…"
          className="w-full border-b border-gray-100 bg-transparent px-4 py-3 text-sm outline-none"
        />
        <ul ref={listRef} className="max-h-[60vh] overflow-y-auto p-1 sm:max-h-96">
          {items.length === 0 && (
            <li className="px-3 py-6 text-center text-xs text-gray-400">
              {tokens.length > 0 ? `找不到符合「${query.trim()}」的卡片` : '還沒有卡片'}
            </li>
          )}
          {items.map((item, i) => {
            const onBoard = placed.has(item.id)
            return (
              <li
                key={item.id}
                data-active={i === index}
                onMouseEnter={() => setIndex(i)}
                className={`rounded-md ${i === index ? 'bg-gray-100' : ''}`}
              >
                <button
                  type="button"
                  onClick={() => choose(item.id)}
                  className="flex w-full items-baseline gap-2 px-3 py-2 text-left"
                >
                  <span className="max-w-[55%] shrink-0 truncate text-sm text-gray-800">
                    <Highlighted text={item.title || '未命名卡片'} tokens={tokens} />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-xs text-gray-400">
                    <Highlighted text={item.snippet} tokens={tokens} />
                  </span>
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                      onBoard ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-900 text-white'
                    }`}
                  >
                    {onBoard ? '已在白板・定位' : '＋ 加入'}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
        <p className="border-t border-gray-100 px-4 py-2 text-[11px] text-gray-400">
          點一下加入，可連續加入多張．Esc 關閉
        </p>
      </div>
    </div>
  )
}

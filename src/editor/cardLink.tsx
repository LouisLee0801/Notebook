import { useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Extension, Node, generateHTML, mergeAttributes, type JSONContent } from '@tiptap/core'
import { PluginKey } from '@tiptap/pm/state'
import Suggestion from '@tiptap/suggestion'
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from '@tiptap/react'
import { useCardStore } from '../store/useCardStore'
import { useWhiteboardStore } from '../store/useWhiteboardStore'
import { useJournalStore } from '../store/useJournalStore'
import { cardRepository } from '../db/cardRepository'
import { baseExtensions } from './extensions'
import { dropdownRenderer, type DropdownItem } from './suggestionDropdown'
import { useResolvedHtml } from '../assets/assetStore'
import { inCode } from './triggerRule'

// 雙向連結（features.md 模組 2/4，P0）：
// - CardLinkNode：行內 atom 節點，attrs = { cardId, label }
//   label 是插入當下的標題快照，唯讀渲染（白板節點）用；
//   編輯器內的 NodeView 讀 store 即時標題，卡片改名會跟著更新。
// - CardLinkSuggestion：輸入 `[[` 搜尋卡片並插入；查無卡片可直接建立。

// 連結預覽浮窗（features.md 模組 4 P1）：hover 顯示卡片內容
function LinkPreview({ cardId, anchor }: { cardId: string; anchor: DOMRect }) {
  const card = useCardStore((s) => s.cards.find((c) => c.id === cardId))
  const rawHtml = useMemo(() => {
    if (!card) return ''
    try {
      return generateHTML(card.content as JSONContent, baseExtensions)
    } catch {
      return ''
    }
  }, [card])
  const html = useResolvedHtml(rawHtml)
  if (!card) return null

  const top = anchor.bottom + 6
  const left = Math.min(anchor.left, window.innerWidth - 340)
  return createPortal(
    <div className="link-preview" style={{ top, left }}>
      <div className="link-preview-title">{card.title || '未命名卡片'}</div>
      <div className="tiptap link-preview-body" dangerouslySetInnerHTML={{ __html: html }} />
    </div>,
    document.body,
  )
}

function CardLinkChip({ node }: NodeViewProps) {
  const cardId = node.attrs.cardId as string
  const liveTitle = useCardStore((s) => s.cards.find((c) => c.id === cardId)?.title)
  const title = liveTitle ?? (node.attrs.label as string) ?? ''
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  return (
    <NodeViewWrapper
      as="span"
      className="card-link"
      onClick={() => useWhiteboardStore.getState().openCard(cardId)}
      onMouseEnter={(e: React.MouseEvent) => {
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
        hoverTimer.current = setTimeout(() => setAnchor(rect), 350)
      }}
      onMouseLeave={() => {
        if (hoverTimer.current) clearTimeout(hoverTimer.current)
        setAnchor(null)
      }}
    >
      {title || '未命名卡片'}
      {anchor && <LinkPreview cardId={cardId} anchor={anchor} />}
    </NodeViewWrapper>
  )
}

export const CardLinkNode = Node.create({
  name: 'cardLink',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      cardId: { default: null },
      label: { default: '' },
    }
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-card-link]',
        getAttrs: (el) => ({
          cardId: (el as HTMLElement).getAttribute('data-card-link'),
          label: (el as HTMLElement).textContent,
        }),
      },
    ]
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-card-link': node.attrs.cardId,
        class: 'card-link',
      }),
      String(node.attrs.label || '未命名卡片'),
    ]
  },

  addNodeView() {
    return ReactNodeViewRenderer(CardLinkChip)
  },
})

interface CardLinkItem extends DropdownItem {
  cardId?: string
  createTitle?: string
}

export const CardLinkSuggestion = Extension.create({
  name: 'cardLinkSuggestion',

  addProseMirrorPlugins() {
    return [
      Suggestion<CardLinkItem>({
        editor: this.editor,
        pluginKey: new PluginKey('cardLinkSuggestion'),
        char: '[[',
        allowSpaces: true,
        // `[[` 夠特別，不會誤觸：緊接在中文字後面也要能叫出連結選單（預設只認行首與空白後）
        allowedPrefixes: null,
        allow: ({ state, range }) => !inCode(state, range.from),
        command: ({ editor, range, props }) => {
          const insert = (cardId: string, label: string) =>
            editor
              .chain()
              .focus()
              .deleteRange(range)
              .insertContent([
                { type: 'cardLink', attrs: { cardId, label } },
                { type: 'text', text: ' ' },
              ])
              .run()

          if (props.cardId) {
            insert(props.cardId, props.title)
            return
          }
          // 連到不存在的卡片：先建立再插入（features.md P0）
          const title = props.createTitle ?? ''
          void (async () => {
            const card = await cardRepository.create()
            await cardRepository.update(card.id, { title })
            await useCardStore.getState().load()
            insert(card.id, title)
          })()
        },
        items: ({ query }) => {
          const q = query.trim().toLowerCase()
          // 日誌卡片不是一般卡片，不出現在 [[ 連結選單（#7）
          const journalIds = useJournalStore.getState().journalCardIds
          const cards = useCardStore.getState().cards.filter((c) => !journalIds.has(c.id))
          const matches: CardLinkItem[] = cards
            .filter((c) => c.title.toLowerCase().includes(q))
            .slice(0, 8)
            .map((c) => ({ title: c.title || '未命名卡片', cardId: c.id }))
          if (q && !cards.some((c) => c.title.toLowerCase() === q)) {
            matches.push({ title: query.trim(), subtitle: '建立新卡片', createTitle: query.trim() })
          }
          return matches
        },
        render: dropdownRenderer<CardLinkItem>('輸入以搜尋卡片'),
      }),
    ]
  },
})

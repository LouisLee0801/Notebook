import type { JSONContent } from '@tiptap/core'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import { extractText } from './text'

// 「抽成卡片」：把選取的內容搬到一張新卡片，原處換成連到它的連結。
// 長筆記拆成一張張小卡片是整理知識最常做的動作，所以要一步完成。

const TITLE_MAX = 60

/** 由選取到的區塊與純文字，決定新卡片的標題與內文 */
export function planExtraction(
  blocks: JSONContent[],
  text: string,
): { title: string; content: JSONContent } {
  const firstLine =
    text
      .split('\n')
      .map((line) => line.trim())
      .find(Boolean) ?? ''
  const truncated = firstLine.length > TITLE_MAX
  const title = truncated ? `${firstLine.slice(0, TITLE_MAX)}…` : firstLine

  // 第一行整段變成標題時，內文就不必再重複一次
  let body = blocks
  const first = blocks[0]
  const firstIsPlainLine = first && (first.type === 'paragraph' || first.type === 'heading')
  if (!truncated && firstIsPlainLine && extractText(first).trim() === firstLine) {
    body = blocks.slice(1)
  }
  return {
    title,
    content: { type: 'doc', content: body.length > 0 ? body : [{ type: 'paragraph' }] },
  }
}

export type Extraction =
  | { ok: true; tr: Transaction; title: string; content: JSONContent }
  | { ok: false; reason: string }

/**
 * 依目前的選取產生「抽成卡片」所需的一切：新卡片的標題與內文，
 * 以及把原選取換成連結的 transaction（由呼叫端 dispatch）。
 *
 * @param newCardId 新卡片的 id（先決定好，連結才能同步插入）
 */
export function buildExtraction(state: EditorState, newCardId: string): Extraction {
  const { selection, schema, doc } = state
  if (selection.empty) return { ok: false, reason: '請先選取要抽出去的文字' }
  const { from, to, $from } = selection
  if ($from.parent.type.spec.code) return { ok: false, reason: '程式碼區塊裡的文字無法抽成卡片' }
  // 表格的跨儲存格選取：換成一個連結會把表格結構弄壞
  if ('$anchorCell' in selection) return { ok: false, reason: '跨儲存格的選取無法抽成卡片，請改選單一格內的文字' }

  const text = doc.textBetween(from, to, '\n', (leaf) =>
    leaf.type.name === 'cardLink' ? String(leaf.attrs.label ?? '') : '',
  )
  const blocks = (doc.slice(from, to).content.toJSON() as JSONContent[] | null) ?? []
  let plan = planExtraction(blocks, text)

  // 選取切在節點中間時，切出來的片段不一定是合法的文件；不合法就退回純文字段落
  try {
    schema.nodeFromJSON(plan.content).check()
  } catch {
    const lines = text.split('\n').filter((line) => line.trim())
    plan = planExtraction(
      lines.map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })),
      text,
    )
  }

  const link = schema.nodes.cardLink.create({ cardId: newCardId, label: plan.title || '未命名卡片' })
  try {
    const tr = state.tr.replaceWith(from, to, link)
    tr.doc.check()
    return { ok: true, tr, title: plan.title, content: plan.content }
  } catch {
    return { ok: false, reason: '這段內容無法抽成卡片' }
  }
}

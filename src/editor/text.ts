// 從 TipTap JSON 取出純文字（全文搜尋、Markdown 匯出共用）

interface ContentNode {
  type?: string
  text?: string
  attrs?: Record<string, unknown>
  content?: ContentNode[]
}

export function extractText(content: unknown): string {
  const walk = (node: ContentNode | undefined): string => {
    if (!node) return ''
    if (node.type === 'text') return node.text ?? ''
    if (node.type === 'cardLink') return String(node.attrs?.label ?? '')
    const inner = (node.content ?? []).map(walk).join(node.type === 'doc' ? '\n' : '')
    return inner
  }
  return walk(content as ContentNode)
}

/** 便利貼等以 HTML 儲存的內容：去掉標籤只留純文字（預覽、搜尋共用） */
export function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

// ---- 搜尋共用的文字比對 ----

/** 把輸入拆成關鍵字：以空白（含全形空白）分隔、不分大小寫、去重 */
export function tokenize(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/[\s\u3000]+/).filter(Boolean))]
}

/** 每個關鍵字都要出現（AND）；沒有關鍵字視為不符合 */
export function matchesAll(text: string, tokens: string[]): boolean {
  if (tokens.length === 0) return false
  const lower = text.toLowerCase()
  return tokens.every((t) => lower.includes(t))
}

/** 擷取第一個命中處前後的文字當預覽；完全沒命中回傳空字串 */
export function makeSnippet(text: string, tokens: string[], before = 20, after = 40): string {
  const lower = text.toLowerCase()
  let idx = -1
  let len = 0
  for (const t of tokens) {
    const i = lower.indexOf(t)
    if (i >= 0 && (idx < 0 || i < idx)) {
      idx = i
      len = t.length
    }
  }
  if (idx < 0) return ''
  const start = Math.max(0, idx - before)
  const end = Math.min(text.length, idx + len + after)
  return (
    (start > 0 ? '…' : '') + text.slice(start, end).replace(/\n/g, ' ') + (end < text.length ? '…' : '')
  )
}

export interface TextSegment {
  text: string
  hit: boolean
}

/** 把文字切成「命中／未命中」片段，供畫面把關鍵字標亮 */
export function highlightSegments(text: string, tokens: string[]): TextSegment[] {
  if (!text) return []
  const lower = text.toLowerCase()
  const ranges: [number, number][] = []
  for (const t of tokens) {
    if (!t) continue
    for (let i = lower.indexOf(t); i >= 0; i = lower.indexOf(t, i + t.length)) {
      ranges.push([i, i + t.length])
    }
  }
  if (ranges.length === 0) return [{ text, hit: false }]
  ranges.sort((a, b) => a[0] - b[0])
  // 合併重疊的區段（例如關鍵字「白板」與「板書」同時命中「白板書」）
  const merged: [number, number][] = []
  for (const r of ranges) {
    const last = merged[merged.length - 1]
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else merged.push([r[0], r[1]])
  }
  const segments: TextSegment[] = []
  let pos = 0
  for (const [from, to] of merged) {
    if (from > pos) segments.push({ text: text.slice(pos, from), hit: false })
    segments.push({ text: text.slice(from, to), hit: true })
    pos = to
  }
  if (pos < text.length) segments.push({ text: text.slice(pos), hit: false })
  return segments
}

export interface SearchResult {
  id: string
  title: string
  snippet: string
}

/**
 * 標題與內文的全文搜尋（個人量級在記憶體掃描即可，之後換 Supabase tsvector）。
 * 多個關鍵字以空白分隔，全部都要出現（標題或內文皆可）。
 * 排序：標題含全部關鍵字 → 標題含部分關鍵字 → 只有內文命中；同級維持原順序（最近更新在前）。
 */
export function searchCards(
  cards: { id: string; title: string; content: unknown }[],
  query: string,
  limit = 20,
): SearchResult[] {
  const tokens = tokenize(query)
  if (tokens.length === 0) return []
  const ranked: { rank: number; result: SearchResult }[] = []
  for (const card of cards) {
    const text = extractText(card.content)
    if (!matchesAll(`${card.title}\n${text}`, tokens)) continue
    const title = card.title.toLowerCase()
    const titleHits = tokens.filter((t) => title.includes(t)).length
    const rank = titleHits === tokens.length ? 0 : titleHits > 0 ? 1 : 2
    ranked.push({
      rank,
      result: { id: card.id, title: card.title, snippet: makeSnippet(text, tokens) },
    })
  }
  // Array.prototype.sort 是穩定排序，同級會維持傳入順序
  ranked.sort((a, b) => a.rank - b.rank)
  return ranked.slice(0, limit).map((r) => r.result)
}

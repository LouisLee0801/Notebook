import type { BoardNote, CardInstance, Whiteboard } from '../types'
import { makeSnippet, matchesAll, stripHtml, tokenize } from '../editor/text'

// 白板搜尋：輸入文字要能找到「對應的白板」。
// 白板本身只有名稱，真正的內容是放在上面的卡片與便利貼，
// 所以除了名稱，也用內容找——打卡片或便利貼裡的字，就能找到它在哪塊白板上。

/** 卡片在某塊白板上的位置（instanceId 用來開啟白板後定位到那張卡片） */
export interface CardLocation {
  boardId: string
  boardName: string
  instanceId: string
}

/** 每張卡片出現在哪些白板上；同一塊白板放了好幾次只算第一個 */
export function locateCards(
  instances: Pick<CardInstance, 'id' | 'cardId' | 'whiteboardId'>[],
  boards: Pick<Whiteboard, 'id' | 'name'>[],
): Map<string, CardLocation[]> {
  const nameOf = new Map(boards.map((b) => [b.id, b.name]))
  const byCard = new Map<string, CardLocation[]>()
  for (const inst of instances) {
    const boardName = nameOf.get(inst.whiteboardId)
    if (boardName === undefined) continue // 白板已刪除
    const list = byCard.get(inst.cardId) ?? []
    if (list.some((l) => l.boardId === inst.whiteboardId)) continue
    list.push({ boardId: inst.whiteboardId, boardName, instanceId: inst.id })
    byCard.set(inst.cardId, list)
  }
  return byCard
}

export interface BoardHit {
  id: string
  name: string
  /** 白板名稱本身就符合 */
  nameHit: boolean
  /** 白板上符合的卡片 */
  cards: { instanceId: string; title: string }[]
  /** 白板上符合的便利貼 */
  notes: { noteId: string; snippet: string }[]
}

/** 開啟這筆結果時要定位到哪個項目；名稱符合代表要找的是白板本身，就不特別定位 */
export function focusTargetOf(hit: BoardHit): string | undefined {
  if (hit.nameHit) return undefined
  return hit.cards[0]?.instanceId ?? hit.notes[0]?.noteId
}

/**
 * 找出符合的白板：名稱符合，或上面有符合的卡片／便利貼。
 * 排序：名稱符合的在前，其餘依符合的內容數量由多到少。
 *
 * @param matchedCards 已經用同一組關鍵字比對過、確定符合的卡片（避免重複抽取內文）
 */
export function searchBoards(
  data: {
    boards: Pick<Whiteboard, 'id' | 'name'>[]
    instances: Pick<CardInstance, 'id' | 'cardId' | 'whiteboardId'>[]
    notes: Pick<BoardNote, 'id' | 'whiteboardId' | 'text'>[]
  },
  matchedCards: { id: string; title: string }[],
  query: string,
  limit = 8,
): BoardHit[] {
  const tokens = tokenize(query)
  if (tokens.length === 0) return []

  const hits = new Map<string, BoardHit>()
  for (const board of data.boards) {
    hits.set(board.id, {
      id: board.id,
      name: board.name,
      nameHit: matchesAll(board.name, tokens),
      cards: [],
      notes: [],
    })
  }

  const titleOf = new Map(matchedCards.map((c) => [c.id, c.title]))
  for (const inst of data.instances) {
    const hit = hits.get(inst.whiteboardId)
    const title = titleOf.get(inst.cardId)
    if (!hit || title === undefined) continue
    hit.cards.push({ instanceId: inst.id, title })
  }

  for (const note of data.notes) {
    const hit = hits.get(note.whiteboardId)
    if (!hit) continue
    const text = stripHtml(note.text)
    if (!matchesAll(text, tokens)) continue
    hit.notes.push({ noteId: note.id, snippet: makeSnippet(text, tokens, 12, 30) })
  }

  const contentCount = (h: BoardHit) => h.cards.length + h.notes.length
  return [...hits.values()]
    .filter((h) => h.nameHit || contentCount(h) > 0)
    .sort((a, b) => Number(b.nameHit) - Number(a.nameHit) || contentCount(b) - contentCount(a))
    .slice(0, limit)
}

/** 說明「為什麼這塊白板符合」的一行字 */
export function describeBoardHit(hit: BoardHit): string {
  const parts: string[] = []
  if (hit.cards.length > 0) {
    const first = hit.cards[0].title || '未命名卡片'
    parts.push(hit.cards.length > 1 ? `含卡片「${first}」等 ${hit.cards.length} 張` : `含卡片「${first}」`)
  }
  if (hit.notes.length > 0) {
    const first = hit.notes[0].snippet
    parts.push(hit.notes.length > 1 ? `便利貼：${first}（共 ${hit.notes.length} 張）` : `便利貼：${first}`)
  }
  return parts.join('．')
}

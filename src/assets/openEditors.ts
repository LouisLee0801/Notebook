// 哪些卡片目前正開在編輯器裡。
// 背景搬移檔案時要避開它們：編輯器手上握著自己的一份內容，
// 背景直接改資料庫的話，編輯器下一次存檔就會把改動蓋回去。
// （開著的卡片改由編輯器自己換，見 CardEditor）

const open = new Map<string, number>()

/** 登記卡片開啟；回傳的函式在關閉時呼叫 */
export function markEditorOpen(cardId: string): () => void {
  open.set(cardId, (open.get(cardId) ?? 0) + 1)
  return () => {
    const left = (open.get(cardId) ?? 1) - 1
    if (left <= 0) open.delete(cardId)
    else open.set(cardId, left)
  }
}

export function isEditorOpen(cardId: string): boolean {
  return open.has(cardId)
}

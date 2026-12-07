import type { EditorState } from '@tiptap/pm/state'

// `/` 區塊選單與 `[[` 卡片連結選單的觸發規則。
//
// TipTap 預設只在「行首」或「空白後面」觸發。英文用空白分詞所以沒問題，
// 但中文字之間不會有空白——在已經有字的地方接著打 `/`，選單永遠跳不出來。
//
// 改成：行首、空白、或任何非 ASCII 字元（中文、全形標點、連結 chip）之後都能觸發；
// 只有緊接在英文字母、數字、半形符號後面不觸發，避免打網址（https://）、
// 分數（1/2）、日期（12/7）、and/or 時誤跳出選單。

/** 這個字元後面打 `/` 要不要跳出選單；null 代表在區塊開頭 */
export function allowsTriggerAfter(prev: string | null): boolean {
  if (prev === null || prev === '') return true
  if (/\s/.test(prev)) return true
  return (prev.codePointAt(0) ?? 0) > 0x7f
}

/** pos 前一個字元；區塊開頭回傳 null，行內節點（連結 chip、換行）回傳 U+FFFC */
export function charBefore(state: EditorState, pos: number): string | null {
  const $pos = state.doc.resolve(pos)
  if ($pos.parentOffset === 0) return null
  return $pos.parent.textBetween($pos.parentOffset - 1, $pos.parentOffset, '\n', '￼')
}

/** pos 是否在程式碼裡（程式碼區塊或行內程式碼）：那裡的 `/`、`[[` 是內容，不是指令 */
export function inCode(state: EditorState, pos: number): boolean {
  const $pos = state.doc.resolve(pos)
  if ($pos.parent.type.spec.code) return true
  const node = state.doc.nodeAt(pos)
  return Boolean(node?.marks.some((mark) => mark.type.spec.code))
}

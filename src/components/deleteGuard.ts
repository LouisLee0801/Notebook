// 白板的 Delete/Backspace 只該刪掉「白板上選取的卡片與連線」。
// 如果焦點其實在卡片編輯器、便利貼、輸入框裡，或圖片放大檢視正開著，
// 這個鍵是要給那個編輯情境用的，白板不能跟著刪卡片。
//
// 用鴨子型別而非 DOM 型別，方便在 node 環境下單元測試。

interface ElementLike {
  tagName?: string
  isContentEditable?: boolean
  closest?: (selector: string) => unknown
}

const INPUT_TAGS = ['INPUT', 'TEXTAREA', 'SELECT']

/** 焦點所在的編輯情境；命中任一個就代表刪除鍵不屬於白板 */
export const EDITING_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
  '.ProseMirror',
  '.board-card-editor', // 白板右側的「編輯卡片」面板
  '.image-lightbox', // 圖片放大檢視
  '.nokey',
].join(', ')

function isEditingElement(el: unknown): boolean {
  if (!el || typeof el !== 'object') return false
  const node = el as ElementLike
  if (typeof node.tagName === 'string' && INPUT_TAGS.includes(node.tagName)) return true
  if (node.isContentEditable === true) return true
  if (typeof node.closest === 'function' && node.closest(EDITING_SELECTOR)) return true
  return false
}

/**
 * 這個 keydown 是否屬於「編輯內容」而不是「編輯白板」？
 *
 * @param target 事件目標（點到哪個元素）
 * @param activeElement 目前焦點（點在不可聚焦的圖片上時 target 會是圖片、焦點仍在編輯器）
 * @param lightboxOpen 圖片放大檢視是否開著
 */
export function isEditingContext(
  target: unknown,
  activeElement: unknown,
  lightboxOpen: boolean,
): boolean {
  if (lightboxOpen) return true
  return isEditingElement(target) || isEditingElement(activeElement)
}

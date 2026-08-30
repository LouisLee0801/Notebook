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

/** 放大檢視與白板右側的卡片編輯面板：都不算「在操作白板」 */
const NON_BOARD = '.image-lightbox, .board-card-editor'

function asElement(el: unknown): ElementLike | null {
  if (!el || typeof el !== 'object') return null
  const node = el as ElementLike
  return typeof node.closest === 'function' ? node : null
}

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
 * 這個 Delete 該不該作用在白板上？判斷依據是「使用者最後按下的是哪個東西」。
 *
 * 只看選取狀態不夠：點卡片裡的圖片放大、再關掉放大檢視時，React Flow 會因為
 * 焦點回到節點而重新選取那張卡片，接著按 Delete 就把卡片刪了——
 * 但使用者的意思明明是「刪這張圖」。所以改成：最後點的必須是白板本身
 * （空白處、卡片、連線），點圖片、放大檢視、右側編輯面板都不算。
 */
export function isBoardDeleteTarget(el: unknown): boolean {
  const node = asElement(el)
  if (!node) return false
  if (node.tagName === 'IMG') return false
  if (node.closest!(NON_BOARD)) return false
  return !!node.closest!('.react-flow')
}

/**
 * 卡片庫的批量刪除（側邊欄多選）該不該作用？
 * 反過來判斷：最後點的不能是白板、圖片、放大檢視或卡片編輯器——
 * 在白板上按 Delete 不該把卡片庫裡勾選的卡片一起丟進垃圾桶。
 */
export function isLibraryDeleteTarget(el: unknown): boolean {
  const node = asElement(el)
  if (!node) return false
  if (node.tagName === 'IMG') return false
  return !node.closest!(`${NON_BOARD}, .react-flow`)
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

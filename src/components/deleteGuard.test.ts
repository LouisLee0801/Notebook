import { describe, expect, it } from 'vitest'
import { isBoardDeleteTarget, isEditingContext, isLibraryDeleteTarget } from './deleteGuard'

const el = (tagName: string, opts: { editable?: boolean; inside?: boolean } = {}) => ({
  tagName,
  isContentEditable: opts.editable ?? false,
  closest: (sel: string) => (opts.inside && sel.includes('.board-card-editor') ? {} : null),
})

describe('isEditingContext', () => {
  it('白板空白處按刪除鍵：屬於白板', () => {
    expect(isEditingContext(el('BODY'), el('BODY'), false)).toBe(false)
  })

  it('卡片節點上按刪除鍵：屬於白板', () => {
    expect(isEditingContext(el('DIV'), el('BODY'), false)).toBe(false)
  })

  it('焦點在輸入框：不屬於白板', () => {
    expect(isEditingContext(el('INPUT'), el('INPUT'), false)).toBe(true)
  })

  it('焦點在 contenteditable 編輯器：不屬於白板', () => {
    expect(isEditingContext(el('DIV', { editable: true }), el('DIV', { editable: true }), false)).toBe(true)
  })

  it('點到編輯面板內不可聚焦的圖片（target 是圖片、焦點還在編輯器）：不屬於白板', () => {
    expect(isEditingContext(el('IMG', { inside: true }), el('BODY'), false)).toBe(true)
  })

  it('圖片放大檢視開著時：一律不屬於白板', () => {
    expect(isEditingContext(el('BODY'), el('BODY'), true)).toBe(true)
  })

  it('target 為 null 也不會爆', () => {
    expect(isEditingContext(null, null, false)).toBe(false)
  })
})

// closest 的假實作：inside 列出這個元素「位於哪些容器內」
const node = (tagName: string, inside: string[] = []) => ({
  tagName,
  isContentEditable: false,
  closest: (sel: string) => (inside.some((c) => sel.includes(c)) ? {} : null),
})

describe('isBoardDeleteTarget', () => {
  it('最後點的是白板卡片 → 刪白板上的項目', () => {
    expect(isBoardDeleteTarget(node('DIV', ['.react-flow']))).toBe(true)
  })

  it('最後點的是卡片裡的圖片 → 不刪卡片', () => {
    expect(isBoardDeleteTarget(node('IMG', ['.react-flow']))).toBe(false)
  })

  it('最後點的是圖片放大檢視（含 ✕ 與空白處）→ 不刪卡片', () => {
    expect(isBoardDeleteTarget(node('BUTTON', ['.image-lightbox']))).toBe(false)
  })

  it('最後點的是右側編輯卡片面板 → 不刪卡片', () => {
    expect(isBoardDeleteTarget(node('DIV', ['.board-card-editor']))).toBe(false)
  })

  it('最後點的在白板之外（側邊欄）→ 不刪白板項目', () => {
    expect(isBoardDeleteTarget(node('DIV', []))).toBe(false)
  })
})

describe('isLibraryDeleteTarget', () => {
  it('在卡片庫那側點過東西 → 可批量刪除', () => {
    expect(isLibraryDeleteTarget(node('DIV', []))).toBe(true)
  })

  it('人在白板上 → 不該連帶刪掉卡片庫勾選的卡片', () => {
    expect(isLibraryDeleteTarget(node('DIV', ['.react-flow']))).toBe(false)
  })

  it('放大檢視與卡片編輯面板也不算', () => {
    expect(isLibraryDeleteTarget(node('BUTTON', ['.image-lightbox']))).toBe(false)
    expect(isLibraryDeleteTarget(node('DIV', ['.board-card-editor']))).toBe(false)
  })
})

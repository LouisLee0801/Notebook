import { describe, expect, it } from 'vitest'
import { isEditingContext } from './deleteGuard'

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

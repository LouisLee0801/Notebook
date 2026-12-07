import { describe, expect, it } from 'vitest'
import { getSchema, type JSONContent } from '@tiptap/core'
import { EditorState } from '@tiptap/pm/state'
import { baseExtensions } from './extensions'
import { allowsTriggerAfter, charBefore, inCode } from './triggerRule'

const schema = getSchema(baseExtensions)

/** 建立文件，回傳第一個 `marker` 字元所在的位置 */
function stateAt(content: JSONContent[], marker: string) {
  const doc = schema.nodeFromJSON({ type: 'doc', content })
  let pos = -1
  doc.descendants((node, p) => {
    if (pos >= 0 || !node.isText || !node.text) return
    const i = node.text.indexOf(marker)
    if (i >= 0) pos = p + i
  })
  if (pos < 0) throw new Error(`找不到 ${marker}`)
  return { state: EditorState.create({ doc }), pos }
}
const p = (...inline: JSONContent[]): JSONContent => ({ type: 'paragraph', content: inline })
const t = (text: string, marks?: JSONContent['marks']): JSONContent => ({ type: 'text', text, ...(marks ? { marks } : {}) })

describe('allowsTriggerAfter', () => {
  it('行首、空白後面可以觸發', () => {
    expect(allowsTriggerAfter(null)).toBe(true)
    expect(allowsTriggerAfter(' ')).toBe(true)
    expect(allowsTriggerAfter('　')).toBe(true) // 全形空白
  })

  it('中文字、全形標點後面可以觸發（使用者回報的情境）', () => {
    for (const ch of ['天', '。', '，', '」', 'ㄅ', '￼']) expect(allowsTriggerAfter(ch)).toBe(true)
  })

  it('英文字母、數字、半形符號後面不觸發（網址、分數、日期）', () => {
    for (const ch of ['a', 'Z', '1', ':', '/', '.', ')']) expect(allowsTriggerAfter(ch)).toBe(false)
  })
})

describe('charBefore', () => {
  it('取得觸發字元前一個字', () => {
    const { state, pos } = stateAt([p(t('今天/'))], '/')
    expect(charBefore(state, pos)).toBe('天')
  })

  it('區塊開頭回傳 null', () => {
    const { state, pos } = stateAt([p(t('/'))], '/')
    expect(charBefore(state, pos)).toBeNull()
  })

  it('連結 chip 後面視為非 ASCII，可以觸發', () => {
    const { state, pos } = stateAt(
      [p({ type: 'cardLink', attrs: { cardId: 'x', label: 'HVDC' } }, t('/'))],
      '/',
    )
    expect(allowsTriggerAfter(charBefore(state, pos))).toBe(true)
  })

  it('跨格式邊界也讀得到前一個字（粗體後面接著打）', () => {
    const { state, pos } = stateAt([p(t('重點', [{ type: 'bold' }]), t('/'))], '/')
    expect(charBefore(state, pos)).toBe('點')
  })
})

describe('inCode', () => {
  it('程式碼區塊內不觸發', () => {
    const { state, pos } = stateAt([{ type: 'codeBlock', content: [t('a / b')] }], '/')
    expect(inCode(state, pos)).toBe(true)
  })

  it('行內程式碼內不觸發', () => {
    const { state, pos } = stateAt([p(t('路徑 '), t('src/a', [{ type: 'code' }]))], '/')
    expect(inCode(state, pos)).toBe(true)
  })

  it('一般段落不算程式碼', () => {
    const { state, pos } = stateAt([p(t('今天/'))], '/')
    expect(inCode(state, pos)).toBe(false)
  })
})

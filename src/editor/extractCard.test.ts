import { describe, expect, it } from 'vitest'
import { getSchema, type JSONContent } from '@tiptap/core'
import { EditorState, NodeSelection, TextSelection } from '@tiptap/pm/state'
import { baseExtensions } from './extensions'
import { buildExtraction, planExtraction } from './extractCard'
import { extractText } from './text'

const schema = getSchema(baseExtensions)
const p = (text: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text }] })

/** 建立文件並選取 [from, to]（以文字內容定位，省得手算位置） */
function stateWith(content: JSONContent[], startText: string, endText: string) {
  const doc = schema.nodeFromJSON({ type: 'doc', content })
  let from = -1
  let to = -1
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return
    const s = node.text.indexOf(startText)
    if (s >= 0 && from < 0) from = pos + s
    const e = node.text.indexOf(endText)
    if (e >= 0) to = pos + e + endText.length
  })
  return EditorState.create({ doc, selection: TextSelection.create(doc, from, to) })
}

describe('planExtraction', () => {
  it('單行：整行變標題，內文留空', () => {
    const plan = planExtraction([p('換流站')], '換流站')
    expect(plan.title).toBe('換流站')
    expect(plan.content).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] })
  })

  it('多段：第一段變標題，其餘變內文', () => {
    const plan = planExtraction([p('HVDC 是什麼'), p('高壓直流輸電'), p('適合長距離')], 'HVDC 是什麼\n高壓直流輸電\n適合長距離')
    expect(plan.title).toBe('HVDC 是什麼')
    expect(extractText(plan.content)).toBe('高壓直流輸電\n適合長距離')
  })

  it('第一行太長：標題截短，完整內容留在內文', () => {
    const long = '長'.repeat(80)
    const plan = planExtraction([p(long)], long)
    expect(plan.title).toBe(`${'長'.repeat(60)}…`)
    expect(extractText(plan.content)).toBe(long)
  })

  it('第一塊是清單：不拿掉，整份清單留在內文', () => {
    const list: JSONContent = {
      type: 'bulletList',
      content: [{ type: 'listItem', content: [p('第一項')] }, { type: 'listItem', content: [p('第二項')] }],
    }
    const plan = planExtraction([list], '第一項\n第二項')
    expect(plan.title).toBe('第一項')
    expect(plan.content.content).toEqual([list])
  })
})

describe('buildExtraction', () => {
  it('段落中的一小段：原處換成連結，前後文字保留', () => {
    const state = stateWith([p('HVDC 使用換流站將交流轉成直流')], '換流站', '換流站')
    const result = buildExtraction(state, 'new-id')
    if (!result.ok) throw new Error(result.reason)
    expect(result.title).toBe('換流站')
    const json = result.tr.doc.toJSON() as JSONContent
    expect(json.content?.[0].content).toEqual([
      { type: 'text', text: 'HVDC 使用' },
      { type: 'cardLink', attrs: { cardId: 'new-id', label: '換流站' } },
      { type: 'text', text: '將交流轉成直流' },
    ])
  })

  it('跨多段：搬到新卡片，原處剩一個連結', () => {
    const state = stateWith([p('前言'), p('HVDC 是什麼'), p('高壓直流輸電'), p('結語')], 'HVDC 是什麼', '高壓直流輸電')
    const result = buildExtraction(state, 'new-id')
    if (!result.ok) throw new Error(result.reason)
    expect(result.title).toBe('HVDC 是什麼')
    expect(extractText(result.content)).toBe('高壓直流輸電')
    const texts = (result.tr.doc.toJSON() as JSONContent).content?.map((b) => extractText(b))
    expect(texts?.[0]).toBe('前言')
    expect(texts?.[1]).toBe('HVDC 是什麼') // 連結以標題顯示
    expect(texts).toContain('結語')
    expect(JSON.stringify(result.tr.doc.toJSON())).not.toContain('高壓直流輸電')
  })

  it('選取帶格式的文字：格式跟著搬到新卡片', () => {
    const bold: JSONContent = {
      type: 'paragraph',
      content: [
        { type: 'text', text: '標題行' },
      ],
    }
    const rich: JSONContent = {
      type: 'paragraph',
      content: [{ type: 'text', text: '重點', marks: [{ type: 'bold' }] }, { type: 'text', text: '說明' }],
    }
    const state = stateWith([bold, rich], '標題行', '說明')
    const result = buildExtraction(state, 'x')
    if (!result.ok) throw new Error(result.reason)
    expect(JSON.stringify(result.content)).toContain('"bold"')
  })

  it('沒有選取：不動作', () => {
    const doc = schema.nodeFromJSON({ type: 'doc', content: [p('abc')] })
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 2) })
    expect(buildExtraction(state, 'x').ok).toBe(false)
  })

  it('程式碼區塊：拒絕', () => {
    const state = stateWith([{ type: 'codeBlock', content: [{ type: 'text', text: 'const a = 1' }] }], 'const', 'a')
    expect(buildExtraction(state, 'x').ok).toBe(false)
  })

  it('選取整張圖片：圖片搬到新卡片，原處留連結', () => {
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [p('上文'), { type: 'image', attrs: { src: 'data:image/png;base64,AAAA' } }, p('下文')],
    })
    let imagePos = -1
    doc.descendants((node, pos) => {
      if (node.type.name === 'image') imagePos = pos
    })
    const state = EditorState.create({ doc, selection: NodeSelection.create(doc, imagePos) })
    const result = buildExtraction(state, 'img-card')
    if (!result.ok) throw new Error(result.reason)
    expect(JSON.stringify(result.content)).toContain('data:image/png')
    const after = JSON.stringify(result.tr.doc.toJSON())
    expect(after).not.toContain('data:image/png')
    expect(after).toContain('img-card')
  })
})

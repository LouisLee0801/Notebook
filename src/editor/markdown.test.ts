import { describe, expect, it } from 'vitest'
import { jsonToMarkdown } from './markdown'
import {
  extractText,
  highlightSegments,
  makeSnippet,
  matchesAll,
  searchCards,
  stripHtml,
  tokenize,
} from './text'

const doc = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '標題' }] },
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: '粗體', marks: [{ type: 'bold' }] },
        { type: 'text', text: ' 與 ' },
        { type: 'cardLink', attrs: { cardId: 'x', label: '另一張卡' } },
      ],
    },
    {
      type: 'bulletList',
      content: [
        {
          type: 'listItem',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '項目一' }] }],
        },
      ],
    },
    {
      type: 'taskList',
      content: [
        {
          type: 'taskItem',
          attrs: { checked: true },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '完成的事' }] }],
        },
      ],
    },
    { type: 'horizontalRule' },
    {
      type: 'codeBlock',
      attrs: { language: 'ts' },
      content: [{ type: 'text', text: 'const a = 1' }],
    },
  ],
}

describe('jsonToMarkdown', () => {
  it('renders blocks, marks, links, lists, tasks and code', () => {
    const md = jsonToMarkdown(doc)
    expect(md).toContain('## 標題')
    expect(md).toContain('**粗體** 與 [[另一張卡]]')
    expect(md).toContain('- 項目一')
    expect(md).toContain('- [x] 完成的事')
    expect(md).toContain('---')
    expect(md).toContain('```ts\nconst a = 1\n```')
  })
})

describe('jsonToMarkdown: table and image', () => {
  it('renders tables as markdown with header separator', () => {
    const table = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '欄一' }] }] },
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '欄二' }] }] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'b' }] }] },
              ],
            },
          ],
        },
      ],
    }
    const md = jsonToMarkdown(table)
    expect(md).toBe('| 欄一 | 欄二 |\n| --- | --- |\n| a | b |')
  })

  it('renders images', () => {
    const md = jsonToMarkdown({
      type: 'doc',
      content: [{ type: 'image', attrs: { src: 'data:image/png;base64,xyz' } }],
    })
    expect(md).toBe('![圖片](data:image/png;base64,xyz)')
  })
})

describe('extractText / searchCards', () => {
  it('extracts plain text including card link labels', () => {
    const text = extractText(doc)
    expect(text).toContain('標題')
    expect(text).toContain('粗體 與 另一張卡')
  })

  it('searches title and content with snippet', () => {
    const cards = [
      { id: '1', title: '會議記錄', content: doc },
      { id: '2', title: '其他', content: { type: 'doc', content: [] } },
    ]
    expect(searchCards(cards, '會議')[0].id).toBe('1')
    const byContent = searchCards(cards, '項目一')
    expect(byContent).toHaveLength(1)
    expect(byContent[0].snippet).toContain('項目一')
    expect(searchCards(cards, '')).toHaveLength(0)
  })
})

describe('搜尋的文字比對', () => {
  const cards = [
    { id: 'a', title: '口袋證券', content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'HVDC 高壓直流輸電介紹' }] }] } },
    { id: 'b', title: 'HVDC 介紹', content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '與證券無關' }] }] } },
    { id: 'c', title: '晚餐', content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '咖哩飯' }] }] } },
  ]

  it('tokenize：空白（含全形）分隔、轉小寫、去重', () => {
    expect(tokenize('  HVDC　介紹 hvdc ')).toEqual(['hvdc', '介紹'])
    expect(tokenize('   ')).toEqual([])
  })

  it('matchesAll：每個關鍵字都要出現', () => {
    expect(matchesAll('HVDC 高壓直流', ['hvdc', '直流'])).toBe(true)
    expect(matchesAll('HVDC 高壓直流', ['hvdc', '交流'])).toBe(false)
    expect(matchesAll('任何文字', [])).toBe(false)
  })

  it('searchCards：多個關鍵字可分別落在標題與內文', () => {
    expect(searchCards(cards, '證券 hvdc').map((r) => r.id)).toEqual(['a', 'b'])
    expect(searchCards(cards, '證券 咖哩')).toEqual([])
  })

  it('searchCards：標題命中的排在只有內文命中的前面', () => {
    // a 只有內文有 HVDC，b 標題就有
    expect(searchCards(cards, 'HVDC').map((r) => r.id)).toEqual(['b', 'a'])
  })

  it('searchCards：預覽擷取命中處前後文字', () => {
    expect(searchCards(cards, '直流')[0].snippet).toContain('高壓直流輸電')
  })

  it('makeSnippet：長文只取命中處附近並加上刪節號', () => {
    const text = `${'前'.repeat(50)}關鍵字${'後'.repeat(80)}`
    const snippet = makeSnippet(text, ['關鍵字'])
    expect(snippet.startsWith('…')).toBe(true)
    expect(snippet.endsWith('…')).toBe(true)
    expect(snippet).toContain('關鍵字')
    expect(snippet.length).toBeLessThan(80)
  })

  it('highlightSegments：標出命中片段，重疊的合併', () => {
    expect(highlightSegments('白板書寫', ['白板', '板書'])).toEqual([
      { text: '白板書', hit: true },
      { text: '寫', hit: false },
    ])
    expect(highlightSegments('Hello hello', ['hello'])).toEqual([
      { text: 'Hello', hit: true },
      { text: ' ', hit: false },
      { text: 'hello', hit: true },
    ])
    expect(highlightSegments('沒命中', ['xyz'])).toEqual([{ text: '沒命中', hit: false }])
  })

  it('stripHtml：去標籤與常見實體', () => {
    expect(stripHtml('<p>A&nbsp;&amp;&nbsp;B</p><p>&lt;C&gt;</p>')).toBe('A & B <C>')
  })
})

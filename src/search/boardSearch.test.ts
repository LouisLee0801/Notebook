import { describe, expect, it } from 'vitest'
import { describeBoardHit, focusTargetOf, locateCards, searchBoards } from './boardSearch'

const boards = [
  { id: 'b1', name: '投資研究' },
  { id: 'b2', name: '讀書筆記' },
  { id: 'b3', name: '空白板' },
]
const instances = [
  { id: 'i1', cardId: 'c1', whiteboardId: 'b1' },
  { id: 'i2', cardId: 'c1', whiteboardId: 'b2' },
  { id: 'i3', cardId: 'c2', whiteboardId: 'b2' },
  { id: 'i4', cardId: 'c1', whiteboardId: 'b1' }, // 同一塊白板放兩次
  { id: 'i5', cardId: 'c1', whiteboardId: 'gone' }, // 白板已刪除
]
const notes = [
  { id: 'n1', whiteboardId: 'b3', text: '<p>記得問 <b>HVDC</b> 報價</p>' },
  { id: 'n2', whiteboardId: 'b2', text: '<p>無關的便利貼</p>' },
]

describe('locateCards', () => {
  const where = locateCards(instances, boards)

  it('列出卡片所在的每一塊白板', () => {
    expect(where.get('c1')?.map((l) => l.boardName)).toEqual(['投資研究', '讀書筆記'])
  })

  it('同一塊白板放多次只算一次，並指向第一個實例', () => {
    expect(where.get('c1')?.[0]).toEqual({ boardId: 'b1', boardName: '投資研究', instanceId: 'i1' })
  })

  it('已刪除的白板不列入', () => {
    expect(where.get('c1')?.some((l) => l.boardId === 'gone')).toBe(false)
  })

  it('沒上過白板的卡片查不到', () => {
    expect(where.get('nope')).toBeUndefined()
  })
})

describe('searchBoards', () => {
  const data = { boards, instances, notes }

  it('用白板名稱找', () => {
    const hits = searchBoards(data, [], '讀書')
    expect(hits.map((h) => h.id)).toEqual(['b2'])
    expect(hits[0].nameHit).toBe(true)
    expect(focusTargetOf(hits[0])).toBeUndefined() // 找的是白板本身，不特別定位
  })

  it('用卡片內容找到它所在的白板，並能定位到那張卡片', () => {
    const hits = searchBoards(data, [{ id: 'c2', title: '原子習慣' }], '習慣')
    expect(hits.map((h) => h.id)).toEqual(['b2'])
    expect(hits[0].nameHit).toBe(false)
    expect(focusTargetOf(hits[0])).toBe('i3')
    expect(describeBoardHit(hits[0])).toBe('含卡片「原子習慣」')
  })

  it('用便利貼文字找到白板（HTML 標籤不影響、不分大小寫）', () => {
    const hits = searchBoards(data, [], 'hvdc 報價')
    expect(hits.map((h) => h.id)).toEqual(['b3'])
    expect(focusTargetOf(hits[0])).toBe('n1')
    expect(describeBoardHit(hits[0])).toContain('便利貼：')
  })

  it('名稱符合的排前面，其餘依符合內容多寡排序', () => {
    const hits = searchBoards(
      { boards: [...boards, { id: 'b4', name: 'HVDC 專案' }], instances, notes },
      [{ id: 'c1', title: 'HVDC 介紹' }],
      'HVDC',
    )
    // b4 名稱符合；b1 有兩個實例、b2 一個、b3 一張便利貼
    expect(hits.map((h) => h.id)).toEqual(['b4', 'b1', 'b2', 'b3'])
    expect(describeBoardHit(hits[1])).toBe('含卡片「HVDC 介紹」等 2 張')
  })

  it('空白查詢不回傳任何結果', () => {
    expect(searchBoards(data, [], '   ')).toEqual([])
  })

  it('沒有任何符合就回傳空陣列', () => {
    expect(searchBoards(data, [], '不存在的字')).toEqual([])
  })
})

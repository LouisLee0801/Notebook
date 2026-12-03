import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from './database'
import { cardRepository } from './cardRepository'
import { boardItemsRepository, whiteboardRepository } from './whiteboardRepository'

describe('whiteboardRepository', () => {
  beforeEach(async () => {
    await Promise.all([
      db.cards.clear(),
      db.whiteboards.clear(),
      db.cardInstances.clear(),
      db.boardEdges.clear(),
    ])
  })

  it('creates and renames a whiteboard', async () => {
    const board = await whiteboardRepository.create('思考板', null, 1000)
    await whiteboardRepository.rename(board.id, '新名字', 2000)
    const boards = await whiteboardRepository.list()
    expect(boards).toHaveLength(1)
    expect(boards[0].name).toBe('新名字')
  })

  it('same card can appear on two boards (一卡多板)', async () => {
    const card = await cardRepository.create()
    const a = await whiteboardRepository.create('A')
    const b = await whiteboardRepository.create('B')
    await boardItemsRepository.addInstance(a.id, card.id, 0, 0)
    await boardItemsRepository.addInstance(b.id, card.id, 100, 100)

    const onA = await boardItemsRepository.listByBoard(a.id)
    const onB = await boardItemsRepository.listByBoard(b.id)
    expect(onA.instances[0].cardId).toBe(card.id)
    expect(onB.instances[0].cardId).toBe(card.id)
    // 內容單一來源：兩板實例都指向同一張卡
    await cardRepository.update(card.id, { title: '改了' })
    expect((await cardRepository.get(card.id))?.title).toBe('改了')
  })

  it('removing an instance cascades its edges', async () => {
    const card = await cardRepository.create()
    const board = await whiteboardRepository.create('A')
    const i1 = await boardItemsRepository.addInstance(board.id, card.id, 0, 0)
    const i2 = await boardItemsRepository.addInstance(board.id, card.id, 200, 0)
    await boardItemsRepository.addEdge({
      id: 'e1',
      whiteboardId: board.id,
      fromInstanceId: i1.id,
      toInstanceId: i2.id,
      label: null,
      arrow: 'forward',
    })

    await boardItemsRepository.removeInstance(i1.id)
    const { instances, edges } = await boardItemsRepository.listByBoard(board.id)
    expect(instances).toHaveLength(1)
    expect(edges).toHaveLength(0)
  })

  it('deleting a board removes its items but keeps cards', async () => {
    const card = await cardRepository.create()
    const board = await whiteboardRepository.create('A')
    await boardItemsRepository.addInstance(board.id, card.id, 0, 0)
    await whiteboardRepository.remove(board.id)

    expect(await whiteboardRepository.list()).toHaveLength(0)
    expect(await db.cardInstances.count()).toBe(0)
    expect(await cardRepository.get(card.id)).toBeDefined()
  })
})

describe('listConnectionsOfCard（卡片頁的「白板上的連線」）', () => {
  beforeEach(async () => {
    await db.cardInstances.clear()
    await db.boardEdges.clear()
  })

  const edge = (id: string, from: string, to: string, label: string | null = null) => ({
    id,
    whiteboardId: 'b1',
    fromInstanceId: from,
    toInstanceId: to,
    label,
    arrow: 'forward' as const,
  })

  it('列出連出去與連進來的卡片，含方向、標籤與所在白板', async () => {
    const a = await boardItemsRepository.addInstance('b1', 'card-a', 0, 0)
    const b = await boardItemsRepository.addInstance('b1', 'card-b', 300, 0)
    const c = await boardItemsRepository.addInstance('b1', 'card-c', 600, 0)
    await db.boardEdges.bulkAdd([edge('e1', a.id, b.id, '導致'), edge('e2', c.id, a.id)])

    const list = await boardItemsRepository.listConnectionsOfCard('card-a')
    expect(list).toHaveLength(2)
    expect(list.find((x) => x.edgeId === 'e1')).toMatchObject({
      direction: 'out',
      otherCardId: 'card-b',
      otherInstanceId: b.id,
      label: '導致',
      boardId: 'b1',
    })
    expect(list.find((x) => x.edgeId === 'e2')).toMatchObject({ direction: 'in', otherCardId: 'card-c' })
  })

  it('同一張卡片在不同白板上的連線都會列出', async () => {
    const a1 = await boardItemsRepository.addInstance('b1', 'card-a', 0, 0)
    const b1 = await boardItemsRepository.addInstance('b1', 'card-b', 300, 0)
    const a2 = await boardItemsRepository.addInstance('b2', 'card-a', 0, 0)
    const c2 = await boardItemsRepository.addInstance('b2', 'card-c', 300, 0)
    await db.boardEdges.bulkAdd([
      edge('e1', a1.id, b1.id),
      { ...edge('e2', a2.id, c2.id), whiteboardId: 'b2' },
    ])
    const list = await boardItemsRepository.listConnectionsOfCard('card-a')
    expect(list.map((x) => `${x.boardId}:${x.otherCardId}`).sort()).toEqual(['b1:card-b', 'b2:card-c'])
  })

  it('另一端已不存在、或只是同一張卡片的另一個分身，都不列', async () => {
    const a = await boardItemsRepository.addInstance('b1', 'card-a', 0, 0)
    const twin = await boardItemsRepository.addInstance('b1', 'card-a', 300, 0)
    await db.boardEdges.bulkAdd([edge('e1', a.id, twin.id), edge('e2', a.id, 'missing')])
    expect(await boardItemsRepository.listConnectionsOfCard('card-a')).toEqual([])
  })

  it('沒上過白板的卡片沒有連線', async () => {
    expect(await boardItemsRepository.listConnectionsOfCard('nobody')).toEqual([])
  })
})

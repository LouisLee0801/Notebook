import { db } from './database'
import type { BoardEdge, BoardNote, CardInstance, Section, Whiteboard } from '../types'

/** 卡片在某塊白板上的一條連線（從這張卡片的角度看） */
export interface BoardConnection {
  edgeId: string
  boardId: string
  /** out：這張卡片連出去；in：別張卡片連過來 */
  direction: 'out' | 'in'
  otherCardId: string
  otherInstanceId: string
  label: string | null
}

export const whiteboardRepository = {
  async list(): Promise<Whiteboard[]> {
    return db.whiteboards.orderBy('updatedAt').reverse().toArray()
  },

  async create(name: string, folderId: string | null = null, now = Date.now()): Promise<Whiteboard> {
    const board: Whiteboard = {
      id: crypto.randomUUID(),
      name,
      parentId: null,
      createdAt: now,
      updatedAt: now,
      folderId,
    }
    await db.whiteboards.add(board)
    return board
  },

  /** 把白板搬進資料夾（null = 未分類）（#1） */
  async setFolder(ids: string[], folderId: string | null, now = Date.now()): Promise<void> {
    await db.transaction('rw', db.whiteboards, async () => {
      for (const id of ids) await db.whiteboards.update(id, { folderId, updatedAt: now })
    })
  },

  async rename(id: string, name: string, now = Date.now()): Promise<void> {
    await db.whiteboards.update(id, { name, updatedAt: now })
  },

  /** 刪除白板連同其上的實例、連線、區域與便利貼；卡片本身不受影響 */
  async remove(id: string): Promise<void> {
    await db.transaction(
      'rw',
      [db.whiteboards, db.cardInstances, db.boardEdges, db.sections, db.boardNotes],
      async () => {
        await db.cardInstances.where('whiteboardId').equals(id).delete()
        await db.boardEdges.where('whiteboardId').equals(id).delete()
        await db.sections.where('whiteboardId').equals(id).delete()
        await db.boardNotes.where('whiteboardId').equals(id).delete()
        await db.whiteboards.delete(id)
      },
    )
  },
}

export const boardItemsRepository = {
  async listByBoard(whiteboardId: string): Promise<{
    instances: CardInstance[]
    edges: BoardEdge[]
    sections: Section[]
    notes: BoardNote[]
  }> {
    const [instances, edges, sections, notes] = await Promise.all([
      db.cardInstances.where('whiteboardId').equals(whiteboardId).toArray(),
      db.boardEdges.where('whiteboardId').equals(whiteboardId).toArray(),
      db.sections.where('whiteboardId').equals(whiteboardId).toArray(),
      db.boardNotes.where('whiteboardId').equals(whiteboardId).toArray(),
    ])
    return { instances, edges, sections, notes }
  },

  async addInstance(
    whiteboardId: string,
    cardId: string,
    x: number,
    y: number,
  ): Promise<CardInstance> {
    const instance: CardInstance = {
      id: crypto.randomUUID(),
      whiteboardId,
      cardId,
      x,
      y,
      width: 280,
      height: 0,
      color: null,
      sectionId: null,
      collapsed: false,
    }
    await db.cardInstances.add(instance)
    return instance
  },

  async moveInstance(id: string, x: number, y: number): Promise<void> {
    await db.cardInstances.update(id, { x, y })
  },

  async resizeInstance(
    id: string,
    rect: { x: number; y: number; width: number; height: number },
  ): Promise<void> {
    await db.cardInstances.update(id, rect)
  },

  /** 從白板移除實例，並清掉連到它的線；卡片本身不受影響 */
  async removeInstance(id: string): Promise<void> {
    await db.transaction('rw', [db.cardInstances, db.boardEdges], async () => {
      await db.boardEdges.where('fromInstanceId').equals(id).delete()
      await db.boardEdges.where('toInstanceId').equals(id).delete()
      await db.cardInstances.delete(id)
    })
  },

  async setInstanceColor(id: string, color: string | null): Promise<void> {
    await db.cardInstances.update(id, { color })
  },

  /** 卡片在白板上的收合狀態（存進資料庫才能跨裝置保留） */
  async setInstanceCollapsed(id: string, collapsed: boolean): Promise<void> {
    await db.cardInstances.update(id, { collapsed })
  },

  // ---- 還原用（#4 上一步）：以原本的 id 寫回，重做時也是同一筆 ----

  async putInstance(instance: CardInstance): Promise<void> {
    await db.cardInstances.put(instance)
  },

  async putEdge(edge: BoardEdge): Promise<void> {
    await db.boardEdges.put(edge)
  },

  async putSection(section: Section): Promise<void> {
    await db.sections.put(section)
  },

  async putNote(note: BoardNote): Promise<void> {
    await db.boardNotes.put(note)
  },

  async addEdge(edge: BoardEdge): Promise<void> {
    await db.boardEdges.add(edge)
  },

  async updateEdgeLabel(id: string, label: string | null): Promise<void> {
    await db.boardEdges.update(id, { label })
  },

  async removeEdge(id: string): Promise<void> {
    await db.boardEdges.delete(id)
  },

  // ---- Section 區域 ----

  async addSection(whiteboardId: string, x: number, y: number): Promise<Section> {
    const section: Section = {
      id: crypto.randomUUID(),
      whiteboardId,
      name: '新區域',
      x,
      y,
      width: 420,
      height: 300,
      collapsed: false,
    }
    await db.sections.add(section)
    return section
  },

  async updateSection(
    id: string,
    patch: Partial<Pick<Section, 'name' | 'x' | 'y' | 'width' | 'height' | 'collapsed'>>,
  ): Promise<void> {
    await db.sections.update(id, patch)
  },

  async removeSection(id: string): Promise<void> {
    await db.sections.delete(id)
  },

  // ---- 便利貼 ----

  /**
   * 這張卡片在各白板上的連線（不分白板，逐條列出）。
   * 白板上畫的線和內文的 [[連結]] 是兩套；這裡唯讀地把前者攤給卡片頁看。
   */
  async listConnectionsOfCard(cardId: string): Promise<BoardConnection[]> {
    const mine = await db.cardInstances.where('cardId').equals(cardId).toArray()
    const result: BoardConnection[] = []
    for (const inst of mine) {
      const outgoing = await db.boardEdges.where('fromInstanceId').equals(inst.id).toArray()
      const incoming = await db.boardEdges.where('toInstanceId').equals(inst.id).toArray()
      const pairs = [
        ...outgoing.map((edge) => ({ edge, direction: 'out' as const, otherId: edge.toInstanceId })),
        ...incoming.map((edge) => ({ edge, direction: 'in' as const, otherId: edge.fromInstanceId })),
      ]
      for (const { edge, direction, otherId } of pairs) {
        const other = await db.cardInstances.get(otherId)
        // 另一端不是卡片（或已不存在）、或是同一張卡片的另一個分身，都不列
        if (!other || other.cardId === cardId) continue
        result.push({
          edgeId: edge.id,
          boardId: inst.whiteboardId,
          direction,
          otherCardId: other.cardId,
          otherInstanceId: other.id,
          label: edge.label,
        })
      }
    }
    return result
  },

  /** 跨白板列出所有卡片實例（搜尋用：查某張卡片放在哪些白板上） */
  async listAllInstances(): Promise<CardInstance[]> {
    return db.cardInstances.toArray()
  },

  /** 跨白板列出所有便利貼（側邊欄總表用） */
  async listAllNotes(): Promise<BoardNote[]> {
    return db.boardNotes.toArray()
  },

  async addNote(whiteboardId: string, x: number, y: number): Promise<BoardNote> {
    const note: BoardNote = {
      id: crypto.randomUUID(),
      whiteboardId,
      text: '',
      x,
      y,
      width: 200,
      height: 140,
    }
    await db.boardNotes.add(note)
    return note
  },

  async updateNote(
    id: string,
    patch: Partial<Pick<BoardNote, 'text' | 'x' | 'y' | 'width' | 'height'>>,
  ): Promise<void> {
    await db.boardNotes.update(id, patch)
  },

  async removeNote(id: string): Promise<void> {
    await db.boardNotes.delete(id)
  },
}

import { db } from './database'
import { createEmptyCard, type Card } from '../types'

// 所有資料存取都走 repository 層（docs/development-plans.md 共通工程守則），
// 之後接 Supabase 時只需替換此檔的實作。

export const cardRepository = {
  /** 未刪除、未封存的卡片，依更新時間新→舊 */
  async list(): Promise<Card[]> {
    const cards = await db.cards
      .orderBy('updatedAt')
      .reverse()
      .filter((c) => c.deletedAt === null && c.archivedAt === null)
      .toArray()
    return cards
  },

  async get(id: string): Promise<Card | undefined> {
    return db.cards.get(id)
  },

  async create(now = Date.now(), folderId: string | null = null): Promise<Card> {
    const card = { ...createEmptyCard(now), folderId }
    await db.cards.add(card)
    return card
  },

  /** 建立一張已有內容的卡片（「抽成卡片」用）；id 可由呼叫端先決定，方便先插入連結 */
  async createWith(
    init: Partial<Pick<Card, 'id' | 'title' | 'content' | 'folderId'>>,
    now = Date.now(),
  ): Promise<Card> {
    const card = { ...createEmptyCard(now), ...init }
    await db.cards.add(card)
    return card
  },

  async update(
    id: string,
    patch: Partial<Pick<Card, 'title' | 'titleHtml' | 'content' | 'archivedAt' | 'folderId'>>,
    now = Date.now(),
  ): Promise<void> {
    await db.cards.update(id, { ...patch, updatedAt: now })
  },

  /**
   * 只換內容、不動最後修改時間：給「內容意義沒變」的改寫用（例如圖片換成雲端參照）。
   * 不更新時間，才不會因此蓋掉別台電腦在這之後做的真正修改。
   */
  async replaceContent(id: string, content: unknown): Promise<void> {
    await db.cards.update(id, { content })
  },

  /** 軟刪除（進垃圾桶，data-model.md 設計要點 4） */
  async softDelete(id: string, now = Date.now()): Promise<void> {
    await db.cards.update(id, { deletedAt: now, updatedAt: now })
  },

  /** 在垃圾桶裡的卡片 id（只讀 deletedAt 索引，不把內容讀進記憶體） */
  async listTrashedIds(): Promise<string[]> {
    // IndexedDB 不為 null 建索引，所以 deletedAt 索引裡只有被刪除的卡片
    return (await db.cards.orderBy('deletedAt').primaryKeys()).map(String)
  },

  /** 垃圾桶內容，依刪除時間新→舊 */
  async listTrashed(): Promise<Card[]> {
    const cards = await db.cards.filter((c) => c.deletedAt !== null).toArray()
    return cards.sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))
  },

  async restore(id: string, now = Date.now()): Promise<void> {
    await db.cards.update(id, { deletedAt: null, updatedAt: now })
  },

  /** 清空垃圾桶：把所有已軟刪除的卡片永久刪除（#1） */
  async emptyTrash(): Promise<number> {
    const trashed = await db.cards.filter((c) => c.deletedAt !== null).toArray()
    for (const card of trashed) await this.hardDelete(card.id)
    return trashed.length
  },

  /** 永久刪除：連同白板實例、相關連線、雙向連結與標籤關聯一併清除 */
  async hardDelete(id: string): Promise<void> {
    await db.transaction(
      'rw',
      [db.cards, db.cardInstances, db.boardEdges, db.cardLinks, db.cardTags],
      async () => {
        const instances = await db.cardInstances.where('cardId').equals(id).toArray()
        for (const instance of instances) {
          await db.boardEdges.where('fromInstanceId').equals(instance.id).delete()
          await db.boardEdges.where('toInstanceId').equals(instance.id).delete()
        }
        await db.cardInstances.where('cardId').equals(id).delete()
        await db.cardLinks.where('fromCardId').equals(id).delete()
        await db.cardLinks.where('toCardId').equals(id).delete()
        await db.cardTags.where('cardId').equals(id).delete()
        await db.cards.delete(id)
      },
    )
  },
}

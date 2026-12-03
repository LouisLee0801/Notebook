import { create } from 'zustand'
import type { CardInstance } from '../types'
import { db } from '../db/database'
import { boardItemsRepository } from '../db/whiteboardRepository'

// 跨白板的卡片實例總表：回答「這張卡片放在哪些白板上」。
// 卡片頁的所在白板、卡片庫的「未上白板」篩選、搜尋結果的白板位置都靠它。
interface InstanceStore {
  instances: CardInstance[]
  /** 白板連線每變動一次就加一：要重新查連線的畫面訂閱它即可 */
  edgeVersion: number
  load: () => Promise<void>
}

export const useInstanceStore = create<InstanceStore>((set) => ({
  instances: [],
  edgeVersion: 0,
  load: async () => {
    set({ instances: await boardItemsRepository.listAllInstances() })
  },
}))

// 卡片上板／下板的入口很多（拖曳、新增、刪除、上一步、別台電腦同步過來…），
// 逐一通知容易漏，所以直接掛在資料表上：只要有實例新增或刪除就重新讀取。
let reloadTimer: ReturnType<typeof setTimeout> | null = null
function scheduleReload(): void {
  if (reloadTimer) clearTimeout(reloadTimer)
  // hook 在交易提交前就觸發，稍等一下再讀才讀得到新資料；順便合併連續的變更
  reloadTimer = setTimeout(() => {
    reloadTimer = null
    void useInstanceStore.getState().load()
  }, 120)
}

db.cardInstances.hook('creating', () => scheduleReload())
db.cardInstances.hook('deleting', () => scheduleReload())

// 連線同理：新增、刪除、改標籤都讓版本號往前，卡片頁的「白板上的連線」才會跟著更新
let edgeTimer: ReturnType<typeof setTimeout> | null = null
function bumpEdges(): void {
  if (edgeTimer) clearTimeout(edgeTimer)
  edgeTimer = setTimeout(() => {
    edgeTimer = null
    useInstanceStore.setState((s) => ({ edgeVersion: s.edgeVersion + 1 }))
  }, 120)
}

db.boardEdges.hook('creating', () => bumpEdges())
db.boardEdges.hook('deleting', () => bumpEdges())
db.boardEdges.hook('updating', () => bumpEdges())

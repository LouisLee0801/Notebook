import { create } from 'zustand'
import { db } from '../db/database'
import { useCardStore } from '../store/useCardStore'
import {
  assetRef,
  collectAssetIds,
  collectDataUrls,
  decodeDataUrl,
  replaceSrcs,
  sha256Hex,
  type DecodedFile,
} from './assetRefs'
import { downloadAsset, isSetupProblem, uploadAsset } from './assetCloud'
import { loadLocalAsset, saveLocalAsset, setAssetDownloader } from './assetStore'
import { isEditorOpen } from './openEditors'

// 把圖片與附件從卡片內容搬到雲端儲存空間。
//
// 為什麼：圖片原本整張塞在卡片內容裡，改一個字就要把整張卡片（連同所有截圖）
// 重新上傳一次。搬出去之後，卡片只剩文字與參照，同步又小又快。
//
// 最重要的原則——「先確定雲端有，才動卡片」：
//   1. 檔案上傳成功
//   2. 而且確認真的讀得回來（每次登入驗證一次）
//   3. 才把卡片裡的 data URL 換成參照
// 任何一步失敗（離線、儲存空間還沒設定、權限不對）都維持原樣：
// 圖片繼續留在卡片裡，一切照舊，只是沒有變小。所以最壞的情況是「沒效果」，不會掉圖。

export interface AssetSyncStatus {
  /** off：未登入｜idle：待命｜working：處理中｜unavailable：雲端儲存空間不能用 */
  state: 'off' | 'idle' | 'working' | 'unavailable'
  /** 給人看的說明（不能用時是原因） */
  message: string
  /** 還留在卡片內容裡、等著搬出去的檔案數 */
  pending: number
  /** 這次登入以來搬出去的檔案數 */
  moved: number
}

export const useAssetSyncStatus = create<AssetSyncStatus>(() => ({
  state: 'off',
  message: '',
  pending: 0,
  moved: 0,
}))

/** 雲端操作（抽出來是為了測試時可以換成假的） */
export interface AssetCloud {
  upload: (userId: string, id: string, file: DecodedFile) => Promise<void>
  download: (userId: string, id: string) => Promise<DecodedFile>
}

const realCloud: AssetCloud = { upload: uploadAsset, download: downloadAsset }

const RUN_EVERY_MS = 60_000
const RETRY_UNAVAILABLE_MS = 10 * 60_000

export class AssetSync {
  private userId: string | null = null
  /** 這次登入已確認「上傳後讀得回來」 */
  private verified = false
  private running = false
  private timer: ReturnType<typeof setInterval> | null = null
  private kick: ReturnType<typeof setTimeout> | null = null
  private unavailableUntil = 0
  private readonly cloud: AssetCloud

  constructor(cloud: AssetCloud = realCloud) {
    this.cloud = cloud
  }

  /** 登入且初次同步完成後呼叫（不要在還沒更新的舊資料上動手）；同一個帳號重複呼叫不會重來 */
  start(userId: string): void {
    if (this.userId === userId && this.timer) return
    this.userId = userId
    this.verified = false
    this.unavailableUntil = 0
    useAssetSyncStatus.setState({ state: 'idle', message: '', moved: 0 })
    setAssetDownloader((id) => this.cloud.download(userId, id).catch(() => null), userId)
    if (typeof window !== 'undefined') window.addEventListener('online', this.onOnline)
    this.timer ??= setInterval(() => void this.runOnce(), RUN_EVERY_MS)
    // 呼叫時初次同步已經完成；稍等一下讓畫面先載入
    this.kick = setTimeout(() => void this.runOnce(), 1500)
  }

  stop(): void {
    this.userId = null
    setAssetDownloader(null)
    if (typeof window !== 'undefined') window.removeEventListener('online', this.onOnline)
    if (this.timer) clearInterval(this.timer)
    if (this.kick) clearTimeout(this.kick)
    this.timer = null
    this.kick = null
    useAssetSyncStatus.setState({ state: 'off', message: '', pending: 0 })
  }

  private onOnline = () => void this.runOnce()

  /** 使用者手動要求再試一次（例如剛執行完 SQL）：不等冷卻時間 */
  retryNow(): Promise<void> {
    this.unavailableUntil = 0
    return this.runOnce()
  }

  private get online(): boolean {
    return typeof navigator === 'undefined' || navigator.onLine !== false
  }

  private markUnavailable(reason: string): void {
    // 設定問題（沒建儲存空間、政策不對）重試也沒用，隔久一點再看；其餘當成暫時性
    this.unavailableUntil = Date.now() + (isSetupProblem(reason) ? RETRY_UNAVAILABLE_MS : RUN_EVERY_MS)
    useAssetSyncStatus.setState({ state: 'unavailable', message: reason })
  }

  /**
   * 確保這個檔案已經在雲端，回傳它的參照；做不到回傳 null（呼叫端就維持 data URL）。
   * 卡片編輯器與背景搬移共用。
   */
  async externalize(dataUrl: string): Promise<string | null> {
    const userId = this.userId
    if (!userId || !this.online || Date.now() < this.unavailableUntil) return null
    let file: DecodedFile
    try {
      file = decodeDataUrl(dataUrl)
    } catch {
      return null
    }
    const id = await sha256Hex(file.bytes)
    const local = await loadLocalAsset(id)
    if (local?.uploadedBy === userId) return assetRef(id)

    try {
      await this.cloud.upload(userId, id, file)
      if (!this.verified) {
        // 上傳成功不代表讀得到（例如只設了寫入政策）。讀不回來的話，
        // 別台電腦就會看到破圖，所以第一個檔案一定要實際讀回來比對。
        const back = await this.cloud.download(userId, id)
        if (back.bytes.length !== file.bytes.length) throw new Error('上傳後讀回來的內容不一致')
        this.verified = true
      }
    } catch (err) {
      this.markUnavailable((err as Error).message)
      return null
    }
    if (this.userId !== userId) return null // 過程中登出或換帳號了
    await saveLocalAsset(id, file.bytes, file.mime, userId)
    return assetRef(id)
  }

  /** 跑一輪：補傳本機檔案 → 搬移沒開著的卡片 → 預先下載別台上傳的檔案 */
  async runOnce(): Promise<void> {
    const userId = this.userId
    if (!userId || this.running || !this.online) return
    if (Date.now() < this.unavailableUntil) return
    this.running = true
    useAssetSyncStatus.setState({ state: 'working', message: '' })
    try {
      await this.uploadLocalOnly(userId)
      const moved = await this.moveOutOfCards(userId)
      await this.prefetch(userId)
      if (useAssetSyncStatus.getState().state === 'working') {
        useAssetSyncStatus.setState((s) => ({ state: 'idle', moved: s.moved + moved }))
      } else if (moved > 0) {
        useAssetSyncStatus.setState((s) => ({ moved: s.moved + moved }))
      }
    } finally {
      this.running = false
      useAssetSyncStatus.setState({ pending: await this.countPending() })
    }
  }

  /** 還留在卡片內容裡的檔案數 */
  private async countPending(): Promise<number> {
    let n = 0
    await db.cards.each((card) => {
      if (card.deletedAt === null) n += collectDataUrls(card.content).length
    })
    return n
  }

  /**
   * 本機有、但還沒確認在這個帳號雲端的檔案，補傳上去。
   * 例如：換了帳號登入、或從備份檔還原回來的檔案。
   */
  private async uploadLocalOnly(userId: string): Promise<void> {
    const pending = await db.assets.filter((a) => a.uploadedBy !== userId).toArray()
    for (const record of pending) {
      if (this.userId !== userId || Date.now() < this.unavailableUntil) return
      try {
        await this.cloud.upload(userId, record.id, { bytes: new Uint8Array(record.data), mime: record.mime })
        await db.assets.update(record.id, { uploadedBy: userId })
      } catch (err) {
        this.markUnavailable((err as Error).message)
        return
      }
    }
  }

  /** 把沒開在編輯器裡的卡片中的檔案搬出去；回傳搬了幾個檔案 */
  private async moveOutOfCards(userId: string): Promise<number> {
    const cards = await db.cards.toArray()
    let moved = 0
    let touched = false
    for (const card of cards) {
      if (this.userId !== userId || Date.now() < this.unavailableUntil) break
      // 垃圾桶裡的卡片不動：使用者已經不要它了，還原時再處理即可
      if (card.deletedAt !== null) continue
      if (isEditorOpen(card.id)) continue
      const dataUrls = collectDataUrls(card.content)
      if (dataUrls.length === 0) continue

      const mapping = new Map<string, string>()
      for (const dataUrl of dataUrls) {
        const ref = await this.externalize(dataUrl)
        if (!ref) break
        mapping.set(dataUrl, ref)
      }
      // 這張卡片的檔案沒有全部搬成功就先不動它，下一輪再試
      if (mapping.size !== dataUrls.length) continue

      // 重新讀一次再寫：處理期間這張卡片若被改過（使用者編輯、別台同步進來），就放棄這次
      const written = await db.transaction('rw', db.cards, async () => {
        const fresh = await db.cards.get(card.id)
        if (!fresh || fresh.updatedAt !== card.updatedAt || isEditorOpen(card.id)) return false
        // 刻意不動 updatedAt：內容的意義沒變，不該搶在別台較新的編輯前面
        await db.cards.update(card.id, { content: replaceSrcs(fresh.content, mapping) })
        return true
      })
      if (written) {
        moved += mapping.size
        touched = true
      }
    }
    if (touched) await useCardStore.getState().load()
    return moved
  }

  /** 卡片引用到、但這台電腦還沒有的檔案，先抓回來，之後離線也看得到 */
  private async prefetch(userId: string): Promise<void> {
    const wanted = new Set<string>()
    await db.cards.each((card) => {
      if (card.deletedAt !== null) return
      for (const id of collectAssetIds(card.content)) wanted.add(id)
    })
    for (const id of wanted) {
      if (this.userId !== userId) return
      if (await loadLocalAsset(id)) continue
      try {
        const file = await this.cloud.download(userId, id)
        await saveLocalAsset(id, file.bytes, file.mime, userId)
      } catch {
        // 抓不到就算了：等真的要顯示時會再試一次
      }
    }
  }
}

export const assetSync = new AssetSync()

import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { db } from '../db/database'
import { createEmptyCard, type Card } from '../types'
import { collectAssetIds, collectDataUrls, decodeDataUrl, sha256Hex, type DecodedFile } from './assetRefs'
import { assetAsDataUrl, loadLocalAsset, saveLocalAsset } from './assetStore'
import { AssetSync, useAssetSyncStatus, type AssetCloud } from './assetSync'
import { markEditorOpen } from './openEditors'

// 這組測試守的是「搬移檔案會改寫卡片內容」這件事：
// 只有在雲端確定有、而且讀得回來時才能動卡片，其餘情況一律維持原樣。

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='
const JPG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ=='
const PDF = 'data:application/pdf;base64,JVBERi0xLjQK'

/** 假的雲端儲存空間：可設定哪一步要失敗 */
function fakeCloud(opts: { uploadError?: string; downloadError?: string; failUploadAfter?: number } = {}) {
  const objects = new Map<string, DecodedFile>()
  const calls = { upload: 0, download: 0 }
  const cloud: AssetCloud = {
    upload: async (userId, id, file) => {
      calls.upload += 1
      if (opts.uploadError) throw new Error(opts.uploadError)
      if (opts.failUploadAfter !== undefined && calls.upload > opts.failUploadAfter) throw new Error('network down')
      objects.set(`${userId}/${id}`, file)
    },
    download: async (userId, id) => {
      calls.download += 1
      if (opts.downloadError) throw new Error(opts.downloadError)
      const file = objects.get(`${userId}/${id}`)
      if (!file) throw new Error('Object not found')
      return file
    },
  }
  return { cloud, objects, calls }
}

async function addCard(content: unknown, updatedAt = 1000): Promise<Card> {
  const card = { ...createEmptyCard(updatedAt), title: '測試', content }
  await db.cards.add(card)
  return card
}

const docWith = (...srcs: string[]) => ({
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: '說明文字' }] },
    ...srcs.map((src) =>
      src.startsWith('data:application/pdf')
        ? { type: 'fileAttachment', attrs: { src, name: 'a.pdf', size: 9 } }
        : { type: 'image', attrs: { src, width: 320 } },
    ),
  ],
})

let active: AssetSync | null = null
function startSync(cloud: AssetCloud, userId = 'user-1') {
  active = new AssetSync(cloud)
  active.start(userId)
  return active
}

beforeEach(async () => {
  await db.cards.clear()
  await db.assets.clear()
})
afterEach(() => {
  active?.stop()
  active = null
})

describe('搬移成功', () => {
  it('卡片裡的圖片與附件換成參照，雲端與本機都有一份，文字與其他屬性不變', async () => {
    const { cloud, objects } = fakeCloud()
    const card = await addCard(docWith(PNG, JPG, PDF, PNG)) // PNG 出現兩次
    await startSync(cloud).runOnce()

    const after = (await db.cards.get(card.id))!
    expect(collectDataUrls(after.content)).toEqual([])
    expect(collectAssetIds(after.content)).toHaveLength(3) // 重複的圖只算一份
    expect(objects.size).toBe(3)
    expect(JSON.stringify(after.content)).toContain('說明文字')
    expect(JSON.stringify(after.content)).toContain('"width":320')
    expect(JSON.stringify(after.content)).toContain('"name":"a.pdf"')

    const pngId = await sha256Hex(decodeDataUrl(PNG).bytes)
    expect((await loadLocalAsset(pngId))?.uploadedBy).toBe('user-1')
    expect(useAssetSyncStatus.getState()).toMatchObject({ state: 'idle', pending: 0, moved: 3 })
  })

  it('不動 updatedAt：不搶在別台較新的編輯前面', async () => {
    const { cloud } = fakeCloud()
    const card = await addCard(docWith(PNG), 4242)
    await startSync(cloud).runOnce()
    expect((await db.cards.get(card.id))!.updatedAt).toBe(4242)
  })

  it('搬出去的檔案可以原封不動拿回來（匯出、備份用）', async () => {
    const { cloud } = fakeCloud()
    const card = await addCard(docWith(PNG))
    await startSync(cloud).runOnce()
    const [id] = collectAssetIds((await db.cards.get(card.id))!.content)
    expect(await assetAsDataUrl(id)).toBe(PNG)
  })

  it('已經搬過的卡片再跑一次不會重複上傳', async () => {
    const { cloud, calls } = fakeCloud()
    await addCard(docWith(PNG))
    const sync = startSync(cloud)
    await sync.runOnce()
    const uploads = calls.upload
    await sync.runOnce()
    expect(calls.upload).toBe(uploads)
  })
})

describe('雲端不能用時維持原樣', () => {
  it('儲存空間還沒建立：卡片完全不變，並說明原因', async () => {
    const { cloud, calls } = fakeCloud({ uploadError: 'Bucket not found' })
    const card = await addCard(docWith(PNG, JPG))
    const sync = startSync(cloud)
    await sync.runOnce()

    expect((await db.cards.get(card.id))!.content).toEqual(card.content)
    expect(useAssetSyncStatus.getState()).toMatchObject({ state: 'unavailable', message: 'Bucket not found', pending: 2 })

    // 設定問題重試也沒用：短時間內不再去打雲端
    const uploads = calls.upload
    await sync.runOnce()
    expect(calls.upload).toBe(uploads)
  })

  it('上傳成功但讀不回來（只設了寫入權限）：不能換成參照，否則別台會看到破圖', async () => {
    const { cloud } = fakeCloud({ downloadError: 'new row violates row-level security policy' })
    const card = await addCard(docWith(PNG))
    await startSync(cloud).runOnce()
    expect((await db.cards.get(card.id))!.content).toEqual(card.content)
    expect(useAssetSyncStatus.getState().state).toBe('unavailable')
  })

  it('一張卡片的檔案沒有全部上傳成功：整張先不動', async () => {
    const { cloud } = fakeCloud({ failUploadAfter: 1 })
    const card = await addCard(docWith(PNG, JPG))
    await startSync(cloud).runOnce()
    expect((await db.cards.get(card.id))!.content).toEqual(card.content)
  })

  it('沒登入：什麼都不做', async () => {
    const { cloud, calls } = fakeCloud()
    const card = await addCard(docWith(PNG))
    const sync = new AssetSync(cloud)
    await sync.runOnce()
    expect(await sync.externalize(PNG)).toBeNull()
    expect(calls.upload).toBe(0)
    expect((await db.cards.get(card.id))!.content).toEqual(card.content)
  })
})

describe('垃圾桶裡的卡片不動', () => {
  it('在垃圾桶的卡片不搬、不計入待處理數，還原後才處理', async () => {
    const { cloud, calls } = fakeCloud()
    const card = await addCard(docWith(PNG))
    await db.cards.update(card.id, { deletedAt: 2000 })
    const sync = startSync(cloud)
    await sync.runOnce()
    expect(calls.upload).toBe(0)
    expect(collectDataUrls((await db.cards.get(card.id))!.content)).toHaveLength(1)
    expect(useAssetSyncStatus.getState().pending).toBe(0)

    await db.cards.update(card.id, { deletedAt: null })
    await sync.runOnce()
    expect(collectDataUrls((await db.cards.get(card.id))!.content)).toHaveLength(0)
  })

  it('同一個帳號重複 start 不會重設狀態', async () => {
    const { cloud } = fakeCloud()
    const sync = startSync(cloud)
    useAssetSyncStatus.setState({ moved: 5 })
    sync.start('user-1')
    expect(useAssetSyncStatus.getState().moved).toBe(5)
  })
})

describe('不和編輯中的卡片搶', () => {
  it('開在編輯器裡的卡片先跳過，關掉後才搬', async () => {
    const { cloud } = fakeCloud()
    const card = await addCard(docWith(PNG))
    const close = markEditorOpen(card.id)
    const sync = startSync(cloud)
    await sync.runOnce()
    expect(collectDataUrls((await db.cards.get(card.id))!.content)).toHaveLength(1)

    close()
    await sync.runOnce()
    expect(collectDataUrls((await db.cards.get(card.id))!.content)).toHaveLength(0)
  })

  it('處理期間卡片被改過：放棄這次，不蓋掉新內容', async () => {
    const { cloud } = fakeCloud()
    const card = await addCard(docWith(PNG))
    const slowCloud: AssetCloud = {
      ...cloud,
      upload: async (...args) => {
        // 上傳到一半，使用者改了這張卡片
        await db.cards.update(card.id, { title: '改過了', content: docWith(PNG, JPG), updatedAt: 9999 })
        return cloud.upload(...args)
      },
    }
    await startSync(slowCloud).runOnce()
    const after = (await db.cards.get(card.id))!
    expect(after.title).toBe('改過了')
    expect(collectDataUrls(after.content)).toHaveLength(2) // 新內容原封不動
  })
})

describe('跨裝置與還原', () => {
  it('本機有、雲端沒有的檔案會補傳（換帳號登入、從備份還原）', async () => {
    const { cloud, objects } = fakeCloud()
    const file = decodeDataUrl(PNG)
    const id = await sha256Hex(file.bytes)
    await saveLocalAsset(id, file.bytes, file.mime, null)
    await startSync(cloud).runOnce()
    expect(objects.has(`user-1/${id}`)).toBe(true)
    expect((await loadLocalAsset(id))?.uploadedBy).toBe('user-1')
  })

  it('別台上傳的檔案會預先抓回來，之後離線也看得到', async () => {
    const { cloud, objects } = fakeCloud()
    const file = decodeDataUrl(JPG)
    const id = await sha256Hex(file.bytes)
    objects.set(`user-1/${id}`, file)
    await addCard(docWith(`asset:${id}`))
    await startSync(cloud).runOnce()
    const local = await loadLocalAsset(id)
    expect(local?.size).toBe(file.bytes.length)
    expect(local?.mime).toBe('image/jpeg')
  })
})

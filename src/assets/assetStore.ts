import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { db, type AssetRecord } from '../db/database'
import {
  assetIdOf,
  assetIdsInHtml,
  assetRef,
  collectAssetIds,
  encodeDataUrl,
  isAssetRef,
  replaceSrcs,
  resolveHtml,
  type DecodedFile,
} from './assetRefs'

// 檔案本體的本機快取，以及「參照 → 可以直接放進 <img src> 的網址」的解析。
//
// 解析順序：記憶體裡已有的網址 → 本機快取（IndexedDB）→ 雲端下載後存進本機。
// 所以看過一次的圖，之後離線也看得到。

interface AssetUrlState {
  /** id → blob: 網址 */
  urls: Record<string, string>
  /** 目前拿不到的檔案（離線且本機沒有、或雲端已不存在） */
  failed: Record<string, true>
}

export const useAssetUrls = create<AssetUrlState>(() => ({ urls: {}, failed: {} }))

type Downloader = (id: string) => Promise<DecodedFile | null>
let downloader: Downloader | null = null
let downloaderUser: string | null = null

/**
 * 登入後由同步模組注入雲端下載方式（與所屬帳號）；登出設回 null。
 * 換了來源就讓之前失敗的重試一次。
 */
export function setAssetDownloader(fn: Downloader | null, userId: string | null = null): void {
  downloader = fn
  downloaderUser = fn ? userId : null
  useAssetUrls.setState({ failed: {} })
}

export async function saveLocalAsset(
  id: string,
  bytes: Uint8Array,
  mime: string,
  uploadedBy: string | null,
): Promise<void> {
  const record: AssetRecord = {
    id,
    // 複製一份獨立的 ArrayBuffer：傳進來的可能只是某個大緩衝區的一小段
    data: bytes.slice().buffer as ArrayBuffer,
    mime,
    size: bytes.length,
    uploadedBy,
  }
  await db.assets.put(record)
}

export async function loadLocalAsset(id: string): Promise<AssetRecord | undefined> {
  return db.assets.get(id)
}

// 網路恢復時，讓之前拿不到的檔案再試一次
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => useAssetUrls.setState({ failed: {} }))
}

const inflight = new Map<string, Promise<AssetRecord | null>>()

/** 取得檔案本體：本機有就用本機的，沒有就從雲端抓回來並存進本機 */
export function fetchAsset(id: string): Promise<AssetRecord | null> {
  const running = inflight.get(id)
  if (running) return running
  const job = (async () => {
    const local = await loadLocalAsset(id)
    if (local) return local
    if (!downloader) return null
    const remote = await downloader(id).catch(() => null)
    if (!remote) return null
    // 雲端抓得到，代表它確實已在這個帳號的空間裡，不必再上傳
    await saveLocalAsset(id, remote.bytes, remote.mime, downloaderUser)
    return (await loadLocalAsset(id)) ?? null
  })().finally(() => inflight.delete(id))
  inflight.set(id, job)
  return job
}

/** 參照 → blob: 網址（畫面顯示用）；拿不到回傳 null 並記為失敗 */
export async function ensureAssetUrl(id: string): Promise<string | null> {
  const known = useAssetUrls.getState().urls[id]
  if (known) return known
  const record = await fetchAsset(id)
  if (!record) {
    useAssetUrls.setState((s) => ({ failed: { ...s.failed, [id]: true } }))
    return null
  }
  // 等待期間可能已有另一個呼叫建好了，沿用同一個網址
  const again = useAssetUrls.getState().urls[id]
  if (again) return again
  const url = URL.createObjectURL(new Blob([record.data], { type: record.mime }))
  useAssetUrls.setState((s) => {
    const failed = { ...s.failed }
    delete failed[id]
    return { urls: { ...s.urls, [id]: url }, failed }
  })
  return url
}

/** 參照 → data URL（匯出、備份時把檔案放回內容裡用） */
export async function assetAsDataUrl(id: string): Promise<string | null> {
  const record = await fetchAsset(id)
  return record ? encodeDataUrl(new Uint8Array(record.data), record.mime) : null
}

/**
 * 把內容裡的檔案參照換回 data URL，讓內容可以獨立帶著走（匯出 Markdown 用）。
 * 拿不到的檔案保留參照。
 */
export async function inlineAssets<T>(content: T): Promise<T> {
  const mapping = new Map<string, string>()
  for (const id of collectAssetIds(content)) {
    const dataUrl = await assetAsDataUrl(id)
    if (dataUrl) mapping.set(assetRef(id), dataUrl)
  }
  return mapping.size > 0 ? replaceSrcs(content, mapping) : content
}

export type AssetState = 'ready' | 'loading' | 'missing'

/**
 * 給 <img> 用：傳入節點的 src，回傳實際可顯示的網址。
 * 一般網址與 data URL 原樣回傳；`asset:` 參照會解析成 blob: 網址。
 */
export function useAssetUrl(src: string | null | undefined): { url: string | undefined; state: AssetState } {
  const id = isAssetRef(src) ? assetIdOf(src) : null
  const url = useAssetUrls((s) => (id ? s.urls[id] : undefined))
  const failed = useAssetUrls((s) => (id ? Boolean(s.failed[id]) : false))
  useEffect(() => {
    if (id && !url && !failed) void ensureAssetUrl(id)
  }, [id, url, failed])
  if (!id) return { url: src ?? undefined, state: 'ready' }
  return { url, state: url ? 'ready' : failed ? 'missing' : 'loading' }
}

/** 給唯讀 HTML 用（白板卡片、連結預覽）：把裡面的 `asset:` 參照換成實際網址 */
export function useResolvedHtml(html: string): string {
  const ids = useMemo(() => assetIdsInHtml(html), [html])
  const urls = useAssetUrls((s) => s.urls)
  const failed = useAssetUrls((s) => s.failed)
  useEffect(() => {
    for (const id of ids) if (!urls[id] && !failed[id]) void ensureAssetUrl(id)
  }, [ids, urls, failed])
  return useMemo(() => (ids.length > 0 ? resolveHtml(html, urls) : html), [html, ids, urls])
}

// 圖片與附件的「參照」：卡片內容裡不再塞整份檔案（data URL），
// 只留一個 `asset:<內容雜湊>`，檔案本體另外存（本機快取＋雲端儲存空間）。
//
// 用內容的 SHA-256 當 id：同一張圖不管在哪台電腦處理，算出來的 id 都一樣，
// 所以重複上傳、兩台電腦同時處理同一張卡片都不會出錯。

export const ASSET_PREFIX = 'asset:'

/** 內容裡會帶檔案的節點 */
const FILE_NODE_TYPES = new Set(['image', 'fileAttachment'])

export function isAssetRef(src: unknown): src is string {
  return typeof src === 'string' && src.startsWith(ASSET_PREFIX)
}

export function assetIdOf(src: string): string {
  return src.slice(ASSET_PREFIX.length)
}

export function assetRef(id: string): string {
  return `${ASSET_PREFIX}${id}`
}

export function isDataUrl(src: unknown): src is string {
  return typeof src === 'string' && src.startsWith('data:')
}

export interface DecodedFile {
  bytes: Uint8Array
  mime: string
}

/** data URL → 位元組與類型（支援 base64 與百分比編碼兩種寫法） */
export function decodeDataUrl(dataUrl: string): DecodedFile {
  const comma = dataUrl.indexOf(',')
  if (!dataUrl.startsWith('data:') || comma < 0) throw new Error('不是 data URL')
  const meta = dataUrl.slice(5, comma)
  const payload = dataUrl.slice(comma + 1)
  const isBase64 = /;base64$/i.test(meta)
  const mime = (isBase64 ? meta.slice(0, -7) : meta).split(';')[0] || 'application/octet-stream'
  if (isBase64) {
    const binary = atob(payload)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return { bytes, mime }
  }
  return { bytes: new TextEncoder().encode(decodeURIComponent(payload)), mime }
}

/** 位元組 → data URL（匯出、備份時把檔案放回內容裡用） */
export function encodeDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = ''
  const CHUNK = 0x8000 // 分段轉換，避免一次展開太多參數而爆堆疊
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return `data:${mime};base64,${btoa(binary)}`
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

interface ContentNode {
  type?: string
  attrs?: Record<string, unknown>
  content?: ContentNode[]
  [key: string]: unknown
}

function walk(node: unknown, visit: (node: ContentNode) => void): void {
  if (!node || typeof node !== 'object') return
  const n = node as ContentNode
  visit(n)
  if (Array.isArray(n.content)) for (const child of n.content) walk(child, visit)
}

/** 內容裡所有還塞在卡片內的檔案（data URL），去重 */
export function collectDataUrls(content: unknown): string[] {
  const found = new Set<string>()
  walk(content, (node) => {
    if (node.type && FILE_NODE_TYPES.has(node.type) && isDataUrl(node.attrs?.src)) {
      found.add(node.attrs.src)
    }
  })
  return [...found]
}

/** 內容裡引用到的所有檔案 id，去重 */
export function collectAssetIds(content: unknown): string[] {
  const found = new Set<string>()
  walk(content, (node) => {
    if (node.type && FILE_NODE_TYPES.has(node.type) && isAssetRef(node.attrs?.src)) {
      found.add(assetIdOf(node.attrs.src))
    }
  })
  return [...found]
}

/**
 * 把內容裡圖片／附件的 src 依對照表換掉，回傳新的內容（不改動原物件）。
 * 對照表沒列到的 src 原樣保留。
 */
export function replaceSrcs<T>(content: T, mapping: Map<string, string>): T {
  const clone = (node: unknown): unknown => {
    if (!node || typeof node !== 'object') return node
    const n = node as ContentNode
    const next: ContentNode = { ...n }
    if (n.type && FILE_NODE_TYPES.has(n.type) && typeof n.attrs?.src === 'string') {
      const to = mapping.get(n.attrs.src)
      if (to !== undefined) next.attrs = { ...n.attrs, src: to }
    }
    if (Array.isArray(n.content)) next.content = n.content.map(clone) as ContentNode[]
    return next
  }
  return clone(content) as T
}

// 找出 HTML 字串裡的檔案參照（唯讀渲染用：白板卡片、連結預覽）
const HTML_REF = /\b(src|href)="asset:([0-9a-f]+)"/g

export function assetIdsInHtml(html: string): string[] {
  return [...new Set([...html.matchAll(HTML_REF)].map((m) => m[2]))]
}

/** 1×1 透明圖：檔案還沒準備好時先墊著，避免瀏覽器去抓 asset: 這種它不認得的網址 */
export const BLANK_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='

/** 把 HTML 裡的檔案參照換成實際可用的網址；還沒準備好的圖片先墊透明圖並標記 */
export function resolveHtml(html: string, urls: Record<string, string | undefined>): string {
  return html.replace(HTML_REF, (_, attr: string, id: string) => {
    const url = urls[id]
    if (url) return `${attr}="${url}"`
    return attr === 'src' ? `src="${BLANK_IMAGE}" data-asset-pending="${id}"` : `href="#" data-asset-pending="${id}"`
  })
}

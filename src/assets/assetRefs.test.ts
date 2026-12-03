import { describe, expect, it } from 'vitest'
import {
  assetIdsInHtml,
  assetRef,
  collectAssetIds,
  collectDataUrls,
  decodeDataUrl,
  encodeDataUrl,
  isAssetRef,
  replaceSrcs,
  resolveHtml,
  sha256Hex,
} from './assetRefs'

const PNG = 'data:image/png;base64,iVBORw0KGgo='
const PDF = 'data:application/pdf;base64,JVBERi0='
const doc = {
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: '文字 data:不是圖片' }] },
    { type: 'image', attrs: { src: PNG, width: 200 } },
    { type: 'fileAttachment', attrs: { src: PDF, name: 'a.pdf', size: 5 } },
    {
      type: 'table',
      content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'image', attrs: { src: PNG } }] }] }],
    },
    { type: 'image', attrs: { src: 'https://example.com/x.png' } },
    { type: 'image', attrs: { src: assetRef('abc123') } },
  ],
}

describe('data URL 編解碼', () => {
  it('base64 來回轉換不失真', () => {
    const { bytes, mime } = decodeDataUrl(PNG)
    expect(mime).toBe('image/png')
    expect([...bytes.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])
    expect(encodeDataUrl(bytes, mime)).toBe(PNG)
  })

  it('大檔案也能編碼（不會爆堆疊）', () => {
    const big = new Uint8Array(300_000).map((_, i) => i % 251)
    const back = decodeDataUrl(encodeDataUrl(big, 'application/octet-stream')).bytes
    expect(back.length).toBe(big.length)
    expect(back[299_999]).toBe(big[299_999])
  })

  it('支援非 base64 的寫法與帶參數的類型', () => {
    expect(new TextDecoder().decode(decodeDataUrl('data:text/plain;charset=utf-8,%E4%BD%A0%E5%A5%BD').bytes)).toBe('你好')
    expect(decodeDataUrl('data:text/plain;charset=utf-8;base64,aGk=').mime).toBe('text/plain')
  })

  it('不是 data URL 就丟錯', () => {
    expect(() => decodeDataUrl('https://example.com')).toThrow()
  })

  it('同樣的內容算出同樣的 id', async () => {
    const a = await sha256Hex(decodeDataUrl(PNG).bytes)
    const b = await sha256Hex(decodeDataUrl(PNG).bytes)
    expect(a).toBe(b)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(await sha256Hex(decodeDataUrl(PDF).bytes)).not.toBe(a)
  })
})

describe('卡片內容的掃描與替換', () => {
  it('找出所有塞在內容裡的檔案（含表格內），去重，不誤抓文字與外部網址', () => {
    expect(collectDataUrls(doc).sort()).toEqual([PDF, PNG].sort())
  })

  it('找出引用到的檔案 id', () => {
    expect(collectAssetIds(doc)).toEqual(['abc123'])
  })

  it('替換後其餘屬性保留、原物件不被改動', () => {
    const next = replaceSrcs(doc, new Map([[PNG, assetRef('img1')]]))
    expect(collectDataUrls(next)).toEqual([PDF]) // 沒列到的原樣保留
    expect(collectAssetIds(next).sort()).toEqual(['abc123', 'img1'])
    expect((next.content[1] as { attrs: { width: number } }).attrs.width).toBe(200)
    expect(collectDataUrls(doc)).toContain(PNG) // 原內容沒變
  })

  it('替換可以反向做（參照換回 data URL，匯出／備份用）', () => {
    const slim = replaceSrcs(doc, new Map([[PNG, assetRef('img1')]]))
    const fat = replaceSrcs(slim, new Map([[assetRef('img1'), PNG]]))
    expect(fat).toEqual(doc)
  })

  it('isAssetRef 只認得參照', () => {
    expect(isAssetRef(assetRef('x'))).toBe(true)
    expect(isAssetRef(PNG)).toBe(false)
    expect(isAssetRef(null)).toBe(false)
  })
})

describe('唯讀 HTML 的參照解析', () => {
  const html = '<p>文</p><img src="asset:aa11" width="200"><a href="asset:bb22" download="a.pdf">a</a><img src="asset:aa11">'

  it('找出 HTML 裡的檔案 id', () => {
    expect(assetIdsInHtml(html).sort()).toEqual(['aa11', 'bb22'])
  })

  it('已準備好的換成實際網址', () => {
    const out = resolveHtml(html, { aa11: 'blob:1', bb22: 'blob:2' })
    expect(out).toBe('<p>文</p><img src="blob:1" width="200"><a href="blob:2" download="a.pdf">a</a><img src="blob:1">')
  })

  it('還沒準備好的先墊著，不留下 asset: 網址讓瀏覽器去抓', () => {
    const out = resolveHtml(html, {})
    expect(out).not.toContain('"asset:')
    expect(out).toContain('data-asset-pending="aa11"')
    expect(out).toContain('href="#" data-asset-pending="bb22"')
  })
})

import { useRef, useState } from 'react'
import Image from '@tiptap/extension-image'
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from '@tiptap/react'
import { ImageLightbox } from '../components/ImageLightbox'
import { useAssetUrl } from '../assets/assetStore'

// 可縮放圖片（#6）：貼入的圖片可拖把手自行拉大縮小；點圖片則放大檢視。
// 寬度存在 node 的 width 屬性（renderHTML 輸出 <img width=…>），唯讀渲染（白板卡片）也套用。
function ImageView({ node, updateAttributes, selected }: NodeViewProps) {
  const width = node.attrs.width as number | null
  const height = node.attrs.height as number | null
  const imgRef = useRef<HTMLImageElement>(null)
  // 圖片可能是存在別處的檔案（asset: 參照）：解析成實際可顯示的網址
  const { url, state } = useAssetUrl(node.attrs.src as string)
  const [zoomed, setZoomed] = useState(false)
  // 點圖片會放大檢視，所以把手改成「滑過就出現」，不必先點選也能縮放
  const [hovered, setHovered] = useState(false)
  // 拖動把手後放開會觸發 click，不該被當成要放大
  const resizingRef = useRef(false)

  // axis: 'x' 只調寬、'y' 只調高、'xy' 兩者一起（右下角）
  const startResize = (e: React.PointerEvent, axis: 'x' | 'y' | 'xy') => {
    e.preventDefault()
    e.stopPropagation()
    const img = imgRef.current
    if (!img) return
    resizingRef.current = true
    const startX = e.clientX
    const startY = e.clientY
    const startW = img.offsetWidth
    const startH = img.offsetHeight
    let finalW = startW
    let finalH = startH
    const onMove = (ev: PointerEvent) => {
      if (axis !== 'y') {
        finalW = Math.max(40, startW + (ev.clientX - startX))
        img.style.width = `${finalW}px`
      }
      if (axis !== 'x') {
        finalH = Math.max(30, startH + (ev.clientY - startY))
        img.style.height = `${finalH}px`
      }
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      // 放開後這一輪的 click 事件不要觸發放大檢視
      setTimeout(() => {
        resizingRef.current = false
      }, 0)
      const patch: Record<string, number> = {}
      if (axis !== 'y') patch.width = Math.round(finalW)
      if (axis !== 'x') patch.height = Math.round(finalH)
      updateAttributes(patch)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <NodeViewWrapper
      className="resizable-image"
      data-selected={selected ? 'true' : undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {state === 'ready' ? (
        <img
          ref={imgRef}
          src={url}
          alt={(node.attrs.alt as string) ?? ''}
          style={{
            width: width ? `${width}px` : undefined,
            height: height ? `${height}px` : undefined,
          }}
          draggable={false}
          title="點擊放大"
          onClick={() => {
            if (resizingRef.current) return
            setZoomed(true)
          }}
        />
      ) : (
        // 檔案還在路上（或這台電腦目前拿不到）：先佔住原本的大小，版面才不會跳
        <span
          className="image-placeholder"
          data-asset-state={state}
          style={{ width: width ? `${width}px` : undefined, height: height ? `${height}px` : undefined }}
        >
          {state === 'loading' ? '圖片載入中…' : '圖片暫時無法顯示（離線，或尚未從雲端同步過來）'}
        </span>
      )}
      {zoomed && url && (
        <ImageLightbox
          src={url}
          alt={(node.attrs.alt as string) ?? ''}
          onClose={() => setZoomed(false)}
        />
      )}
      {state === 'ready' && (selected || hovered) && (
        <>
          {/* 右側：拉寬/拉窄；下側：拉長/縮短；右下角：兩者一起（#6） */}
          <span className="resizable-image-handle is-e nodrag" onPointerDown={(e) => startResize(e, 'x')} aria-label="調整圖片寬度" />
          <span className="resizable-image-handle is-s nodrag" onPointerDown={(e) => startResize(e, 'y')} aria-label="調整圖片高度" />
          <span className="resizable-image-handle is-se nodrag" onPointerDown={(e) => startResize(e, 'xy')} aria-label="調整圖片大小" />
        </>
      )}
    </NodeViewWrapper>
  )
}

export const ResizableImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (el) => {
          const w = el.getAttribute('width')
          return w ? parseInt(w, 10) : null
        },
        renderHTML: (attrs) => (attrs.width ? { width: attrs.width } : {}),
      },
      height: {
        default: null,
        parseHTML: (el) => {
          const h = el.getAttribute('height')
          return h ? parseInt(h, 10) : null
        },
        renderHTML: (attrs) => (attrs.height ? { height: attrs.height } : {}),
      },
    }
  },
  addNodeView() {
    return ReactNodeViewRenderer(ImageView)
  },
})

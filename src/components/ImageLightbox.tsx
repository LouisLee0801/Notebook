import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

// 圖片放大檢視：
//   * 點圖片（白板卡片或右側編輯器）就放大到貼合螢幕
//   * 滑鼠滾輪可再放大／縮小；放大後可拖曳移動看細節
//   * ✕、Esc、點圖片以外的空白處都能關閉
// 用 portal 掛到 body，才不會被白板畫布的縮放/位移影響。

// 小圖也要看得清楚，所以初始會放大到貼合螢幕；
// 但放太大會糊，所以最多放到原始尺寸的 3 倍。
const MAX_UPSCALE = 3

// 滾輪縮放的範圍（相對於「貼合螢幕」的初始大小）
const MIN_SCALE = 0.2
const MAX_SCALE = 8
const WHEEL_STEP = 0.0015 // 每單位滾動量對應的縮放比例

export function ImageLightbox({
  src,
  alt,
  onClose,
}: {
  src: string
  alt?: string
  onClose: () => void
}) {
  // 依原始比例算出貼合螢幕的寬度，元素外框才會剛好貼齊圖片
  //（點圖片以外的暗色區域＝關閉，如果外框比圖片大就會誤判）
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  // 拖曳移動時不要把放開滑鼠當成「點擊空白處」
  const draggingRef = useRef(false)
  const movedRef = useRef(false)

  // 換一張圖片就回到初始大小（React 建議的「依 prop 調整 state」寫法，不用 effect）
  const [shownSrc, setShownSrc] = useState(src)
  if (shownSrc !== src) {
    setShownSrc(src)
    setSize(null)
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }

  // 關閉後把焦點還給原本的地方（通常是卡片編輯器）：
  // 放大檢視只是暫時蓋上來，不該把焦點留在空無一物的 body，
  // 否則關掉後想按 Delete 刪這張圖片會沒有反應。
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    return () => {
      if (previous && document.contains(previous)) previous.focus?.()
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
        return
      }
      // 放大檢視時按刪除鍵：焦點可能還留在底下的編輯器或白板，
      // 攔在捕獲階段，避免不小心刪掉圖片或整張卡片。
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const handleWheel = useCallback((e: React.WheelEvent) => {
    // 白板的滾輪是縮放畫布，放大檢視時不要穿透過去
    e.stopPropagation()
    setScale((prev) => {
      const next = prev * Math.exp(-e.deltaY * WHEEL_STEP)
      return Math.min(MAX_SCALE, Math.max(MIN_SCALE, next))
    })
  }, [])

  const startPan = (e: React.PointerEvent) => {
    // 只有放大到超過視窗才需要移動；否則保留「點圖片不關閉」的行為
    if (scale <= 1) return
    e.preventDefault()
    draggingRef.current = true
    movedRef.current = false
    const startX = e.clientX
    const startY = e.clientY
    const base = { ...offset }
    const onMove = (ev: PointerEvent) => {
      if (Math.abs(ev.clientX - startX) > 3 || Math.abs(ev.clientY - startY) > 3) {
        movedRef.current = true
      }
      setOffset({ x: base.x + (ev.clientX - startX), y: base.y + (ev.clientY - startY) })
    }
    const onUp = () => {
      draggingRef.current = false
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const fitted = size
    ? {
        width: `min(92vw, ${((92 * size.width) / size.height).toFixed(3)}vh, ${
          size.width * MAX_UPSCALE
        }px)`,
        height: 'auto',
      }
    : undefined

  return createPortal(
    <div
      className="image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="放大檢視圖片"
      // 點圖片以外的任何地方都關閉
      onClick={onClose}
      onWheel={handleWheel}
    >
      <div className="image-lightbox-bar">
        <span className="image-lightbox-zoom">{Math.round(scale * 100)}%</span>
        <button
          type="button"
          aria-label="關閉圖片"
          title="關閉（Esc）"
          className="image-lightbox-close"
          onClick={onClose}
        >
          ✕
        </button>
      </div>
      <img
        src={src}
        alt={alt ?? ''}
        className="image-lightbox-img"
        draggable={false}
        style={{
          ...fitted,
          transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
          cursor: scale > 1 ? 'grab' : 'default',
        }}
        onLoad={(e) =>
          setSize({
            width: e.currentTarget.naturalWidth,
            height: e.currentTarget.naturalHeight || 1,
          })
        }
        onPointerDown={startPan}
        onClick={(e) => {
          // 點圖片本身不關閉；剛拖曳完的放開也不算點擊
          e.stopPropagation()
          movedRef.current = false
        }}
      />
      <p className="image-lightbox-hint">滾輪縮放．放大後可拖曳移動．點空白處或 Esc 關閉</p>
    </div>,
    document.body,
  )
}

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

// 小圖也要看得清楚，所以會放大到貼合螢幕；
// 但放太大會糊，所以最多放到原始尺寸的 3 倍。
const MAX_UPSCALE = 3

// 圖片放大檢視：點白板卡片裡的圖片會放大，右上角 ✕ 或點背景、按 Esc 都可縮回。
// 用 portal 掛到 body，才不會被白板畫布的縮放/位移影響。
export function ImageLightbox({ src, alt, onClose }: { src: string; alt?: string; onClose: () => void }) {
  // 依原始比例算出貼合螢幕的寬度，元素外框才會剛好貼齊圖片
  //（點圖片以外的暗色區域＝關閉，如果外框比圖片大就會誤判）
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div
      className="image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="放大檢視圖片"
      onClick={onClose}
      // 白板上的滾輪會縮放畫布；放大檢視時不要穿透過去
      onWheel={(e) => e.stopPropagation()}
    >
      <button type="button" aria-label="關閉圖片" title="關閉（Esc）" className="image-lightbox-close" onClick={onClose}>
        ✕
      </button>
      <img
        src={src}
        alt={alt ?? ''}
        className="image-lightbox-img"
        style={
          size
            ? {
                width: `min(92vw, ${((92 * size.width) / size.height).toFixed(3)}vh, ${
                  size.width * MAX_UPSCALE
                }px)`,
                height: 'auto',
              }
            : undefined
        }
        onLoad={(e) =>
          setSize({
            width: e.currentTarget.naturalWidth,
            height: e.currentTarget.naturalHeight || 1,
          })
        }
        // 點圖片本身不關閉，只有背景與 ✕ 才關
        onClick={(e) => e.stopPropagation()}
      />
    </div>,
    document.body,
  )
}

// 記錄「使用者最後按下的是哪個元素」。
//
// 刪除鍵要判斷該刪什麼，光看選取狀態或焦點都不夠：
// 例如關掉圖片放大檢視時，焦點會回到白板節點而讓卡片重新被選取，
// 但使用者的意圖明明是那張圖片。最後點過什麼才是最貼近意圖的線索。
//
// 用捕獲階段監聽，元件內部 stopPropagation 也不會漏記。

let lastTarget: EventTarget | null = null

if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    (e) => {
      lastTarget = e.target
    },
    true,
  )
}

export function lastPointerTarget(): EventTarget | null {
  return lastTarget
}

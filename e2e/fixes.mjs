// 本輪 8 項修正的迴歸測試（需先啟動 dev server：npm run dev）
//
// 對應使用者回報：
//   #1 白板資料夾   #2 收合時仍可調整卡片大小   #3 收合後連線跟著卡片
//   #4 上一步/重做   #5 超連結（右鍵插入、看得到、點得開）
//   #6 框選多張卡片統一移動與對齊   #7 清單 Backspace 退回上一層   #8 表格後可繼續打字
//
// 注意：模擬按鍵之間要留 >50ms，否則 ProseMirror 尚未同步 DOM 選取，
// 會測到「游標還在原位」的假失敗（真人操作不會這麼快）。
import { chromium } from 'playwright'

const CHROMIUM = process.env.CHROMIUM_PATH ?? '/opt/pw-browsers/chromium-1194/chrome-linux/chrome'
const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const BODY = '.tiptap:not(.title-input)'

const browser = await chromium.launch({ executablePath: CHROMIUM })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await context.newPage()
const log = (m) => console.log('✓', m)
const fail = (m) => {
  throw new Error(m)
}

let promptAnswer = ''
page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? promptAnswer : undefined))

async function startOffline() {
  await page.goto(BASE_URL)
  if (await page.locator('text=先離線使用').count()) await page.click('text=先離線使用')
  await page.waitForSelector('text=卡片庫')
}

await startOffline()

// ---------------------------------------------------------------- 編輯器 ----
await page.click('[aria-label="新增卡片"]')
await page.waitForSelector('.title-input')
await page.click(BODY)

// #7 清單項目 Backspace：子層退回上一層，再一次脫離清單
await page.keyboard.type('1. 第一項')
await page.keyboard.press('Enter')
await page.keyboard.press('Tab')
await page.keyboard.type('子項目')
await page.keyboard.press('Home')
await page.waitForTimeout(120)
await page.keyboard.press('Backspace')
await page.waitForTimeout(250)
let html = await page.locator(BODY).innerHTML()
if (!/<ol><li><p>第一項<\/p><\/li><li><p>子項目<\/p><\/li><\/ol>/.test(html))
  fail(`#7 子項目沒有退回與編號同層：${html}`)
log('#7 巢狀清單 Backspace 退回上一層（與數字對齊）')

await page.keyboard.press('Home')
await page.waitForTimeout(120)
await page.keyboard.press('Backspace')
await page.waitForTimeout(250)
html = await page.locator(BODY).innerHTML()
if (!html.includes('<p>子項目</p>') || html.includes('<li><p>子項目'))
  fail(`#7 最外層項目沒有脫離清單：${html}`)
log('#7 最外層清單項目 Backspace 變成一般段落')

// #8 表格後面永遠有可打字的段落，且最後一列按 ↓ 能離開表格
await page.keyboard.press('ControlOrMeta+a')
await page.keyboard.press('Delete')
await page.keyboard.type('/表格')
await page.waitForSelector('.slash-menu-item')
await page.keyboard.press('Enter')
await page.waitForTimeout(500)
html = await page.locator(BODY).innerHTML()
if (!/<\/table><p/.test(html)) fail('#8 表格後面沒有自動補上段落')
log('#8 表格後自動保留一個空段落')

await page.locator(`${BODY} td`).last().click()
await page.waitForTimeout(300)
await page.keyboard.press('ArrowDown')
await page.waitForTimeout(300)
await page.keyboard.type('表格後面的文字')
await page.waitForTimeout(300)
html = await page.locator(BODY).innerHTML()
if (!(html.split('</table>')[1] ?? '').includes('表格後面的文字'))
  fail(`#8 從表格最後一列往下走不出來：${html.slice(-160)}`)
log('#8 表格最後一列按 ↓ 可跳出表格繼續打字')

// #5 超連結：右鍵插入、自動補 https、浮窗看得到網址、Ctrl+點擊開得了
await page.keyboard.press('ControlOrMeta+a')
await page.keyboard.press('Delete')
await page.keyboard.type('口袋證券HVDC介紹')
await page.keyboard.press('ControlOrMeta+a')
await page.waitForTimeout(300)
promptAnswer = 'example.com/hvdc' // 故意不含 https，驗證自動補上
await page.locator(BODY).click({ button: 'right' })
await page.waitForTimeout(300)
const insertLink = page.locator('.table-menu button', { hasText: '插入超連結' })
if ((await insertLink.count()) === 0) fail('#5 右鍵選單沒有「插入超連結」')
await insertLink.click()
await page.waitForTimeout(500)
html = await page.locator(BODY).innerHTML()
if (!html.includes('href="https://example.com/hvdc"')) fail(`#5 連結沒有正確建立：${html}`)
log('#5 反白文字後右鍵可插入超連結（自動補上 https）')

await page.locator(`${BODY} a`).click()
await page.waitForTimeout(400)
const linkUrl = page.locator('.link-bar-url')
if ((await linkUrl.count()) === 0) fail('#5 游標停在連結上沒有顯示網址浮窗')
if ((await linkUrl.first().textContent()) !== 'https://example.com/hvdc')
  fail('#5 浮窗顯示的網址不正確')
log('#5 游標停在連結上會顯示網址與開啟/編輯/移除')

const [popup] = await Promise.all([
  page.waitForEvent('popup', { timeout: 4000 }).catch(() => null),
  page.locator(`${BODY} a`).first().click({ modifiers: ['ControlOrMeta'] }),
])
if (!popup) fail('#5 Ctrl/⌘+點擊沒有開啟連結')
await popup.close()
log('#5 Ctrl/⌘+點擊連結可開啟網站')

// 重新整理後連結仍在（存進資料庫）
await page.reload()
await page.waitForTimeout(1200)
if (await page.locator('text=先離線使用').count()) await page.click('text=先離線使用')
await page.waitForSelector('text=卡片庫')
await page.locator('aside li button').first().click()
await page.waitForTimeout(600)
if (!(await page.locator(`${BODY} a`).first().getAttribute('href')).includes('example.com/hvdc'))
  fail('#5 重新整理後連結消失')
log('#5 重新整理後連結仍在')

// ------------------------------------------------------------------ 白板 ----
await page.click('[aria-label="新增白板"]')
await page.waitForSelector('.react-flow')
await page.waitForTimeout(600)
const pane = page.locator('.react-flow__pane')
const cardNodes = page.locator('.react-flow__node-card')

for (const [x, y, name] of [
  [200, 160, 'A'],
  [430, 300, 'B'],
  [680, 200, 'C'],
]) {
  await pane.dblclick({ position: { x, y } })
  await page.waitForTimeout(600)
  await page.locator('.title-input').first().click()
  await page.keyboard.type('卡片' + name)
  await page.waitForTimeout(400)
  await page.locator('[aria-label="關閉編輯"]').click()
  await page.waitForTimeout(400)
}
if ((await cardNodes.count()) !== 3) fail('白板上應有 3 張卡片')

const positions = async () =>
  page.evaluate(() =>
    [...document.querySelectorAll('.react-flow__node-card')].map((n) => {
      const t = n.style.transform.match(/translate\(([-\d.]+)px,\s*([-\d.]+)px\)/)
      return { x: +t[1], y: +t[2] }
    }),
  )

// #6 框選模式：拖曳一次框住多張卡片
await page.click('[aria-label="框選模式"]')
await page.waitForTimeout(200)
const paneBox = await pane.boundingBox()
const boxes = await cardNodes.evaluateAll((els) =>
  els.map((e) => {
    const r = e.getBoundingClientRect()
    return { l: r.left, t: r.top, r: r.right, b: r.bottom }
  }),
)
await page.mouse.move(
  Math.min(...boxes.map((b) => b.l)) - 30,
  Math.max(Math.min(...boxes.map((b) => b.t)) - 30, paneBox.y + 90),
)
await page.mouse.down()
await page.mouse.move(Math.max(...boxes.map((b) => b.r)) + 30, Math.max(...boxes.map((b) => b.b)) + 30, {
  steps: 15,
})
await page.mouse.up()
await page.waitForTimeout(500)
if ((await page.locator('.react-flow__node.selected').count()) !== 3) fail('#6 框選沒有選到 3 張卡片')
if ((await page.locator('.align-toolbar').count()) === 0) fail('#6 多選後沒有出現對齊工具列')
log('#6 拖曳可一次框起多張卡片並跳出對齊工具列')

const beforeAlign = await positions()
await page.click('[aria-label="靠上對齊"]')
await page.waitForTimeout(400)
if (new Set((await positions()).map((p) => Math.round(p.y))).size !== 1)
  fail('#6 靠上對齊沒有把 Y 拉齊')
log('#6 多選對齊（靠上）')

// #6 多選統一移動
const beforeMove = await positions()
const nb = await cardNodes.first().boundingBox()
await page.mouse.move(nb.x + nb.width / 2, nb.y + 12)
await page.mouse.down()
await page.mouse.move(nb.x + nb.width / 2 + 100, nb.y + 92, { steps: 12 })
await page.mouse.up()
await page.waitForTimeout(500)
const afterMove = await positions()
if (!beforeMove.every((p, i) => Math.abs(afterMove[i].x - p.x) > 5 && Math.abs(afterMove[i].y - p.y) > 5))
  fail('#6 多選拖曳沒有一起移動')
log('#6 多選可統一移動')

// #4 上一步：還原移動 → 還原對齊；重做再套回來
await page.click('[aria-label="上一步"]')
await page.waitForTimeout(500)
if (!beforeMove.every((p, i) => Math.abs(afterMove[i].x - p.x) > 5 || true)) fail('unreachable')
let now = await positions()
if (!beforeMove.every((p, i) => Math.abs(now[i].x - p.x) < 3 && Math.abs(now[i].y - p.y) < 3))
  fail('#4 上一步沒有還原移動')
log('#4 上一步還原「移動」')

await page.click('[aria-label="上一步"]')
await page.waitForTimeout(500)
now = await positions()
if (!beforeAlign.every((p, i) => Math.abs(now[i].y - p.y) < 3)) fail('#4 上一步沒有還原對齊')
log('#4 上一步還原「對齊」')

await page.click('[aria-label="重做"]')
await page.waitForTimeout(500)
if (new Set((await positions()).map((p) => Math.round(p.y))).size !== 1) fail('#4 重做沒有作用')
log('#4 重做')

// #4 Ctrl+Z 還原刪除，且要寫回資料庫
await pane.click({ position: { x: 120, y: 700 } })
await page.waitForTimeout(300)
await cardNodes.first().click({ force: true, position: { x: 10, y: 10 } })
await page.waitForTimeout(400)
await page.keyboard.press('Delete')
await page.waitForTimeout(500)
const afterDelete = await cardNodes.count()
if (afterDelete !== 2) fail('刪除卡片節點失敗')
await page.keyboard.press('Control+z')
await page.waitForTimeout(700)
if ((await cardNodes.count()) !== 3) fail('#4 Ctrl+Z 沒有還原刪除')
log('#4 Ctrl+Z 還原「刪除卡片」')

// #2 / #3 收合行為：換一張乾淨的白板（位置可預期），放大一張卡片並連線，再收合
await page.click('[aria-label="新增白板"]')
await page.waitForSelector('.react-flow')
await page.waitForTimeout(600)
for (const [x, y, name] of [
  [250, 200, 'D'],
  [750, 250, 'E'],
]) {
  await pane.dblclick({ position: { x, y } })
  await page.waitForTimeout(600)
  await page.locator('.title-input').first().click()
  await page.keyboard.type('卡片' + name)
  await page.waitForTimeout(400)
  await page.locator('[aria-label="關閉編輯"]').click()
  await page.waitForTimeout(400)
}
await pane.click({ position: { x: 100, y: 620 } })
await page.waitForTimeout(300)
await cardNodes.first().click({ force: true, position: { x: 10, y: 10 } })
await page.waitForTimeout(400)
const brHandle = page.locator('.react-flow__resize-control.bottom.right.handle').first()
const hb = await brHandle.boundingBox()
await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
await page.mouse.down()
await page.mouse.move(hb.x + 100, hb.y + 200, { steps: 12 })
await page.mouse.up()
await page.waitForTimeout(500)
const expandedHeight = (await cardNodes.first().boundingBox()).height

const srcHandle = cardNodes.first().locator('.react-flow__handle.source')
const sh = await srcHandle.boundingBox()
const targetBox = await cardNodes.nth(1).boundingBox()
await page.mouse.move(sh.x + sh.width / 2, sh.y + sh.height / 2)
await page.mouse.down()
await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2, { steps: 12 })
await page.mouse.up()
await page.waitForTimeout(600)
if ((await page.locator('.react-flow__edge').count()) === 0) fail('建立連線失敗')

await cardNodes.first().locator('[aria-label="收合卡片"]').click()
await page.waitForTimeout(700)
const collapsedBox = await cardNodes.first().boundingBox()
if (collapsedBox.height > expandedHeight * 0.5) fail('#3 收合後節點高度沒有縮小')

// 連線起點應落在收合後卡片的垂直中點
const d = await page.locator('.react-flow__edge-path').first().getAttribute('d')
const startY = parseFloat(d.match(/M[\d.-]+,([\d.-]+)/)[1])
const centerY = await page.evaluate(() => {
  const el = document.querySelector('.react-flow__node-card')
  const vp = document.querySelector('.react-flow__viewport')
  const t = new DOMMatrix(getComputedStyle(vp).transform)
  const r = el.getBoundingClientRect()
  const pr = document.querySelector('.react-flow').getBoundingClientRect()
  return (r.top + r.height / 2 - pr.top - t.f) / t.a
})
if (Math.abs(startY - centerY) > 12)
  fail(`#3 收合後連線沒有跟著卡片（差 ${Math.round(Math.abs(startY - centerY))}px）`)
log('#3 收合後連線接在卡片上，不再連到空白處')

// #2 收合狀態仍可調寬度，且高度不被撐開
await cardNodes.first().click({ force: true, position: { x: 10, y: 10 } })
await page.waitForTimeout(400)
const widthCtl = page.locator('.card-width-control.right').first()
if ((await widthCtl.count()) === 0) fail('#2 收合時沒有寬度把手')
const w0 = (await cardNodes.first().boundingBox()).width
const cb = await widthCtl.boundingBox()
await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2)
await page.mouse.down()
await page.mouse.move(cb.x + 130, cb.y, { steps: 10 })
await page.mouse.up()
await page.waitForTimeout(500)
const after2 = await cardNodes.first().boundingBox()
if (after2.width - w0 < 60) fail('#2 收合時無法調整寬度')
if (Math.abs(after2.height - collapsedBox.height) > 6) fail('#2 調寬度時高度被撐開')
log('#2 收合狀態下仍可調整卡片寬度')

// 展開後回到原本高度
await cardNodes.first().locator('[aria-label="展開卡片"]').click()
await page.waitForTimeout(700)
if (Math.abs((await cardNodes.first().boundingBox()).height - expandedHeight) > 20)
  fail('#3 展開後高度沒有還原')
log('#3 展開後恢復原本高度')

// ------------------------------------------------------------ 白板資料夾 ----
promptAnswer = '研究專案'
await page.click('[aria-label="新增白板資料夾"]')
await page.waitForTimeout(500)
if ((await page.locator('aside').getByText('研究專案').count()) === 0) fail('#1 沒有建立白板資料夾')

const dropped = await page.evaluate(() => {
  const src = [...document.querySelectorAll('aside li button')].find((b) =>
    b.textContent.includes('白板'),
  )
  const group = [...document.querySelectorAll('aside div')]
    .filter((d) => d.textContent.includes('研究專案') && d.querySelector('ul'))
    .pop()
  if (!src || !group) return false
  const dt = new DataTransfer()
  src.dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true }))
  group.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }))
  group.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  return true
})
if (!dropped) fail('#1 找不到可拖曳的白板或資料夾')
await page.waitForTimeout(600)

const inFolder = async () =>
  page.evaluate(() => {
    const group = [...document.querySelectorAll('aside div')]
      .filter((d) => d.textContent.includes('研究專案') && d.querySelector('ul'))
      .pop()
    return group ? [...group.querySelectorAll('ul li')].map((li) => li.textContent.trim()) : []
  })
if (!(await inFolder()).some((t) => t.includes('白板'))) fail('#1 白板沒有進到資料夾')
log('#1 白板可拖進資料夾歸納')

await page.reload()
await page.waitForTimeout(1200)
if (await page.locator('text=先離線使用').count()) await page.click('text=先離線使用')
await page.waitForSelector('text=卡片庫')
await page.waitForTimeout(800)
if (!(await inFolder()).some((t) => t.includes('白板'))) fail('#1 重新整理後白板不在資料夾裡')
log('#1 白板資料夾重新整理後仍在（已寫入資料庫）')


// ------------------------------------------------------- 圖片放大檢視 ----
// 白板卡片、主編輯器、白板右側編輯面板，點圖片都會放大；
// 放大後可用滾輪縮放，點圖片以外的空白處／✕／Esc 都能關閉。
const lightbox = page.locator('.image-lightbox')

await page.click('[aria-label="新增卡片"]')
await page.waitForSelector('.title-input')
await page.locator('.title-input').first().click()
await page.keyboard.type('有圖的卡片')
await page.waitForTimeout(400)
await page.click(BODY)
await page.evaluate(async () => {
  const c = document.createElement('canvas')
  c.width = 200
  c.height = 120
  c.getContext('2d').fillRect(0, 0, 200, 120)
  const blob = await (await fetch(c.toDataURL('image/png'))).blob()
  const dt = new DataTransfer()
  dt.items.add(new File([blob], 'test.png', { type: 'image/png' }))
  document
    .querySelector('.tiptap:not(.title-input)')
    .dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
})
await page.waitForTimeout(900)

// 主編輯器：點圖片放大
const inEditor = await page.locator('.resizable-image img').first().boundingBox()
await page.locator('.resizable-image img').first().click()
await page.waitForTimeout(500)
if ((await lightbox.count()) === 0) fail('編輯器點圖片沒有放大')
const zoomedBox = await page.locator('.image-lightbox-img').boundingBox()
if (zoomedBox.width <= inEditor.width) fail('放大後沒有變大')
log(`編輯器點圖片放大：${Math.round(inEditor.width)}px → ${Math.round(zoomedBox.width)}px`)

// 滾輪放大／縮小
await page.mouse.move(720, 450)
await page.mouse.wheel(0, -500)
await page.waitForTimeout(400)
const bigger = await page.locator('.image-lightbox-img').boundingBox()
if (bigger.width <= zoomedBox.width) fail('滾輪往上滾沒有放大')
await page.mouse.wheel(0, 900)
await page.waitForTimeout(400)
const smaller = await page.locator('.image-lightbox-img').boundingBox()
if (smaller.width >= bigger.width) fail('滾輪往下滾沒有縮小')
log(`滾輪可縮放：${Math.round(zoomedBox.width)} → ${Math.round(bigger.width)} → ${Math.round(smaller.width)}px`)

// 點空白處關閉（左側與上方都試）
await page.locator('.image-lightbox').click({ position: { x: 10, y: 450 } })
await page.waitForTimeout(400)
if ((await lightbox.count()) !== 0) fail('點左側空白沒有關閉')
await page.locator('.resizable-image img').first().click()
await page.waitForTimeout(400)
await page.locator('.image-lightbox').click({ position: { x: 700, y: 10 } })
await page.waitForTimeout(400)
if ((await lightbox.count()) !== 0) fail('點上方空白沒有關閉')
log('點圖片以外的空白處可關閉')

// ✕ 與 Esc
await page.locator('.resizable-image img').first().click()
await page.waitForTimeout(400)
await page.click('[aria-label="關閉圖片"]')
await page.waitForTimeout(400)
if ((await lightbox.count()) !== 0) fail('按 ✕ 沒有關閉')
await page.locator('.resizable-image img').first().click()
await page.waitForTimeout(400)
await page.keyboard.press('Escape')
await page.waitForTimeout(400)
if ((await lightbox.count()) !== 0) fail('Esc 沒有關閉')
log('✕ 與 Esc 也能關閉')

// 縮放把手：滑過就出現，拖動不會誤觸放大檢視
await page.locator('.resizable-image').first().hover()
await page.waitForTimeout(300)
if ((await page.locator('.resizable-image-handle').count()) === 0)
  fail('滑過圖片時沒有出現縮放把手')
const beforeResize = await page.locator('.resizable-image img').first().boundingBox()
const handle = await page.locator('.resizable-image-handle.is-se').first().boundingBox()
await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
await page.mouse.down()
await page.mouse.move(handle.x + 60, handle.y + 30, { steps: 8 })
await page.mouse.up()
await page.waitForTimeout(500)
const afterResize = await page.locator('.resizable-image img').first().boundingBox()
if (afterResize.width - beforeResize.width < 30) fail('拖把手沒有調整圖片大小')
if ((await lightbox.count()) !== 0) fail('拖把手後誤觸了放大檢視')
log('縮放把手滑過即出現，拖動不會誤觸放大')

// 白板卡片上的圖片
await page.click('[aria-label="新增白板"]')
await page.waitForSelector('.react-flow')
await page.waitForTimeout(700)
await page.evaluate(() => {
  const src = [...document.querySelectorAll('aside li button')].find((b) =>
    b.textContent.includes('有圖的卡片'),
  )
  const dt = new DataTransfer()
  src.dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true }))
  const o = { dataTransfer: dt, bubbles: true, cancelable: true, clientX: 700, clientY: 400 }
  const pane = document.querySelector('.react-flow__pane')
  pane.dispatchEvent(new DragEvent('dragover', o))
  pane.dispatchEvent(new DragEvent('drop', o))
})
await page.waitForTimeout(1000)
if ((await page.locator('.card-node-body img').count()) === 0) fail('卡片沒有帶著圖片上板')
await page.locator('.card-node-body img').first().click()
await page.waitForTimeout(500)
if ((await lightbox.count()) === 0) fail('白板卡片點圖片沒有放大')
await page.locator('.image-lightbox').click({ position: { x: 10, y: 450 } })
await page.waitForTimeout(400)
if ((await lightbox.count()) !== 0) fail('白板放大檢視點空白沒有關閉')
log('白板卡片上的圖片同樣可點擊放大')

// 白板右側「編輯卡片」面板裡的圖片
await page.locator('.card-node-title').first().dblclick()
await page.waitForSelector('text=編輯卡片')
await page.waitForTimeout(600)
const drawerImg = page.locator('.w-96 .resizable-image img')
if ((await drawerImg.count()) === 0) fail('右側編輯面板沒有圖片')
await drawerImg.first().click()
await page.waitForTimeout(500)
if ((await lightbox.count()) === 0) fail('右側編輯面板點圖片沒有放大')
await page.mouse.move(700, 450)
await page.mouse.wheel(0, -400)
await page.waitForTimeout(400)
if ((await page.locator('.image-lightbox-zoom').textContent()) === '100%')
  fail('右側面板的放大檢視滾輪沒有作用')
await page.locator('.image-lightbox').click({ position: { x: 10, y: 450 } })
await page.waitForTimeout(400)
if ((await lightbox.count()) !== 0) fail('右側面板放大檢視點空白沒有關閉')
log('白板右側編輯面板的圖片也可點擊放大、滾輪縮放')

// ------------------------------------------------ 刪除鍵不再誤刪整張卡片 ----
// 只要使用者最後碰的是圖片（或放大檢視、右側編輯面板），Delete 就不該動到白板上的卡片。
// 特別注意兩件事：
//   * 關掉放大檢視時焦點會回到節點，React Flow 會把卡片重新選起來，
//     所以「有沒有被選取」不能當判斷依據，得看最後按下的是不是白板本身。
//   * 側邊欄的「批量刪除已多選卡片」也掛在 window 上，在白板按 Delete
//     同樣會被它接走（本段前面剛好留有多選狀態，正好一併測到）。
const cardCount = () => page.locator('.react-flow__node-card').count()
const cardsBefore = await cardCount()
if (cardsBefore === 0) fail('白板上沒有卡片可測刪除鍵')

const closeBy = {
  '✕': async () => page.click('[aria-label="關閉圖片"]'),
  Esc: async () => page.keyboard.press('Escape'),
  點空白處: async () => lightbox.click({ position: { x: 10, y: 450 } }),
}

async function expectCardSurvives(label, setup) {
  await page.locator('.react-flow__pane').click({ position: { x: 60, y: 60 } })
  await page.waitForTimeout(300)
  await setup()
  await page.keyboard.press('Delete')
  await page.waitForTimeout(500)
  if ((await cardCount()) !== cardsBefore) fail(`${label}：卡片被誤刪了`)
  log(label)
}

// 放大檢視開著時按 Delete：什麼都不該發生
await expectCardSurvives('放大檢視開著時按 Delete：卡片與檢視都還在', async () => {
  await page.locator('.card-node-body img').first().click()
  await page.waitForTimeout(400)
  if ((await lightbox.count()) === 0) fail('白板卡片點圖片沒有放大')
})
if ((await lightbox.count()) === 0) fail('放大檢視時按 Delete 不該把檢視關掉')
await closeBy.Esc()
await page.waitForTimeout(300)

// 三種關閉方式關掉放大檢視後，緊接著按 Delete 都不該刪卡片
for (const [how, close] of Object.entries(closeBy)) {
  await expectCardSurvives(`白板卡片點圖片、用「${how}」關閉後按 Delete：卡片還在`, async () => {
    await page.locator('.card-node-body img').first().click()
    await page.waitForTimeout(400)
    await close()
    await page.waitForTimeout(400)
  })
}

// 卡片本來就被選取時更容易誤刪，一樣不能刪
await expectCardSurvives('卡片已選取時點它的圖片再關閉，按 Delete：卡片還在', async () => {
  await page.locator('.card-node-title').first().click()
  await page.waitForTimeout(300)
  await page.locator('.card-node-body img').first().click()
  await page.waitForTimeout(400)
  await closeBy['✕']()
  await page.waitForTimeout(400)
})

// 右側「編輯卡片」面板裡的圖片（使用者回報的情境）
for (const how of ['✕', '點空白處']) {
  await expectCardSurvives(`右側編輯面板點圖片、用「${how}」關閉後按 Delete：卡片還在`, async () => {
    await page.locator('.card-node-title').first().dblclick()
    await page.waitForSelector('text=編輯卡片')
    await page.waitForTimeout(600)
    await page.locator('.board-card-editor .resizable-image img').first().click()
    await page.waitForTimeout(400)
    await closeBy[how]()
    await page.waitForTimeout(400)
  })
}

// 在編輯器裡選到圖片按 Delete：該刪的是圖片，不是卡片
await page.locator('.card-node-title').first().dblclick()
await page.waitForSelector('text=編輯卡片')
await page.waitForTimeout(600)
await page.locator('.board-card-editor .resizable-image img').first().click()
await page.waitForTimeout(400)
await closeBy.Esc()
await page.waitForTimeout(300)
await page.keyboard.press('Delete')
await page.waitForTimeout(500)
if ((await cardCount()) !== cardsBefore) fail('在編輯器中選到圖片按 Delete，整張卡片被刪掉了')
if ((await page.locator('.board-card-editor .resizable-image img').count()) !== 0)
  fail('在編輯器中選到圖片按 Delete，圖片沒有被刪掉')
log('編輯器中選到圖片按 Delete：只刪圖片，卡片留在白板上')

// 白板本身的刪除鍵要照常運作
await page.locator('.react-flow__pane').click({ position: { x: 60, y: 60 } })
await page.waitForTimeout(300)
await page.locator('.card-node-title').first().click()
await page.waitForTimeout(300)
await page.keyboard.press('Delete')
await page.waitForTimeout(500)
if ((await cardCount()) !== cardsBefore - 1) fail('選取白板卡片後按 Delete 沒有刪除卡片')
log('白板上選取卡片按 Delete：照常刪除')

console.log('\nALL FIX CHECKS PASSED')
await browser.close()

// 圖片／附件改存雲端儲存空間的迴歸測試（需先啟動 dev server：npm run dev）
//
// 這裡沒有真的 Supabase，所以用一個假的雲端換掉同步模組的雲端操作，
// 驗證的是瀏覽器裡的整條路：貼圖 → 上傳成功後內容換成參照 → 畫面照常顯示
// → 重新整理後從本機快取顯示 → 白板卡片、放大檢視、匯出都正常。
// 以及反過來：雲端不能用時，一切維持原樣。
import { chromium } from 'playwright'

const CHROMIUM = process.env.CHROMIUM_PATH ?? '/opt/pw-browsers/chromium'
const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const BODY = '.tiptap:not(.title-input)'

const browser = await chromium.launch({ executablePath: CHROMIUM })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
const page = await context.newPage()
const log = (m) => console.log('✓', m)
const fail = (m) => {
  throw new Error(m)
}
const pageErrors = []
page.on('pageerror', (e) => pageErrors.push(e.message))
page.on('console', (m) => {
  // 瀏覽器去抓 asset: 這種網址就代表有地方漏了解析
  if (m.type() === 'error' && /asset:/.test(m.text())) pageErrors.push(m.text())
})
page.on('dialog', (d) => d.accept())

// 取得「頁面實際載入的那一份」模組。
// 開發伺服器在檔案改動後會替模組網址加上時間戳，直接 import 原路徑會拿到另一份全新的模組
// （裡面的單例和畫面用的不是同一個），所以要從已載入的資源裡找出真正的網址。
await page.addInitScript(() => {
  window.__appImport = (path) => {
    const loaded = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .find((name) => name.includes(path))
    return import(loaded ?? path)
  }
})

async function open() {
  await page.goto(BASE_URL)
  if (await page.locator('text=先離線使用').count()) await page.click('text=先離線使用')
  await page.waitForSelector('text=卡片庫')
}

/**
 * 把同步模組的雲端換成假的並「登入」。mode：
 *   ok：正常｜no-bucket：儲存空間沒建立｜no-read：寫得進去但讀不回來
 */
async function fakeLogin(mode) {
  await page.evaluate(async (mode) => {
    const { assetSync } = await window.__appImport('/src/assets/assetSync.ts')
    const objects = (window.__cloud ??= new Map())
    assetSync.stop()
    assetSync.cloud = {
      upload: async (userId, id, file) => {
        if (mode === 'no-bucket') throw new Error('Bucket not found')
        objects.set(`${userId}/${id}`, file)
      },
      download: async (userId, id) => {
        if (mode === 'no-read') throw new Error('new row violates row-level security policy')
        const file = objects.get(`${userId}/${id}`)
        if (!file) throw new Error('Object not found')
        return file
      },
    }
    assetSync.start('e2e-user')
  }, mode)
}

/** 貼一張指定大小的圖片進目前的編輯器 */
async function pasteImage(w = 240, h = 140) {
  await page.evaluate(
    async ({ w, h }) => {
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      const ctx = c.getContext('2d')
      ctx.fillStyle = '#2563eb'
      ctx.fillRect(0, 0, w, h)
      const blob = await (await fetch(c.toDataURL('image/png'))).blob()
      const dt = new DataTransfer()
      dt.items.add(new File([blob], 'test.png', { type: 'image/png' }))
      document
        .querySelector('.tiptap:not(.title-input)')
        .dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    },
    { w, h },
  )
  await page.waitForTimeout(700)
}

async function newCard(title) {
  await page.click('[aria-label="新增卡片"]')
  await page.waitForFunction(
    () => (document.querySelector('.title-input')?.textContent ?? '').trim() === '',
  )
  await page.locator('.title-input').first().click()
  await page.keyboard.insertText(title)
  await page.waitForTimeout(300)
  await page.click(BODY)
  await page.keyboard.insertText('圖片上方的文字')
  await page.keyboard.press('Enter')
}

/** 直接讀資料庫裡這張卡片存了什麼 */
const storedCard = (title) =>
  page.evaluate(async (title) => {
    const { db } = await window.__appImport('/src/db/database.ts')
    const card = (await db.cards.toArray()).find((c) => c.title === title)
    const json = JSON.stringify(card?.content ?? null)
    return {
      hasDataUrl: json.includes('"data:image'),
      refs: [...json.matchAll(/"asset:([0-9a-f]{64})"/g)].map((m) => m[1]),
      bytes: json.length,
    }
  }, title)

/** 輪詢直到資料庫裡的卡片符合條件（或逾時），回傳最後讀到的狀態 */
async function waitStored(title, done, timeout = 15000) {
  const deadline = Date.now() + timeout
  let last = await storedCard(title)
  while (!done(last) && Date.now() < deadline) {
    await page.waitForTimeout(300)
    last = await storedCard(title)
  }
  return last
}

const editorImg = page.locator(`${BODY} .resizable-image img`)
const imgInfo = () =>
  editorImg.first().evaluate((img) => ({ src: img.src.slice(0, 5), ok: img.complete && img.naturalWidth > 0 }))

await open()

// ------------------------------------------ 雲端不能用：一切維持原樣 ----
await fakeLogin('no-bucket')
await newCard('儲存空間沒建立')
await pasteImage()
await page.waitForTimeout(2600) // 編輯器會在 1.5 秒後嘗試搬移
let stored = await storedCard('儲存空間沒建立')
if (!stored.hasDataUrl || stored.refs.length !== 0) fail('儲存空間不能用時，圖片應原樣留在卡片內容裡')
if (!(await imgInfo()).ok) fail('儲存空間不能用時圖片應照常顯示')
log('雲端儲存空間還沒建立：圖片照舊留在卡片裡，顯示正常')

await fakeLogin('no-read')
await newCard('讀不回來')
await pasteImage(200, 100)
await page.waitForTimeout(2600)
stored = await storedCard('讀不回來')
if (!stored.hasDataUrl || stored.refs.length !== 0) fail('上傳後讀不回來時不該換成參照')
log('上傳得進去但讀不回來（權限沒設完整）：不會換成參照，避免別台看到破圖')

await page.click('aside button:has-text("⚙️ 帳號")').catch(() => {})

// --------------------------------------------- 雲端正常：貼圖後自動搬移 ----
await fakeLogin('ok')
await newCard('有圖的筆記')
await pasteImage(320, 180)
const before = await storedCard('有圖的筆記')
// 貼圖這個「使用者的編輯」存檔後的修改時間；之後換成參照不該再改它
await page.waitForTimeout(600)
const editedAt = await page.evaluate(async () => {
  const { db } = await window.__appImport('/src/db/database.ts')
  return (await db.cards.toArray()).find((c) => c.title === '有圖的筆記')?.updatedAt
})
// 編輯器在停手約 1.5 秒後搬移；輪詢資料庫直到內容換成參照
stored = await waitStored('有圖的筆記', (c) => c.refs.length === 1 && !c.hasDataUrl)
if (stored.refs.length !== 1 || stored.hasDataUrl)
  fail(`貼圖後內容應換成一個參照：${JSON.stringify(stored)}`)
await page.waitForTimeout(700) // 換參照後的存檔
const swappedAt = await page.evaluate(async () => {
  const { db } = await window.__appImport('/src/db/database.ts')
  return (await db.cards.toArray()).find((c) => c.title === '有圖的筆記')?.updatedAt
})
if (swappedAt !== editedAt)
  fail(`換成參照不是使用者的編輯，不該更新修改時間（${editedAt} → ${swappedAt}）`)
let info = await imgInfo()
if (!info.ok || info.src !== 'blob:') fail(`換成參照後圖片應照常顯示（src=${info.src}, ok=${info.ok}）`)
log(`貼圖後自動搬到雲端：卡片內容從 ${before.bytes} 位元組縮到 ${stored.bytes}，圖片照常顯示`)

// 換成參照不該進「復原」：Ctrl+Z 不會把圖片變回 data URL 或弄丟
await page.click(BODY)
await page.keyboard.press('Control+End')
await page.keyboard.insertText('後面再打一些字')
await page.waitForTimeout(900)
stored = await storedCard('有圖的筆記')
if (stored.hasDataUrl || stored.refs.length !== 1) fail('繼續編輯後存檔，圖片應仍是參照')
if (stored.bytes > 2000) fail(`繼續編輯時存檔內容應很小，實際 ${stored.bytes}`)
log(`之後每次存檔只送文字與參照（${stored.bytes} 位元組），不再連同圖片`)

// 放大檢視照常
await editorImg.first().click()
await page.waitForSelector('.image-lightbox-img')
const zoomOk = await page
  .locator('.image-lightbox-img')
  .evaluate((img) => img.complete && img.naturalWidth === 320)
if (!zoomOk) fail('換成參照後放大檢視應照常')
await page.keyboard.press('Escape')
await page.waitForTimeout(300)
log('放大檢視照常運作')

// ------------------------------------------- 重新整理：從本機快取顯示 ----
await page.reload()
await page.waitForSelector('text=卡片庫')
await page.locator('aside li button:has-text("有圖的筆記")').click()
await page.waitForSelector(`${BODY} .resizable-image img`)
await page.waitForTimeout(600)
info = await imgInfo()
if (!info.ok || info.src !== 'blob:') fail('重新整理後（沒有雲端）應從本機快取顯示圖片')
log('重新整理後不靠網路也看得到圖（本機快取）')

// ------------------------------------------------ 白板卡片預覽與附件 ----
await page.click('[aria-label="新增白板"]')
await page.waitForSelector('.react-flow')
await page.waitForTimeout(600)
await page.evaluate(() => {
  const src = [...document.querySelectorAll('aside li button')].find((b) =>
    b.textContent.includes('有圖的筆記'),
  )
  const dt = new DataTransfer()
  src.dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true }))
  const o = { dataTransfer: dt, bubbles: true, cancelable: true, clientX: 700, clientY: 380 }
  const pane = document.querySelector('.react-flow__pane')
  pane.dispatchEvent(new DragEvent('dragover', o))
  pane.dispatchEvent(new DragEvent('drop', o))
})
await page.waitForSelector('.card-node-body img')
await page.waitForFunction(() => {
  const img = document.querySelector('.card-node-body img')
  return img && img.src.startsWith('blob:') && img.complete && img.naturalWidth > 0
})
await page.locator('.card-node-body img').first().click()
await page.waitForSelector('.image-lightbox-img')
if (!(await page.locator('.image-lightbox-img').evaluate((img) => img.naturalWidth === 320)))
  fail('白板卡片的圖片放大後應是原圖')
await page.keyboard.press('Escape')
log('白板卡片預覽與放大檢視也都顯示得出來')

// ------------------------------------------ 匯出 Markdown：圖片放回內容 ----
await page.locator('aside li button:has-text("有圖的筆記")').click()
await page.waitForSelector('.title-input')
const [download] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("↓ MD")')])
const stream = await download.createReadStream()
let md = ''
for await (const chunk of stream) md += chunk.toString()
if (!md.includes('](data:image/png;base64,')) fail('匯出的 Markdown 應帶著完整圖片')
if (md.includes('asset:')) fail('匯出的 Markdown 不該留下 asset: 參照')
log('匯出 Markdown 時圖片會放回檔案裡，可以獨立帶著走')

// ------------------------------------ 背景搬移：沒開著的舊卡片也會處理 ----
// （開頭已確認：儲存空間壞掉時這張卡片的圖片留在卡片裡。修好之後背景工作可能已經先處理掉，
//   也可能還沒——兩種都可以，這裡只確認最後一定會搬完）
await page.evaluate(async () => {
  const { assetSync } = await window.__appImport('/src/assets/assetSync.ts')
  // 重新整理後要再登入一次假的雲端
  const objects = (window.__cloud ??= new Map())
  assetSync.stop()
  assetSync.cloud = {
    upload: async (u, id, f) => void objects.set(`${u}/${id}`, f),
    download: async (u, id) => {
      const f = objects.get(`${u}/${id}`)
      if (!f) throw new Error('Object not found')
      return f
    },
  }
  assetSync.start('e2e-user')
  await assetSync.retryNow()
})
stored = await storedCard('儲存空間沒建立')
if (stored.hasDataUrl || stored.refs.length !== 1) fail('背景整理應把沒開著的舊卡片也搬完')
await page.locator('aside li button:has-text("儲存空間沒建立")').click()
await page.waitForSelector(`${BODY} .resizable-image img`)
await page.waitForTimeout(500)
info = await imgInfo()
if (!info.ok || info.src !== 'blob:') fail('背景搬移後的舊卡片應照常顯示圖片')
log('儲存空間修好之後，舊卡片裡的圖片會在背景自動搬完')

// ----------------------------------------- 檔案暫時拿不到：不壞版、不亂抓 ----
await page.evaluate(async () => {
  const { db } = await window.__appImport('/src/db/database.ts')
  const now = Date.now()
  await db.cards.add({
    id: crypto.randomUUID(),
    title: '圖還沒同步過來',
    titleHtml: null,
    content: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '文字還是讀得到' }] },
        { type: 'image', attrs: { src: `asset:${'ab'.repeat(32)}`, width: 300, height: 160 } },
      ],
    },
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    deletedAt: null,
    folderId: null,
  })
})
// 重新整理讓卡片庫讀到剛塞進資料庫的卡片（此時沒有登入雲端，檔案確定拿不到）
await page.reload()
await page.waitForSelector('text=卡片庫')
await page.locator('aside li button:has-text("圖還沒同步過來")').click()
await page.waitForSelector('.image-placeholder[data-asset-state="missing"]')
if (!(await page.locator(BODY).first().innerText()).includes('文字還是讀得到')) fail('拿不到圖時文字應照常顯示')
log('檔案暫時拿不到時顯示佔位說明，文字照常可讀')

if (pageErrors.length > 0) fail(`頁面出現錯誤：${pageErrors.slice(0, 3).join(' | ')}`)
log('全程沒有任何頁面錯誤，也沒有去抓 asset: 這種瀏覽器不認得的網址')

console.log('\nALL ASSET CHECKS PASSED')
await browser.close()

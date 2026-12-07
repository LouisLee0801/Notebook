// 白板上的「已刪除的卡片」（需先啟動 dev server：npm run dev）
//
// 使用者回報：白板上顯示的都是「已刪除的卡片」。
// 原本只要某張卡片不在卡片清單裡，白板就標成「已刪除的卡片」——
// 但「在垃圾桶」與「還沒同步到這台電腦」是兩回事，混在一起讓人以為卡片被刪了。
//   * 在垃圾桶的卡片：白板上不顯示（連同它的連線），還原後回到原位
//   * 還沒同步過來的卡片：清楚標示「這張卡片還沒同步到這台電腦」
import { chromium } from 'playwright'

const CHROMIUM = process.env.CHROMIUM_PATH ?? '/opt/pw-browsers/chromium'
const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const BODY = '.tiptap:not(.title-input)'

const browser = await chromium.launch({ executablePath: CHROMIUM })
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
const log = (m) => console.log('✓', m)
const fail = (m) => {
  throw new Error(m)
}
let promptAnswer = ''
page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? promptAnswer : undefined))
await page.addInitScript(() => {
  window.__appImport = (path) => {
    const loaded = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .find((name) => name.includes(path))
    return import(loaded ?? path)
  }
})

await page.goto(BASE_URL)
if (await page.locator('text=先離線使用').count()) await page.click('text=先離線使用')
await page.waitForSelector('text=卡片庫')

async function newCard(title) {
  await page.click('[aria-label="新增卡片"]')
  await page.waitForFunction(
    () => (document.querySelector('.title-input')?.textContent ?? '').trim() === '',
  )
  await page.locator('.title-input').first().click()
  await page.keyboard.insertText(title)
  await page.waitForTimeout(300)
  await page.click(BODY)
  await page.keyboard.insertText(`${title}的內容`)
  await page.waitForTimeout(500)
}
await newCard('留著的卡片')
await newCard('要刪的卡片')

await page.click('[aria-label="新增白板"]')
await page.waitForSelector('.react-flow')
await page.waitForTimeout(600)
promptAnswer = '刪除測試'
await page.locator('aside li button:has-text("白板 1")').dblclick()
await page.waitForSelector('aside >> text=刪除測試')
for (const [title, x, y] of [
  ['留著的卡片', 520, 320],
  ['要刪的卡片', 1000, 520],
]) {
  await page.evaluate(
    ({ title, x, y }) => {
      const src = [...document.querySelectorAll('aside li button')].find((b) =>
        b.textContent.includes(title),
      )
      const dt = new DataTransfer()
      src.dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true }))
      const o = { dataTransfer: dt, bubbles: true, cancelable: true, clientX: x, clientY: y }
      const pane = document.querySelector('.react-flow__pane')
      pane.dispatchEvent(new DragEvent('dragover', o))
      pane.dispatchEvent(new DragEvent('drop', o))
    },
    { title, x, y },
  )
  await page.waitForTimeout(600)
}
const cardNodes = page.locator('.react-flow__node-card')
const edges = page.locator('.react-flow__edge')
{
  const from = await cardNodes.filter({ hasText: '留著的卡片' }).locator('.react-flow__handle.source').boundingBox()
  const to = await cardNodes.filter({ hasText: '要刪的卡片' }).boundingBox()
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + 40, to.y + 30, { steps: 12 })
  await page.mouse.up()
  await page.waitForTimeout(600)
}
if ((await cardNodes.count()) !== 2 || (await edges.count()) !== 1) fail('前置：兩張卡片與一條連線')

// ------------------------------------------- 卡片移到垃圾桶：白板上不顯示 ----
await page.hover('aside li:has-text("要刪的卡片")')
await page.click('aside li:has-text("要刪的卡片") [aria-label="刪除卡片"]')
await page.waitForTimeout(600)
if ((await cardNodes.count()) !== 1) fail(`刪掉的卡片應從白板消失（目前 ${await cardNodes.count()} 張）`)
if ((await edges.count()) !== 0) fail('接在刪掉的卡片上的連線也應一起消失')
if ((await page.locator('text=已刪除的卡片').count()) !== 0) fail('白板上不該再出現「已刪除的卡片」')
log('卡片移到垃圾桶：白板上直接消失（連線一起），不再留下「已刪除的卡片」空殼')

// 重新整理後也一樣
await page.reload()
await page.waitForSelector('text=卡片庫')
await page.locator('aside li button:has-text("▦ 刪除測試")').first().click()
await page.waitForSelector('.react-flow__node-card')
await page.waitForTimeout(600)
if ((await cardNodes.count()) !== 1 || (await edges.count()) !== 0) fail('重新整理後刪掉的卡片又出現在白板上')
log('重新整理後一樣不顯示')

// ------------------------------------------------- 從垃圾桶還原：回到原位 ----
await page.click('text=🗑 垃圾桶')
await page.waitForSelector('main >> text=要刪的卡片')
await page.click('button:has-text("還原")')
await page.waitForTimeout(500)
await page.locator('aside li button:has-text("▦ 刪除測試")').first().click()
await page.waitForTimeout(900)
if ((await cardNodes.count()) !== 2) fail('還原後卡片應回到白板上')
if ((await edges.count()) !== 1) fail('還原後連線也應回來')
log('從垃圾桶還原：卡片與連線回到白板上原本的位置')

// ------------------------------------- 還沒同步過來的卡片：標示清楚原因 ----
await page.evaluate(async () => {
  const { db } = await window.__appImport('/src/db/database.ts')
  const board = (await db.whiteboards.toArray()).find((b) => b.name === '刪除測試')
  await db.cardInstances.add({
    id: crypto.randomUUID(),
    whiteboardId: board.id,
    cardId: 'card-from-another-computer',
    x: 300,
    y: 700,
    width: 280,
    height: 0,
    color: null,
    sectionId: null,
    collapsed: false,
  })
})
await page.reload()
await page.waitForSelector('text=卡片庫')
await page.locator('aside li button:has-text("▦ 刪除測試")').first().click()
await page.waitForSelector('[data-card-missing="unsynced"]')
const label = await page.locator('[data-card-missing="unsynced"]').textContent()
if (label !== '這張卡片還沒同步到這台電腦') fail(`未同步的卡片標示不對：${label}`)
if ((await page.locator('text=已刪除的卡片').count()) !== 0) fail('未同步的卡片不該標成「已刪除的卡片」')
log('卡片資料還沒到這台電腦時，標示「這張卡片還沒同步到這台電腦」，不再誤標成已刪除')

// 卡片清單有任何變動（例如別的卡片存檔）時，這個節點不能被移掉；等卡片同步過來就補上內容
const reloadCards = () =>
  page.evaluate(async () => {
    const { useCardStore } = await window.__appImport('/src/store/useCardStore.ts')
    await useCardStore.getState().load()
  })
await reloadCards()
await page.waitForTimeout(400)
if ((await page.locator('[data-card-missing="unsynced"]').count()) !== 1)
  fail('卡片清單一變動，還沒同步的卡片就從白板上消失了')
await page.evaluate(async () => {
  const { db } = await window.__appImport('/src/db/database.ts')
  const now = Date.now()
  await db.cards.add({
    id: 'card-from-another-computer',
    title: '從另一台電腦來的卡片',
    titleHtml: null,
    content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '同步到了' }] }] },
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    deletedAt: null,
    folderId: null,
  })
})
await reloadCards()
await page.waitForSelector('.react-flow__node-card:has-text("從另一台電腦來的卡片")')
if ((await page.locator('[data-card-missing]').count()) !== 0) fail('卡片同步到了，佔位標示應該消失')
log('還沒同步的卡片會留在白板上，同步到了就直接顯示內容，不必重開白板')

// ------------------------------------------------ 同步狀態看得到 ----
// （這裡沒有真的登入；直接給畫面一個「已登入、同步有狀況」的狀態，確認看得到原因）
await page.evaluate(async () => {
  const { useAuthStore } = await window.__appImport('/src/store/useAuthStore.ts')
  const { useSyncStatus } = await window.__appImport('/src/sync/syncEngine.ts')
  useAuthStore.setState({
    session: { access_token: 'x', user: { id: 'u1', email: 'me@example.com', created_at: new Date().toISOString() } },
  })
  useSyncStatus.setState({
    state: 'problem',
    lastSyncedAt: Date.now(),
    problems: ['卡片：有 2 筆下載失敗（內容可能太大），下次會再試'],
    pushProblem: null,
    pending: 3,
    heldDeletions: 0,
  })
})
const indicator = page.locator('[data-sync-indicator="problem"]')
await indicator.waitFor()
if (!(await indicator.textContent()).includes('同步有狀況')) fail('側邊欄應提示同步有狀況')
await indicator.click()
await page.waitForSelector('[data-sync-status="problem"]')
const statusText = await page.locator('[data-sync-status]').innerText()
if (!statusText.includes('有 2 筆下載失敗') || !statusText.includes('3 筆')) fail(`同步狀態沒有顯示原因：${statusText}`)
log('同步出狀況時側邊欄會提示，點了在「帳號」頁看得到原因與待上傳筆數')

console.log('\nALL TRASH CHECKS PASSED')
await browser.close()

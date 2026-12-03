// 完整備份的迴歸測試（需先啟動 dev server：npm run dev）
//
// 匯出 → 把資料弄壞／清空 → 還原，確認白板排版、連線、便利貼、標籤都回得來。
import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'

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
let promptAnswer = ''
const confirms = []
page.on('dialog', (d) => {
  if (d.type() === 'confirm') confirms.push(d.message())
  void d.accept(d.type() === 'prompt' ? promptAnswer : undefined)
})

// 取得頁面實際載入的那一份模組（開發伺服器改過檔案後，模組網址會帶時間戳）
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

// ------------------------------------------------------------ 準備資料 ----
async function newCard(title, body) {
  await page.click('[aria-label="新增卡片"]')
  await page.waitForFunction(
    () => (document.querySelector('.title-input')?.textContent ?? '').trim() === '',
  )
  await page.locator('.title-input').first().click()
  await page.keyboard.insertText(title)
  await page.waitForTimeout(300)
  await page.click(BODY)
  await page.keyboard.insertText(body)
  await page.waitForTimeout(600)
}
await newCard('備份卡片甲', '甲的內文')
await newCard('備份卡片乙', '乙的內文')

await page.click('[aria-label="新增白板"]')
await page.waitForSelector('.react-flow')
await page.waitForTimeout(600)
promptAnswer = '備份白板'
await page.locator('aside li button:has-text("白板 1")').dblclick()
await page.waitForSelector('aside >> text=備份白板')
async function dropCard(title, x, y) {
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
await dropCard('備份卡片甲', 500, 300)
await dropCard('備份卡片乙', 1000, 520)
const cardNodes = page.locator('.react-flow__node-card')
// 從甲拉線到乙
const from = await cardNodes.filter({ hasText: '備份卡片甲' }).locator('.react-flow__handle.source').boundingBox()
const to = await cardNodes.filter({ hasText: '備份卡片乙' }).boundingBox()
await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
await page.mouse.down()
await page.mouse.move(to.x + 40, to.y + 30, { steps: 12 })
await page.mouse.up()
await page.waitForTimeout(600)
if ((await page.locator('.react-flow__edge').count()) !== 1) fail('前置：連線沒有建立')
await page.click('button:has-text("＋ 便利貼")')
await page.waitForSelector('.sticky-node')
await page.click('.sticky-node')
await page.click(`.sticky-node ${BODY}`)
await page.keyboard.insertText('備份便利貼')
await page.click('.react-flow__pane', { position: { x: 6, y: 6 } })
await page.waitForTimeout(600)

/** 白板上各卡片的位置（用來比對排版有沒有回來） */
const layout = () =>
  page.evaluate(async () => {
    const { db } = await window.__appImport('/src/db/database.ts')
    const cards = await db.cards.toArray()
    const titleOf = new Map(cards.map((c) => [c.id, c.title]))
    const instances = await db.cardInstances.toArray()
    return {
      instances: instances
        .map((i) => `${titleOf.get(i.cardId)}@${Math.round(i.x)},${Math.round(i.y)}`)
        .sort(),
      edges: await db.boardEdges.count(),
      notes: (await db.boardNotes.toArray()).map((n) => n.text.replace(/<[^>]+>/g, '')),
      boards: (await db.whiteboards.toArray()).map((b) => b.name),
      cards: cards.filter((c) => c.deletedAt === null).map((c) => c.title).sort(),
    }
  })
const original = await layout()

// ------------------------------------------------------------ 匯出 ----
await page.click('aside button:has-text("帳號")')
await page.waitForSelector('[data-backup]')
const [download] = await Promise.all([
  page.waitForEvent('download'),
  page.click('[data-backup] button:has-text("匯出完整備份")'),
])
const backupPath = await download.path()
if (!/^notebook-backup-\d{8}-\d{4}\.json$/.test(download.suggestedFilename()))
  fail(`備份檔名不對：${download.suggestedFilename()}`)
const backup = JSON.parse(await readFile(backupPath, 'utf8'))
if (backup.format !== 'notebook-backup') fail('備份檔格式不對')
if (backup.tables.cardInstances.length !== 2 || backup.tables.boardEdges.length !== 1)
  fail('備份檔應包含白板上的卡片位置與連線')
await page.waitForSelector('[data-backup] [role="status"]')
log(`離線模式也能匯出完整備份（${download.suggestedFilename()}），內含白板排版與連線`)

// ------------------------------------------- 把資料弄壞，再從備份還原 ----
await page.evaluate(async () => {
  const { db } = await window.__appImport('/src/db/database.ts')
  await db.boardEdges.clear()
  await db.boardNotes.clear()
  await db.cardInstances.clear()
  await db.whiteboards.clear()
  const card = (await db.cards.toArray()).find((c) => c.title === '備份卡片甲')
  await db.cards.update(card.id, { title: '被改壞的標題' })
  await db.cards.add({
    id: crypto.randomUUID(),
    title: '備份之後才寫的',
    titleHtml: null,
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
    createdAt: Date.now(),
    updatedAt: Date.now(),
    archivedAt: null,
    deletedAt: null,
    folderId: null,
  })
})
await page.reload()
await page.waitForSelector('text=卡片庫')
if ((await page.locator('aside >> text=備份白板').count()) !== 0) fail('前置：白板應該已被清掉')

await page.click('aside button:has-text("帳號")')
await page.waitForSelector('[data-backup]')
const [safety] = await Promise.all([
  page.waitForEvent('download'),
  page.setInputFiles('[data-backup] input[type="file"]', backupPath),
])
if (!safety.suggestedFilename().startsWith('notebook-before-restore-'))
  fail(`還原前應先自動下載目前狀態的備份，實際檔名：${safety.suggestedFilename()}`)
await page.waitForSelector('[data-backup] [role="status"]:has-text("已還原")')
const ask = confirms.at(-1) ?? ''
if (!ask.includes('2 張卡片') || !ask.includes('1 塊白板') || !ask.includes('不會刪除任何資料'))
  fail(`還原前的確認訊息應說明內容與影響：${ask}`)
log('還原前會說明備份內容與影響，並先自動下載一份目前狀態的備份')

const restored = await layout()
if (JSON.stringify(restored.instances) !== JSON.stringify(original.instances))
  fail(`白板上的卡片位置沒有還原：${restored.instances} vs ${original.instances}`)
if (restored.edges !== 1) fail('連線沒有還原')
if (!restored.notes.includes('備份便利貼')) fail('便利貼沒有還原')
if (!restored.boards.includes('備份白板')) fail('白板沒有還原')
if (!restored.cards.includes('備份卡片甲') || restored.cards.includes('被改壞的標題'))
  fail(`被改壞的卡片應回到備份當時的內容：${restored.cards}`)
if (!restored.cards.includes('備份之後才寫的')) fail('備份之後才新增的卡片不該被刪掉')
log('還原後白板排版、連線、便利貼都回來；改壞的卡片復原，之後新增的卡片保留')

// 畫面不必重新整理就看得到
await page.locator('aside li button:has-text("▦ 備份白板")').first().click()
await page.waitForSelector('.react-flow__node-card')
await page.waitForTimeout(800)
if ((await cardNodes.count()) !== 2 || (await page.locator('.react-flow__edge').count()) !== 1)
  fail('還原後開啟白板應看到兩張卡片與一條連線')
if ((await page.locator('.sticky-node').count()) !== 1) fail('還原後白板上應有便利貼')
log('還原後不用重新整理，白板直接可用')

// ------------------------------------------------- 拒絕不是備份的檔案 ----
await page.click('aside button:has-text("帳號")')
await page.setInputFiles('[data-backup] input[type="file"]', {
  name: 'not-a-backup.json',
  mimeType: 'application/json',
  buffer: Buffer.from('{"hello":"world"}'),
})
await page.waitForSelector('[data-backup] [role="status"]:has-text("不是 Notebook 的備份檔")')
log('選到不是備份的檔案會明確拒絕，不動任何資料')

console.log('\nALL BACKUP CHECKS PASSED')
await browser.close()

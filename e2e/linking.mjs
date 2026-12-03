// 「讓知識快速連結」六項功能的迴歸測試（需先啟動 dev server：npm run dev）
//
//   1. 卡片頁顯示所在白板，點了跳過去並定位
//   2. 卡片庫「未上白板」篩選
//   3. 在白板上搜尋並加入既有卡片
//   4. 從卡片拉線到空白處，生出已連好的新卡片
//   5. 選取文字抽成卡片（保留格式；在白板上會擺到旁邊並連線）
//   6. 卡片頁唯讀顯示白板上的連線
import { chromium } from 'playwright'

const CHROMIUM = process.env.CHROMIUM_PATH ?? '/opt/pw-browsers/chromium'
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

await page.goto(BASE_URL)
if (await page.locator('text=先離線使用').count()) await page.click('text=先離線使用')
await page.waitForSelector('text=卡片庫')

// ------------------------------------------------------------ 準備資料 ----
async function newCard(title, paragraphs) {
  await page.click('[aria-label="新增卡片"]')
  await page.waitForFunction(
    () => (document.querySelector('.title-input')?.textContent ?? '').trim() === '',
  )
  await page.locator('.title-input').first().click()
  await page.keyboard.insertText(title)
  await page.waitForTimeout(300)
  await page.click(BODY)
  for (let i = 0; i < paragraphs.length; i += 1) {
    if (i > 0) await page.keyboard.press('Enter')
    await page.keyboard.insertText(paragraphs[i])
    await page.waitForTimeout(120)
  }
  await page.waitForTimeout(600)
}
await newCard('HVDC 筆記', ['換流站是關鍵設備', '海底電纜的優點', '損耗比交流低'])
await newCard('獨立卡片', ['尚未整理的想法'])
await newCard('長文', ['第一段標題', '第二段內文', '第三段保留'])

const cardNodes = page.locator('.react-flow__node-card')
const edgePaths = page.locator('.react-flow__edge')
const unplacedBtn = page.locator('aside button:has-text("未上白板")')
const unplacedCount = async () => Number((await unplacedBtn.textContent()).replace(/\D/g, ''))

/** 把卡片庫裡的卡片拖到白板的指定螢幕座標 */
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
  await page.waitForTimeout(700)
}

/** 被選取的節點是否在畫布正中央附近 */
async function selectedNodeCentered() {
  await page.waitForTimeout(900)
  const node = page.locator('.react-flow__node-card.selected')
  if ((await node.count()) !== 1) return { ok: false, why: `選取數量 = ${await node.count()}`, text: '' }
  const box = await node.boundingBox()
  const pane = await page.locator('.react-flow').boundingBox()
  const dx = Math.abs(box.x + box.width / 2 - (pane.x + pane.width / 2))
  const dy = Math.abs(box.y + box.height / 2 - (pane.y + pane.height / 2))
  return { ok: dx < 90 && dy < 90, why: `偏離中心 ${Math.round(dx)},${Math.round(dy)}`, text: await node.textContent() }
}

// --------------------------------------------- 2. 卡片庫「未上白板」篩選 ----
if ((await unplacedCount()) !== 3) fail(`一開始三張卡片都沒上白板，卻顯示 ${await unplacedCount()}`)

await page.click('[aria-label="新增白板"]')
await page.waitForSelector('.react-flow')
await page.waitForTimeout(600)
promptAnswer = '研究'
await page.locator('aside li button:has-text("白板 1")').dblclick()
await page.waitForSelector('aside >> text=研究')
await dropCard('HVDC 筆記', 620, 300)
if ((await cardNodes.count()) !== 1) fail('卡片沒有上板')
await page.waitForTimeout(400)
if ((await unplacedCount()) !== 2) fail(`卡片上板後數字應變成 2，實際 ${await unplacedCount()}`)

await unplacedBtn.click()
await page.waitForTimeout(300)

const libraryText = (await page.locator('aside').textContent()) ?? ''
if (!libraryText.includes('獨立卡片') || !libraryText.includes('長文')) fail('篩選後應列出沒上白板的卡片')
if ((await page.locator('aside li:has-text("HVDC 筆記")').count()) !== 0)
  fail('已上白板的卡片不該出現在「未上白板」清單')
await unplacedBtn.click()
await page.waitForTimeout(300)
if ((await page.locator('aside li:has-text("HVDC 筆記")').count()) === 0) fail('關掉篩選後應恢復完整清單')
log('卡片庫「未上白板」篩選：數字即時更新，只列出還沒整理的卡片')

// ------------------------------------------------- 1. 卡片頁顯示所在白板 ----
await page.locator('aside li button:has-text("HVDC 筆記")').click()
await page.waitForSelector('.title-input')
const locChip = page.locator('.card-locations .search-location')
await locChip.first().waitFor()
if (!(await locChip.first().textContent()).includes('研究')) fail('卡片頁沒有顯示所在白板')
await page.locator('aside li button:has-text("獨立卡片")').click()
await page.waitForTimeout(400)
if ((await page.locator('.card-locations').count()) !== 0) fail('沒上白板的卡片不該顯示所在白板')
await page.locator('aside li button:has-text("HVDC 筆記")').click()
await locChip.first().click()
await page.waitForSelector('.react-flow')
let focused = await selectedNodeCentered()
if (!focused.ok || !focused.text.includes('HVDC 筆記')) fail(`從卡片頁跳到白板後沒有定位：${focused.why}`)
log('卡片頁顯示所在白板，點了開啟白板並定位到那張卡片')

// ------------------------------------------- 3. 白板上搜尋並加入既有卡片 ----
const picker = page.locator('[role="dialog"][aria-label="加入既有卡片"]')
await page.click('button:has-text("＋ 既有卡片")')
await picker.waitFor()
await picker.locator('input').fill('獨立')
await page.waitForTimeout(350)
let pickRows = await picker.locator('ul li[data-active]').allTextContents()
if (pickRows.length !== 1 || !pickRows[0].includes('獨立卡片') || !pickRows[0].includes('加入'))
  fail(`挑選面板搜尋結果不對：${pickRows.join(' | ')}`)
await picker.locator('ul li[data-active] button').first().click()
await page.waitForTimeout(700)
if ((await cardNodes.count()) !== 2) fail('點了之後卡片沒有加到白板')
pickRows = await picker.locator('ul li[data-active]').allTextContents()
if (!pickRows[0].includes('已在白板')) fail('加入後該列應標示已在白板')
await page.keyboard.press('Escape')
await picker.waitFor({ state: 'detached' })
if ((await unplacedCount()) !== 1) fail('加入後「未上白板」數字沒有跟著減少')

// 已在白板上的卡片：再點一次是定位，不是重複加入
await page.click('button:has-text("＋ 既有卡片")')
await picker.locator('input').fill('HVDC')
await page.waitForTimeout(350)
await picker.locator('ul li[data-active] button').first().click()
await picker.waitFor({ state: 'detached' })
focused = await selectedNodeCentered()
if ((await cardNodes.count()) !== 2) fail('已在白板的卡片不該重複加入')
if (!focused.ok || !focused.text.includes('HVDC 筆記')) fail(`已在白板的卡片應改為定位：${focused.why}`)
log('白板上可搜尋並加入既有卡片；已在白板的改為定位，不重複加入')

// ------------------------------------ 4. 拉線到空白處生出已連好的新卡片 ----
await page.locator('.react-flow__pane').click({ position: { x: 60, y: 760 } })
await page.waitForTimeout(400)
const hvdcNode = cardNodes.filter({ hasText: 'HVDC 筆記' })
const handle = await hvdcNode.locator('.react-flow__handle.source').boundingBox()
const nodeBox = await hvdcNode.boundingBox()
const dropAt = { x: nodeBox.x + nodeBox.width / 2, y: Math.min(nodeBox.y + nodeBox.height + 260, 840) }
await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
await page.mouse.down()
await page.mouse.move(handle.x + 80, handle.y + 80, { steps: 5 })
await page.mouse.move(dropAt.x, dropAt.y, { steps: 10 })
await page.mouse.up()
await page.waitForTimeout(900)
if ((await cardNodes.count()) !== 3) fail(`拉線到空白處沒有生出新卡片（目前 ${await cardNodes.count()} 張）`)
if ((await edgePaths.count()) !== 1) fail('新卡片沒有連線')
if ((await page.locator('.board-card-editor').count()) === 0) fail('新卡片應直接開啟編輯面板')
log('從卡片拉線到空白處：生出新卡片並自動連好線，直接可以打字')

// 只是點一下連接點（沒拉開）不該建立卡片
await page.locator('.react-flow__pane').click({ position: { x: 60, y: 760 } })
await page.waitForTimeout(300)
const h2 = await hvdcNode.locator('.react-flow__handle.source').boundingBox()
await page.mouse.move(h2.x + h2.width / 2, h2.y + h2.height / 2)
await page.mouse.down()
await page.mouse.move(h2.x + 12, h2.y + 10, { steps: 3 })
await page.mouse.up()
await page.waitForTimeout(600)
if ((await cardNodes.count()) !== 3) fail('只是點一下連接點卻建立了卡片')

// 上一步：卡片與連線一起撤回
await page.locator('.react-flow__pane').click({ position: { x: 60, y: 760 } })
await page.waitForTimeout(300)
await page.keyboard.press('Control+z')
await page.waitForTimeout(700)
if ((await cardNodes.count()) !== 2 || (await edgePaths.count()) !== 0)
  fail(`上一步應同時撤回新卡片與連線（卡片 ${await cardNodes.count()}、連線 ${await edgePaths.count()}）`)
log('誤觸不會建立卡片；上一步一次撤回卡片與連線')

// --------------------------------------------- 5. 選取文字抽成卡片（白板）----
await hvdcNode.locator('.card-node-title').dblclick()
await page.waitForSelector('.board-card-editor')
await page.waitForTimeout(600)
const drawer = page.locator('.board-card-editor')
await drawer.locator(`${BODY} p:has-text("海底電纜的優點")`).click({ clickCount: 3 })
await page.waitForTimeout(500)
await page.locator('.format-bar button:has-text("抽成卡片")').click()
await page.waitForTimeout(1200)
if ((await drawer.locator('.card-link:has-text("海底電纜的優點")').count()) !== 1)
  fail('抽成卡片後，原處沒有換成連結')
if ((await cardNodes.filter({ hasText: '海底電纜的優點' }).count()) < 1) fail('抽出的卡片沒有出現在白板上')
if ((await cardNodes.count()) !== 3) fail(`抽成卡片後白板應有 3 張卡片（目前 ${await cardNodes.count()}）`)
if ((await edgePaths.count()) !== 1) fail('抽出的卡片沒有和原卡片連線')
{
  const src = await hvdcNode.boundingBox()
  const made = await cardNodes.filter({ hasText: '海底電纜的優點' }).last().boundingBox()
  if (made.x < src.x + src.width) fail('抽出的卡片應擺在原卡片右邊')
}
if ((await page.locator('aside li:has-text("海底電纜的優點")').count()) === 0) fail('抽出的卡片沒有進卡片庫')
log('在白板編輯面板抽成卡片：原處換成連結，新卡片擺在右邊並連好線')

// ---------------------------------- 5b. 多段選取用右鍵抽成卡片（卡片頁）----
await page.locator('aside li button:has-text("長文")').click()
await page.waitForSelector('.title-input')
await page.waitForTimeout(500)
const p1 = await page.locator(`${BODY} p:has-text("第一段標題")`).boundingBox()
const p2 = await page.locator(`${BODY} p:has-text("第二段內文")`).boundingBox()
await page.mouse.move(p1.x + 1, p1.y + p1.height / 2)
await page.mouse.down()
await page.mouse.move(p2.x + 200, p2.y + p2.height / 2, { steps: 8 })
await page.mouse.up()
await page.waitForTimeout(400)
const selected = await page.evaluate(() => window.getSelection().toString())
if (!selected.includes('第一段標題') || !selected.includes('第二段內文')) fail(`沒選到兩段：${selected}`)
await page.mouse.click(p1.x + 30, p1.y + p1.height / 2, { button: 'right' })
await page.locator('.table-menu button:has-text("抽成新卡片")').click()
await page.waitForTimeout(1200)
const bodyAfter = (await page.locator(BODY).first().innerText()).replace(/\s+/g, ' ')
if (!bodyAfter.includes('第三段保留')) fail('沒選到的段落應保留')
if (bodyAfter.includes('第二段內文')) fail(`選取的內文應搬走：${bodyAfter}`)
if ((await page.locator(`${BODY} .card-link:has-text("第一段標題")`).count()) !== 1)
  fail('多段抽成卡片後原處應剩一個連結')
await page.locator('aside li button:has-text("第一段標題")').click()
await page.waitForTimeout(600)
if (!(await page.locator('.title-input').first().textContent()).includes('第一段標題'))
  fail('新卡片的標題應是選取的第一行')
const newBody = await page.locator(BODY).first().innerText()
if (!newBody.includes('第二段內文') || newBody.includes('第一段標題'))
  fail(`新卡片內文應是其餘段落：${newBody}`)
// 反向連結：新卡片知道自己是從哪張卡片抽出來的
await page.waitForSelector('text=反向連結')
if (!(await page.locator('main').textContent()).includes('長文')) fail('新卡片的反向連結應指回原卡片')
log('多段選取可用右鍵抽成卡片：第一行當標題、其餘當內文，並自動有反向連結')

// --------------------------------------- 6. 卡片頁顯示白板上的連線（唯讀）----
await page.locator('aside li button:has-text("HVDC 筆記")').click()
await page.waitForSelector('[data-board-connections]')
let conn = (await page.locator('[data-board-connections]').innerText()).replace(/\s+/g, ' ')
if (!conn.includes('連到') || !conn.includes('海底電纜的優點') || !conn.includes('研究'))
  fail(`來源卡片應列出連出去的線：${conn}`)
await page.locator('aside li button:has-text("海底電纜的優點")').click()
await page.waitForSelector('[data-board-connections]')
conn = (await page.locator('[data-board-connections]').innerText()).replace(/\s+/g, ' ')
if (!conn.includes('來自') || !conn.includes('HVDC 筆記')) fail(`目標卡片應列出連進來的線：${conn}`)
await page.locator('[data-board-connections] .search-location').first().click()
await page.waitForSelector('.react-flow')
focused = await selectedNodeCentered()
if (!focused.ok || !focused.text.includes('HVDC 筆記')) fail(`從連線跳到白板後應定位到對方卡片：${focused.why}`)
log('卡片頁列出白板上的連線（連到誰、誰連過來），可跳到白板上的對方卡片')

// 白板上刪掉連線後，卡片頁的清單要跟著消失
await page.locator('.react-flow__pane').click({ position: { x: 60, y: 760 } })
await page.locator('.react-flow__edge').first().click({ force: true })
await page.waitForTimeout(300)
await page.keyboard.press('Delete')
await page.waitForTimeout(600)
if ((await edgePaths.count()) !== 0) fail('連線沒有刪掉')
await page.locator('aside li button:has-text("HVDC 筆記")').click()
await page.waitForSelector('.title-input')
await page.waitForTimeout(600)
if ((await page.locator('[data-board-connections]').count()) !== 0) fail('連線刪除後卡片頁仍列出')
log('白板上的連線刪除後，卡片頁同步更新')

console.log('\nALL LINKING CHECKS PASSED')
await browser.close()

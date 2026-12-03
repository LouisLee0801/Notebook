// 搜尋功能的迴歸測試（需先啟動 dev server：npm run dev）
//
// 使用者需求：輸入文字就能找到對應的卡片、白板。
//   * 側邊欄有看得到的搜尋入口（不必知道 Ctrl/⌘+K）
//   * 卡片：標題、內文都能找；多個關鍵字以空白分隔（全部都要符合）
//   * 白板：名稱能找；打卡片或便利貼裡的字，也能找到它所在的白板
//   * 從結果開啟白板時，直接定位到那張卡片／便利貼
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
await newCard('口袋證券 HVDC 介紹', '高壓直流輸電的重點整理，適合長距離送電')
await newCard('晚餐清單', '咖哩飯與味噌湯')
await newCard('沒上白板的卡片', '這張只在卡片庫裡，內容提到直流馬達')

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
  await page.waitForTimeout(600)
}

// 白板一「投資研究」：兩張卡片放得很開，才分辨得出「定位到其中一張」和「顯示全部」
await page.click('[aria-label="新增白板"]')
await page.waitForSelector('.react-flow')
await page.waitForTimeout(600)
promptAnswer = '投資研究'
await page.locator('aside li button:has-text("白板 1")').dblclick()
await page.waitForSelector('aside >> text=投資研究')
await dropCard('口袋證券 HVDC 介紹', 500, 250)
// 縮小畫布後把第二張丟到遠處
await page.mouse.move(900, 500)
for (let i = 0; i < 6; i += 1) await page.mouse.wheel(0, 400)
await page.waitForTimeout(500)
await dropCard('晚餐清單', 1350, 820)
if ((await page.locator('.react-flow__node-card').count()) !== 2) fail('卡片沒有上板')

// 白板二「讀書筆記」：只有一張便利貼
await page.click('[aria-label="新增白板"]')
await page.waitForTimeout(800)
promptAnswer = '讀書筆記'
await page.locator('aside li button:has-text("白板 2")').dblclick()
await page.waitForSelector('aside >> text=讀書筆記')
await page.click('button:has-text("＋ 便利貼")')
await page.waitForSelector('.sticky-node')
await page.click('.sticky-node')
await page.click(`.sticky-node ${BODY}`)
await page.keyboard.insertText('記得問變電所報價')
await page.waitForTimeout(200)
await page.click('.react-flow__pane', { position: { x: 6, y: 6 } })
await page.waitForTimeout(500)

// 回到卡片庫，從這裡開始搜尋
await page.locator('aside li button:has-text("沒上白板的卡片")').click()
await page.waitForTimeout(400)

const dialog = page.locator('[role="dialog"][aria-label="搜尋"]')
const input = dialog.locator('input')
const rows = dialog.locator('ul li[data-active]')
const rowTexts = async () => (await rows.allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim())
const search = async (text) => {
  await input.fill(text)
  await page.waitForTimeout(350)
}

// ---------------------------------------------------------- 搜尋入口 ----
await page.click('aside [aria-label="搜尋"]')
await dialog.waitFor()
if (!(await input.evaluate((el) => el === document.activeElement))) fail('開啟後游標不在搜尋框')
log('側邊欄有搜尋框，點了就能直接打字')

// ------------------------------------------------------------ 找卡片 ----
await search('直流')
let texts = await rowTexts()
if (!texts.some((t) => t.startsWith('卡片') && t.includes('口袋證券 HVDC 介紹')))
  fail(`用內文找不到卡片：${texts.join(' | ')}`)
if (!texts.some((t) => t.startsWith('卡片') && t.includes('沒上白板的卡片')))
  fail('沒上白板的卡片也應該找得到')
const marks = await dialog.locator('mark.search-hit').allTextContents()
if (!marks.includes('直流')) fail('命中的關鍵字沒有標亮')
log(`輸入內文的字可找到卡片，關鍵字會標亮（${marks.length} 處）`)

await search('證券 直流')
texts = await rowTexts()
if (!texts.some((t) => t.includes('口袋證券 HVDC 介紹'))) fail('多個關鍵字（標題＋內文）找不到卡片')
if (texts.some((t) => t.includes('沒上白板的卡片'))) fail('多個關鍵字應該全部符合才列出')
await search('hvdc')
if (!(await rowTexts()).some((t) => t.includes('口袋證券 HVDC 介紹'))) fail('搜尋應不分大小寫')
log('多個關鍵字以空白分隔（全部都要符合），英文不分大小寫')

// ------------------------------------------------------------ 找白板 ----
await search('直流')
texts = await rowTexts()
const boardRow = texts.find((t) => t.startsWith('白板'))
if (!boardRow || !boardRow.includes('投資研究') || !boardRow.includes('含卡片「口袋證券 HVDC 介紹」'))
  fail(`打卡片裡的字沒有找到它所在的白板：${texts.join(' | ')}`)
log('打卡片裡的字，也會列出它所在的白板')

await dialog.locator('[role="tab"]:has-text("白板")').click()
await page.waitForTimeout(300)
texts = await rowTexts()
if (texts.length !== 1 || !texts[0].startsWith('白板')) fail(`切到「白板」應只剩白板結果：${texts.join(' | ')}`)
await dialog.locator('[role="tab"]:has-text("卡片")').click()
await page.waitForTimeout(300)
texts = await rowTexts()
if (texts.length !== 2 || texts.some((t) => !t.startsWith('卡片')))
  fail(`切到「卡片」應只剩卡片結果：${texts.join(' | ')}`)
await dialog.locator('[role="tab"]:has-text("全部")').click()
log('可切換只看卡片／只看白板，並顯示各自筆數')

await search('讀書')
texts = await rowTexts()
if (!texts.some((t) => t.startsWith('白板') && t.includes('讀書筆記'))) fail('用白板名稱找不到白板')
// 名稱符合的白板要排在卡片前面：「投資」同時命中白板名稱與（透過白板上的卡片）內容
await search('研究')
texts = await rowTexts()
if (!texts[0]?.startsWith('白板') || !texts[0].includes('投資研究'))
  fail(`名稱符合的白板應排第一：${texts.join(' | ')}`)
log('輸入白板名稱可找到白板，且排在最前面')

await search('沒有這種東西xyz')
if ((await rows.count()) !== 0) fail('不該有結果')
if (!(await dialog.textContent()).includes('找不到符合')) fail('沒有結果時應有提示')
await page.keyboard.press('Escape')
await dialog.waitFor({ state: 'detached' })
log('沒有結果時有提示；Esc 關閉')

// ------------------------------------------- 從結果跳到白板上的那張卡片 ----
/** 被選取的節點是否位於畫布正中央附近 */
async function selectedNodeCentered(selector) {
  await page.waitForTimeout(900) // 等定位動畫
  const node = page.locator(`${selector}.selected`)
  if ((await node.count()) !== 1) return { ok: false, why: `選取的節點數量 = ${await node.count()}` }
  const box = await node.boundingBox()
  const pane = await page.locator('.react-flow').boundingBox()
  const dx = Math.abs(box.x + box.width / 2 - (pane.x + pane.width / 2))
  const dy = Math.abs(box.y + box.height / 2 - (pane.y + pane.height / 2))
  return { ok: dx < 80 && dy < 80, why: `偏離中心 ${Math.round(dx)},${Math.round(dy)}`, text: await node.textContent() }
}

await page.keyboard.press('Control+k')
await dialog.waitFor()
await search('直流')
const chip = dialog.locator('.search-location:has-text("投資研究")')
if ((await chip.count()) !== 1) fail('卡片結果沒有顯示所在的白板')
if ((await dialog.locator('li:has-text("沒上白板的卡片") .search-location').count()) !== 0)
  fail('沒上白板的卡片不該顯示白板位置')
await chip.click()
await page.waitForSelector('.react-flow')
let focused = await selectedNodeCentered('.react-flow__node-card')
if (!focused.ok) fail(`點卡片的白板位置後沒有定位到該卡片：${focused.why}`)
if (!focused.text.includes('口袋證券 HVDC 介紹')) fail('定位到的不是那張卡片')
log('卡片結果會顯示所在白板，點了直接開啟白板並定位到那張卡片')

// 已經在同一塊白板上，再搜另一張卡片也要能定位
await page.click('aside [aria-label="搜尋"]')
await dialog.waitFor()
await search('咖哩')
await dialog.locator('.search-location:has-text("投資研究")').click()
focused = await selectedNodeCentered('.react-flow__node-card')
if (!focused.ok) fail(`同一塊白板內再次定位失敗：${focused.why}`)
if (!focused.text.includes('晚餐清單')) fail('第二次定位到的不是那張卡片')
log('已在該白板時，搜尋另一張卡片一樣能定位過去')

// ------------------------------------------------- 用便利貼的字找白板 ----
await page.keyboard.press('Control+k')
await dialog.waitFor()
await search('變電所 報價')
texts = await rowTexts()
if (texts.length !== 1 || !texts[0].includes('讀書筆記') || !texts[0].includes('便利貼：'))
  fail(`打便利貼的字沒有找到白板：${texts.join(' | ')}`)
await page.keyboard.press('Enter')
await dialog.waitFor({ state: 'detached' })
await page.waitForSelector('.sticky-node')
focused = await selectedNodeCentered('.react-flow__node-sticky')
if (!focused.ok) fail(`從便利貼結果開啟白板後沒有定位：${focused.why}`)
log('打便利貼裡的字可找到白板，Enter 開啟並定位到那張便利貼')

// ------------------------------------------------------ 開啟卡片本身 ----
await page.keyboard.press('Control+k')
await dialog.waitFor()
await search('味噌')
await page.keyboard.press('Enter')
await dialog.waitFor({ state: 'detached' })
await page.waitForSelector('.title-input')
if (!(await page.locator('.title-input').first().textContent()).includes('晚餐清單'))
  fail('Enter 沒有開啟搜尋到的卡片')
log('Enter 開啟搜尋到的卡片')

console.log('\nALL SEARCH CHECKS PASSED')
await browser.close()

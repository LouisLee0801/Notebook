// `/` 區塊選單與 `[[` 卡片連結選單的觸發（需先啟動 dev server：npm run dev）
//
// 使用者回報：已經有文字的地方接著打 `/`，選單有時跳不出來。
// 原因是預設只認「行首或空白後面」，中文字之間沒有空白。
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
page.on('dialog', (d) => d.accept())

await page.goto(BASE_URL)
if (await page.locator('text=先離線使用').count()) await page.click('text=先離線使用')
await page.waitForSelector('text=卡片庫')

const menuItems = page.locator('.slash-menu:visible .slash-menu-item')
const menuVisible = async () => (await menuItems.count()) > 0

async function freshLine() {
  await page.click(BODY)
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(150)
}
/** 打字（模擬輸入法送出的整段文字），再打一個觸發字元 */
async function typeThen(text, trigger) {
  if (text) await page.keyboard.insertText(text)
  await page.waitForTimeout(80)
  await page.keyboard.type(trigger)
  await page.waitForTimeout(350)
}
async function dismiss() {
  await page.keyboard.press('Escape')
  await page.keyboard.press('Space')
  await page.waitForTimeout(150)
}

// 準備：一張卡片，順便建立另一張給 [[ 搜尋
await page.click('[aria-label="新增卡片"]')
await page.waitForSelector('.title-input')
await page.locator('.title-input').first().click()
await page.keyboard.insertText('換流站')
await page.waitForTimeout(400)
await page.click('[aria-label="新增卡片"]')
await page.waitForFunction(() => (document.querySelector('.title-input')?.textContent ?? '').trim() === '')
await page.locator('.title-input').first().click()
await page.keyboard.insertText('選單測試')
await page.waitForTimeout(400)
await page.click(BODY)

// ---------------------------------------------------------- `/` 區塊選單 ----
await typeThen('', '/')
if (!(await menuVisible())) fail('空白行打 / 應該跳出選單')
await dismiss()
log('空白行打 / 跳出選單（原本就可以）')

await freshLine()
await typeThen('今天要整理', '/')
if (!(await menuVisible())) fail('中文字後面打 / 沒有跳出選單')
await page.keyboard.insertText('有序')
await page.waitForTimeout(300)
if ((await menuItems.first().textContent()) !== '有序清單') fail('輸入關鍵字後應篩出「有序清單」')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
if ((await page.locator(`${BODY} ol li`).count()) !== 1) fail('選了「有序清單」卻沒有變成清單')
if (!(await page.locator(`${BODY} ol li`).first().textContent()).includes('今天要整理'))
  fail('原本的文字應保留在清單項目裡，只拿掉 /有序')
log('中文字後面打 / 會跳出選單，選了「有序清單」整行變成清單（原文保留）')

await freshLine()
await typeThen('重點：', '/')
if (!(await menuVisible())) fail('全形標點後面打 / 沒有跳出選單')
await dismiss()
log('全形標點後面也可以')

// 句子中間的普通斜線：對不到區塊就收起來，Enter 照常換行
await freshLine()
await typeThen('上午', '/')
await page.keyboard.insertText('下午都可以')
await page.waitForTimeout(300)
if (await menuVisible()) fail('「上午/下午都可以」對不到任何區塊，選單應該收起來')
await page.keyboard.press('Enter')
await page.waitForTimeout(250)
if (!(await page.locator(BODY).first().innerText()).includes('上午/下午都可以'))
  fail('普通斜線的文字應原樣保留')
log('句子裡的普通斜線（上午/下午）：對不到區塊就自動收起，Enter 照常換行')

// 不該跳出的情況
for (const [text, why] of [
  ['https:/', '網址'],
  ['1', '分數 1/2'],
  ['and', 'and/or'],
]) {
  await freshLine()
  await typeThen(text, '/')
  if (await menuVisible()) fail(`${why} 不該跳出選單`)
  await dismiss()
}
log('緊接在英文、數字、網址後面不會誤跳（https://、1/2、and/or）')

// 程式碼裡的 / 是內容
await freshLine()
await page.keyboard.type('```')
await page.keyboard.press('Space')
await page.waitForTimeout(200)
if ((await page.locator(`${BODY} pre`).count()) === 0) fail('前置：沒有建立程式碼區塊')
await typeThen('路徑 ', '/')
if (await menuVisible()) fail('程式碼區塊裡打 / 不該跳出選單')
await page.keyboard.press('Control+Enter')
await page.waitForTimeout(200)
log('程式碼區塊裡打 / 不會跳出選單')

// -------------------------------------------------------- `[[` 連結選單 ----
await freshLine()
await typeThen('參考', '[[')
await page.keyboard.insertText('換流')
await page.waitForTimeout(350)
if (!(await menuVisible())) fail('中文字後面打 [[ 沒有跳出連結選單')
if (!(await menuItems.first().textContent()).includes('換流站')) fail('[[ 選單應列出「換流站」')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
if ((await page.locator(`${BODY} .card-link:has-text("換流站")`).count()) !== 1)
  fail('選了之後應插入連到「換流站」的連結')
log('中文字後面打 [[ 也能叫出卡片連結選單並插入連結')

console.log('\nALL MENU CHECKS PASSED')
await browser.close()

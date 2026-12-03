# Notebook — 視覺化知識管理筆記本

一個以 Heptabase 為功能藍本的視覺化筆記軟體：以「卡片（Card）」為最小知識單位、以「白板（Whiteboard）」為思考空間，支援雙向連結、標籤資料庫、日誌、PDF 標註與全文搜尋。

> 注意：本專案參考的是 Heptabase 的**功能概念**，所有 UI 設計、文案與程式碼皆為原創實作。

## 文件導覽

| 文件 | 內容 |
| --- | --- |
| [docs/features.md](docs/features.md) | 完整功能規格清單（依模組拆分，含優先級） |
| [docs/development-plans.md](docs/development-plans.md) | 三套可選的開發計畫（技術選型 + 里程碑） |
| [docs/data-model.md](docs/data-model.md) | 核心資料模型草案 |

## 核心概念

- **Card 卡片**：最小知識單位，一張卡片一個想法，可被多個白板重複引用。
- **Whiteboard 白板**：無限畫布，把卡片攤開、排列、連線，用空間關係思考。
- **Journal 日誌**：每天一頁的時間軸入口，快速捕捉想法。
- **Tag 標籤**：不只是分類，還能變成資料庫（表格/看板檢視 + 自訂屬性）。
- **雙向連結**：`[[卡片]]` 引用，自動產生反向連結，形成知識網絡。

## 開始開發

已採用 [docs/development-plans.md](docs/development-plans.md) 選定的 **Plan A+**（React + TypeScript + Vite + Tailwind + Zustand + Dexie + TipTap，之後接 Supabase 同步）。

```bash
npm install
npm run dev      # 開發伺服器 http://localhost:5173
npm run test     # Vitest 單元測試
npm run lint     # ESLint
npm run build    # 型別檢查 + 產出 dist/
npm run e2e      # 核心流程冒煙測試（需先啟動 dev server）
npm run e2e:fixes # 白板／編輯器修正的迴歸測試（需先啟動 dev server）
npm run e2e:tags  # 標籤相關功能的迴歸測試（需先啟動 dev server）
npm run e2e:collapse # 收合狀態跨裝置保留的迴歸測試（需先啟動 dev server）
npm run e2e:search # 搜尋功能的迴歸測試（需先啟動 dev server）
npm run e2e:linking # 知識連結流程（抽成卡片、拉線生卡、所在白板…）的迴歸測試（需先啟動 dev server）
npm run e2e:assets # 圖片／附件改存雲端儲存空間的迴歸測試（需先啟動 dev server）
npm run e2e:backup # 完整備份匯出與還原的迴歸測試（需先啟動 dev server）
```

### 進度

- [x] **M1** 卡片 + 編輯器骨架：卡片 CRUD（軟刪除）、卡片庫、TipTap block 編輯器（P0 區塊、行內格式、Markdown 快捷、`/` 指令選單）、IndexedDB 本地持久化
- [x] **M2** 白板：React Flow 無限畫布（平移縮放）、雙擊/拖曳上板、一卡多板內容同步、移動與縮放卡片、多選框選、箭頭連線＋雙擊編輯線上標籤、白板 CRUD 與側邊欄導航
- [x] **M3** 雙向連結 + 日誌：`[[` 搜尋插入卡片連結（查無卡片可直接建立）、存檔重建 CardLink、反向連結面板（含上下文預覽）、日誌每日一頁／時間軸／今日直達、連結 chip 點擊導航
- [x] **M4** 搜尋 + 收尾（MVP 完成 🎉）：全文搜尋 + Ctrl/⌘+K 快速開啟（卡片／白板／指令）、標籤 CRUD 與標籤頁、Markdown 匯出（單卡與整庫）、垃圾桶（還原／永久刪除）
- [x] **M5（第一部分）** 標籤資料庫：自訂屬性（文字／數字／單選／多選／日期／勾選）、表格檢視（欄位排序、儲存格直接編輯）、看板檢視（依單選屬性分欄、拖曳改值）
- [x] **M5（第二部分）** 白板深化：Section 具名區域（可縮放，拖曳時帶動區域內卡片與便利貼）、便利貼（點選編輯、拖曳移動）、卡片顏色（實例層級，六色工具列）、卡片連結 hover 預覽浮窗
- [x] **M5（第三部分）** 未連結提及（偵測內文提到卡片標題但未加連結，一鍵轉為連結）、白板小地圖
- [x] **M5（第四部分）** 編輯器區塊擴充：圖片區塊（貼上／拖曳／`/圖片` 挑檔，先存 data URL）、表格區塊（`/表格` 插入 3×3 含表頭），兩者皆支援 Markdown 匯出
- [x] **M0／同步**：Supabase 帳號（Email＋密碼）＋雲端同步——outbox 佇列推送（離線累積、上線補傳、單筆失敗不卡整體）、last-write-wins 合併、Realtime 跨裝置即時套用、首次登入自動上傳既有本地資料；也可「先離線使用」
- [x] **標籤顏色**：每個標籤可挑 8 色，卡片標籤、側邊欄、標籤頁一致顯示
- [x] **PWA／手機**：可「加到主畫面」像 App 一樣使用（獨立視窗、離線可開）
- [x] **白板與編輯器體驗優化 8 項**：白板資料夾（拖曳歸納）、收合卡片仍可調寬度、收合後連線跟著卡片走、白板「上一步／重做」（Ctrl/⌘+Z）、超連結（右鍵插入／浮窗看網址／Ctrl+點擊開啟／自動補 https）、框選模式＋多選對齊與等距分佈、清單 Backspace 退回上一層、表格後可繼續打字
- [x] **標籤體驗 5 項**：標籤可搜尋（Cmd+K 與卡片標籤面板，也能用標籤找卡片）、白板卡片收合時仍顯示所有標籤、白板圖示改為 ▦ 與資料夾區隔、卡片標籤可一次多選並拖曳排序、從標籤點進卡片後可用返回鍵／瀏覽器上一頁回到標籤
- [x] **收合狀態跨裝置保留**：白板卡片與側邊欄資料夾的收合狀態改存進資料庫（原本存瀏覽器 localStorage，換電腦就全部展開），跟著帳號同步；升級時會自動沿用本機既有的收合狀態
- [x] **圖片放大檢視**：白板卡片、主編輯器與白板右側編輯面板，點圖片都會放大到貼合螢幕（小圖最多放大 3 倍避免糊掉）；放大後可用滾輪縮放、拖曳移動，✕／Esc／點圖片以外的空白處皆可關閉。圖片的縮放把手改為滑過即出現，不必先點選
- [x] **兩項修正**：(1) 刪除鍵改以「最後點過什麼」判斷該刪誰——點圖片、圖片放大檢視、右側編輯面板之後按 Delete，都不會把白板上的卡片刪掉（關掉放大檢視時焦點會回到節點而讓卡片重新被選取，所以不能只看選取狀態）；側邊欄的批量刪除也不再於白板中被誤觸；(2) 刪除會跨電腦同步——每列同步成功會留下印記，開啟時若「本地有、雲端沒有」且曾同步過，就知道是另一台刪掉的並跟著刪（舊版一律當成離線新增而補傳，等於把別台刪掉的東西復活）。不需要跑新的 SQL
- [x] **搜尋**：側邊欄上方的搜尋框（或 Ctrl/⌘+K）輸入文字即可找卡片與白板——卡片比對標題、內文與標籤；白板除了名稱，打上面卡片或便利貼裡的字也找得到。多個關鍵字用空白分隔（全部都要符合），命中的字會標亮，可切換只看卡片／只看白板。卡片結果會列出它放在哪些白板，點了直接開啟白板並定位到那張卡片
- [x] **知識連結流程 6 項**：(1) 抽成卡片升級——選取多段時第一行當標題、其餘當內文並保留格式，右鍵也能用；在白板編輯面板抽出的卡片會擺到原卡片右邊並連好線 (2) 從卡片拉線到空白處，直接生出一張已連好的新卡片 (3) 卡片頁顯示「在白板」，點了開啟白板並定位 (4) 白板工具列「＋ 既有卡片」可搜尋卡片庫加入，已在白板的改為定位 (5) 卡片庫「未上白板」篩選，列出還沒整理的卡片 (6) 卡片頁唯讀列出「白板上的連線」（連到誰、誰連過來）
- [x] **圖片與附件改存雲端儲存空間**：卡片內容只留 `asset:<雜湊>` 參照，檔案本體存 Supabase Storage 並快取在本機（離線也看得到）。之後每次存檔只送文字，不必連同截圖重傳。採「先確定雲端有、而且讀得回來，才動卡片」：離線、沒登入或儲存空間還沒設定時維持原樣（圖片留在卡片裡），最壞只是沒效果、不會掉圖。需執行 `007_asset_storage.sql`；狀態可在「帳號」頁看
- [x] **完整備份**：「帳號」頁可匯出單一檔案（卡片、白板排版與連線、便利貼、標籤、日誌、圖片與附件），也可從備份還原——備份裡有的項目回到當時內容、之後新增的不受影響，還原前會先自動下載一份目前狀態
- [ ] 其餘 P1（分割視窗…）

## 雲端同步設定（一次性）

> 以下步驟要貼進 SQL Editor 的是**檔案裡的 SQL 內容**（打開檔案全選複製），不是檔案路徑。
> 貼路徑會得到 `syntax error at or near "supabase"`。

1. 開 [Supabase Dashboard](https://supabase.com/dashboard) → 您的專案 → **SQL Editor** → 打開 [`supabase/schema.sql`](supabase/schema.sql)，把**整份內容**複製貼上後執行（建表＋Row Level Security＋Realtime）。
2. **若之前已建過資料表**，改為打開 [`supabase/migrations/`](supabase/migrations) 裡尚未跑過的遷移檔，依編號把**內容**各執行一次（重跑整份 `schema.sql` 也可，皆安全）：
   - `001_tag_color.sql` 標籤顏色
   - `002_folders.sql` 卡片資料夾
   - `003_title_html.sql` 標題格式
   - `004_board_folders.sql` 白板資料夾 —— 內容就是這兩行：
     ```sql
     alter table public.folders add column if not exists kind text;
     alter table public.whiteboards add column if not exists "folderId" text;
     ```
     （`"folderId"` 的雙引號必須保留，否則 Postgres 會把欄位名轉成小寫而對不上）
   - `005_card_tag_order.sql` 卡片標籤排序 —— 內容就是這一行：
     ```sql
     alter table public."cardTags" add column if not exists "sortOrder" double precision;
     ```
   - `006_collapse_state.sql` 收合狀態跨裝置保留 —— 內容就是這兩行：
     ```sql
     alter table public."cardInstances" add column if not exists collapsed boolean;
     alter table public.folders add column if not exists collapsed boolean;
     ```
   - `007_asset_storage.sql` 圖片與附件的雲端儲存空間 —— 這份比較長，請打開檔案把**整份內容**貼上執行（建立私有的 `assets` 儲存空間，並設定每個人只能存取自己資料夾的政策）。
     沒執行也不會壞：App 會維持把圖片留在卡片內容裡的舊做法，只是同步比較慢。執行後到 App 的「帳號」頁按「重新檢查」，顯示「已啟用」即可。
3. （可選）**Authentication → Sign In / Up → Email**：關閉 *Confirm email* 可以省去註冊確認信步驟。
4. 打開 app → 註冊帳號 → 登入。既有的本地筆記會自動上傳；之後任何電腦登入同帳號即可同步。

> 連線資訊在 `src/sync/supabaseClient.ts`（publishable key 屬公開金鑰，安全性由資料庫端 RLS 把關）；要換專案可設定 `VITE_SUPABASE_URL` / `VITE_SUPABASE_KEY` 環境變數。

## 手機使用（PWA）

用手機瀏覽器開網址後：iOS Safari 按「分享 → 加入主畫面」、Android Chrome 按「⋮ → 安裝應用程式／加到主畫面」。之後從主畫面圖示開啟就是獨立視窗、可離線開啟。

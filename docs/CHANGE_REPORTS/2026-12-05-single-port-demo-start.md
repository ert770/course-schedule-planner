# 一行指令、一個網址啟動 demo（打包版含 MyFCU 匯入）

## 修改日期

2026-12-05

## 背景

以前要用打包版 demo，得同時開兩個伺服器：

- 後端：`npm run dev:server`，開在 `.env` 指定的 27151。
- 前端：`vite preview`，開在 4173，再把 `/api` 轉給後端。

這樣有三個問題：

- 兩邊的 port 要手動對上。對不上時，登入頁只顯示「Unknown error」，這種情況已經發生兩次。
- 指令名稱都帶 `dev`，看不出哪個是 demo 用的。
- MyFCU 同步的按鈕和頁面寫死成只在前端開發模式出現，所以打包版無法示範。

使用者決定只保留一個 demo 指令，而且 MyFCU 一律開啟。

## 修改檔案

- `server/src/clientBuild.js`（新增）：由後端直接提供 `client/dist` 的打包檔。
  - `assets/` 設長快取，`index.html` 設不快取。
  - 不是 `/api` 開頭的 GET 都回傳 `index.html`，前端頁面重新整理時不會 404。
  - `/api` 底下找不到的路徑回 404 JSON。
  - 還沒打包、沒有 `dist` 時不掛載前端，行為和以前相同。
- `server/src/app.js`：在所有 API 路由之後掛載上述功能；有提供網頁時，啟動訊息會印出網址。
- `server/src/routes/controlledBrowser.js`：本機 MyFCU 的來源白名單原本寫死只有 3001 和 5173。現在也接受 `CLIENT_ORIGIN`，但它必須是 localhost 或 127.0.0.1。
- `package.json`：新增 `start`，內容是先 `npm run build`，再設定 `PORT=27151`、`CLIENT_ORIGIN=http://localhost:27151`，然後以 `startLocalMyFcuPreview.ps1 -SessionImport` 啟動後端。
- `client/src/App.jsx`：MyFCU 同步頁改成一律延遲載入；`/history-import-mock`、`/onboarding/myfcu` 這兩條路由不再限定開發模式。
- `client/src/pages/DashboardPage.jsx`：同步按鈕改看後端的 `controlled-browser/config` 是否回傳 `mode === 'local'`。虛構資料的 mock 入口仍然只在開發模式出現。
- `client/src/pages/HistoryOnboardingPage.jsx`：第一次設定時，要不要帶去 MyFCU 匯入頁，改看後端的設定。
- `client/src/services/api.js`：回應不是 JSON 時，5xx 顯示「伺服器沒有回應，請確認後端已啟動。」，其他狀態碼顯示 `HTTP <狀態碼>`，不再出現「Unknown error」。
- `server/test/clientBuild.test.js`（新增 CB1～CB5）：測試首頁與前端路由回傳 `index.html`、assets 帶長快取、找不到的 API 回 404 JSON、沒有打包檔時不掛載、路徑解析。
- `server/test/controlledBrowser.test.js`：新增來源檢查的斷言，涵蓋三種情況：
  - 沒設 `CLIENT_ORIGIN` 時，27151 被擋。
  - `CLIENT_ORIGIN` 是本機時放行。
  - `CLIENT_ORIGIN` 不是本機時，不會放寬限制。
- `README.md`、`AGENTS.md`、`docs/API_SPEC.md`：補上 demo 啟動方式、限制，以及本機 demo 不設 `NODE_ENV=production` 的原因。

## 重要限制

本機 demo 刻意**不設** `NODE_ENV=production`。設了之後會有三個問題：

- session cookie 會要求 HTTPS，在 http://localhost 登入會失敗。
- `users.json` 的示範帳號會被關閉。
- 本機 MyFCU 會被擋下。

另外兩點：

- MyFCU 模式只接受本機連線，其他電腦或手機連不進來。
- 要用 `localhost:27151` 開啟。MyFCU 匯入會檢查網頁來源是否等於 `CLIENT_ORIGIN`。

## 驗證

### 自動測試

- `npm test`：2134 項，2120 通過，0 失敗。
- `npm run lint`、`npm run build` 都通過。
- 修改過的後端檔案都通過 `node --check`。

### 瀏覽器實測

另外開了三個驗證用的伺服器，沒有動到使用者正在 27151 跑的後端。登入使用示範帳號 D1249697，只讀不寫。

**1. 單一網址**

- 用 `startLocalMyFcuPreview.ps1 -SessionImport` 在 3002 啟動，只開 `http://127.0.0.1:3002`。
- 確認是打包檔：載入 `/assets/index-*.js`，沒有 `@vite/client`。
- 所有 `/api` 請求都和網頁同一個來源。
- 直接請求 `/setup`、`/graduation`、`/search`、`/explore`、`/course-history`、`/privacy`、`/history-import-mock`，都回 200 和網頁。
- 在瀏覽器裡重新整理畢業頁，畫面正常。
- `/api/nope` 回 404，內容是 JSON。

**2. MyFCU 入口 A/B 對照**

- 改前：打包版看不到「同步 MyFCU 修課紀錄」。
- 改後，後端開 MyFCU（3002）：首頁出現按鈕，點進去同步說明頁正常顯示。測試時沒有勾同意，也沒有開啟 MyFCU 視窗。
- 改後，後端沒開 MyFCU（3003，`npm --prefix server run start`）：設定查詢回 404，首頁不出現按鈕，也不顯示錯誤文字。

**3. 本機 MyFCU 來源檢查 A/B 對照**

在 3002 送 `DELETE /api/controlled-browser/sessions/does-not-exist`（不會開啟任何東西）：

- 改前：403，在來源檢查就被擋下。
- 改後：404「找不到工作階段」，代表請求通過了來源檢查，進到處理邏輯。

**4. 連不上伺服器**

- 讓打包版前端轉址到一個沒有程式在跑的 port（3999），再登入。
- 顯示「伺服器沒有回應，請確認後端已啟動。」，有截圖確認。
- 改前同樣情況顯示「Unknown error」。

### 收尾

- 驗證用的伺服器都已停止，`.claude/launch.json` 已還原。

### 沒有做到的

- 沒有實際執行 `npm start` 本身，因為 27151 被使用者的後端占用。驗證是用同一支啟動腳本，改在 3002 跑。
- 沒有實際走完 MyFCU 登入與匯入。這需要本人登入 MyFCU，而且會寫入資料。
- 沒有重新跑 `npm run dev`。開發模式的程式路徑只改了判斷條件，而且 lint、build 都通過。

## Commit 與 Push

未 commit，未 push。

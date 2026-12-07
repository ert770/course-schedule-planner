# 備選視窗、首次設定學分、方案常駐、回饋儲存加速、等待畫面

## 修改日期

2026-12-07

## 背景

使用者提出五項：

1. 備選清單要有「替換」按鈕，按課名看課程內容。
2. 歷史修課回饋儲存很慢。
3. 首次設定的「排課偏好與學分」不見了，應該接在課程興趣之後，學分預設依剩餘學期與學分計算。
4. 方案前一天還在、隔天打開就不見；方案和避開的課程都要常駐顯示。
5. 列出需要等待的畫面，設計 loading 畫面。使用者看過範例後確認三種樣式。

使用者的決定：方案存在瀏覽器（localStorage），不存資料庫。

## 修改檔案與內容

### 1. 備選視窗

- `client/src/components/Schedule/AlternativesDialog.jsx`：每列顯示課名、老師、時間、學分。按課名打開 `CourseDetailModal`（與查課頁同一個），按右側「替換」才換課。
- `client/src/App.css`：備選列的版面，詳細視窗疊在備選視窗之上。

### 2. 歷史修課回饋儲存加速

- `server/src/services/interactionEventService.js`：`recordInteractionEvents` 改成三段。
  1. 逐筆建立事件、驗證來源。
  2. 一次查出整批的冪等鍵（`loadByIdempotencyKeys`）。
  3. 一個交易寫入全部（`insertEvents`，多列 INSERT，只鎖一次 subject、查一次同意）。
- 整批寫入失敗（例如並行請求撞到同一個冪等鍵）時，退回原本的逐筆寫入；錯誤分類與冪等判定照舊。同一批裡重複的冪等鍵，後面那筆會對照前面那筆。

### 2b. 打開回饋視窗加速（使用者追加要求）

- `server/src/services/historyFeedbackService.js`：同意狀態、Profile、課程目錄、回答、歷史標籤五份資料改成同時讀（原本依序讀）。沒有同意時其他結果直接丟掉，不回傳。
- `server/src/services/interactionEventService.js`：新增 `getHistoryFeedbackEvents`，只讀 `history_course_feedback` 的時間、課號、回答三個欄位。原本借用本人匯出，會連每次排課寫入的曝光事件（含大型 `exposure_json`）一起讀回來。
- `client/src/pages/SetupPage.jsx`：進設定頁就在背景讀回饋資料，按「填寫回饋」時直接打開；存檔後立刻在背景重讀，下次打開看得到剛存的回答。
- 測試：`server/test/historyFeedbackService.test.js` 新增「五份資料同時讀」。

### 3. 首次設定補回「排課偏好與學分」

- `client/src/pages/SetupPage.jsx`：
  - 區塊改成「基本資料 → 課程興趣 → 排課偏好與學分」。修改模式最後仍是「課程探索」。
  - 課程興趣按確認後，首次設定會接到下一步；修改模式照舊直接保存。
  - 排課偏好的勾選項目與首頁左側同一份目錄。
  - 首次設定的學分預設用建議值。修改模式只顯示建議，保留已存的值；學分有改過才送出。
- `server/src/data/graduationPlanning.js`：新增 `suggestSemesterCredits`。
- `server/src/routes/graduation.js`：新增 `GET /api/graduation/credit-suggestion`。
- `client/src/services/api.js`：新增 `graduationAPI.creditSuggestion`。

### 4. 方案與避開的課程常駐

- `client/src/contexts/ScheduleContext.jsx`：方案由 `sessionStorage` 改存 `localStorage`，同一個瀏覽器隔天打開還在。還原時仍要求已存課表與存下時相同。
- `client/src/contexts/AuthContext.jsx`：登出時清掉這位使用者的方案，共用電腦不留給下一個人。
- `client/src/components/Schedule/PlanSwitcher.jsx`：沒有方案時顯示「按『套用偏好排課』產生多個方案」，不再整塊消失。
- `client/src/components/Schedule/SessionAvoidanceBar.jsx`、`client/src/pages/DashboardPage.jsx`：避開清單常駐，沒有項目時顯示 0 與說明。

### 5. 等待畫面

- 新增 `client/src/components/Loading/Loading.jsx`、`Loading.css`，三種樣式：

| 樣式 | 用在 |
|---|---|
| 分步進度 | 首頁排課、首次排課、MyFCU 匯入 |
| 骨架畫面 | 首頁課表、畢業頁、修課紀錄、探索頁、聊天紀錄 |
| 轉圈＋說明／跳動的點 | 備選、查課、課程主題題目、系所選項、修課紀錄檢查、探索課程、資料使用設定、保存偏好、回饋儲存按鈕、頁面切換；Agent 回答時顯示跳動的點 |

- 首頁排課提示原本只顯示 1 秒，改成排課期間持續顯示分步進度，排完才收起。伺服器不回報實際進度，所以步驟依時間推進，最後一步停住等到完成，不顯示假的 100%。
- 有「減少動態效果」設定的使用者不播放動畫。

## 影響範圍

- 首頁、設定頁、畢業頁、修課紀錄、探索頁、查課頁、MyFCU 匯入頁、首次排課頁的等待畫面。
- 互動事件的寫入方式。資料表與欄位都沒有改。
- 新增一支唯讀 API；`docs/API_SPEC.md` 已更新。

## 測試與驗證

### 自動測試

- `npm test`：2189 項，2175 通過，14 略過，0 失敗。其中一次完整測試裡，會實際呼叫模型的 golden set 測試失敗過一次，單獨跑 20 項全部通過，再跑完整測試也通過，屬於原本就不穩定的測試。
- 新增 `server/test/creditSuggestion.test.js`。
- client `npm run lint`、`npm run build` 通過。

### 回饋儲存時間（測試帳號 D0009008，真實資料庫）

| 情況 | 改前 | 改後 |
|---|---|---|
| 4 筆，伺服器已暖機 | 3.9 秒 | 1.6 秒 |
| 12 筆 | 約 12 秒（每筆約 1 秒） | 2.5 秒 |
| 瀏覽器實際按「儲存」，2 筆有變更 | — | 2.0 秒（伺服器剛啟動的第一次 6.7 秒） |

### 打開回饋視窗的時間（測試帳號 D0009008）

| 情況 | 改前 | 改後 |
|---|---|---|
| 腳本，冷啟動（課程目錄還沒快取） | 4.5～5.4 秒 | 3.7 秒（多半是第一次讀課程目錄，實際伺服器啟動時會預先載入） |
| 腳本，暖機 | 各段相加約 0.5 秒；12-04 實測伺服器約 1.6 秒 | 0.2～0.45 秒 |
| 瀏覽器按「填寫回饋」 | — | 約 0.5 秒打開（含操作工具本身的延遲）；資料已在背景讀好，請求 0.45 秒 |
| 瀏覽器不靠預先讀取（關掉再開） | — | 請求 0.47 秒 |

### 瀏覽器（測試帳號 D0009008，自己啟動的 3005／5175）

- 首頁載入時顯示課表骨架；按「套用偏好排課」，排課期間顯示分步進度，排完收起。
- 沒有方案時，方案區與「避開的課程（0）」都常駐顯示（改前整列不顯示）。
- 排出方案後清掉 sessionStorage、重新載入（模擬關掉瀏覽器隔天再開），方案「集中排課方案」仍在（改前會消失）。
- 備選視窗：先顯示轉圈，再列出 8 門課。按課名打開課程詳細資料，關掉後備選清單還在；按「替換」換課成功，視窗關閉。
- 聊天送出問題時，進度下方顯示跳動的點。
- 設定頁：
  - 修改模式出現「排課偏好與學分」，顯示「畢業還差 82 學分、剩 5 個學期，平均每學期約 17 學分」，保留已存的 25。
  - 首次設定模式預設 17。
  - 「上一步」與「繼續設定排課偏好」都正常。
- console 只有登入前的 401，以及沒開 MyFCU 時 `/api/controlled-browser/config` 的 404（原本就有）。

## 尚未處理

- 首次設定的完整流程（新帳號從頭走到排課）沒有用新帳號實跑。改用設定頁的首次設定模式檢查畫面與預設值，沒有保存。

## Commit 與 Push

未 commit，未 push。

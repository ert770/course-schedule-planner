# 課程主題文案預先產生、啟動預熱、Profile 只查一人、方案重新整理後保留

## 修改日期

2026-12-04

## 背景

接續同日〈課程表快取、排課狀態跨頁保留〉的後續，處理三件事：

1. 方案重新整理就不見。使用者選擇做法 a：存在 sessionStorage。
2. 排課與 `history-feedback` 仍慢。使用者同意三個修法；其中「曝光紀錄不等寫完」照約定先量，結果不需要改。
3. 課程主題文案預先產生，使用者同意只跑一輪。

## 修改檔案

### 課程主題文案預先產生

- `server/scripts/buildInterestQuestionnaireCopy.js`（新增，`npm run interest:build-copy`）
  - 掃過所有系所 × 年級 × 班別的候選池，資料庫只讀。
  - 用與即時改寫相同的提示詞和輸出格式，分批請語言模型產生方向與具體主題的文案。
  - 方向的描述依據取跨班別最常出現的主題。
  - 支援 `--dry-run`（只統計）與 `--force`（全部重做）；沒有 `--force` 時已有的項目會略過。
  - 某批兩次都驗證失敗時，拆成單項重送；單項也失敗的才不存。
  - 送給 OpenAI 的只有分類名稱、標籤名稱與臨時編號，沒有學生資料。
- `server/src/data/interestQuestionnaireCopy.generated.json`（新增，約 420 KB）
  - 結果：62 個方向、2,080 個方向 × 主題（全部）、71 個子問題題幹。
  - 第一輪有 1 批（「金融、投資與保險」底下 9 個主題）兩次都被退回。原因是英文標籤「Financial Statement Analysis」被模型照原文當標題，共 28 字元，超過 24 字元上限；一項不合格，整批 9 項都被退回。
  - 腳本已改成：某批兩次都失敗時，拆成一項一項重送。重跑後只處理這一批，9 項全部補齊，0 項失敗。
  - 已知小問題：同一個方向底下，中文「財務報表分析」與英文「Financial Statement Analysis」兩個標籤，現在標題都是「財務報表分析」，同頁會出現兩個同名選項，只是說明不同。
- `server/src/data/interestQuestionnairePrecomputed.js`（新增）：讀取上面的檔案。檔案不存在或查不到時回 null。
- `server/src/services/interestQuestionnaireService.js`
  - 主問題（`stage=group`）：順序是預設文案 → 預先文案 → 即時改寫 → 固定文案。
  - 子問題（`stage=card`）：查得到預先文案的主題直接用，全部查得到時也用預先的題幹。
  - 新的 `source` 值是 `precomputed`。
- `server/test/interestQuestionnaireService.test.js`
  - 既有測試預設關閉預先文案，維持原本的驗證內容。
  - 新增 QN19（主問題混用預先與即時、全部預先時不呼叫語言模型）。
  - 新增 QN20（子問題全部預先時不呼叫語言模型，並用預先題幹）。
- `server/package.json`：新增 `interest:build-copy` 指令。

### 啟動預熱

- `server/src/services/cacheWarmupService.js`（新增）
  - 伺服器啟動後立刻載入：課程表、評價、課程目錄與標籤索引、歷史標籤對照、正式與 Persona 模擬共現表。
  - 之後每分鐘檢查一次，快取過期就由背景重新載入。
  - 全部是唯讀查詢，單項失敗只記錄、不擋啟動。
  - 未設定 MySQL、`NODE_ENV=test` 或 `CACHE_WARMUP=off` 時不啟動。
- `server/src/app.js`：在 `listen` 後呼叫 `startCacheWarmup()`。

### Profile 只查一人

- `server/src/db/database.js`
  - 新增 `getUserPreferenceRow(canonicalId)`。
  - MySQL 用 `WHERE student_id = ? OR user_id = ?`，舊列還沒有 `student_id` 時仍查得到。回傳後仍用 canonical ID 比對，結果與「全表掃描再篩選」相同。
  - JSON 後備照舊。
- `server/src/services/memoryService.js`：`getUserPreferences` 改用 `getUserPreferenceRow`，不再撈整張 `User_Profiles`。

### 方案重新整理後保留

- `client/src/contexts/ScheduleContext.jsx`
  - 存的內容：這次排課的全部方案、目前選的方案、方案說明、換課紀錄、推薦資訊，以及當下畫面課表的班次清單。
  - 時機：方案或課表一變就同步到 sessionStorage（`schedulePlans:<學號>`）。
  - 還原條件：重新整理載回已存課表後，班次清單要和存下時相同才還原，否則清掉。
  - 只在同一個分頁有效；關掉分頁、換瀏覽器或換裝置就不保留。

### 文件

- `docs/API_SPEC.md`：說明預先產生的文案與新的 `source` 值。
- `docs/PROMPT_DESIGN.md`：說明預先產生的流程，以及「改了提示詞要重跑腳本」。

## 實測

### 課程主題選項

伺服器剛啟動、記憶體沒有任何快取的情況（驗證後端 3001、測試帳號 D0009008）：

| 項目 | 改前第一次 | 改後 |
| --- | --- | --- |
| 本系主問題 | 9,339 ms | 413 ms |
| 通識主問題 | 4,686 ms | 348 ms |
| 系外主問題 | — | 316 ms |
| 子問題 | 需即時呼叫語言模型 | 253 ms（`source: precomputed`） |

畫面上的完整流程：
- 「新增其他方向或主題」310 ms 出現選項；之後每一步 159 ms。
- 子主題頁沒有 Python 提示。
- 沒有按儲存。

### 排課與 `history-feedback`

拆段計時（測試帳號，只讀；最後一列會寫一筆曝光紀錄）：

| 階段 | 冷 | 熱 |
| --- | --- | --- |
| 讀 Profile（改前：整張表） | 1,839 ms | 301 ms |
| 讀 Profile（改後：只查一人） | — | 212～433 ms |
| 協同過濾（Persona 模擬共現表） | 4,297 ms | 232 ms |
| 求解（734 門候選） | 478 ms | 187～372 ms |
| 寫入曝光紀錄 | — | 108～112 ms |
| `generateForUser` 整段 | 3,456 ms | 1,808 ms |

- 寫入曝光紀錄只要約 0.1 秒，不是慢的原因，所以「不等寫完就回應」不改。
- 預熱一輪約 10 秒，其中 Persona 模擬共現表 5.1 秒；這段時間現在由伺服器在背景先跑掉。
- 預熱後首頁第一次載入：`history-feedback` 2,640 ms（改前冷 4,615 ms）；再整理一次是 1,564 ms。
- 瀏覽器排課（含網路）5,779 ms。

### 方案保留

用測試帳號在瀏覽器驗證：
- 改前：重新整理後只剩已存課表，方案選單消失（同日前一份報告的觀察）。
- 改後：排課後切到「個人化綜合方案」再重新整理，方案選單與「方案說明」都在，選擇仍是「個人化綜合方案」，課表相同，也沒有重新排課。
- 失敗路徑：把存下的班次清單改成不符後重新整理，不還原方案，舊資料也被清掉。
- console 沒有錯誤。

## 驗證

- `npm test`：2129 項，2115 通過，0 失敗。
- `npm run lint`、`npm run build` 通過。
- 修改過的後端檔案 `node --check` 通過。
- 寫入只發生在測試帳號 D0009008：排課 3 次，含拆段計時那次，各留一筆曝光紀錄。D1249697 沒有寫入。
- 驗證用的伺服器已停止，`.claude/launch.json` 已還原。

## 已知限制

- 排課在瀏覽器仍約 5～6 秒。伺服器內部約 1.8 秒，其餘在登入／同意檢查、網路往返與同時進來的其他請求，沒有再細拆。
- 預熱只能縮短「過期後到下一次背景更新」之間的冷啟動窗口（最長約 1 分鐘），沒有完全消除。
- 預先文案是一輪產生，沒有多跑幾次挑代表版本（使用者決定）。課程資料變動後要重跑腳本才會涵蓋新的方向與主題。

## Commit 與 Push

已 commit 並 push 至 `origin backend`，並開 PR 合併到 main。

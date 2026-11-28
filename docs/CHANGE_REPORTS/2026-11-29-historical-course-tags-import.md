# 歷史學期 rag_tag 產生與匯入共用 MySQL（#50）

日期：2026-11-28～2026-11-29

## 背景

`Course_Sections.rag_tag` 只有 114-2。學生在 113-1～114-1 修過、但 114-2 沒開的課查不到標籤，s_vec 的修課證據會跳過這些課。
#50 要從歷年課綱補齊這些學期的標籤。使用者提供試作結果 `historical_rag_tags_complete.csv`（5,502 筆：沿用 1,248、待核對 452、
新產 2,100、無正文略過 1,702），本次逐類處理、交使用者審核後建表匯入。

## 處理方式

| 類別 | 筆數 | 處理 | 審查檔（output/rag_tag_history/，不進版控） |
| --- | --- | --- | --- |
| 沿用 | 1,248 | 與 114-2 唯一的標籤組合相同，直接採用 | `1_沿用_可直接採用.csv` |
| 待核對 | 452 | 原檔只是單一班次的標籤、尚未取交集。改取各班次交集（原字串交集加標準標籤交集），不足 3 個補過半班次標籤 | `2_待核對_班次交集.csv` |
| 新產 | 2,100 | 原標籤約一半對不到標準標籤（推薦只認標準標籤）。論文、校外實習等 113 門內容依學生而定，不加標籤；其餘 1,987 門從課綱重新產生，**只能從標準標籤表挑**（課綱 embedding 取前 60 個候選＋課綱直接提到的標籤，由模型挑 5～8 個） | `3_新產_審查.csv`、`5_新產_限定標準標籤.csv` |
| 無正文略過 | 1,702 | 同課號在其他學期與 114-2 都找不到，多為交換或外校課程。同課名沿用 92 筆；其餘以課名 embedding 找最接近的 8 門已有標籤的課，請模型確認是同一門課才沿用（1,227 筆）；372 筆沒有同一門課、11 筆為論文或實習，不補 | `4_無正文_語意比對補標籤.csv` |

- 新產重產後：標籤 100% 是標準標籤，每門可跨課比對的標籤平均由 2.8 個增為 4.5 個，一個都沒有的課由 165 門降為 6 門。
- 使用者決定不另外過濾太常見與上課方式類的標準標籤（後端已處理），也不處理同義詞整併。
- 用量：embedding 約 230 萬 tokens、模型輸入約 330 萬 tokens；只送課綱與課名，不含學生資料。

## 修改檔案

- `server/migrations/016_historical-course-tags.up.sql`、`.down.sql`：新表 `Historical_Course_Tags`。
- `server/scripts/importHistoricalCourseTags.js`：建表與匯入（預設 dry-run；檢查標籤都能解析成標準標籤、主鍵不重複）。
- `server/scripts/regenerateHistoricalRagTags.js`：新產標籤限定標準表重產。
- `server/scripts/fillNoTextRagTags.js`：無正文課程語意比對補標籤。
- `server/scripts/buildHistoricalRagTagFinal.js`：建立語意比對用的已確認課程池。
- `docs/DATA_SCHEMA.md`：新增 `Historical_Course_Tags` 一節。

## 影響範圍

- 共用 MySQL 新增一張表並寫入 5,006 筆。既有資料表沒有修改。
- 後端還沒讀這張表，推薦結果目前沒有變化。下一步是讓 s_vec 修課證據與歷史修課回饋快照在 114-2 查不到時改查這張表，
  並依 #50 驗收條件在隔離資料比較有無歷史標籤時的 s_vec。

## 驗證

- dry-run：5,006 筆、35,127 個標籤，全部可解析成標準標籤，主鍵沒有重複。
- 寫入後讀回：依來源與學期的筆數相符，沒有空標籤；抽查 MONEY AND BANKING（語意比對）、會計學(一)（班次交集）、國際會計（重產）內容正確。
- 修課紀錄中 114-2 沒開的課號共 40 個，40 個都查得到歷史標籤。
- 回復方式：`node scripts/importHistoricalCourseTags.js --dir=../output/rag_tag_history --apply --confirm-shared-mysql --rollback`。

## Commit 與 push

尚未 commit。

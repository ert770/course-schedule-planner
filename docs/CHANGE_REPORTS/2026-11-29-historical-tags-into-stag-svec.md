# 歷史修課標籤接進 s_tag 與 s_vec（#50 後半）

日期：2026-11-29

## 背景

`Historical_Course_Tags` 已匯入 113-1～114-1 共 5,006 筆標籤（見
[歷史學期 rag_tag 產生與匯入](./2026-11-29-historical-course-tags-import.md)），但後端還沒讀它。
修過、但 114-2 沒開的課在三個地方沒有作用：歷史修課回饋視窗不會詢問、回答「喜歡」不產生 s_tag 證據、
s_vec 的修課證據記成 `historyWithoutVector` 跳過。

使用者構想：匯入 MyFCU 修課紀錄後，依學期與課號取得 rag_tag；填寫歷史回饋後進入 s_tag、s_vec；最後測試驗證。

## 資料流

```mermaid
flowchart TD
  A[MyFCU 匯入<br/>courseHistoryImportService] --> B[(User_Course_History<br/>課號＋學年＋學期)]
  B --> C{historicalCourseTagService<br/>resolveHistoryTags<br/>先學期、再課號}
  H[(Historical_Course_Tags<br/>113-1～114-1<br/>讀一次留在記憶體)] --> C
  S[(Course_Sections<br/>114-2 rag_tag)] --> C
  C -->|有標籤| D[歷史修課回饋視窗<br/>historyFeedbackService<br/>當期沒開的課也詢問]
  C -->|修過的非必修課| V1[s_vec 修課證據<br/>historyTagVectors → userTagVector]
  D -->|喜歡／普通／不喜歡| E[POST /api/interactions<br/>history_course_feedback<br/>sectionId = null]
  E --> F[伺服器建標籤快照<br/>buildServerTagInterestSnapshot<br/>改查歷史標籤]
  F --> G[(Interaction_Events<br/>含標籤快照)]
  G --> T[s_tag：Learned_Tag_Interests<br/>喜歡 +1／不喜歡 −1]
  G --> V2[s_vec：回饋事件向量<br/>不喜歡的歷史課不再加分]
  T --> R[排課興趣排序、探索頁]
  V1 --> R
  V2 --> R
```

### 查表規則（`resolveHistoryTags(lookup, 課號, 學年, 學期)`）

1. **當學期**：學期＋課號。113-1～114-1 查 `Historical_Course_Tags`；當期（114-2）查 `Course_Sections`。
2. **當學期查不到**：同課號的其他學期（歷史表與當期一起比），取離修課學期最近的；同距離取較新的。
3. **都查不到**：`null`，照舊行為處理（s_vec 記 `historyWithoutVector`；回饋只保存評價，不建標籤快照）。

- 課號只做空白與大小寫正規化，不做同名異碼的對應（2026-11-27 規則）。
- 當期同課號多個班次：取過半班次都有的標籤；不足 3 個取班次數最多的那組標籤。
- 重修：以最後一次通過的修課學期為準（`getPassedNonRequiredAttempts()`）。必修本來就不查。
- 快取：標籤不會再改，第一次用到時讀整張表並一直留在記憶體，不設過期；讀取失敗不保存，下次再試。

### s_vec 怎麼用歷史標籤

當期索引的每門課向量＝各標準標籤的 idf（越少課有越高）×降權係數。
`historyTagVectors()` 用**同一套當期 idf 與降權**替「修過、但當期沒開」的課算向量，與當期課程可直接比較。
舊課不加進當期索引、不重算 idf，所以不會變成候選課，當期課程之間的相近程度也不變。

## 修改檔案

- `server/src/db/database.js`：`getHistoricalCourseTags()`（讀一次留在記憶體）。
- `server/src/services/historicalCourseTagService.js`（新）：`buildHistoryTagLookup()`、`resolveHistoryTags()`、
  `historyTagVectors()`、`loadHistoryTagLookup()`、`consensusTags()`。
- `server/src/skills/tagVectorSpace.js`：`vectorForRawTags()`。
- `server/src/skills/userTagVector.js`：`historyVectors` 參數，修課證據與回饋事件都會用；新增來源計數 `historyFromArchive`。
- `server/src/services/userTagVectorService.js`：載入使用者向量時一併建歷史向量。
- `server/src/services/historyFeedbackService.js`：當期沒開但有歷史標籤的課也詢問。
- `server/src/services/interactionEventService.js`：`sectionId = null` 的歷史回饋改查歷史標籤建快照。
- `server/scripts/historicalTagsAB.js`（新）：改前改後對照（唯讀；`--accounts=all-d` 含 Persona）。
- 測試：`historicalCourseTagService.test.js`（新）、`interactionEvents.test.js`（HF-6，HF-5 改注入空查表）。
- 文件：`API_SPEC.md`（歷史回饋規則）、`DATA_SCHEMA.md`（後端讀取方式）。

## 影響範圍

- 推薦：修過、但當期沒開的非必修課開始提供 s_vec 證據；回答歷史回饋後也進入 s_tag。
- 首頁的歷史修課回饋視窗會多問這些課（D1249697 多 7 門）。
- 排課候選池、當期索引、`Historical_Course_Tags` 資料都不變；前端沒有改。

## 測試與驗證

- 單元測試：查表順序（同學期、最接近學期、同距離取較新、當期、查不到）、當期多班次取共識、只替當期沒有向量的非必修課建向量、
  s_vec 改前改後計數、回饋清單納入當期沒開的課、`sectionId = null` 的「喜歡」產生標籤快照。
- `npm test`：見 commit 回報。
- **改前改後對照**（`node scripts/historicalTagsAB.js`，唯讀，不寫入資料庫）：所有 D 開頭的帳號排除 Persona 共 17 個，
  有修課紀錄的 10 個列在下表；另 7 個一般帳號沒有修課紀錄，無法比較（D0000001、D8388971、D8574222、D1249268、D0843587、D1476567、D4444444）。

| 帳號 | 類型 | 個人化同意 | s_vec 修課證據 | 無向量 | 使用者向量標籤數 | 候選課有分數 | 推薦前 10 改變 | s_tag 模擬 | 有快照的事件 | 有證據的標籤 | 喜歡的標籤為正 | 不喜歡的標籤為負 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| D1249697 | 一般 | 是 | 18→25 | 7→0 | 330→348 | 1147→1147 | 0 | 10 喜／3 不 | 6→13 | 41→86 | 17→62／63 | 24→24／24 |
| D1285237 | 一般 | 是 | 18→18 | 0→0 | 213→213 | 970→970 | 0 | 10 喜／3 不 | 13→13 | 88→88 | 64→64／64 | 24→24／24 |
| D1285308 | 一般 | 否 | 18→25 | 7→0 | 196→219 | 958→1012 | 2 | 10 喜／3 不 | 6→13 | 41→82 | 18→59／59 | 23→23／23 |
| D1249196 | 一般 | 否 | 19→28 | 9→0 | 190→217 | 1044→1048 | 4 | 10 喜／3 不 | 4→13 | 27→82 | 7→63／64 | 20→18／20 |
| D3333333 | 一般 | 是 | 18→24 | 6→0 | 215→233 | 973→993 | 1 | 10 喜／3 不 | 7→13 | 46→78 | 24→57／60 | 20→19／22 |
| D0878787 | 一般 | 是 | 17→17 | 0→0 | 255→255 | 1094→1094 | 0 | 10 喜／3 不 | 13→13 | 85→85 | 67→67／68 | 18→18／18 |
| D1183454 | 一般 | 是 | 6→6 | 0→0 | 75→75 | 508→508 | 0 | 6 喜／0 不 | 6→6 | 34→34 | 34→34／34 | 0→0／0 |
| D1285182 | 一般 | 是 | 7→12 | 5→0 | 113→136 | 995→1026 | 0 | 10 喜／3 不 | 8→13 | 57→89 | 35→67／68 | 22→22／22 |
| D1285270 | 一般 | 是 | 8→8 | 0→0 | 90→90 | 838→838 | 0 | 10 喜／1 不 | 11→11 | 72→72 | 67→67／67 | 5→5／6 |
| D1249790 | 一般 | 是 | 11→18 | 7→0 | 192→212 | 1085→1093 | 1 | 10 喜／3 不 | 6→13 | 41→80 | 18→57／59 | 22→22／23 |
| **合計（10 個）** | | | **140→181** | **41→0** | | | 4 個帳號有變 | | **80→121** | **532→776** | | |

  - 候選課共 1,306 門非必修課；「候選課有分數」是 s_vec 有分數的門數。
  - s_tag 模擬只在記憶體計算：每個帳號從修過、有標籤的非必修課中模擬 10 筆「喜歡」、3 筆「不喜歡」，優先挑當期沒開的課；
    不足 13 門時用到的數量（D1183454、D1285270）。
  - 「喜歡的標籤為正」：模擬「喜歡」的課的標籤中 s_tag 分數為正的數量／總數。沒變正的少數是同時出現在「不喜歡」的課的標籤；
    「不喜歡的標籤為負」少數減少（例：D1249196 20→18／20）也是同一原因。
  - 修過的課 114-2 都有開的帳號，改前改後相同，符合預期。
- **瀏覽器**（D1249697，本機 dev server）：首頁的歷史修課回饋視窗自動跳出，列出 7 門當期沒開的課（軟體測試、軟體工程開發實務、
  當教育大數據遇見AI、大學精進英文(一)中級、智慧機器人概論與實作、中文思辨與表達(一)、大學基礎英文(一)中級）；
  `/api/history-feedback` 的 `pendingCount` 7、`excluded.notOfferedThisTerm` 0（原本這 7 門計在 `notOfferedThisTerm`）。
  用「關閉」離開，**沒有送出回饋**（未產生 `/api/interactions` 請求）。console 只有既有的 `controlled-browser/config` 404。

## 觀察

- 112-1 的課（中文思辨與表達(一)、大學基礎英文(一)中級）不在歷史表的學期範圍內，依規則用同課號最近學期（113-1）的標籤。
- 這兩門是全校共同必修，但 demo 帳號的修課紀錄把它們歸在「通識」（`graduationCategory: general`），所以照既有規則會被詢問。
  探索頁已排除全校共同必修；回饋視窗是否也排除，需使用者決定。

## Commit 與 push

尚未 commit。

# Agent 工具全面修正：查課範圍與欄位、評價、涼課、假設句、核對備用回答

## 修改日期

2026-12-05

## 背景

使用者問「想上語言相關的系外課」「有西班牙文那種語言課嗎」，Agent 只回答商用日語，有時還列出一堆和問題無關的課。

逐一檢查 12 個工具：唯讀工具用 D1249697 的範圍實跑 45 種參數，寫入工具只讀程式。檢查結果：

- **查課範圍太窄**：沒指定分類時，只查得到自己班的課和通識。開在「應用外語選修」班級的西班牙文、法文、德文、韓文等 30 多個班次都查不到。
- **能比對的欄位太少**：只比對課名、教師、說明等少數欄位。
- **評價、涼課、主題興趣三個工具有邊界問題**：空白關鍵字回錯課、多門同名課默默取第一門、涼課沒套學生範圍、`limit` 沒有上限、不存在的班次不報錯。
- **課表操作用字詞判斷假設句**：句子裡有「如果」就擋下，連真的要操作的指令也擋。
- **核對失敗時的備用回答**：會把課表上的課拿來充數。

使用者的決定：

- 和課有關的欄位全部都要能查，包括文字、數值、是／否；修課人數與上限不用。
- 評價要能查全部的課。
- 涼課要排除學生不能修的課。
- 假設句用做法 A：拿掉字詞判斷，交給模型判斷。

## 修改檔案

### `server/src/skills/courseQuery.js`

**範圍**
- 「排課範圍」查系外選修時，加收全校可修的選修班級（例如應用外語選修），並附上提醒：「是否計入系外選修學分需向系辦確認」。
- 從探索頁移入共用函式 `nonDepartmentElectiveSections`。
- `searchCoursesForAgent` 改成和排課候選池同一範圍，並掛上評價資料。
- `searchCoursesForSchedule` 只有在條件需要評價時才載入評價。

**關鍵字比對**
- 欄位擴大到：課名、課號、選課代碼、教師、開課班級、說明、主題標籤、教室、先修條件、評分方式。Agent 和換課時，也比對評價摘要與評價關鍵字。
- `keyword` 有空白時拆開，**每個詞都要命中**。
- 新增 `keywords`，**任一個命中**即可。

**新增篩選條件**

| 類型 | 參數 |
|---|---|
| 單一文字欄位 | `offeringClass`、`location`、`tag`、`prerequisite`、`assessment` |
| 數值 | `targetGrade`、`startPeriodFrom`、`endPeriodTo` |
| 是／否 | `hasMidterm`、`hasFinalExam`、`hasTeamwork`、`hasPresentation`、`isEnglishTaught` |
| 評價分數 | `minSweetness`、`minCoolness`、`maxDifficulty`、`minRecommendScore`、`minReviewCount` |

**其他**
- 教室篩選認得大樓全名：「人言大樓」「圖書館」「資電大樓」會換成教室欄位用的簡稱（人、圖、資電）再比對開頭。
- `code` 改成比對課號、選課代碼、`code` 三個欄位。
- 年級用 `targetGrade`、班級用 `offeringClass`，避免和查課頁、問答選單已在用的 `gradeLevel`、`department`（代表學生範圍）衝突。

### `server/src/skills/courseReviewFacets.js`（新增）

- 依班次歸併評價，算出甜度、涼度、難度、推薦度的加權平均，加上評價則數、評價摘要、評價關鍵字。

### `server/src/services/explorationService.js`

- 改用 `courseQuery.js` 的共用函式，行為不變。

### `server/src/services/agentService.js`

**`query_course_db`**
- 先整理參數：模型會把沒提到的欄位填成 `""`、`0`、`null` 或 `false` 以外的預設值。`null`、空字串、空陣列，以及星期、節次、學分、年級、評價分數的 `0`，一律當成「沒有指定」。
- 再驗證範圍：超出範圍回 `INVALID_COURSE_QUERY`，不支援的分類回 `INVALID_COURSE_CATEGORY`，`keywords` 超過 8 個也回錯誤。
- 回傳格式改成 `{ courses, totalCount, returnedCount, truncated, message }`。
- 不能修的課不回給模型。
- 每門課附上教室、主題、評分方式、考試與報告、評價摘要。

**其他工具**
- `find_replacement_courses`：套用同樣的參數驗證。
- `search_dcard_reviews`：全校範圍；空白關鍵字回錯誤；多門課時回 `needsChoice` 讓使用者選；課名完全相符的優先。
- `get_easy_courses`：帶入學生範圍，`limit` 限制在 1～20。
- `get_topic_interests`：不存在的班次回 `SECTION_NOT_FOUND`。
- 查課的已知錯誤（例如缺班級資料）帶原本的錯誤代碼回傳。

### `server/src/skills/reviewSearch.js`

- `getEasyCourses(limit, { scope })`：有給學生範圍時，只排能修的課。

### `server/src/services/scheduleActionService.js`

- 刪掉「如果／假如／會怎樣／怎麼操作」的字詞攔截。

### `server/src/services/explanationFaithfulness.js`

- 每門課記錄是哪個工具帶進來的（`sourceTools`）。
- 比對課名時，全形括號換成半形、去掉空白（「西班牙文（一）」＝「西班牙文(一)」）。
- 回答用引號引用課程資料裡的其他文字，不算捏造課名：開課班級（應用外語選修）、教室、主題標籤、說明、評分方式、評價摘要，以及課名中間的一段（4 個字以上）。
- 描述條件的片段（「沒有期中考」「不要期中考」「最貼近人文社會」）、使用者自己講的主題加「課程」（「語言課程」）不算課名。「最佳化…」這類真實課名開頭不受影響。
- 「不計入畢業學分」是否定說法，不算過度宣稱能認列。
- 回答引用這一輪自己查過的關鍵字（「健身」），或評價查詢回傳的關鍵字（「老師超好」），不算捏造課名。`agentService.js` 把查課參數裡的關鍵字傳給核對帳本，只在記憶體裡供本輪核對使用。
- 「…等條件縮小範圍」前面那串引號是篩選條件；評價統計詞（甜度、難度）、時段詞（下午）、門檻（推薦度 4 分以上）也不算課名。
- 查課結果附的評價統計（`reviews`）與評價查詢的結果（`count`、`topKeywords`）算評價證據。改前回答引用這些分數，會被判成「沒有評價資料」。
- 備用回答：這一輪有查課時，只列查課類工具查回來的課；查不到就回「這次沒有查到符合條件的課程…」。這一輪沒查課時，照舊列出課。

### `server/src/services/promptService.js`

- 查課與換課的參數全部改成可為 `null`，說明要求沒提到的欄位填 `null`。改前模型會把每個欄位都填上預設值（例如 `language: "中文 (Chinese)"`），把結果篩光。
- 更新 `query_course_db` 的參數與說明，加上「大類要拆成具體科目，用 `keywords` 一次查」。
- `find_replacement_courses` 共用同一組篩選參數。
- 更新評價、涼課、`manage_schedule`（假設問題不呼叫）的說明。

### 文件

- `docs/PROMPT_DESIGN.md`：新增「Agent 工具修正（2026-12-05）」一節。

### 測試

- `server/test/agentTools.test.js`：AG3、AG4、AG4b、AG20、AG22 改寫或新增。
- `server/test/courseQuery.test.js`：新增 Agent 查課的範圍與欄位測試。
- `server/test/courseReviewFacets.test.js`（新增）。
- `server/test/scheduleActionHypothetical.test.js`（新增）。
- `server/test/explanationFaithfulness.test.js`：新增 F33～F39。
- `server/test/courseQuery.test.js`：新增教室全名對簡稱的測試。

### 測試腳本

- `server/scripts/agentCuriousStudentEval.js`（新增）：好奇學生 100 題。

## 第二輪修正（看過 100 題報告後）

使用者看過第一輪報告，決定 #18、#46、#59 不處理（Agent 有追問），其餘 ⚠️／❌ 都要修。#64 要改成「你能修的課裡沒有，但有類似的課」；#83 要能關注，並說明不能修。

| 題目 | 原因 | 修改 |
|---|---|---|
| #64 商用日語算不算系外學分、#68 我能修大一的課嗎 | 課存在，但不在學生能修的範圍，Agent 說成「查不到」 | `query_course_db` 查不到時，用同樣條件查全校，回 `outsideScope`（數量、原因、例子）；關鍵字查詢另外附 `similarCourses`（先找後兩字「日語」，不夠再找前兩字「商用」） |
| #83 幫我關注商用日語 | 學生範圍找不到就失敗 | `manage_schedule` 的 watch 在學生範圍找不到時查全校，可以關注，回覆說明不能加選 |
| #7 我想學投資理財、#92 I want to learn Japanese | 模型呼叫 `update_topic_interests`，被轉成「這次還是以後」的追問 | 句子沒提到排課、偏好、興趣、這次／以後時，伺服器不走偏好流程，回 notice 請模型改用 `query_course_db` |
| #77 這次想排西班牙文的課 | 有暫存主題並重排，但回覆沒說西班牙文有沒有排進去 | 重排後說明主題課有沒有排入；沒有就說可能原因 |
| #81、#84 換成別的課／一門系外課 | 把描述當課名查，失敗 | swap 的替代對象找不到時，從描述取分類、星期、學分，列出不衝堂、能修的候選讓使用者選，選完接著換 |
| #40 週六有課嗎 | 呼叫課表檢查 | 說明補充 `dayOfWeek` 6＝週六，`check` 只檢查目前課表 |
| #48 不用 team work 的選修 | 沒限定類別，列出的全是系外選修 | `category` 可填「選修」：核心、一般、系外選修都算，本系的排前面 |
| #15 什麼什麼文的也有吧??、#95 ？？？ | 這一輪沒呼叫工具，核對的備用回答列出課表 | 沒呼叫工具、原回答也沒提到課時，改請使用者說清楚 |
| #90 不用考試、老師很好的課 | 修正回答的模型看不到考試欄位，說「資料沒有考試資訊」 | 帳本保留考試、分組、教室等欄位，也帶上工具的說明與 `outsideScope` |

另外：核對規則把「分類」「類別」「英文等語言課程」當一般詞；`similarCourses` 列入帳本的課程清單。

修改檔案：`agentService.js`、`scheduleActionService.js`、`explanationFaithfulness.js`、`promptService.js`、`docs/PROMPT_DESIGN.md`；測試 `agentTools.test.js`（AG23、AG24）、`preferencePipeline.test.js`、`scheduleActionHypothetical.test.js`、`explanationFaithfulness.test.js`（F40）。

## 查證後不需要修改的部分

計畫原本列了「偏好的這次／以後範圍，兩條路徑不一致」。實作前查證，發現模型呼叫 `update_preferences` 或 `update_topic_interests` 時，對話迴圈本來就轉交同一個「先問範圍」的流程（`agentService.js` 的 `preferenceDraft` → `applyChatPreference`），所以不需要修改。100 題的 H 類會實際驗證這件事。

## 驗證

### 自動測試

- `npm test`：2185 項，2171 通過，14 略過，0 失敗。`agentGoldenSet.test.js` 會實際呼叫模型，其中「同一句話跑三次要得到相同結果」這項在完整測試裡偶爾失敗（本輪兩次），單獨跑 3 次都通過，屬於不穩定的測試。
- `npm run build` 通過。
- `client` 的 `npm run lint` 通過。
- 修改過的後端檔案都通過 `node --check`。

### 工具實測

用 D1249697 的範圍、只讀，和改前對照：

| 查詢 | 改前 | 改後 |
|---|---|---|
| 西班牙文 | 0 筆 | 9 筆 |
| 外語 | 0 筆 | 82 筆 |
| `keywords`：日、韓、西、法、德文 | 不支援 | 67 筆 |
| 課號 IECS3021 | 0 筆 | 1 筆 |
| 「人工 智慧」（中間有空格） | 0 筆 | 30 筆 |
| Python | 0 筆 | 27 筆 |
| 資安 | 0 筆 | 2 筆 |
| 老師「翁」 | 0 筆 | 3 筆 |
| `dayOfWeek: 0`、`credits: 0` | 傳回全部，沒有說明 | 當成「沒有指定」（模型常填 0 當預設值） |
| `dayOfWeek: 9`、`period: 20` | 傳回 0 筆 | 回參數錯誤並說明範圍 |
| 分類「體育」 | 籠統錯誤 | 列出可用分類 |
| 主題標籤：機器學習 | 不支援 | 10 筆 |
| 教室：資電 | 不支援 | 70 筆 |
| 通識且沒有期中考 | 不支援 | 53 筆 |
| 涼度 4 以上 | 不支援 | 70 筆 |
| 三年級的課 | 不支援 | 13 筆 |
| 評價內容「老師很好」 | 不支援 | 1 筆 |
| 西班牙文（一）的評價 | 查不到 | 16 則 |
| 人工智慧入門與省思的評價 | 拿到別門課的評價 | 14 則 |
| 評價：空白關鍵字 | 回傳隨便一門課的評價 | 回錯誤 |
| 涼課 `limit` -1、500 | 3,559 筆、500 筆 | 10 筆、20 筆 |
| 主題興趣：不存在的班次 | 不報錯 | 回錯誤 |

### 瀏覽器

自己在 3005／5175 port 啟動後端與前端，用測試帳號 D0009008 登入首頁，在 AI 助理問「像是西班牙文那種的語言課有嗎??」：
- 回答列出西班牙文會話、日文、俄文、越南文、韓文，說明「共 75 筆，只列前 10 筆」。
- 進度標題顯示「查詢回傳 75 個班次 · 2 個步驟」。
- console 沒有新的錯誤。`/api/controlled-browser/config` 在沒有開本機 MyFCU 時回 404，畫面會忽略；開發模式本來就有這個 404。

### 好奇學生 100 題

用測試帳號 D0009008、真實模型，改前與改後各跑 100 題，題目分 11 類。完整題目、工具呼叫和回答，見 `docs/AGENT_EVAL/2026-12-05-curious-student-100.md`。

| | ✅ 正確 | ⚠️ 部分正確 | ❌ 錯誤 |
|---|---|---|---|
| 改前 | 33 | 27 | 40 |
| 改後（第一輪） | 85 | 10 | 5 |
| 改後（第二輪） | 97 | 3 | 0 |

- 改後先完整跑一次，再修正核對規則，重跑被誤判的 15 題（其中 2 題再修一次後重跑）。
- 仍不理想、這次沒修的問題列在報告的〈改後仍不理想的地方〉，包括：換課時沒有先找替代課、部分找課句子被當成偏好、「週六有課嗎」沒有查課、評價查全校後同名課要先選。

## Commit 與 Push

未 commit，未 push。

# 排課邏輯規格

## 來源

本文件依據：

- `C:\Users\yamat\OneDrive\Downloads\課程推薦系統_排課邏輯與學分要求.docx`
- `server/src/skills/scheduler.js`
- `server/data/*.json`

## 學分要求

**畢業學分依系所而定，沒有全校通用值。** 各系官方數據見 `server/src/data/graduationRequirements.js`，規則與出處見 `docs/COURSE_SELECTION_RULES.md`。

以資訊工程學系（114 學年度入學適用）為例，畢業 128 學分：

| 課程類別 | 學分數 |
| --- | ---: |
| 本系必修 | 63 |
| 本系選修（核心選修 + 一般選修） | 28 |
| 外系選修 | 9 |
| 通識基礎 | 16 |
| 通識選修 | 12 |

其他系所的畢業總學分有 130、131、134、156（建築五年制），外系選修也有 0 與 3 的情形，不可假設全校一致。

**通識共同必修 3 學分（軍訓國防科技 1、體育 2、班級活動）不計入畢業學分**，但仍需排進課表。

排課結果因此回報兩個學分數，判定於 `server/src/data/generalEducation.js`：

| 欄位 | 意義 |
| --- | ---: |
| `totalCredits` | 學期修習學分，用於 12～25 學分上下限。**含**軍訓、體育、班級活動 |
| `graduationCredits` | 計入畢業的學分。**不含**上述三類 |
| `nonGraduationCredits` | 兩者差額 |

每門排入的課另帶 `countsTowardGraduation` 與 `nonGraduationCategory`。
畫面只顯示一個學分數的話，學生會把含軍訓體育的學期學分誤當成畢業進度。

特殊畢業門檻：資工系學生畢業前須修習 2-6 學分數位課程（來源為 `docs/REQUIREMENTS.md`，尚未查證）。

### 每學期學分上下限

| 項目 | 學分 |
| --- | ---: |
| 上限 | 25 |
| 下限 | 12 |
| 四年級下限 | 9 |
| 超修上限（須申請，由使用者自行選擇） | 30 |

**每日課程數沒有校方上限**，先前預設的「每日 4 門」沒有依據，已移除；呼叫端仍可自行指定 `maxCoursesPerDay`。

## 課程狀態

### 關注

`關注` 課程會顯示在課表上，供學生觀察時間分佈。

規則：

- 可同時關注多門同時段課程。
- 不計入正式排課衝突。
- 用於比較、預覽與決策。
- 排課成功或失敗，回應都必須帶回關注課程，不得因排課失敗而遺失。
- 若候選課程全為關注狀態，視為合法結果並標記 `watchOnly`，不得判定為排課失敗。

### 加選

`加選` 課程會顯示在課表上，且正式佔用該時段。

規則：

- 同時間不可加選多門課。
- 若多門加選課程時段重疊，視為衝堂。
- 排課演算法產生正式課表時，應以加選狀態判斷衝堂。
- 從搜尋、探索或畢業規劃手動加入的班次，在同一瀏覽器依登入帳號保存。重新整理時載回，套用偏好重排時將這些班次送作指定課程。若重排結果缺少手動加選，保留目前課表並提示。
- 切換推薦方案時，將手動加選合併至目標方案，依班次識別碼去重。新增至目標方案的課須通過既有課表驗證。若有衝堂或不符合課表規則，顯示原因並保留目前方案。
- 使用者確認移除課程後，班次也從手動加選清單移除。讀入舊課表快照時，若快照與手動加選不能共存，優先保留手動加選並重新排課。

## 一門課只能選一個班次

一門課可能由不同老師開在不同班次（例如計算機演算法在資訊三甲、三乙、三丙、三丁各有一班），**學生只能選其中一個**。

判定同一門課必須用 `course.catalogCourseCode`（由 MySQL `Courses.subid3` 映射的真正課號），不能用 `course_id`——後者是「班級 + 課程」的組合，同一門課在不同班級的值並不相同。詳見 `docs/DATA_SCHEMA.md`。

規則：

- 同一課號的其他班次，即使時段不衝突也不得再排入，理由記為「已排入同一門課的其他班次」。
- 第一個班次若違反硬性限制或衝堂，仍可改排同一門課的其他班次。
- `catalogCourseCode` 缺漏時以課程名稱作為後備判定。
- 實習與正課是不同課號（`MATH1005P` 對 `MATH1005`），不受此規則限制，但兩者受下方「共同必修」規則約束。
- `POST /api/schedule/validate` 對重複班次回報 `duplicates` 並將 `valid` 判為 `false`。
- 關注課程不受此限制，學生可同時關注多個班次以比較時段。

## 共同必修（Co-requisite，Roadmap #15）

部分課程分成正課與實習兩堂（例如「會計學(二)」與「會計學(二)實習」），規定要一起修。改動前排課引擎把兩者當成完全不相干的課程，實測會排出「只有實習沒有正課」這種在選課上不成立的課表。

**配對規則**：`catalogCourseCode`（即 `Courses.subid3`）以 `P` 結尾者為實習，去掉 `P` 後的字串即為對應正課代碼（`STAT1002P` ↔ `STAT1002`）。純字串規則，**不看學分、不看系所**——已用真實 MySQL 資料驗證兩個會誤判的真實案例：

- `LAND2012P`（測量平差實習）實際帶 1.0 學分，一般實習慣例雖是 0 學分，但這筆是真實例外；若判定條件加上「學分必須為 0」會把這組正確配對誤判掉。
- `MKT2020P` 與其正課 `MKT2020` 的 `dept` 欄位完全不重疊（合班命名差異）；若判定條件加上系所比對會誤判掉這組正確配對。

**找不到對應正課的例外**：資料庫裡有 2 門課程代碼以 `P` 結尾、但完全查不到對應正課（`BUS1121P` 統籌科目實習(二)、`HY2073P` 水質分析實驗）。系統不會強制卡住這類課程——依規則判定（P 後綴 + 候選池中找不到 base code）自動視為一般課程，正常排入，並在 `warnings` 附上一則彙總提醒（「N 門課程符合實習／實驗代碼慣例但找不到對應正課，本規則對這些課程不生效」），不逐課發、也不寫死特定課號。

**排入規則**：

- 排入正課時必須一併排入對應實習；任一排不進去，兩者皆不排入（不留下只排一半的結果）。
- 實習不得單獨排入——貪婪填充階段完全不讓實習角色的候選獨立進入評分競爭，只能靠對應正課帶動。
- 學分計算直接加總各自的 `credits` 欄位，**不對實習學分做任何歸零**——0+3 或 `LAND2012P` 的 1+2 都自動正確，把實習學分強制歸零反而會蓋掉真實資料。
- **單向設計**：只有「正課必修 → 一併帶入實習」，沒有反向的「實習被指定必排 → 正課自動升級為必修」。使用者若只把實習的 id 放進 `mustTakeCourseIds`（沒放正課），系統不會反向推論正課也要必排。
- 因配對排不成而整組不排時，`excludedCourses`／`conflictSet` 記錄 `constraintId: 'COREQUISITE_PAIR_INCOMPLETE'`，與「衝堂」「重複班次」同一等級（結構性事實，不可放寬）。候選池裡連對應實習班次都沒有時，訊息會明確寫「找不到對應實習班次」，跟「實習存在但排不進去」的訊息不同，方便分辨原因。
- **多個候選實習班次**（同一門實習開兩班以上）逐一嘗試，任一班次成功即整組排入、停止嘗試；中途失敗的嘗試靜默回滾，不留下任何訊息——只有**全部班次都試過且全部失敗**才記一次排除紀錄。這是 2026-08-20 的 Codex adversarial review 修正：原本每次失敗的嘗試都會立刻寫入排除/失敗訊息，若後面的班次其實成功排入，殘留的失敗訊息仍會讓最終驗證器誤判整組不完整。
- **不及格必修重補修**的正課若帶共同必修，比照一般必修規則一併嘗試排入對應實習（同樣是 2026-08-20 的修正——原本重補修路徑完全沒有接上配對邏輯，會排出「重修正課排入了、對應實習卻缺席」的不合法課表）。三個排入路徑（本學期必修、貪婪填充、不及格重補修）共用同一個 `placeCourseWithCorequisite()` 函式，不再各自維護一份規則。

**與 Roadmap #21 的先修／共修缺口是兩件事**：#21（見下方「Hard/Soft Constraint Schema」一節）的 `PREREQUISITE`／`COREQUISITE` 指的是**廣義**的先修／共同修習規則（任意課程之間，例如「修過 A 才能修 B」），目前完全沒有資料來源，`enforced:false`。這裡的共同必修是**窄範圍、資料已驗證**的正課/實習配對特例，兩者不要混為一談——這次交付不代表 #21 的先修／共修缺口已解決。

## 必修範圍

**`Courses.type = '必修'` 代表「某個班級的必修」，不是「這位學生的必修」。** 全校共 2094 筆必修 section；把它們全部當成每位學生的必修，產生的課表會橫跨 79 個系所並含 12 個不同研究所的碩士論文（路線圖 `#13`）。

判定依據只有 `course.department`，而它實際上是**班級名稱**（例如 `資訊三甲`），不是系所名稱。判定流程：

1. 解析班級名稱為「系所簡稱 + 學制 + 年級 + 班別」——`server/src/skills/courseScope.js` 的 `parseClassName()`。
2. 簡稱對照系所全名——`server/src/data/departmentMapping.js`，來源為 `docs/DEPARTMENT_MAPPING.md` 的 A 表。
3. 與學生的系所、年級與班別比對。

### 必修不得換班：收斂到班別

資工系選課公告明文**不接受必修課程換班級的要求**（見 `docs/COURSE_SELECTION_RULES.md` 第八節）。
資訊三甲～三丁各開一班計算機演算法，學生只能選自己班的那一班，因此必修範圍必須收斂到**班別**。

班別的真相來源是 `User_Profiles.class_name`；該欄位尚未新增，因此目前退回
`users.json`。儲存位置與遷移方式見
`docs/COURSE_SELECTION_RULES.md` 第八節與 `docs/DATA_SCHEMA.md`。
讀取由 `database.js` 合併進 profile，再經 `constraintService.js` 帶入排課限制。

**合班（`資訊二合`）必須視為本班**：資料結構與資料結構實習開在 `資訊二合`，
是資訊二甲～二丁全體的必修。只做嚴格字串比對會讓資訊二甲的學生漏掉這兩門必修。

### 判定規則

| 課程 | 判定 | 排課處理 |
| --- | --- | --- |
| 本系所、本學制、本年級、**本班別或合班**的必修 | 這位學生的必修 | 必修階段優先排入 |
| 同系所同年級但**其他班別**的必修 | 別人的必修 | **整批排除，不進候選** |
| 同系所其他年級或其他學制的必修 | 別人的必修 | **整批排除，不進候選** |
| 其他系所的必修 | 別人的必修 | **整批排除，不進候選** |
| B～F 類的通識、共同科目、學院綜合班、英語／國際班、學分學程及其他特殊班級 | `eligibility=unknown` | 系統自動候選保守排除；明確指定時保留並警告 |
| 任何系所的選修 | 可修 | 一般候選（系外選修另有認列條件，見下方） |

班級名稱必須是「簡稱 + （學制）+ 年級字」才算系所班級。只比對前綴會把 `建設英班` 判成建設系、`商學院綜合班` 判成商學、`商學一(UQ)` 判成商學一年級，全部是假陽性。

### 明確指定的課程豁免整批排除

上表的「整批排除」只適用於**系統自己撿的候選**。使用者明確指定的課程一律保留並排入，
只附上警告。

理由：這裡的判定是「依系所、年級、班別**推論**」，不是校方的選課權限。轉系、輔系、
雙主修、跨班加簽都可能讓學生真的修得到。把使用者親手指定的課靜默刪掉，
畫面上只會少一門課而沒有任何線索——與系外選修的處理一致（見下方「系外選修認列條件」）。

「明確指定」= `POST /api/schedule/generate` 的 `courseIds`、`selectedCourseIds`、
`mustTakeCourseIds`。

### B～F 班級分類與適用規則（#13B／#13C／#13D）

現行 MySQL 的 562 個相異 `Courses.dept` 已全部分類：483 個可由一般語法解析的 A 類、
8 個明確對照的特殊格式 A 類，以及 71 個 B～F 類。B～F 目錄與適用規則都在
`server/src/data/classKindCatalog.js`。

- B：全校共同與通識班級。
- C：學院綜合班。
- D：英語授課班與國際學程班。
- E：學分學程。
- F：用途待確認班級。

**適用規則（`ELIGIBILITY_RULES`）來自專案負責人 2026-09-18 口頭確認，不是校方書面文件**，
`eligibilitySource` 因此標為 `class-catalog:owner-confirmed-2026-09-18`。完整規則表見
`docs/DEPARTMENT_MAPPING.md`，摘要如下：

| 類別 | 規則 |
| --- | --- |
| B | `人文藝術與社會經典教育`、`軍訓(一年級)` 限一年級；`大二英文綜合班` 限二年級；`國文綜合班`、`核心必修綜合班` 限一、二年級；其他不限年級 |
| C | 學院綜合班：該學院學生可修（系所欄就是該綜合班，或系所屬於該學院，對照表 `COLLEGE_DEPARTMENTS`）；`創能學院綜合班`、`社會創新學院綜合班` 任何人可修；碩士綜合班大學部不可修 |
| D | 獨立學制，本系統內沒有學生屬於這些班 → 不可修 |
| E | 不需報名，任何人可修 |
| F | 排除於本系統外 → 不可修 |

判定結果：

- `eligible`：與 A 類一樣進入排課候選池。
- `ineligible`：排課候選池不收（連通識分支也不收）；繞過候選池查詢的路徑（明確指定的
  `courseIds`、重補修 union）由 `prepareCandidates()` 以 `ELIGIBILITY_INELIGIBLE` 排除並
  彙整 warning，使用者明確指定時保留並警告。
- `unknown`：沒有規則的班級（`進修英班`、`大二進修英班`），或規則需要的學生資料不足
  （例如沒有年級、系所沒有學院對照）。搜尋保留；排課器不自動排入，以
  `ELIGIBILITY_UNKNOWN` 放入 `excludedCourses`；明確指定時保留並顯示「資格待確認」。

**`eligibility` 只回答能不能修，不回答算哪一類畢業學分。** 學院綜合班、學程課程的類別多半
是 MySQL 原始的 `選修`；畢業頁的補學分推薦（`graduation.js`）因此對 B～F 仍只推通識，
不把它們當成本系選修。排課的 `graduationCredits` 目前會把它們計入，這是已知的近似。

### Active Term（Roadmap #20）

所有查課、排課與 Agent API 共用同一個「目前學期」設定：`server/src/data/activeTerm.js`
的 `ACTIVE_TERM`（預設 114 學年下學期，可用 `ACTIVE_ACADEMIC_YEAR`／`ACTIVE_SEMESTER`
環境變數覆寫）。這是**系統常數，不接受 per-request 覆寫**——所有使用者共用同一個
學期範圍，不開放個別切換。

- **搜尋**（`filterCategorizedCourses()`）：非本學期的候選課程一律過濾，沒有例外。
  涵蓋 `GET /api/courses`、Agent 的課程查詢、以及排課的主要候選來源
  （`searchCoursesForSchedule()`）。
- **排課的例外處理**：使用者明確指定 `courseIds`，以及 #19 的重補修候選查找，是
  直接查資料庫、繞過上述搜尋過濾，因此 `scheduler.js` 的 `prepareCandidates()`
  另外做一次過濾——沿用「系統自撿排除＋原因、使用者明確指定保留＋警告」的既有
  模式（與 B～F unknown eligibility 相同精神，且排在其之前，因為 term 是更外層
  的閘門）。
- 候選課程缺少學年學期資料時**視為本學期**（不新增排除），因為那是資料缺口，
  不是「已知不符合」——既有測試 fixture 從未標註學年學期，若把缺資料當成不符合，
  會讓所有既有候選被排除。

換學期時只需更新 `ACTIVE_ACADEMIC_YEAR`／`ACTIVE_SEMESTER` 兩個環境變數（或
`activeTerm.js` 的預設值），**並同步更新** `server/src/data/generalEducationCatalog.js`
的 `RECOGNIZED_GENERAL_EDUCATION_COURSES_114_2`——兩處目前都寫死 114 學年下學期，
沒有互相引用，忘記其中一處會讓通識認列與排課候選各自套用不同學期。

### 開課年級（Courses.target_grade）

資料層把 `Courses.target_grade` 唯一映射為 `course.gradeLevel`：0 代表沒有年級限制，
1～4 對應大一至大四，5 同時代表碩士與博士／研究所。搜尋與排課前處理共用同一判定：
0 一律可進候選，其他值必須與學生 `gradeLevel` 相同；年級不符屬不可放寬的結構性排除。
班名中的碩一／碩二另存為 scope 的 `classYear`，不得與研究所層級 5 混用。

**例外：同系、同學制的選修（#13C-5，2026-09-18）。** 同系其他年級開的選修可以修，
`target_grade` 對它們只代表開課年級，不是限修年級。排課候選池（`schedulingPool`）、
`prepareCandidates()` 的年級閘門與獨立驗證器都放行這類課（判定：`courseScope.js` 的
`isOwnDepartmentElective()`），排序由下一節的階層處理。**必修不適用**：必修不得換班，
他年級必修仍屬於別人。課程搜尋頁與 Agent 查課不套用這個例外，那兩條路徑的年級是使用者
自己選的篩選條件。

**例外：不及格必修的重補修（2026-09-19）。** `courseHistory` 中不及格的必修課號
（`getFailedRequiredCourseCodes()`）不受開課年級限制：重補修一定是回頭修低年級開的課。
`prepareCandidates()` 的年級閘門與獨立驗證器用同一條件放行。修正前，二年級重修一年級必修
會被 `COURSE_GRADE_MISMATCH` 整批排除，S4 重補修實際上排不進去（`fixed-courses-control`
驗收案例發現）。只放行有不及格紀錄的課號；其他低年級必修仍受年級限制。

### 本系優先的排序階層（2026-09-18）

學生系所年級可判定時，`computeScoreComponents()` 對候選加上固定的階層分：

| 階層 | 分數項 | 分數 |
| --- | --- | ---: |
| 本人必修 | `requiredCourse` | +5,000 |
| 本年級的本系選修 | — | 0 |
| 他年級的本系選修 | `crossYearElective` | -2,500 |
| 非本系課程（B～F、通識、外系） | `outsideOwnDepartment` | -5,000 |

階層間距 2,500 大於偏好各項能造成的最大分差（約 2,150），偏好只在同一階層內決定順序；
學分還沒滿時，下一階層的課照樣補進去。這個階層是在候選池放寬後加上的：實測涼課或英文
授課偏好會讓有評價的外語、通識課塞滿課表，Persona C 與 U1 都只剩 1 門資工課。

### 同一系列的 (一)(二) 不排同學期（2026-09-18）

課名只差結尾中文數字（`日文(一)`、`日文(二)`）的課屬於同一系列，`evaluateCoursePlacement()`
只排其中一門，另一門以 `SAME_SERIES_SAME_TERM` 排除。資料庫沒有先修資料，這是依課名
推測的規則，因此：本人必修與使用者明確指定的課豁免；只認中文數字（`程式設計(III)`／
`(IV)` 是學校安排同學期修的必修）；獨立驗證器不複查。

### 候選課程的可追溯 metadata（Roadmap #20）

每門候選課除了既有的 `eligibility`／`eligibilityReason`，另外附加三個欄位：

| 欄位 | 說明 |
| --- | --- |
| `eligibilitySource` | `eligibility` 結論套用的規則代號，見 `server/src/skills/courseScope.js` 的 `ELIGIBILITY_SOURCE`（例如 `department-required-table`、`class-catalog:owner-confirmed-2026-09-18`、`class-catalog:unconfirmed-rules`），供 UI／Agent／evidence-based reason（#26）追查來源 |
| `term` | `{ academicYear, semester, isActiveTerm }`，這門課**自己的**開課學期與是否為 active term |
| `scopeReason` | 給人看的完整白話說明，融合 term／類別／eligibility／系外選修認列結果；優先序為：非本學期 → `eligibility=unknown` → 必修判定（本人／他人）→ 通識 → 系外選修 → 一般選修 |

### 四種候選判定的正式對照（Roadmap #20）

| 判定 | 依據 | 程式位置 |
| --- | --- | --- |
| 可搜尋 | `term.isActiveTerm`（硬性過濾）＋ 班級範圍過濾／通識／系外選修分支 | `courseQuery.js` |
| 本人必修 | `category==='必修' && eligibility==='eligible'`（`eligibilitySource: REQUIRED_TABLE`） | `courseScope.js` → `courseCategory.js` |
| 可加選 | `eligibility !== 'ineligible'` 且 `term.isActiveTerm`；`scopeReason` 講明是哪個閘門在擋 | `courseCategory.js`（term 與 eligibility 融合） |
| 可計入畢業學分 | 本人必修／本系選修／通識預設可計；系外選修委由 `evaluateOutsideElective().eligible` | `outsideElective.js`（不動）；文字併入 `scopeReason` |

B～F 適用對象（#13C）與學制／學程（#13D）已於 2026-09-18 依專案負責人口頭確認的規則
實作（見上方「B～F 班級分類與適用規則」）；沒有規則或資料不足的情境仍維持 `unknown`。

### 無法判定時

系所或年級缺漏時，**不得退回「全校必修都算」**——那正是 `#13` 的缺陷本身。此時不把任何課
當成必修，只排入明確指定的課程與一般候選，並在 `warnings` 指出**缺的是哪一項**
（「未設定系所與年級」／「未設定年級」）。

**「沒填」與「填了但對不到系所對照表」必須分開回報。** 後者是資料錯誤——系所名稱打錯字，
或 A 表少了一個單位——會讓該使用者的必修範圍永遠判不出來。這種情況**回報為失敗**
（`plan.failures`）而不是警告，訊息指名系所並說明要去確認什麼。合併成同一句
「未設定系所或年級」的話，資料錯誤會被當成「使用者還沒填」而永遠查不出來。

班別缺漏時**不套用班別收斂**，維持系所 + 年級判定並警告「未設定班別」——
多一個欄位不該讓原本能排出必修的使用者突然排不出來。

### 年級以班別為準

班別名稱本身就編碼了年級（`資訊二乙` → 2 年級），且它是使用者最後明確選的值：

| 情況 | 處理 |
| --- | --- |
| 班別是**本系**的系所班級 | **年級改依班別**，並回報與個人資料的年級不一致 |
| 班別的系所與 profile 不符（`電機三甲` 對資工） | 無從調解，忽略班別並警告，年級沿用 profile |

`buildStudentScope()` 回傳 `gradeOverriddenByClass` 與 `profileGrade`，警告會寫出兩邊的
年級。資料不一致本身是要修的問題，不得靜默吞掉。

先前的做法是「年級與班別不一致就忽略班別」，結果是使用者改了班別、課表毫無變化
（見稽核報告 F16）。

## 課程類別解析

**資料庫的 `Courses.type` 只有 `必修` 與 `選修` 兩種值**（必修 1760 筆、選修 1326 筆）。
排課引擎的類別優先度表裡的 `核心選修`、`通識`、`系外選修` 從來不會出現在資料中，
因此那三條優先度規則在解析導入前從未生效過。

`server/src/skills/courseCategory.js` 在排課前把每門課解析成「對這位學生而言」的類別：

| 來源 | 解析結果 |
| --- | --- |
| `type = '必修'` | `必修`（是否為這位學生的必修由上方必修範圍判定） |
| 選修，且在資工系核心選修清單中 | `核心選修` |
| 選修，且在資工系選修清單中 | `一般選修` |
| `dept` 是該學年度官方通識領域，或課號在官方跨院認抵表 | `通識`，並帶領域、規則版本與來源 |
| 選修，且開在其他系所班級 | `系外選修` |
| 其他 | 維持原值 |

原始值保留在 `sourceCategory`，分類依據保留在 `classificationSource`，才分得出
「資料庫寫選修」與「系統依資工科目表判定為核心選修／一般選修」。

課程搜尋、排課與 Agent 各有獨立入口：`searchCoursesForStudent()`、
`searchCoursesForSchedule()`、`searchCoursesForAgent()`；三者共用
`annotateCourseCategory()`，因此入口的班級限制可以不同，但分類規則不會漂移。
通識分類位於 `server/src/data/generalEducationCatalog.js`：111 以前使用人文／社會／
自然／統合，112～114 使用官方四領域，115 起不分領域。114-2 MySQL 中四領域共有
167 個正式課號、208 個班次且均有 `catalogCourseCode`；另有三門官方跨院認抵課。
分類只接受正式 `dept` 領域或認抵表對照，不以 `GE*` 課號前綴猜測。排課候選會在
本人班級課程之外納入通識，優先度仍排在一般選修之後、系外選修之前。

**系外選修也在排課候選池裡（2026-10-07 起）。** 上表一直把「任何系所的選修」列為一般候選，
畢業配額也有系外這一格，但候選池查詢（`courseQuery.js` 的 `schedulingPool`）先前只放本班課程、
同系選修、通識與可修的 B～F 班級，系外選修一門都沒有——系外配額因此永遠補不到。現在納入的範圍
與課程搜尋的系外選修分類相同：**其他系所班級、與學生同學制**的選修，並套用同一條年級規則
（`target_grade` 為 0 或與學生同年級）。外系必修、其他學制與外系他年級的課仍不納入。
實測每位學生多出 130～209 個班次。能否認列仍由下方的認列條件判定。

系外選修屬於排序階層的最後一層（非本系課程，−5,000），並受畢業配額的「通識／系外最多兩門」
限制，所以放進候選池不會讓外系課擠掉本系課。

**保留一個名額給系外（2026-10-07 專案負責人決定）。** 通識／系外的兩個名額原本只依「本學期目標
較大者」分配，而通識的目標幾乎永遠大於系外（實測 4.8 對 1.2、7.33 對 3），兩個名額都給通識，
系外選修即使在候選池裡也排不進去。現在同時符合下列兩項時，保證其中一個名額是系外
（`buildBreadthSequence()` 的 `reserveExternal`）：

1. 系外學分仍有缺口。
2. 伺服器建立的使用者向量在可認列、未修過、有時間的系外候選中，有至少一門正向 `s_vec`（2026-10-14 階段 4）。

原本沒有系外名額就把最後一個換成系外，不足兩個則補上；總數仍不超過兩門。正向候選依 `s_vec`
降冪取前 5 個穩定課號，每系最多一門；同一課號各班次仍可嘗試。該名額先從這份清單依 `s_vec` 挑課，
平手沿用既有候選分；清單內班次都排不進去（衝堂等）才退回其他系外候選。必修、指定課、認列、
已修排除、時間與學分限制仍生效。沒有同意、沒有正向訊號、讀取失敗或系外缺口為 0，不額外保留，
仍按畢業目標分配；`null`、0、負分不視為正向，也不因此刪掉一般候選。

`scheduleService` 使用完整課程目錄建立歷史向量，在本次候選課號上沿用階段 3 的正負 P95 縮放。
context 只經 server runtime options 傳給 scheduler，REST 與 Chat 共用；反事實重排沿用同一政策。
`EXTERNAL_INTEREST_RESERVATION_MODE=keyword` 可重現舊關鍵字政策，預設 `vector`。
方案的 `graduationPlanning.externalReservedForInterest` 標示是否保留，`externalInterestReservation`
揭露來源與前五門清單。這是 greedy 初始方案的候選優先機制，不是 `candidateScore` 或 `preferenceScore`
的新計分項；MILP 替代方案維持類別門數與硬條件，仍可選不同系外課。

**s_vec shadow（2026-10-14 階段 6）**：`VECTOR_INTEREST_MODE`（預設 `shadow`，可設 `off`）。shadow 為候選課計算 `s_vec`
（系外保留已算過時直接沿用），但**以 0 計入，不改變任何候選分、方案分或課表**；只在伺服器日誌記錄若啟用
`候選分 + α_vec × 基礎分 × s_vec`、`方案分 + 方案偏好分 × α_vec × 平均 s_vec` 時，各決策點的順序與第一名、
方案名次與推薦方案會不會改變，以及 `s_tag` 與 `s_vec` 的相關係數。適用範圍與標籤興趣相同：只有可選課池的
非必修、非指定、非實習課；系外保留名額的決策點已經依 `s_vec` 排序，不再比較。（2026-10-15 起預設 active，見下方。）
興趣模型 α：`α_tag` 0.6、`α_vec` 0.2（`VECTOR_INTEREST_ALPHA`）、`α_cf` 0.1（`CF_INTEREST_ALPHA`），
總和超過 0.9 時伺服器拒絕啟動，不靜默截斷。

**s_vec／s_cf active（2026-10-15 使用者決定，兩者預設 active）**：依構想 5.1 各自加分，不先混成一個分數：
單課 `候選分 + α_vec × 基礎分 × s_vec + α_cf × 基礎分 × s_cf`，分數明細另列 `vectorInterest`、`cfInterest`；
方案 `方案偏好分 × (1 + α_tag × 平均 s_tag + α_vec × 平均 s_vec + α_cf × 平均 s_cf)`，方案另記
`vectorInterestPlanScore`／`cfInterestPlanScore` 與涵蓋率。適用範圍與標籤興趣相同（必修、指定、實習課不加分）；
同一方案重複套用（放寬限制時）不會重複加分。`s_cf` 在共現表為空、本人沒有訊號或沒有重疊時為 null，等於不加分；
構想 4.6 的門檻（真人 ≥ 15）尚未達到，伺服器日誌持續記錄。設 `shadow` 或 `off` 可回復。

**階段 8 模擬演練（2026-10-15 使用者決定：沒有真人樣本，先用 10 位 Persona 代替）**：Persona 帳號（9001～9010）排課時
`s_cf` 改查**模擬共現表**——只由 Persona 組成、只放伺服器記憶體（10 分鐘快取，Persona 改變協同學習同意時重算）、
不寫 MySQL；且要達**演練門檻**（至少 5 位 Persona 各有 3 筆有效互動，且有共現 ≥ 3 人的配對）才加分，未達時記為
`rehearsal_gate_not_met`。真人一律查正式表，模擬表永遠影響不到真人；演練門檻也不是正式門檻的校準。
離線比較見 `server/scripts/hybridComparisonStage8.js`（roadmap #32 的管線，以 Persona 執行，只驗證管線與方向）。

**s_cf shadow（2026-10-14 階段 7）**：`CF_INTEREST_MODE`（預設 `shadow`，可設 `off`）。item-item 協同過濾：
用本人（需同意 `personalization_learning`）的課程訊號查課程共現表 `Course_Neighbors`，
`s_cf(u, c) = Σ sim(c, j) × w_u(j) / max(1, Σ sim(c, j))`，j 為 c 的前 20 門相近課中本人有訊號的。
與 `s_vec` 用同一套 shadow，但**分開記錄**（`cfInterestShadowStats`），同樣以 0 計入、不改變排序；
日誌另記共現表的啟用門檻是否達到。共現表不存在、為空或本人沒有訊號時記為不可用。
（2026-10-15 起預設 active，見下方；Persona 帳號 9001～9010 一律視為模擬，不進正式共現表。）

核心選修與修課路徑資料來自 `server/src/data/csCurriculum.js`（114 必選修科目表 + 113 課程地圖），
比對條件為**課程物件的 `catalogCourseCode` 以 `IECS` 開頭且課名在清單中**。只比對課名會把通訊系的
`網路程式設計 COME3016`、機電系的 `電子學 MCAE3103` 誤判為資工系核心選修。

目前只有資訊工程學系有這份對照，其他系所維持原本的類別。

## 系外選修認列條件

只有「其他**系所班級**開的選修」才算系外選修。通識、共同科目、學院綜合班、英語授課班、
學分學程都不是系所班級，不在此判定範圍。

`server/src/skills/outsideElective.js` 依資工系規定過濾：

| 條件 | 處理 |
| --- | --- |
| 進修部開設 | 不認列 |
| 課名與本系必選修科目表重複 | 不認列 |
| 大一**且**課名含概論／導論／通論／概要／入門 | 不認列 |
| 課號級數為大一層級 | **只警告，仍認列**（難度無法機械判定） |
| 通過全部條件 | 認列，但標記須向系辦確認 |

「須向系辦確認」與「大一層級課程難度需自行確認」這兩則提醒，**只針對真的排進該方案的系外選修**
（`outsideElectiveWarnings()`，greedy／repair 與 MILP 方案共用），文字以「課表中的…」開頭並列出課名。
候選池納入系外選修之前，這兩則是對「候選」統計的；納入之後每位學生有一兩百門這類候選，
照舊統計會讓每次排課都出現「候選課程中有 190 門系外選修須向系辦確認」，而課表裡可能一門都沒有。

### 不認列的課怎麼處理，取決於是誰放進來的

這組條件判定的是**能不能計入畢業學分**，不是能不能修。

| 來源 | 處理 |
| --- | --- |
| 系統自己撿的候選 | 整個剔除；原因進入每個方案的 `excludedCourses`（不另發統計警告） |
| **使用者明確指定** | **保留並排入**，標記 `countsTowardGraduation: false` 與 `nonGraduationCategory: '系外選修未認列'`，警告中說明原因 |

「明確指定」= `POST /api/schedule/generate` 的 `courseIds`（課程瀏覽器勾選的課，
它決定候選池但**不會**進入 `selectedCourseIds`，因此另以 `explicitCourseIds` 傳入）、
`selectedCourseIds`、`mustTakeCourseIds`。

把使用者親手勾的課靜默刪掉，畫面上只會少一門課、沒有任何線索，而學生其實修得到
那門課——去留必須交還給使用者。

警告訊息彙整成單行並只列前幾門課名——每門課各一條警告會有數十行，把其他警告全部淹掉。
警告是純文字直接顯示，**不得使用 markdown 語法**（`**` 會原樣印在畫面上）。

### 尚未定義的部分

通識與共同科目、學院綜合班、英語授課班與國際學程、學分學程的班級種類已於 #13B 完成分類，
適用規則已於 2026-09-18 依專案負責人口頭確認實作（#13C／#13D，見上方「B～F 班級分類與
適用規則」）。**仍未定義**：`進修英班`／`大二進修英班` 的適用對象、研究生對碩士綜合班的
適用範圍、B～F 課程算哪一類畢業學分、他系選修的可修範圍（系統目前只服務資訊工程學系）。

**#20 本輪已完成**：active term 過濾、`eligibilitySource`／`scopeReason`／`term` 三個
可追溯欄位、四種候選判定的正式對照（見上方兩節）。#13D 原本規劃的「已報名學分學程」
欄位不再需要（學分學程不需報名即可修）；D 類獨立學制不在 `User_Profiles.department`
的值域內，因此一律不可修，也不需要額外欄位。

## 大二以上排課流程

1. 讀取學生過去修習紀錄與歷史成績（見下方「已修課程排除」）。
2. 推估當學期應補足的課程類別與學分。
3. 優先安排必修課（限本系所、本年級——見上方「必修範圍」）。
4. 若學生曾有必修課不及格，檢查當學期是否開授重補修課程，並優先排入。
5. 必修確定後，依下方「畢業缺口的當學期配額」安排本系選修，再安排通識／系外選修。
6. 依照偏好產生多個課表方案。
7. 回傳課表、學分、衝堂資訊、推薦理由與備選課程。

### 畢業缺口的當學期配額（Roadmap #23，2026-09-21）

排課器會把 `User_Course_History` 的已取得學分與入學年度適用的畢業規則放在同一個
`graduationPlanning` 中。對本系選修、通識、系外選修分別計算：

```text
本學期目標學分 = max(0, 畢業要求學分 - 已取得學分) / 剩餘學期數
```

剩餘學期由後端推算，包含目前學期。四年制以入學學年上學期為起點；有正式入學學年時，
至少需一筆介於入學與當期的有效修課紀錄。缺入學學年時，需有一筆與既有年級相符的預期入學上學期紀錄。
起點無法核對時，依年級與當期學期回退。例如大四下為 1 學期，大三下為 3 學期。
無歷史修課、找不到適用規則或無法判定剩餘學期時，依既有規則不啟用配額，並在 `warnings` 說明原因。

實際順序固定為：

1. 本人當學期必修與不及格必修重補修。
2. 本系選修，最多 3 門；達到本學期選修目標後立即停止加本系選修。
3. 最多 2 門廣度課。系統以通識與系外選修各自的「剩餘缺口 ÷ 剩餘學期」比較需求，
   形成 1 通識＋1 系外、2 通識或 2 系外三種組合之一。

「本系優先」仍保留在每個類別內的排序；它不再跨類別把通識與系外全部擠掉。
`maxCredits` 仍是硬上限，但不是必須填滿的目標。某類候選不足時保留缺口並警告。
使用者明確指定的課仍會保留；若因此超過配額，回應會揭露警告，不會暗中移除使用者的選擇。

**補到最低學分（2026-10-02）。** 配額決定「先排什麼」，`minCredits` 仍是下限。上面三步排完後
若總學分仍低於 `minCredits`，進入補足階段，一次補一門直到達到下限為止（不會繼續填到
`maxCredits`）：

1. 優先從**畢業缺口還沒補完**的類別挑（該類別的 `gaps` 減去本方案已排入的學分仍大於 0），
   這些課修了仍然計入畢業學分。正式必修不在這裡補。
2. 沒有這種課時，才退回任何還排得進去的課。
3. 類別內仍依原本的分數排序（本系優先照舊）；此階段不受「本系選修最多 3 門」限制。

補的課記在 `graduationPlanning.creditFloorTopUp`（門數、學分、班次 ID），並附一則 warning。
原因：缺口分攤到剩餘學期後，快畢業的學生本學期目標可能只有幾學分（實例：選修缺 6、通識缺 4、
剩 3 學期 → 目標 2 與 1.33 學分），只照配額排會得到 5 學分，低於最低修課學分；替代方案又被要求
與 S₀ 的學分與類別門數相同，2 門課幾乎沒有可換的空間，於是全部無解、只剩 1 個方案。

**距離畢業不到最低學分時，只排到最低學分（2026-10-02）。**

```text
距離畢業的總學分 = 畢業門檻總學分 − 已取得總學分
若 距離畢業的總學分 < minCredits  →  本學期排到 minCredits 就停
```

配額仍決定先排哪一類，但一達到下限就停，不再照類別配額繼續排。判斷用的是**總學分**，
不是類別缺口：修課紀錄的類別沒分類時類別缺口會被高估（實例：已取得 126／128 學分，卻被算成
選修缺 28、通識缺 16，照類別配額會排到 12 學分），而已取得的總學分是可靠的。
距離畢業的總學分**等於或高於** `minCredits` 時不套用，照類別配額排。沒有總學分資料時也不套用。
結果記在 `graduationPlanning.totalGap` 與 `creditFloorOnly`。因為一門課有 2～3 學分，
實際學分是「第一次達到或超過下限」的值（例如下限 9、排到 10）。

**使用者設定過學分範圍時以最高學分為目標**（2026-11-28 使用者決定）：`scheduleOptions.maxCredits` 有值
（設定頁、首頁學分標籤或聊天設定過）時，`buildScheduleConstraints()` 帶 `fillToMaxCredits: true`。
上面兩條「到 minCredits 就停」都不套用：畢業配額仍決定先排哪一類，配額排完後進入補足階段，
繼續補課直到再加任何一門都會超過 `maxCredits`，或沒有課可排。補足的優先順序不變（先補仍可計入畢業學分的類別）。
warning 改寫成「本學期的畢業配額已排完；依你設定的最高 N 學分，另補 M 門課」。沒設定過的帳號行為不變。
實測 D1249697（最後一學期）：9～30 學分由 4 門 9 學分變 15 門 30 學分；9～25 學分由 4 門 9 學分變 11 門 25 學分。

候選真的不夠而補不到下限時，照舊回報學分不足的 warning；通用 backtracking repair 在配額啟用時
仍不介入（補足已由上述階段負責，repair 不會再用另一套規則塞課）。

S₀ 決定實際的類別門數；替代 MILP 方案以 equality constraints 保持相同的本系選修／
通識／系外門數，`milpPlanChecks` 求解後再獨立複查。這樣多方案只能在同一份畢業配置內
替換課程，不能靠增加系外或本系選修製造表面差異。

### 方案分化：個人化權重與有限替代策略（Roadmap #7）

排課器先由顯式偏好與可用的學習結果建立一份版本化 `generationPolicy`，再用同一份
權重決定單門課排序與方案比較。正式軸為 `interest`／`compact`／`easy`；未表態的軸為
0，已表態軸的絕對值落在 `[1,2]`，其中學到的 boost 只能加強顯式方向，不能自行新增
方向或推翻方向。`easy < 0` 代表挑戰難課。

**2026-09-19 起（Roadmap #10 任務 1）**：greedy 只產生一個「個人化綜合方案」S₀；
「已表達軸 ×1.5」與「較多學分（學分係數 ×3）」兩類策略已移除——這正是 Trapp & Konrad
（2015）實測會得到「品質高但很像」或「很不同但品質差」的擾動目標係數做法，也是 #10
方案塌縮的根因。替代方案改由 HiGHS MILP 依主軸產生，見下方「多方案 MILP」。

`scoringPolicy.js` 負責權重範圍、特徵正規化與各軸分數；`planStrategies.js` 定義 S₀ 與
三個主軸（`buildDiverseArchetypes()`）；`scheduler.js` 套用策略。方案 ID 是生成策略的識別值，不能當成使用者
接受某一偏好軸的證據。每個方案都保存實際 `generationPolicy`，每門經排序加入的課也在
`recommendationReason.scoringPolicy` 保存同一快照。

**必修的絕對優先不受權重表影響。** 「必修先排」是規則不是偏好，因此本人必修改由
固定加分（`REQUIRED_COURSE_BONUS`）取得絕對優先，權重表只負責排序**選修**。
少了這一層，把類別係數調低的 variant 會讓替代涼度高的一般選修壓過必修。
判定沿用 `getEffectiveCategoryPriority()` 的結果，不另寫一份「非本人必修要降級」
的判斷，避免兩個實作漂移。

### 推薦理由（Roadmap #26）

每門排入的課帶 `recommendationReason`——它為什麼被選、用了哪些證據、誰輸給了它。
欄位定義見 `docs/API_SPEC.md`。三個設計要點：

**分數的公式只有一份。** `computeScoreComponents()` 回傳各項分數，
`scoreCourse()` 只是把它加總。解釋用的數字與排序用的數字因此不可能不一致
（`scheduler.test.js` 的 R7 釘住「組成總和 === 總分」）。

**理由只解釋決策，不參與決策。** `recommendationReason.js` 不重新判定任何規則——
`isRequiredForStudent()`、`resolveCourseEligibility()`、`deriveReviewEvidence()`
的結果一律沿用。排課結果不得因為理由的計算而改變（R10）。

**「沒有競爭者」與「還沒算」要分得出來。** `alternativesRejected.status` 用
`no-competitors`／`not-applicable`／`had-competitors` 三態表達，不用空陣列含糊帶過。
實測 demo 帳號現況：8 門排入的課裡有 7 門真的沒有競爭者（可競爭課程只有 16 門，
貪婪迴圈是候選用完才停，不是撞到學分上限）——那是真實情況，不是計算失敗。

落選者的記錄時間點是**做決定的當下**，那時還不知道排在後面的課稍後會不會也被排入。
因此 `finalizePlan()` 會把「最後也進了課表」的課從落選清單剔除（實測 18 筆裡有 16 筆
屬於此類），否則「A 輸給 B」是假的。

**方案數少於 5 時要說明原因**：`warnings` 會指出哪些取向被合併、以及可競爭的課程數。
過去最常見的原因不是排序邏輯，而是**可修的課太少**（demo 帳號實測 227 門候選裡 211 門
因 #13C 適用對象規則未確認而保守排除，真正能競爭的只有 16 門）。2026-09-18 #13C 實作後，
同一帳號可競爭的課程增加到 365 門；但「本系優先」的階層讓各方案在本系課程上仍高度重疊，
方案數仍以實測為準（P0-5）。
另外，使用者若本來就勾了「盡量集中排課」，每個方案本來就會集中，
「集中排課」方案自然不會再產生第二種答案——這是合理結果，warnings 會明講。

## 已修課程排除

已通過的課不得再出現在候選池，判定依據是**課號**（`courseHistory[].courseCode`
比對 `course.catalogCourseCode`），不是當學期的 section id——section id 每學期、每個班次
都會改變，用它排除已修課從一開始就不會生效。

`courseHistory` 只由 MySQL `User_Course_History` 載入，不再讀取 `users.json`。資料庫查詢
失敗時整次排課回 `503 COURSE_HISTORY_UNAVAILABLE`；不能把錯誤當成零筆歷史，否則會重新
推薦已修課。真正查詢成功且 0 筆才代表沒有歷史修課。

- 候選課程的 `course.catalogCourseCode` 落在使用者 `courseHistory` 已通過（`passed: true`）
  的課號集合裡，就整批排除（一課多班次時**每一個班次**都要排除，不能只擋到其中
  一個 section）。
- 被排除的課推入 `excludedCourses`，附上 `已修過並通過（課號 XXX）` 的理由——
  已修課程若靜默從候選池消失、畫面上沒有任何線索，使用者會誤以為候選池本來
  就只有這麼少門課。
- 每個 `courseCode` 先依 `academicYear + semester` 取最新一次紀錄。最新紀錄
  `passed: true` 時視為完成；最新紀錄 `passed: false` 且 `requirementType: 必修` 時，
  自動映射到本學期相同 `catalogCourseCode` 的所有 sections，優先序排在本學期必修之後。
- 不接受 `retakeCourseIds`／`failedRequiredCourseIds`。舊 client 即使送入也不生效。
- 不及格必修若本學期沒有對應 section，回傳「本學期沒有開課，請下學期記得重修」warning；
  若有開課但因本學期必修衝堂或其他硬限制無法排入，也回傳可操作的 warning。
- `nonGraduation` 分類（體育、國防科技、班級活動等）的課**仍視為已修過**而排除，
  即使它不計入畢業學分——「修沒修過」與「計不計學分」是兩件事，見
  `docs/DATA_SCHEMA.md` 的 `courseHistory` 欄位定義。
- 沒有 `catalogCourseCode` 的候選課不會被誤判為已修——比對時自然落在
  `Set.has(undefined) → false`，不需要額外的課名 fallback（也不應該用課名去猜
  一份課號清單）。

實作於 `server/src/skills/scheduler.js` 的 `buildPlan()`，比對函式來自
`server/src/data/courseHistory.js` 的 `getPassedCourseCodes()`、
`getLatestAttemptsByCourseCode()` 與 `getFailedRequiredCourses()`。
`server/src/routes/graduation.js` 的「建議補足系上課程」推薦邏輯呼叫同一支函式，
與排課共用同一套已修判定，兩處不會對「這位學生修過什麼」給出不同答案。

## 核心選修與選修路徑

核心選修與選修主要支援三條修課路徑（名稱以**113 學年度資工系課程地圖**為準）：

- 嵌入式系統類。
- 技術應用類。
- 網路與安全類。

每門核心選修／選修所屬的路徑已建入 `server/src/data/csCurriculum.js`，
解析後放在 `course.track`。114 新增科目與實習類課程在 113 課程地圖上沒有歸類，`track` 為 `null`。

各路徑的核心選修學分數：

| 路徑 | 核心選修學分 | 與 12 學分的差 |
| --- | ---: | --- |
| 技術應用類 | 15 | 超過 3 |
| 嵌入式系統類 | 11 | 缺 1 |
| 網路與安全類 | 9 | 缺 3 |

規則：

- 依照學生偏好路徑與預定修習學分，優先排入核心選修。
- 核心選修不足時，再補入一般選修。
- 嵌入式系統類缺 1 學分、網路與安全類缺 3 學分，需允許跨類別核心選修補齊。
- 學生可不完全按照三條路徑修課，系統需支援客製化偏好。

本節先前寫的「網路安全類」與「技術應用類核心選修剛好 12 學分」皆有誤，已依課程地圖更正。

## 推薦因素

選修推薦需考慮：

- 學生興趣。
- 教授容易度、課程難易度、給分甜度、評價推薦分數：來源是 `Course_Reviews` 的結構化評分（`sweetness`／`coolness`／`workload`／`overall`），**不是**課程描述關鍵字。詳見下方「涼度評分與評價覆蓋率」。
- 是否可集中排課。
- 是否能空出休息日。

通識與系外選修推薦需考慮：

- 是否符合興趣。
- 是否容易取得高分，例如 95 分以上。
- 是否為涼課：同樣來自 `Course_Reviews`，不是描述關鍵字。
- 是否免考試，只需報告。

## 涼度評分與評價覆蓋率

`server/src/skills/courseReviewStats.js`（課程層派生）與 `server/src/skills/reviewStats.js`（統計數學）共同實作，`scheduler.js` 的「涼課與高分優先」方案與 `GET /api/reviews/easy` 排行榜共用同一套邏輯。

**為什麼不用課程描述關鍵字**：舊版靠「涼／容易／輕鬆／高分／甜」等字樣計分，真實資料庫 3560 筆課程只有 26 筆（0.7%）命中，且會誤判——評價標籤裡的「教室很涼」（形容冷氣強）會被判成涼課。改用結構化評分後不再有這個問題。

**涼度計算公式**：

1. `easiness = mean([coolness, sweetness, 6-workload, overall])`（`reviewStats.calculateEasinessFromAverages`），四個維度皆缺值時回傳 `null`（未收縮，1–5 尺度）。
2. **m-estimate 收縮**（`reviewStats.shrinkEasiness`）：`adjustedEasiness = (n×easiness + m×prior) / (n+m)`，`n` 為該課評論數、`prior` 為母體平均、`m=5`（實測 `review_count` 落在 4–8，取中位數）。樣本數少的課會被拉向母體平均，避免「剛好 4 則全 5 分」穩定壓過「8 則平均 4.5 分」的課。
3. **母體先驗**（`courseReviewStats.buildReviewPrior`）由呼叫端傳入的**全部**評價計算，不是候選池，否則同一門課在不同搜尋條件下會得到不同的收縮後涼度。
4. **1–5 → 0–100 尺度映射**（`courseReviewStats.easinessToScore`），供 `scoreCourse()` 與其他計分項目（`類別優先度 × 120`、`學分 × 12`）疊加，維持原有相對權重。

**沒有評價的課不是 0 分**：`getEasyCourseScore(course)` 對沒有評價的課回傳 `null`，`scoreCourse()` 的排序邏輯改用「中性分」（母體先驗換算後的分數，即 m-estimate 在 `n=0` 時的極限）而不是 0。給 0 分等於斷言「查不到評價 = 這門課很硬」，而 3560 個班次只有 181 個（5.1%）有評價，這樣的預設會讓 95% 的課全部沉底。整批都沒有評價資料時，中性分退回尺度正中央（50 分）。

**方案層涼度（`preferenceBreakdown.easy`）與課程層不同調，是刻意設計**：課程層排序需要每門課都有分數，因此無證據給中性分；方案層是「這個方案涼度 68%」這種對使用者的宣稱，只在**有評價證據的課**上取平均，無證據的課不參與，且可能回傳 `null`（代表整個方案沒有任何一門課帶評價）。覆蓋率另外由 `plan.reviewCoverage`（`{ rated, total, ratio }`）回報，讓使用者分得清楚「涼度 68%」是由幾門課推出來的。

**已知限制**：181 筆評價中最大一塊（68 筆通識）在 #13C 實作前（2026-09-18 以前）被保守排除。實作後這些課依適用規則進入候選池，但排在本系課程之後（本系優先階層），所以涼度偏好主要在同一階層內起作用。資格仍無法判定的課程，warnings 會列出「有課程評價但因資格待確認未納入」的統計。

### 涼度來源：`easinessSource`（Roadmap #10）

每門課帶 `easinessSource`，表示排序用的涼度分數是**哪裡來的**：

| 值 | 意義 | 可以對使用者說什麼 |
| --- | --- | --- |
| `reviews` | 有實際課程評價 | 可以講涼度，並附覆蓋率 |
| `proxy` | 沒有評價，依課程屬性推估 | **只能說「依課程屬性推估」，不得說涼／好拿分** |
| `none` | 沒有評價也沒有課程描述 | 不得做任何涼度宣稱 |

`proxy` 的存在理由很窄：demo 帳號實測**實際參與競爭的 10 門課裡只有 1 門有評價**
（16 門可修課扣掉 6 門已修過），涼度分數幾乎是常數，「涼課與高分優先」方案排出來的
課表與「必修優先」近乎相同，去重後直接消失。替代訊號讓這個方案仍然排得出一份
**不同**的課表，但它撐不起「這門課很涼」這個宣稱。

替代訊號只用實測有區分力的項目（對那 16 門課量測）：討論／互動／參與 8/16、
實作／實驗／專題 13/16、學分數。**排除**期中考（0/16）、期末報告（0/16）、
深入進階應用（16/16）——這三組完全無法區分，加進來只是雜訊。

**誠實邊界**：`proxy` 分數只影響**排序**，不得進入 `plan.reviewCoverage`，
也不得讓方案層 `preferenceBreakdown.easy` 冒出數字——那兩者只認真實評價
（見上一段）。`server/test/scheduler.test.js` 的 P10-5 釘住這條界線。

## Choice Perceptron（Roadmap #10 任務 3A，**目前只跑 shadow**）

**現況先講清楚**：這個引擎已經寫好並有測試，但**完全不影響任何推薦結果**——
它不接 `learnPreferenceWeights()` 的出口、不升 `PREFERENCE_LEARNING_MODEL_VERSION`、
不寫 `Learned_Preference_Weights`。上一節（#5B）描述的「符號由顯式決定、學到的權重
只能加強」**現在仍然是正式行為**。要等部署後蒐集到真實 `plan_chosen`、離線重播判定為
go，才會進入 3B 改變合成規則。

**依據**：Dragone, Teso, Passerini,《Constructive Preference Elicitation over Hybrid
Combinatorial Spaces》, AAAI 2018（arXiv:1711.07875）的 Algorithm 1 與式 (1)：

```
Δ_t = φ(x_t, ȳ_t) − (1/(k−1))·Σ_{y∈Q_t, y≠ȳ_t} φ(x_t, y)
w_{t+1} = w_t + η·Δ_t
```

是「選中方案減去**其餘**方案的平均」，不是減整個 query 的平均，也不是減目前模型的
argmax。論文 `w₁ = 0`、`η` 為固定 step-size（實驗中另以 cross-validation 在
`{0.1, 0.2, 0.5, 1, 2, 5, 10}` 上自適應）。

| 論文 | 本系統 |
| --- | --- |
| context `x_t` | 一次排課請求 |
| query set `Q_t` | 同一 `requestId` 曝光時實際顯示的方案集合 |
| 使用者選擇 `ȳ_t` | `plan_chosen` 指向的方案 |
| `φ(x_t, y)` | `plan.preferenceBreakdown = {interest, compact, easy}` |

`interest` 量的是「符合**這一次輸入**的興趣關鍵字的程度」，是 request scoped——論文的
`φ(x, y)` 本來就允許依 context，所以這不是偏離；但也因此 `deriveExplicitProfile()`
沒有東西可以當它的初始值，`w₁.interest` 取 0。

**四項偏離（不宣稱論文的 regret bound）**：

1. `w₁` 取顯式偏好而非 0；
2. 每筆更新乘上時間衰減（120 天半衰期、跨學期 ×0.5；論文沒有，移除等於撤回 #31 的承諾）；
3. 全部累加完才把權重 clip 到 ±2 **一次**（論文沒有；逐步截斷是另一種演算法，
   而「最後才投影」讓結果對事件順序不敏感，只對時間戳敏感）；
4. 缺值逐軸遮罩：某軸只要 query set 中**任一**方案缺值，該軸本輪 `Δ = 0`
   （論文假設 φ 完整）。只對剩下的方案取平均等於偷換 query set；補 0 則是把
   「查不到涼度」謊報成「完全不涼」。

不宣稱 bound 的理由不是「我們的 query 策略不是論文那個」——論文的 bound 對任何 query
策略都成立，只透過 α-informativeness、β-affirmativeness 與 M 三個常數依賴它。真正的
理由是：沒有證明本系統 query 策略的 α-informativeness；上述四項延伸都不在 Theorem 2 的
前提內；本系統排序含缺值排除與 `comparePlans()` 的 tie-breaker；三維 φ 很可能無法線性
表示真實偏好。

**與現行排序函式的關係**（修正先前文件的說法）：`evaluatePreference()` 展開後是
`score = (⟨w, φ⟩ + Σ_{w_a<0}|w_a|) / Σ_a|w_a|`，**φ 完整時是 `⟨w, φ⟩` 的正仿射變換，
排序一致**，不是完全不同的效用函式。錯配只有三處：`easy = null` 讓不同方案排除不同的軸、
`comparePlans()` 的 tie-breaker、query set 的產生不看學到的方向（後者 3B 才處理）。

**資料來源**：只讀 `plan_chosen`（見 `docs/DATA_SCHEMA.md`），一次 `requestId` 只算一次；
曝光必須帶覆蓋整組方案的 `planFeatures`，缺一即整筆跳過、不做回退推估。
離線重播與校準見 `npm run bench:choice-perceptron --prefix server -- --markdown`。

## Per-user 加權方向（Roadmap #5B）

**問題**：`preferenceProfile` 三軸原本恆為 0 或 1，同一個涼度分數對每個使用者
的意義都一樣——系統學到了行為權重（`#30`），但沒有任何東西把它接進排課決策。
驗收標準要求「同一評價分數對不同使用者要有相反符號」，而事件 schema 的退課
原因只有 `workload`（太重），沒有任何欄位能表達「太簡單、我要更難」，方向因此
**只能宣告，不能從行為推論**。

**方向：顯式，兩個互斥標籤**。`#涼課優先`（`preferEasyCourses`）／
`#挑戰難課`（`preferChallengingCourses`，`server/src/data/preferenceTags.js`）。
`scheduler.js` 的 `resolveEasyDirection(constraints)` 換算成 `+1`／`-1`／`0`；
兩個都勾時視為 `0`（未表態）並在 `warnings` 說明矛盾，不猜測使用者真正的意思。

**強度：學到的權重，但只能加強、不能推翻**。`axisWeight(方向, boost) =
方向 × (1 + boost)`，因此權重的絕對值恆在 `[1, 2]`、符號恆等於顯式方向。
`boost` 由 `preferenceLearning.js` 的 `computeLearnedBoosts(storedWeights,
explicitProfile)` 算出，是「學到的值**超出**顯式基準的部分」，恆 `>= 0`——
不是學到的原值。這個減法是必要的：`foldAxis()`（`#30`）把輸出下限釘在顯式
先驗，對已經勾了集中排課的使用者 `compact` 的學到值恆為 `1`，若直接拿原值
當強度，這類使用者會在功能上線當天無證據地被加重權重。

**`evaluatePreference()` 的正規化**：分母改用 `Σ|weight|`，負權重把軸值翻面
（`orientAxisValue(value, weight) = weight >= 0 ? value : 1 - value`）。
`score` 因此仍落在 `[0,1]`，`comparePlans()`、`PREFERENCE_SCORE_EPSILON`
與「偏好符合度 N%」都不必改；權重全為正時算術與改動前逐位元相同。
`preferenceBreakdown` 本身**維持方向無關**（永遠是涼度測量值，不是偏好值）
——翻它會讓同一份課表在兩個人眼中顯示不同的「涼度」，把偏好偽裝成事實。

**Roadmap #7 已把相同方向接進單門課排序。** `computeScoreComponents()`／
`scoreCourse()` 與方案層 `evaluatePreference()` 現在共用同一份原始使用者權重；替代
策略可以加重一個軸來產生比較方案，但不能拿加重後的權重替自己評高分。挑戰難課的
負權重因此會直接讓較低涼度的課在選課時加分，而不只是在既有方案中改選主推項。

**在今天的真實資料上是可驗證但不可見的功能**：demo 帳號的學到權重三軸皆為
`0.000`、`sufficiency` 為 `insufficient`（31/50），`getSchedulingPreferenceWeights()`
因此回傳 `applied:false`，`boost` 恆為 `0`——`preferenceProfile.easy` 只由顯式
方向決定，課表與 `#5B` 之前完全相同。驗收標準本身（相反符號讓主推方案互換）
已用合成資料在 `server/test/scheduler.test.js` 的 PD1 驗證過。

## 內容偏好評分與訊號可靠度警告

Roadmap #3。內容偏好包括免期中考、免分組報告、討論課、重視平時成績、實作評量、期末報告、英文授課、學到較多內容及不點名。優先使用可用的結構化課程資料，其餘以課程說明的關鍵字判斷。不點名只採課程說明明寫免點名的正向訊號。

**為什麼從硬性排除改成軟性加分**：真實資料庫實測命中率差異極大（0.1%～97.6%）。
未命中即排除的旗標在命中率極低時（`weightDaily` 1.7%）會讓候選集幾乎歸零——實測對一位
資工三學生，227 門候選課只剩 3 門（1.3%）可排；命中即排除的旗標在命中率極低時
（`noMidterm` 0.1%）幾乎從不真正排除任何課，等於對使用者的靜默假承諾。兩者都不該用一個
不可靠的關鍵字判定去整批剔除候選課程。

**評分公式**（`scheduler.js` 的 `getContentPreferenceScore()`，於 `scoreCourse()`
不分 variant 一律套用，量級與 `INTEREST_KEYWORD_SCORE` 相同）：

- 命中關鍵字：「想避免」類（`noMidterm`／`noGroupReport`）扣 40 分；
  「想要」類加 40 分。
- **未命中：一律 0 分，不論哪一類。** 關鍵字沒出現在描述裡，代表「描述沒提到」，
  不代表「這門課真的沒有這個特徵」——與涼度評分「沒有評價不是 0 分」是同一個
  誠實原則的延伸，見 `docs/DECISIONS.md` ADR-010。

**訊號可靠度警告**：`prepareCandidates()` 對候選池（5 個方案共用同一批）算出
每個**已設定**旗標的關鍵字命中率，命中率 <5% 或 >95% 時發出警告，提醒使用者
這個偏好的關鍵字判定幾乎無法區分課程，結果可能不準。用真實資料驗證：
`noMidterm`（0.1%）、`weightDaily`（1.7%）、`learnMore`（97.6%）會觸發；
`noGroupReport`（5.5%）、`discussion`（48.9%）、`practicalExam`（33.4%）、
`finalReport`（12.2%）、`englishTaught`（8.0%）不會（見 ADR-011）。

**這不是 roadmap #21 的正式 schema**：沒有 `weight`／`relaxable`／`source`／
`confidence` 欄位，也沒有逐級放寬機制。#21 的正式 schema 見下方「Hard/Soft
Constraint Schema（Roadmap #21）」一節。

## 從課表移除後長期避開（2026-11-25）

使用者確認從課表移除課程後，以帳號偏好保存避開清單。有課號時排除同課號的所有班次，缺課號時以班次識別。一般重排與 Agent 排課都套用；已存及已產生的方案載入時也排除這些課。確認移除必修或重補修後仍然排除，結果以 `USER_EXCLUDED_COURSE` 回報未滿足的修課要求。從個人資料設定的排課條件解除避開後，下一次重排可再排入。

## 本次規劃的避開清單（2026-09-21）

下列限制沿用於單次規劃，例如 Agent 在當次換課時所記下的移除。

使用者移除一門課、按「重新排課」，同一門課常常又被排回來，畫面上沒有任何解釋。

成因不是 bug 而是設計缺口：移除只做兩件事——從畫面拿掉，以及（在已同意個人化時）
送一筆 `course_withdrawn`。後者走的是**長期**偏好學習（`WITHDRAW_REASON_RULES` 把
`time`／`workload`／`content` 轉成 `compact`／`easy`／`interest` 的投票，
且現行 v2 要累積 10 筆可用事件才會正式套用權重；2026-10-07 由 50 降為 10），對「下一次重排」完全沒有作用。
候選池與限制條件與上一次完全相同，排回來是必然結果。

因此把「立即重排」與「長期學習」分成兩條**互不取代**的路徑：

| 路徑 | 需要什麼 | 作用 |
| --- | --- | --- |
| 本次避開清單（`constraints.sessionAvoidances`） | section id 在 `Courses` 裡查得到 | 下一次重排立即生效 |
| `course_withdrawn` 互動事件 | 個人化同意 | 長期偏好權重，規則不變 |

**避開條件不需要個人化同意。** 它是使用者本次的排課限制，不是訓練資料。
（這一點在實作上很容易寫錯：`recordInteractionEvents()` 在寫入任何事件之前先擋
consent，`recommendation_exposed` 也走那個函式——未同意個人化的使用者根本沒有
曝光紀錄。把「requestId 對得上曝光」當成前提，功能對他們會完全失效。）

### 避開範圍由退課原因推導

**保守優先**：只有明確指向「這門課本身」或「這位教師」的原因才放大範圍。

| `reason` | 範圍 | 下一次重排 |
| --- | --- | --- |
| `content`、`workload` | `catalog_course` | 排除整個課號的所有班次（不滿意的是課程本身，換班次沒有意義） |
| `instructor` | `instructor` | 排除該教師的班次，其他教師的同課程仍可排 |
| `time`、`full`、`eligibility` | `section` | 只排除該班次——這三個原因對「課程內容偏好」是中性的 |
| `other`、未填 | `section` | 沒有可據以放大的資訊 |

範圍由**伺服器**依 `reason` 推導，呼叫端送 `scope` 一律忽略；課號與教師也由伺服器從
`Courses` 重查。課號或教師解析不出來時範圍退回 `section`，而不是整筆放棄——
使用者按了移除，最起碼那個班次不該再出現。

排除結果以 `constraintId: "USER_REMOVED_THIS_SESSION"` 進入 `plan.excludedCourses`，
沿用既有的診斷通道。

### 避開清單**不能**靜默移除的課

| 類別 | 命中避開時 |
| --- | --- |
| 本學期正式必修（`isRequiredForStudent()`） | 保留並警告／澄清 |
| 重補修（`getFailedRequiredCourseCodes()`） | 同上 |
| `mustTakeCourseIds`、`selectedCourseIds` | 同上 |
| **`explicitCourseIds`／`courseIds`** | **避開清單優先，可以排除** |

最後一列是關鍵。`collectExplicitCourseIds()` 把四個來源合併成同一個 `explicitIds`
集合，用途只有一個：讓這些課**繞過資格、學期與系外選修過濾**，不要被靜默剔除。
它**不代表「一定要排進課表」**。而 `SchedulePage` 每次排課都把目前課表當 `courseIds`
重送、後端再併進 `explicitCourseIds`——若避開清單讓位給它，使用者在那一頁移除課程
後重排，那門課會原封不動被保留，正是這次要修的症狀。因此另有一個更窄的
`collectProtectedCourseIds()`，只含上表前三類。

### 必修衝突的兩條路徑處理方式**不同**

| 路徑 | 行為 |
| --- | --- |
| Chat | `requirementPreflight.js` 的第 (14) 項產生澄清問題，排課前先問 |
| REST | `scheduler.js` 保留課程並在 `warnings` 說明；`appliedSessionAvoidances` 該筆回 `protected-conflict` |

REST 路徑沒有 preflight（該檔第 (13) 項的註解已說明這道防線只涵蓋 chat），
兩者不一致是事實，不假裝一致。兩條路徑共同的保證是：**不靜默違反任何一方**。

## 硬性限制

聊天已確認的單次封鎖時段會與帳號設定合併，僅套用到下一次成功的手動排課。
若單次解除最後一筆封鎖時段，該次採用空清單。按一般套用偏好或在聊天中重排都會保留手動加選班次。

Agent 可鎖定目前課表的班次，鎖定狀態沿用帳號在此瀏覽器保存的手動保留清單。
重排及切換方案會保留這些班次；解除鎖定只解除鎖定來源，使用者手動加選仍保留。
換班或切換方案會先驗證擬套用的整份課表，有衝堂時保留原課表。

排課條件 `scheduleOptions` 中，可上課時段須涵蓋同一班次的每一個上課節次。
指定類別、指定教師、單門學分與授課語言限制用於可選課。本人必修仍依正式規則優先處理。
明確排除某必修班次或必修類別與必修同時存在時，回報衝突。
指定班次、手動加選、衝堂、學分上限與修課資格均走相同的限制檢查。
明確指定最低或剛好的學分目標、類別門數與學分配額，都會檢查完成的課表。類別配額亦進入 MILP。
進階學分目標受帳號適用的學分下限及超修上限約束。「N 學分左右」先按 N 上下 1 學分規劃，再與帳號限制合併。
手動指定類別配額時，以該配額替代本次自動分配的畢業類別配額，正式必修及選課資格仍適用。
偏好時段、教師、類別與單門學分會影響候選排序和主推分數。

硬性限制違反時，課表方案不得成立：

- 加選課程不得衝堂。
- 必修與重補修優先。
- 總學分不得超過上限。
- 若指定必修課無法排入，必須回傳失敗原因。
- 被封鎖時段不得排入正式加選課程（含週一空堂 `mondayFree` 展開後的封鎖時段）。
- 不上早八（`noMorningClasses`）。
- 不上晚課（`noEveningClasses`）。
- 避開指定教師（`avoidInstructors`）：以課程 `instructor`／`teacher` 完整姓名比對，
  去除前後空白並忽略英文大小寫；不做模糊比對。真實資料 1,248 個相異教師值未出現
  多教師分隔格式，因此目前不拆字串。
- 午休保留（`lunchBreakFree`）。

封鎖時段一律以 `{ day, period }` 表示（`day` 為 1~7、`period` 為 1~14）。使用者偏好可能以時間字串儲存（例如 `["08:00"]`），必須先經 `server/src/utils/periods.js` 的 `normalizeBlockedPeriods()` 轉換；時間字串沒有星期資訊，視為每天的該節次都要避開。未轉換直接送入排課引擎時，`bp.day` 為 `undefined`，比對會靜默跳過而使設定完全失效。

上述時段類的 4 項限制是對課程時段的結構化事實判定（`block.startPeriod` 等），不是對自由文字做關鍵字猜測，因此不像上方「內容偏好」有訊號可靠度的問題，維持硬性排除（roadmap #3）。

**Roadmap #21 補充**：`noMorningClasses`／`noEveningClasses`／`lunchBreakFree`／
`avoidInstructors` 這 4 項
對正式必修課（`isRequiredForStudent(course, scope) === true`）**無條件豁免**——必修課本學期
一定要修，這 4 項是使用者比較希望的事，不是外部事實，不該讓它們把必修課排除掉；`blockedPeriods`
**永遠不豁免**，包含對必修課，因為它代表真實的外部不可用時段（例如學生有工作），連必修課都
無法違反。豁免發生時會在 `warnings` 附上「必修課「X」不符合「Y」偏好，但必修優先，已排入課表」
的揭露訊息，不做靜默改動。此豁免範圍**僅限**正式必修，不含 `mustTakeCourseIds`／`selectedCourseIds`
（使用者手動指定的必排課）——後者仍照原本規則被這 4 項排除。詳見下方 schema 一節與
`docs/DECISIONS.md` ADR-013。

## 軟性偏好

軟性偏好可用於排序不同課表方案，不會排除課程：

- 集中排課（`preferCompact`）。
- 涼課／高分優先（`preferEasyCourses`）或挑戰難課（`preferChallengingCourses`，
  Roadmap #5B）——兩者方向相反，同時為 `true` 時排課引擎視為未表態並在
  `warnings` 說明矛盾。見「涼度評分與評價覆蓋率」與下方「Per-user 加權方向」。
- 興趣關鍵字／修課路徑優先（`preferredKeywords`／`interests`／`preferredTrack`），以及課程主題問答勾選的標籤（`interestTagIds`，2026-11-22 起，見下方「課程主題問答勾選的標籤」）。
  2026-11-23 起（ADR-032）`preferredKeywords`／`interests` 只來自這次請求（AI 聊天單次排課），不再有已存的文字興趣欄位；長期興趣只剩 `interestTagIds`。
- 內容偏好包括免期中考（`noMidterm`）、免分組報告（`noGroupReport`）、討論課
  （`discussion`）、重視平時成績（`weightDaily`）、實作評量（`practicalExam`）、
  期末報告（`finalReport`）、英文授課（`englishTaught`）、學到較多內容（`learnMore`）及不點名（`noRollCall`），
  見下方「內容偏好評分與訊號可靠度警告」。

興趣可以由設定頁明確詢問，不需等待互動學習（2026-11-23 起只透過課程主題問答；下面描述的單選路徑與自訂關鍵字是早期設計，已不存在）。資訊工程學系先讓使用者單選正式課程地圖的
`嵌入式系統類`、`技術應用類`、`網路與安全類`，再從目前排課候選課程的
`Course_Sections.rag_tag` 顯示可複選的細部主題；使用者也可輸入自訂關鍵字或選擇
「沒有特定方向」。這些值保存於 `User_Profiles.preferences_json.values`，經 Profile
映射為上述三個 constraint 欄位。

主題目錄只統計本系選修或已對應正式修課路徑的課程。完整 scheduling pool 還包含通識與
跨院課，若全部一起統計，熱門項目會被「語言學習／文化研究」等通識主題占據，無法回答
使用者想發展的專業方向；這項過濾只影響設定頁選項，不縮小真正的排課候選池。

興趣關鍵字只比對三個「課程自己宣告主題」的位置（`scheduler.js` 的 `matchesInterestKeyword()`，
2026-10-07 起）：

| 位置 | 命中條件 |
| --- | --- |
| 課名 | 包含關鍵字 |
| 正式修課路徑（`track`） | 與關鍵字相同，或以關鍵字開頭 |
| 主題標籤（`ragTag`） | 與關鍵字相同，或以關鍵字開頭 |

英文不分大小寫。**不再比對課號、教師、系所、分類與課程描述。**

改動的原因：先前是把上述所有欄位接成一個字串做包含比對。實測關鍵字「管理」命中 101 門課，
絕大多數與商管無關——主題標籤「系統管理」「健康管理」「水資源管理」，或課程描述裡隨手一句
「專案管理」都算數。對管理、金融有興趣的學生因此看到 UNIX、養生文化與水資源通識拿到最高的
興趣分數。這個分數同時是方案的興趣軸特徵（Choice Perceptron 的 φ），所以雜訊也會進到學習訊號。
改用新規則後「管理」命中 17 門（資訊安全管理、目標管理與行銷組織、敏捷專案管理、組織行為等）。

「以關鍵字開頭」的理由：中文複合詞的修飾語在前，「金融科技」「管理學」是在講那個領域，
「系統管理」「水資源管理」是「某某的管理」。這是字面啟發式，有已知的漏網與誤判：

- 關鍵字只出現在標籤後半時（「離散數學」之於「數學」）要靠課名命中。
- 課名包含仍會放進「資訊安全管理」這類課。
- 同義詞比不到（「理財」之於「金融」）。要解決得改用語意比對，不在這次範圍。

設定頁讓使用者勾選的細部主題本身就是 `rag_tag` 的原值，走「相同」這條，不受影響。
興趣命中只提高單門課與方案的偏好分數，不會排除未命中的課，也不會壓過必修與重補修。

### 課程主題問答勾選的標籤（2026-11-22，ADR-031）

`constraintService.js` 會把 profile 裡課程主題問答（`interestSelections`）勾選的標籤轉成
`constraints.interestTagIds`（`[{ id, name }]`，依 ID 去重）。只選方向、沒勾標籤時是空陣列，方向本身不計分。

- **興趣方向**：有勾選標籤就是 1，和有關鍵字一樣（`scoringPolicy.js`）。
- **命中**：課程的 `ragTag` 解析成標準標籤 ID 後，在勾選清單裡就算命中，比 ID、不比字面。
- **單門課的興趣程度** = max(關鍵字命中數／關鍵字數, 勾選標籤命中數／勾選標籤數)。
  - 兩種來源各自算比例、取較大值，**不合併成一個分母**。合併會稀釋關鍵字：實測有 2 個關鍵字的帳號加上 9 個勾選標籤後，關鍵字課的興趣分由 188 掉到 17。
  - 只有關鍵字時，與改動前的「命中數／關鍵字數」完全相同。
- **用到的地方**：單課偏好分、方案的興趣覆蓋率、MILP 的興趣導向方案。
- **推薦理由**：`matchedPreferences` 的 `preferenceId` 是 `interestSelections`，`label` 是標籤名稱。
- **關鍵字比對保留**：AI 聊天的單次排課（「這次想排資安」）靠它。

**這次請求帶了關鍵字時（修法 A，2026-11-23）**：AI 聊天這次給了非空的 `interests` 或 `preferredKeywords` 時，`interestTagIds` 為空陣列，興趣軸只看這次的關鍵字。這和「這次的 `interests` 蓋掉已存的 `interests`」是同一條規則。

- 只影響這一次的興趣軸。S_tag、s_vec、探索卡仍讀已存的勾選，也不寫入任何資料。
- 只給 `preferredTrack`、空陣列或其他條件時，照常使用勾選。
- 首頁與設定頁的排課請求不帶關鍵字，不會觸發。

## Hard/Soft Constraint Schema（Roadmap #21）

`server/src/data/constraintSchema.js` 的 `CONSTRAINTS` 表，把上方「硬性限制」與
「軟性偏好」兩節描述的每個限制類型正式登記成資料，補上 4 個欄位：

- **`category`**：`'hard'`（排除課程／方案）或 `'soft'`（只影響排序分數）。與現行
  機制行為完全一致，本次不會讓任何限制改變類別。
- **`relaxable`**：只對 hard 條目有意義。`true` = 可被 opt-in 放寬階梯
  （見下方）納入放寬；`false` = 永遠不進入階梯。目前只有 `NO_MORNING_CLASSES`／
  `LUNCH_BREAK_FREE`／`AVOID_INSTRUCTOR`／`NO_EVENING_CLASSES` 為 `true`；`BLOCKED_PERIODS`（代表真實
  外部不可用時段）明確為 `false`——這正是驗收標準舉的例子：「盡量不排早八」可放寬、
  「週一絕對不能上課」不可被放寬。
- **`weight`**：可放寬條目的預設放寬順序（數字小的先放寬），可被
  `constraints.timePreferencePriority` 整個覆蓋；軟性條目則是既有評分常數的字面
  鏡射，僅供文件說明，`scoreCourse()` 不會動態讀這張表。
- **`source`**：這項限制的真實性來自哪裡（使用者旗標、學業紀錄、課程目錄、系統
  推導等固定代號），供除錯與追查用。
- **`confidence`**：**不是**「這個限制多嚴格」（那是 `relaxable`），而是「系統對
  這項判定的偵測結果有多確定」。結構性事實（衝堂、學分加總、資格查詢等）一律是
  `1`；內容偏好關鍵字判定是 `null`，因為可靠度是候選池依賴、每次請求才
  知道的（見「內容偏好評分與訊號可靠度警告」）。
- **`enforced`**：`false` 代表 validator 完全不檢查這項。目前只有 `PREREQUISITE`／
  `COREQUISITE`（先修／共修）——專案裡完全沒有這方面的資料來源（`server/src` 與
  `docs/DB_AUDIT_REPORT_2026-08-05.md` 皆無先修表；roadmap #8 尚未開始，才是這個
  資料模型真正的負責項目）。validator 會誠實回報 `unchecked: ['PREREQUISITE',
  'COREQUISITE']`，不會假裝檢查過或悄悄放行。

**正式必修的無條件豁免**（`exemptForRequiredCourses`）：另一個獨立欄位，3 個
時段舒適偏好與 `AVOID_INSTRUCTOR` 為 `true`。排入 `isRequiredForStudent()===true` 的課程時，這 4 項
無條件跳過，跟 `allowRelaxation` 無關、永遠生效；`BLOCKED_PERIODS` 明確為 `false`，
必修課也不豁免。詳見上方「硬性限制」一節與 `docs/DECISIONS.md` ADR-013。

**與方案產生器分離的獨立 validator**：`server/src/skills/scheduleValidator.js` 的
`validateScheduleAgainstConstraints(schedule, constraints)`，檢查衝堂、重複班次、
學分上限、資格／學期／系外選修／已修過的 metadata 複查、4 個時段限制與教師排除、必修
涵蓋率，回傳 `{ valid, violations, unchecked }`。`generateSchedule()` 每次成功回應
前都會對自己的主推方案呼叫一次作為內部自我檢查（落實「所有成功方案經 validator
驗證 hard constraint violation 為 0」這條驗收標準）；理論上不該觸發，若真的觸發會
把結果降級為失敗並誠實回報，而不是送出一份實際上不合法的課表。這個 validator
**不套用**必修豁免——它是對「字面上給定的課表」做檢查，沒有 scope 可用，只認課程
物件上由 `addCourseToPlan()` 寫入的 `formallyRequired` 標記；外部提供的課表（例如
`/api/schedule/validate` 帶 `constraints` 時）沒有這個標記，一律照嚴格規則檢查。

**opt-in 放寬階梯**：`constraints.allowRelaxation`（預設 `false`）。目前唯一會設定它的
呼叫端是 AI Agent：`promptService.js` 把 `allowRelaxation` 列為 `run_csp_scheduler` 的
工具參數，系統提示指示模型在使用者語氣有彈性（例如沒有明確排除某類時段）時才設為
`true`；一般表單路徑仍維持預設 `false`，行為與加入這個旗標前相同。啟用後，若方案的選修側因時段或教師舒適偏好排掉太多候選、
導致湊不到學分下限，`generateSchedule()` 會依 `constraints.timePreferencePriority`
（使用者自訂的 constraintId 陣列，未提供時退回 schema 的預設順序）逐一清除
`relaxable:true` 的旗標並重試，一旦成功就停止，並在回應附上 `relaxedConstraints`
與對應的 `warnings` 揭露字串。這是**獨立於**必修豁免的另一套機制——必修豁免永遠
生效不需要旗標，這個階梯只在使用者明確開啟時才動作。`BLOCKED_PERIODS` 與其餘所有
非 `relaxable` 條目結構上不存在於這個階梯的迭代清單中，不是執行期判斷擋掉。

**結構化 conflict set**：無解時，`generateSchedule()` 除了維持既有的
`message`／`warnings`（附加，不取代）之外，會額外回傳 `conflictSet`——走訪所有
方案的排除紀錄、依 constraintId 與課程 id 去重後的陣列，每筆帶
`{ constraintId, severity, relaxable, source, courses, reason }`，取代「無解時只
回傳第一個錯誤字串」的舊行為。

### Bounded backtracking repair（Roadmap #22）

repair 的 baseline 是 greedy 產生的 S₀（2026-09-19 起 `buildPlanStrategies()` 只回傳
`personalized` 一個策略；MILP 主軸方案不作為 repair baseline）。主推 baseline 未通過獨立 validator，或
所有通過 validator 的 baseline 都低於 `minCredits` 時，才啟動 repair；已合法且達最低學分
的 baseline 不額外搜尋。

- **決策組**：同一正式課號的不同 section 互斥；正課與實習共同必修以一個原子 option
  加入或回滾，不允許只留下其中一門。所有實際放置仍走 `scheduler.js` 的既有 hard-rule
  判定，搜尋器不複製另一套限制。
- **界限與可重現性**：一次 repair 的決策組前處理加搜尋共用 **2 秒**預算，另有
  50,000 nodes 上限；預設 seed 為 `0`，同分候選使用 seeded stable hash 決定固定順序。
- **狀態**：`solved` 表示找到經 validator 驗證的完整課表；`infeasible` 只在預算內完整
  搜尋後仍無解時使用；`timeout` 不等同無解；必要課程 ID 不在候選資料或沒有候選資料時
  回 `data-insufficient`。
- **fallback 與草稿隔離**：timeout 時若已有通過 validator 的 greedy baseline，即回傳該
  baseline，並標記 `resultSource:'greedy'`、`fallbackUsed:true`。若沒有完整合法方案，正式
  `schedule` 必須為空；最佳結構安全的部分組合只放在 `draftSchedule`／
  `draftUnscheduledCourses`，並以 `isDraft:true`、`unmetRequirements` 與 `clarification`
  明確標示仍需討論，不得冒充排課成功。
- **Chat 澄清**：`clarification.questions` 只依實際缺口與 conflict evidence 產生，詢問
  必要課程／班次、最低學分、不能上課的日期節次或互斥課程取捨；只允許建議調整
  `adjustableConstraintIds`，不得建議違反衝堂、重複班次、學分上限或封鎖時段。

**範圍界定**：先修／共修只定義層級、不強制執行（見上方 `enforced`）；`scoreCourse()`
的內建評分算式維持逐位元組不變，不會動態讀這張表；`maxCoursesPerDay`（每日課程數
上限）維持非 `relaxable`，不在本次調整範圍內。詳見 `docs/DECISIONS.md` ADR-012～014
與對應的變更報告。

## 課程時段

一門課可能有多個時段，且可跨不同天。資料庫中約 9% 的課程屬於此類，例如：

```text
(四)01-04 (四)06-09 (五)01-04
```

每門課的完整時段以 `timeBlocks` 陣列表示，每個元素含 `dayOfWeek`、`startPeriod`、`endPeriod`。頂層的 `dayOfWeek` / `startPeriod` / `endPeriod` 為第一段，僅供相容用途，**不得**作為衝堂或限制判定的唯一依據。

上課日為 `1`（週一）至 `7`（週日）。實際課程資料含週六與週日課程，課表顯示與排課邏輯皆須涵蓋七天。

## 尚未排定時間的課程

節次 `00`（例如 `(一)00`）代表課程尚未排定上課時間，解析後 `timeBlocks` 為空陣列。

規則：

- 不佔用任何時段，因此不與任何課程衝堂，也不受時間類硬性限制與單日課程數上限約束。
- **不得參與貪婪填充。** 這類課程沒有任何限制，若可被自由填入會被無限累積。僅在被明確指定為必要課程時才排入。
- 排入後放在 `unscheduledCourses`，不進入 `schedule`，避免與有時段的課程混在課表格上。
- 學分計入總學分，因此門數也必須一併計入，並在訊息與警告中明確說明，否則畫面上的門數與學分會對不起來。

## 衝堂判定

兩門加選課程只要**任一組時段**重疊，即為衝堂：

- 兩個時段的 `dayOfWeek` 相同。
- 兩個時段的節次範圍重疊。

判定公式（對兩門課的 `timeBlocks` 取笛卡兒積，任一組成立即為衝堂）：

```text
exists a in A.timeBlocks, b in B.timeBlocks such that
  a.dayOfWeek == b.dayOfWeek
  and not (a.endPeriod < b.startPeriod or b.endPeriod < a.startPeriod)
```

只比對第一段會漏判。實例：`建築設計(二) (四)01-04 (四)06-09 (五)01-04` 與 `循環經濟 (四)06-07`，第一段不重疊但第二段完全重疊。

時間類硬性限制（不上早八、不上晚課、封鎖時段、午休保留）與單日課程數上限，同樣必須檢查課程的每一個時段。

## 多方案課表

`generateSchedule()` 最多回傳 4 個方案：greedy 的個人化綜合方案 S₀，加上 MILP 主軸方案
（輕鬆或挑戰、興趣、集中；見下一節）。`#22` bounded backtracking 失敗時可插入非常態的
`限制修復方案`。每個方案帶：

- 課程清單（`schedule`／`unscheduledCourses`／`watchedCourses`）。
- 總學分（`totalCredits`／`graduationCredits`／`nonGraduationCredits`）。
- 每門課的推薦理由（`recommendationReason`，見上方「推薦理由（Roadmap #26）」）。
- 生成時實際使用的版本化權重（`generationPolicy`）與停止條件（`stopWhen`）。
- 被排除課程與原因（`excludedCourses`）。
- 比較用指標（`planMetrics`，見「方案比較與 counterfactual（Roadmap #27）」）。

去重後方案數可能少於實際嘗試的策略數——`uniquePlans()` 判斷「相同」的標準是**課程 id
集合**，不是排序；`planDiversity` 結構化記錄哪些策略被合併、可競爭課程池多大與
`reason: same-course-combination`。重複結果只證明這次調整取捨仍得到相同組合，不能單憑
這點判定候選池不足；`describePlanCollapse()` 從同一份結構產生使用者可讀的說明。

### 多方案 MILP（Roadmap #10 任務 1，2026-09-19）

**依據與對外宣稱。** 採 Petit & Trapp（IJCAI 2015）允許非最佳起點的框架，以 Trapp &
Konrad（IIE Trans. 2015）的 centroid 多樣性與 Dinkelbach 轉換建立 MILP，距離硬限制取自
Hebrard 等（AAAI 2005）；內層由 HiGHS（npm `highs` 1.15.3，第三方 highs-js 包裝，求解
核心由愛丁堡大學團隊開發）求解。對外只能這樣宣稱：**Dinkelbach 各輪回傳 Optimal、殘差
收斂且未撞迭代上限時，所得為「所建模比值問題」在 `mip_rel_gap`（1e-4）內的最佳解**；
不擴大成「現實中最好的課表」。任一條件不成立的候選標為 `approximate` 並附原因。

**模型**（`optimization/scheduleMipModel.js`）。班次 `s_j` 與課號 `z_k` 兩層二元變數，
`Σ_{j∈k} s_j = z_k`。固定課程（本人必修、重補修、明確指定）沿用 S₀ 的班次，以常數參與；
候選先用正式的 `evaluateCoursePlacement()` 對「只有固定課」的狀態做靜態檢查。限制：

| 限制 | 寫法 |
| --- | --- |
| 衝堂 | 每個（星期, 節次）`Σ s_j ≤ 1` |
| 學分 | `≥ S₀ 學分`（學分對齊，硬限制）且 `≤ maxCredits` |
| 每日課數 | 每日 `Σ s_j ≤ maxCoursesPerDay − 當日固定課數` |
| 共同必修 | `z正課 = z實習` |
| 同系列 | 同系列課號 `Σ z ≤ 1`，明確指定豁免 |
| 至少換 2 門 | 對每個參考方案 P：`Σ_{k∈P∩C}(1−z_k) ≥ 2` 且 `Σ_{k∈C\P} z_k ≥ 2` |
| 品質下限 | `d ≥ U(S₀) − U(z)`、`0 ≤ d ≤ 0.13·qualityScale` |
| 本系階層 | 跨年級與系外競爭課門數各自等於 S₀；只在同階層內換課 |
| 主軸門檻 | 興趣：`Σ(interest_k − T)z_k ≥ …`；輕鬆／挑戰：只計有評價課，另加評價數下限；集中：日變數 `y_d`，`Σ y_d ≤ days(S₀) − 1` |

興趣與難度主軸的最小改善量 `minGain` 經真實資料校準為 0.02；0.04 仍使無偏好案例的
難度主軸不可行。這只改主軸要比 S₀ 改善多少，不放寬 87% 品質、學分、換課或階層限制。

品質 `U(z) = Σ (score_j − base_j − crossYearElective_j − outsideOwnDepartment_j)·s_j`，
`score_j` 是 greedy 填充前以使用者 policy 算出的靜態分數。`−2500`／`−5000` 的本系階層差
改由上表的硬限制保護，不拿它稀釋 87% 的偏好品質門檻；`qualityScale = max(|U(S₀)|, 1000)`；**品質保留率一律為
`1 − d/qualityScale`**（`U(S₀)` 實測為負數，不能用 `U/U(S₀)`）。

**Dinkelbach**（`optimization/diversePlanSolver.js`）。`N̂ = Σ_k[c_k(1−z_k)+(1−c_k)z_k]/|C|`
（`c_k` 為課號在參考集合中的比例，分母為固定常數），`D̂ = d/qualityScale + 1e-3`。

1. **x⁰**：同一組限制下最大化 `U(z)` 的 MILP（T&K Algorithm 1 允許任一可行解起步）。
   係數各不相同，求解遠快於多樣性目標；x⁰ 只提供 λ₁ 與暖啟動，不參與收斂判定。
2. 以 `λ₁ = N̂(x⁰)/D̂(x⁰)` 起步，每輪求 `max N̂ − λ·D̂`，並把上一輪解交給 HiGHS 當起始解
   （T&K §3.3.1）。每輪解完**都用選課結果重算** `d = max(0, U(S₀) − U(z))`，再更新 λ。
3. 殘差 `|N̂ − λ·D̂| ≤ 1e-6` 停止；最多 8 輪。收斂僅在「每輪 optimal、殘差收斂、未撞上限」
   時成立；否則 `approximate`，原因為 `iteration-limit`／`solver-limit`／`deadline`。
4. 求解器判定不可行時，逐一放寬單一限制群組重解，找出「只放寬這一組就可行」的群組，
   回報 `rating-coverage-infeasible`、`axis-threshold-infeasible`、`insufficient-difference`、
   `quality-floor`、`credit-parity-infeasible` 或 `hierarchy-parity-infeasible`；沒有單一群組能解開時為
   `combined-constraints`。放寬後的解只用於說明，一律不採用。
5. 沒有訊號時不建模（`no-signal`）。依序檢查下列條件，第一個不成立的記在 `detail`：
   - 興趣：沒有興趣關鍵字（`no-interest-keywords`）、興趣分數全部相同（`flat-scores`）、
     門檻落在可達範圍外（`threshold-unreachable`）。
     興趣主軸若是因第 4 點的 `axis-threshold-infeasible` 而沒產生，且綜合方案本身已有興趣命中，
     `detail` 記為 `base-already-best-interest`：其他條件都滿足的課表裡，沒有比綜合方案興趣程度高出門檻的，
     綜合方案就是最符合興趣的組合（2026-11-23；D0009002、D0009008 關掉 S_tag／s_vec 後興趣導向方案就回來，
     證實是綜合方案已吃滿興趣，而不是興趣沒被考慮）。
   - 輕鬆／挑戰：S₀ 沒有難度基準（`no-easiness-baseline`）、有評價的課不足 `minRated`
     （`insufficient-rating`）、難度分數全部相同（`flat-scores`）、門檻落在可達範圍外
     （`threshold-unreachable`）。
   - 集中：S₀ 只用一天（`single-day`）、固定課已佔滿可減少的天數（`fixed-days-blocked`）。

   **可達範圍**：主軸門檻限制的是「整份方案（固定課＋競爭課）的平均值」。平均值不可能
   高於池中最大值、也不可能低於最小值，所以上下限取「競爭課 ∪ 固定課」的極值——只看
   競爭課會把「固定課本來就能把平均拉上去」的案例誤判成沒有訊號。這是必要條件而非
   充分條件：門檻在可達範圍內仍可能與學分、換課、品質或階層限制組合後無解，那時才由
   第 4 點的診斷分類為 `axis-threshold-infeasible`／`combined-constraints`。換句話說，
   **「資料上不可能改善」回報 `no-signal`，「有改善空間但湊不出合法方案」回報不可行**。

   評價數下限 `minRated = max(2, ⌈S₀ 有評價課數 ÷ 2⌉)`（2026-09-20 使用者決定）。要求
   替代方案的評價覆蓋率不得低於 S₀ 會讓整條主軸直接無解，那不是資料沒有訊號。診斷
   放寬評價數下限時仍保留至少 1 門，避免平均門檻因「一門都不選」而空洞成立。

**時間預算。** 線上與 benchmark 是兩組分開記錄的設定（`optimization/diversePlanSolver.js`），改一邊不會動到另一邊：
線上 `DEFAULT_DIVERSE_OPTIONS` 為每主軸 1 個候選（`candidatesPerAxis: 1`）、共用 2.5 秒 deadline、單次求解上限 `min(0.8 秒, 剩餘時間)`（2026-09-19 使用者決定）；
`BENCHMARK_DIVERSE_OPTIONS` 只把候選數覆寫為 3，供 `bench:plan-diversity` 量完整候選池，其餘預算與線上相同，報告的 `solverOptions.profile` 會記成 `benchmark`。
單次上限撞到但全域仍有餘裕記為
`solver-time-limit`，全域用盡記為 `deadline`／`solver-budget-exceeded`。
`model.run()` 為同步、單執行緒，會阻塞 event loop；多人部署前需改 `worker_threads`。
伺服器啟動時載入 WASM 一次；載入失敗時只回 S₀ 並附 `solver-unavailable`。

**方案挑選與推薦方案（任務 2，2026-10-01）。** 採用 Danna & Woodruff (2009, ORL 37:255–260)
的 **D_bin 目標**，並對本系統的小型受限問題**以窮舉精確求解**
（`optimization/diverseSubsetSelector.js`）。沒有實作論文 §3.1 的線性化整數規劃，也沒有
§4 的啟發式。流程分三步：

1. **逐候選檢查**：每條主軸的每個候選先 materialize，並須通過獨立驗證器與 `milpPlanChecks`
   （學分上下限與對齊、固定課覆蓋、共同必修、同課一班、同系列、每日上限、階層配額）。
   這些都是單一方案的檢查，與挑選順序無關。不通過者記入
   `solver.subsetSelection.rejectedCandidates`，不進入挑選。
2. **挑選**：S₀ 必選；每條主軸選 0 或 1 個候選；任兩份方案 `replacementDistance ≥ 2`。
   在所有可行組合中依下列字典序取最佳。
3. **推薦**：挑完仍由 `comparePlans` 決定推薦方案並移到 `plans[0]`，
   `recommendedPlanId === plans[0].id`。

量度（論文 §2.2）：

```text
D_bin(S) = 2 / (|S|(|S|−1)) · Σ_{j<k} d_bin(x⁽ʲ⁾, x⁽ᵏ⁾)
d_bin(x, y) = (1/b) · Σ_{i∈B} |xᵢ − yᵢ| = hammingDistance / b
```

`B` 取競爭課號的二元變數 `z_k`；`b` ＝**不重複的競爭課號數**（`inputs.competitive` 按班次列，
同課號多班次是同一個 `z_k`，不能用班次數當分母）。

字典序（所有 tie-break 只看固定常數 `CANONICAL_ARCHETYPE_ORDER = easy, challenge, interest,
compact`，**不看輸入陣列的順序**）：

1. 方案數多者勝。
2. D_bin 大者勝。方案數相同時 `|S|` 與 `b` 都是常數，所以直接比整數
   `pairwiseHammingSum = Σ_{j<k} hammingDistance`，不使用浮點容差（容差不具傳遞性）。
3. 依 canonical 順序比「有沒有選這條主軸」，先出現「有」者勝。
4. 逐主軸比被選候選的 Dinkelbach 比值，大者勝（只在同一條主軸內互比；各主軸的比值單位
   不同，不相加）。
5. 逐主軸比 `candidateId`（排序後的課號集合＋班次 ID 集合），字典序小者勝。

邊界：只有 S₀ 時 D_bin 的分母為 0，`dBin` 回 **`null`**（未定義），不回 0；有候選而 `b` 不是
正數屬於契約違反，選擇器丟 `RangeError`，`generateMilpPlans()` 接住後退回只有 S₀ 並把原因
寫進 `solver.subsetSelection.error`，不讓排課請求失敗。

主軸沒有產出方案時的原因：

| 狀況 | `reason` | `detail` |
| --- | --- | --- |
| 資料沒有訊號 | `no-signal` | 既有的訊號代碼 |
| 求解器沒有給候選 | 求解器回報的原因 | — |
| 有候選但全部沒通過檢查 | `candidate-check-failed` | `validator-rejected`／`model-check-rejected`／`mixed` |
| 有合法候選，但與已選組合太像 | `insufficient-difference` | `too-similar-to-selected`，另帶 `conflictsWith` |

最後一列的 `conflictsWith` 保證非空：第一順位是方案數，所以被捨棄主軸的每個候選加進已選組合
都必然違反距離限制。

**K=1 下的退化（照實記錄）。** 論文假設候選池有上百到上千份、從中挑 p ≤ 10 份。線上每主軸只有
1 個候選，池子最多是 S₀ 加 3 份，「挑選」實際上退化成「候選彼此太像時該捨棄哪一條」；候選之間
沒有衝突時，結果與被取代的順序挑選器**完全相同**。只有 benchmark 的 K=3（最多 4³ ＝ 64 種組合）
才會依 D_bin 在同一主軸的多個候選之間做選擇。被取代的挑選器依主軸順序累積選取，兩條主軸的
候選太像時永遠捨棄排在後面的那條；另外它把「與已選方案太像」回報成
「無法在品質下限內換進、換出至少兩門課」，那描述的是求解失敗，不是實情。

**距離名稱。** `hammingDistance = |A △ B|`；`replacementDistance = min(|A\B|, |B\A|)`，
兩者分開記錄，不混用。

**說明方式。** MILP 方案不包裝成「A 課在某一步贏過 B 課」（`alternatives` 標
`not-applicable-milp`），改以 `comparisonToBaseline` 說明相較 S₀ 移除／加入的課、品質保留、
主軸指標、上課日數與 `bindingConstraints`（以相對容差 `1e-6·max(1,|bound|)` 判定）。

**與論文的差異（誠實紀錄）。**

| 項目 | 論文 | 本系統 |
| --- | --- | --- |
| 起點 | T&K 以原問題最佳解起步 | 採 P&T：S₀ 是 greedy 解，不一定最佳 |
| 品質 | 原目標函數 | greedy 靜態逐課分數（不含集中度的遞增效果） |
| 集中度 | — | 只用上課日數；「日數相同再比空堂」未實作 |
| 挑選：量度的變數範圍 | D&W 的 D_bin 對模型**全部**二元變數計算 | 只取競爭課號的 `z_k`，不含班次變數 `s_j` 與集中排課的日變數 `y_d`；只差班次的兩份方案 `d_bin = 0`（配合「比較課程集合」的產品需求） |
| 挑選：方案數 | 固定 `\|S\| = p` | 不固定；先最大化方案數，再最大化 D_bin（D_bin 是平均值，不同 `\|S\|` 不可比） |
| 挑選：額外限制 | 匿名的解，無分組 | 每個 archetype 至多一份、S₀ 必選、兩兩 `replacementDistance ≥ 2` |
| 挑選：解法 | 線性化整數規劃（式 (1)–(5)）、局部搜尋、sequential screening | 窮舉（線上 ≤ 8、benchmark ≤ 64 種組合），未實作論文的 IP 與啟發式 |
| 挑選：候選池大小 | 上百到上千份，挑 p ≤ 10 | 線上最多 S₀ 加 3 份，屬退化情形（見上） |
| 挑選：量度種類 | D_bin、D_all、D_CV | 只用 D_bin（決策變數全為二元） |
| 候選數 | 論文設定 K=10 | 線上每主軸 K=1、共用 2.5 秒 deadline；benchmark 覆寫為 K=3 |

### 多方案量化驗收（Roadmap #10）

`npm run bench:plan-diversity --prefix server -- --markdown` 以目前 MySQL 課程、三位 demo
persona 與一組無偏好對照重跑正式 `generateSchedule()`。runner 只執行 SELECT；不呼叫會
記錄推薦曝光的 service，也不把重算的 learned weights 寫回資料庫。每個 case 保存候選池
hash，確保同一次 case 的所有策略使用相同候選集合。

驗收規則如下：

1. `reportedDistinctPlans / requestedVariants >= 0.75`；整數門檻使用
   `ceil(requestedVariants * 0.75)`。
2. 有偏好時至少 3 個不重複方案，無偏好時至少 2 個，且不超過分母。2026-09-19 起 S₀ 加三個主軸
   共 4 個；**因資料本身沒有訊號（`no-signal`）而合併的主軸不計入分母**（使用者決定），報告以
   `rawRequestedVariants` 與 `excludedNoSignalVariants` 列出被排除者；其他合併原因（不可行、
   超時等）照常計入分母。
3. 比較內容前排除 `REQUIRED_COURSE`、`RETAKE_REQUIRED`、`USER_SPECIFIED`，避免所有方案
   必然相同的課程把重疊率拉高。
4. 課程身分以 `catalogCourseCode` 為準；同課號只換 section 不算新的競爭課程組合。
5. 所有保留方案兩兩計算 Jaccard similarity（交集／聯集），中位數必須 `<= 0.75`；每一對
   方案都必須雙向至少換入／換出 2 門競爭課程（`replacementDistance >= 2`）。
6. 每個方案另以 `validateScheduleAgainstConstraints()` 複查，hard violation 必須為 0。
7. （2026-09-19 起）MILP 替代方案另須：品質保留率 `1 − d/qualityScale ≥ 0.87`、學分不少於
   S₀、與其他方案 `replacementDistance ≥ 2`，並通過 `milpPlanChecks`。
8. 另有 `fixed-courses-control`：真實課程資料上的二年級資工，含本人必修、一門不及格的
   三年級必修（重補修）與一門指定課，`maxCoursesPerDay = 3`，驗證固定課路徑。

若只有一個方案，沒有可計算的 pair；此時 similarity 為 `null`，方案數與實際差異兩項直接
失敗，不能把「沒有比較對象」當成低重疊。報告不保存姓名、學號或完整課表，只保存匿名 case、
候選池 hash、方案數、相似度、差異數與 validator 結果。

#### 塌縮診斷資料

benchmark 另以 `runtimeOptions.includePlanDiagnostics: true` 啟用唯讀診斷；正式 API 不設定此
選項，因此不增加一般回應大小，也不改變分數、排序或選課結果。診斷保存於
`server/test/reports/plan-diversity-diagnostics-latest.json`，包含：

1. 每個策略在 `uniquePlans()` 去重前的 `courseSet`，以及相同組合所對應的
   `duplicateOfVariantId`。
2. 貪婪填充每個決策點的前 4 名候選（勝出者加 3 名競爭者）、當下總分與
   `computeScoreComponents()` 的完整分數組成；診斷不得另寫第二套評分公式。
3. 每門未入選候選的結構化原因。優先沿用正式 `constraintId`（例如 `TIME_CONFLICT`、
   `CREDIT_CEILING`）；只有「其他班次已入選」「無時間的非必要課」「排課停止前未輪到」等
   原流程沒有代碼的情況，才使用診斷專用代碼。

`courseSet.all.length + watchedCourses.length + unselectedCourses.length` 必須等於該 case 的候選池數量，
避免只解釋被嘗試過的課、遺漏因停止條件而未輪到的候選。診斷 sidecar 含匿名 case 的完整課程
集合與決策軌跡，不含姓名、學號、密碼或其他帳號識別資料；不應直接當作正式 API payload。

### 方案比較與 counterfactual（Roadmap #27）

`#10`（方案真的是不同課程集合）與 `#26`（每門課有理由物件）都完成後，前端才第一次讀取
`plans[0]` 以外的方案——先前 5 個方案裡有 4 個算完就丟。

**比較指標算在後端，不在前端重算。** `computePlanMetrics()` 補上前端要的「上課天數、
早八課數、空堂節數」三項，`usedDays` 直接沿用 `getCompactness()` 判斷「用了幾天」的
`getUsedDays()`；早八／午休／晚課的節次界線（`MORNING_LAST_PERIOD`／`LUNCH_PERIOD`／
`EVENING_FIRST_PERIOD`）與 `getViolatedTimePreferences()` 判斷「這門課違反時段偏好嗎」
共用同一組常數——兩處各自定義 `startPeriod <= 1` 遲早會分岔，而比較表正是最容易讓人
相信數字的地方。

**counterfactual（「取消這項偏好會怎樣」）用獨立端點，不塞進 `/generate`。**
`planComparison.js` 的 `buildCounterfactuals()` 對使用者目前開著的每一項偏好，關掉它、
用**同一個** `generateSchedule()` 重跑一次、跟基準方案比對課程集合差異——不自己判斷
「這門課應該會被換掉」，那樣會與真正的排課邏輯分岔。狀態用三態表達，跟 `#26` 的
`alternativesRejected.status` 同一個原則：`changed`（真的換課）／`unchanged`（算過了，
確實不變，附上原因）／`not-applicable`（這項偏好目前沒開）。demo 帳號實測：13 項偏好裡
5 項目前開著，全部落在 `unchanged`——可競爭的課只有 16 門，候選用完就停了，偏好沒有
發揮空間；把候選池放大模擬 `#13C` 已解後，同一支端點對同一組偏好回傳真正的 `changed`。
（2026-09-03 的量測；#13C 已於 2026-09-18 實作，真實帳號的結果需重新量測。）

**曝光紀錄要記下「這次顯示過的每一個方案」，不是只記主推的那一個。** 這是瀏覽器實測時
發現的真實 bug：切到方案切換列的第二個方案再按「符合」，被 `assertProvenance()` 拒絕，
因為 `recommendation_exposed` 事件當時只存了主推方案的 `planId`。修法見
`docs/DATA_SCHEMA.md` 的 `exposureContext.displayedPlanIds`。

## 系外與通識探索（Roadmap #10 任務 4，2026-10-03）

**探索清單不是排課的一部分。** 它是獨立的唯讀清單（`GET /api/exploration`、前端「探索」頁），
不改變 `generateSchedule()` 的候選池、排序或結果。使用者自己決定要不要把清單上的課加入課表。

依據：Z. A. Pardos, W. Jiang, *Designing for Serendipity in a University Course Recommendation
System*, LAK '20, pp. 350–359。採用其 bag-of-words 表示法（§3.3）與挑選方式（§3.4 式 (4)）：

```text
c*ⱼ = argmax_{c, d(c)=dⱼ} cos(c, cᵢ)        cᵢ：使用者指定的喜歡課程；dⱼ：一個 department
再把各 department 的 c*ⱼ 依 cos(c*ⱼ, cᵢ) 由大到小排序，取前 k
```

> **2026-11-23 更新（ADR-033）**：「從一門課出發」的 tf-idf 表示法（畫面上的「共同用詞」）已停用，
> 改為文字向量＋主題標籤，並加上入選門檻，見本節最後的〈主題門檻〉。以下 tf-idf 的段落保留為歷史紀錄；
> 挑選方式（式 (4)、每單位一門）、候選條件與認列狀態仍然適用。tf-idf 相關程式（斷詞、索引、共同字詞）已刪除，
> `skills/courseExploration.js` 只剩 `rankSerendipitous`。

實作在 `skills/courseExploration.js`（純函式）與 `services/explorationService.js`。

### 兩個集合分開處理

| | 起點（喜歡的課） | 推薦候選 |
| --- | --- | --- |
| 來源 | 已通過的修課紀錄 | 課程資料的班次 |
| 文字 | 課程資料中**任何學期**該課號的說明 | 該課號的說明 |
| 學期 | 不限。本學期沒開仍可當起點 | 只取當學期（`term.isActiveTerm`） |

tf-idf 的文件集合是課程資料中全部不重複課號（同課號多班次只算一份）。已修課若在資料中
任何學期都查不到說明，才不能當起點（`reason: no-description`）。

### 候選的條件（本系統的安全規則）

候選取 `filterCategorizedCourses()` 的系外選修與通識（已含當學期、年級、學制過濾），再排除：
使用者已通過的課號、`eligibility` 為 `unknown` 或 `ineligible` 的班次、機械條件判定不認列的
系外選修、沒有上課時間的班次。

**這是產品決策，不是論文驗證過的做法。** 論文的推薦不限當學期（§6.1）；§8 只在討論中提到
未來可嘗試讓學生在有助於完成學位的範圍內探索，沒有實作也沒有評估。我們的依據是 roadmap #9
既有的約定：探索不得作用於資格不確定的課程。

### 分散單位

- 系外選修：開課系所（`parseClassName().department`），每系一門。
- 通識：通識領域，每領域一門。**115 學年度起通識不分領域**，`domain` 為 `null`；只要有一門
  通識沒有領域，整組就不做單位分散，直接依 cosine 取前 k 門不同課號
  （`general.diversification: 'none'`）。
- k ＝ 5，系外與通識各一組。cosine 為 0（沒有任何共同 term）的課不列入；平手依課號。

### 認列狀態

通過系外選修的機械條件**不等於**已確認可抵畢業學分——科目表註記仍須向系辦確認。清單對每門
系外選修標 `needs-office-confirmation`；系所不在支援清單時標 `unchecked`。文件與畫面都不寫
「可計入畢業學分」。

### 與論文的差異

| 項目 | 論文 | 本系統 |
| --- | --- | --- |
| 表示法 | BOW（tf／binary／tf-idf）、course2vec、兩者串接 | 只有 tf-idf BOW。course2vec 需要大量修課序列（論文用 16 萬名學生），本系統沒有 |
| 斷詞 | 英文：去停用詞、lemmatization、stemming | 中文字元 bigram；英數字串整個當一個 term。bigram 會產生跨詞邊界的碎片，是近似 |
| 停用詞 | 人工停用詞表、去除常見套語 | 含中文虛詞的 bigram 不計；出現在超過 20% 課程說明的 term 不計；去掉開頭的「課程：○○。」 |
| department | subject（最小學術單位） | 系外用系所全名；通識用通識領域 |
| 第二組清單 | 上線版是「同系最相似 5 門」 | 「通識 5 門」。同系課由自動排課負責 |
| 候選範圍 | 不含研究所課；不限當學期 | 當學期、資格確定、有上課時間、尚未通過（產品決策） |
| 評估 | 70 人使用者研究，量 unexpectedness／successfulness／novelty 等 | **沒有使用者研究** |

**不能宣稱「提升了 serendipity」。** 論文的 serendipity 是使用者主觀評分（unexpectedness 與
successfulness 的平均）。本系統只實作了挑選方法，能量的只有離線指標：候選覆蓋率、unit 數、
相似度分布。論文自己的結果也顯示分散後 successfulness 會下降（Table 3：BOW (div) 2.904，
不分散的 Equivalency 3.619）。

`sharedTerms`（畫面上的「課程說明都出現」）是兩份說明的字面重疊，用來回應論文 §9 指出的限制
——學生只能靠課程說明自行判斷關聯。它不是語意解釋，bigram 的碎片有時會出現在裡面。

### 已知限制

- 課程說明的文字相似度在絕對值上偏低（真實資料多數在 0.02～0.4），排序有意義，數值本身不宜
  解讀成「相似幾成」。
- 資料庫目前只有一個學期的課程，約三成已修課查不到說明，不能當起點。
- 自動排課的候選池目前不含系外選修；探索清單是它們唯一的出口（另案處理）。
  （2026-10-07 起候選池已納入系外選修，見 roadmap #10。）

### 「依你的修課與興趣」模式（2026-10-14，協同過濾與 User Embedding 構想階段 4）

探索頁預設改為這個模式（`GET /api/exploration?mode=profile`）。與上面「從一門課出發」的差別：

| 項目 | 從一門課出發 | 依你的修課與興趣 |
| --- | --- | --- |
| 起點 | 一門已修課 | 使用者整體：非必修已通過的歷史修課、收藏、加選、表示有興趣等互動、明確興趣 |
| 比對 | 課程說明的字元二元組 tf-idf | 課程主題標籤的 idf 向量（`tagVectorSpace.js`），含標籤相近表與審核過的降權 |
| 必修 | 可當起點 | **不列入**使用者向量 |
| 同意 | service consent | 另需 `personalization_learning`；未同意時不計算，提示改用「從一門課出發」 |
| 理由 | 兩份說明的字面重疊 | 貢獻最大的共同主題（「近似你的某標籤」表示經相近表連結），以及最接近的另一門證據課 |

兩種模式共用相同的候選條件（當學期、資格確定、有上課時間、未通過）與「每個系所／通識領域一門」的分散規則；
同一課號的講課與實習課（課號多 `P`）合併成一張卡片。使用者向量只在記憶體計算，不寫入任何資料表，
也不影響自動排課。

### 從一門課出發：文字向量 A/B（2026-10-14，本機原型）

「共同用詞」沿用課程說明的字元二元組 TF-IDF；「語意相似」使用公開的課名、canonical 標籤名稱與
簡介所產生的文字 embedding，按餘弦相似度排序。兩者固定同一門起點、共用相同資格與當學期候選條件，
每個系所／通識領域取一門；沒有領域時不分散。文字向量模式只列相似度大於 0 的課。

產物依穩定課號與內容雜湊對應；目錄版本不符或起點向量過期時回報資料未備妥，可由使用者切回共同用詞。
卡片的共同標籤為兩門課的實際標籤交集，並非神經網路內部的貢獻解釋。兩種數值不在相同尺度上，
不能用餘弦數值的絕對高低證明文字向量推薦更好。此功能不改變自動排課，也不寫互動事件。

（2026-11-23 起「共同用詞」已停用，見下節。）

### 三種相近程度（2026-11-24，ADR-035，取代下方的主題門檻）

「從一門課出發」改為課名、課程說明、課程主題三個向量（OpenAI text-embedding-3-large、512 維，離線先算好）各算
cosine，取兩邊都有的欄位的平均，≥ 0.52 才列出（2026-11-27 使用者決定由 0.55 下調）。主題文字只放主題類標籤（工具軟體、上課方式不放）。本學期課程表
沒有的已修課用修課紀錄的課名算課名向量，只比課名。不計入畢業學分的課（體育、國防科技、班級活動）、全校共同必修
（中文思辨與表達、大學基礎／精進英文的課名前綴，加上核心必修 `GEG2000`／`GEK2000`，與通識畢業認列的「基礎必修」
同一套辨識）與實習課不當起點也不推薦；起點選單依課名排序（英文 A～Z、中文依筆畫），預設取第一門。

門檻依 11 個帳號（263 門起點課）試算與各分數區間抽樣決定：0.30～0.40 幾乎都推得出課但大多不相干；0.55 推出 484 門次、
90 門起點沒有結果（34%）；0.60 推出 210 門次、159 門起點沒有結果。門檻數值沒有使用者研究支持。

### 主題門檻（2026-11-23，ADR-033，已由 ADR-035 取代）

D1249697 逐課檢查（`docs/CHANGE_REPORTS/2026-11-23-explore-page-audit-D1249697.md`）發現：
「共同用詞」沒有下限，靠「網站」「理學」這類片段湊滿 5 門；「語意相似」七成靠一個泛用標籤
（Python、系統設計、互動設計）入選。改為：

**從一門課出發**（只剩一種比較方式）

- 分數＝文字向量 cosine × 0.7 ＋ 標籤 soft cosine × 0.3（不變）。
- 入選條件：
  1. 至少一個兩門課**都有的主題標籤**。不算主題的標籤（`server/src/skills/explorationTagGate.js`）：
     - 工具軟體：標籤目錄「具名軟體」子類，加上 Microsoft Teams；
     - 上課方式：「課程活動與評量」「學習階段與課程情境」兩個主類，加上手列的
       互動學習、實作、實驗課程、實驗技能、工程技術、PPT、教育、小組討論、科技、科技教育、職場技能、人文藝術；
     - 太常見：`crossCourseMatchEligible=false`（Python、機器學習、資料分析……）。
  2. 分數 ≥ 0.40；若相同的主題標籤**全是籠統標籤**（出現在 ≥ 13 個系所，約前 10%），分數 ≥ 0.45。
- 不足 5 門就少列，一門都沒有就顯示「找不到主題相同、內容也夠相近的課」，不拿不相干的課湊數。
- 起點：0 學分課（班級活動、微積分實習課）、沒有文字向量、沒有主題標籤的已修課不能當起點。
- 卡片的「兩門課都有的主題」只列入選依據的主題標籤。

**依你的修課與興趣**

- 至少一個和使用者向量**完全相同**的標籤（太常見的可以，工具軟體與上課方式不行）；只靠相近標籤配到的課不列。
- 理由標籤中，使用者本來就有的課程標籤一律標成完全相同，並至少列出一個入選依據的標籤。

Persona 試算（11 個帳號，2026-11-23 資料）：從一門課出發推出 1478 → 311 門次；推不出任何課的起點變多
（例：D0009004 3 → 18、D0009010 3 → 20）。修課輪廓模式 11 個帳號中只有 3 個各換掉一門（只靠相近標籤的課）。
門檻數值是依這批試算人工挑選的，沒有使用者研究支持。

## 目前程式差距

目前 `server/src/skills/scheduler.js` 已有：

- 學分上下限。
- 封鎖時段。
- 早課/晚課限制。
- 必選課。
- 貪婪排課。
- 簡單補學分。

- 關注/加選分離。
- 多方案輸出。
- 必修與重補修優先規則。
- 必修收斂到班別（必修不得換班）。
- 核心選修與修課路徑解析。
- 系外選修認列條件。
- 學期學分與畢業學分分離。
- 涼課評分改用結構化評價（`Course_Reviews`），取代課程描述關鍵字（見「涼度評分與評價覆蓋率」）。
- 8 個內容偏好改為軟性加分並附訊號可靠度警告，取代硬性排除（roadmap #3，見「內容偏好評分與訊號可靠度警告」）。
- roadmap #21 的正式 `hard`／`soft` constraint schema（`weight`／`relaxable`／`source`／`confidence` 欄位）、與方案產生器分離的獨立 validator、opt-in 放寬階梯、結構化 conflict set，見「Hard/Soft Constraint Schema（Roadmap #21）」。
- 評價分數的 per-user 加權方向：`preferenceProfile` 三軸帶號，同一涼度分數對挑戰難課的使用者與涼課優先的使用者給相反符合度（見「Per-user 加權方向（Roadmap #5B）」）。
- Roadmap #7 的版本化個人化 scorer：連續權重已接進單門課排序，並以動態、有限的比較策略取代固定五個 variant。

仍需補強：

- 數位課程畢業門檻。
- `has_midterm`／`has_group_project`／`grading_scheme`／`language` 課程欄位仍不存在；8 個內容偏好因此仍以描述關鍵字軟性計分（見「內容偏好評分與訊號可靠度警告」），欄位化需要對共用 MySQL 做 `ALTER TABLE`，屬需與組員協調的 D 類 rollout，不在 roadmap #3 範圍內。
- roadmap #21 的先修／共修（prerequisite/co-requisite）強制執行：schema 已定義這個層級（`enforced:false`），但完全沒有資料來源可查（無先修表），validator 誠實回報 `unchecked`，不強制執行；資料模型屬 roadmap #8，尚未開始。
- 通識基礎 16 學分的完整對照（目前只實作「不計畢業學分」的那 3 學分）。
- 核心選修 12 學分的達成度追蹤（目前只做到分類與優先度，未累計缺口）。

### 個人化量測：同一把尺的 baseline 與 A/B（Roadmap #36）

離線實驗 `server/src/skills/personalizationExperiment.js` 固定 candidate set、term、seed、
timeout 與 hard constraints，建立三個條件：B0 移除所有個人化輸入、B1 保留表單偏好但停用
learned preference、P 使用正式學習管線產生的權重。三者都用 `personalizationMetrics.js` 以
baseline 使用者的 `buildPreferenceProfile()` 與 `evaluatePreference()` 重新計算 utility，
避免「生成時一把尺、驗收時另一把尺」。

每個方案都經 `validateScheduleAgainstConstraints()`；任何偏好造成的課程集合或排序變化，
都必須同時回報學分、上課天數、早課數、評價覆蓋率、Jaccard distance、Kendall tau 與安全結果。
資料不足的 persona 不套用 learned weights，並且仍會產生可重現的 B1/P 對照；這是 cold-start
邊界，不把缺資料包裝成個人化效果。


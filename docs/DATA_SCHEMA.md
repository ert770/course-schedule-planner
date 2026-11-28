# Data Schema

目前後端主要課程資料來源為 MySQL database `defaultdb`。`server/data/*.json` 仍保留給 demo 登入與已儲存課表。Raw Chat 不再使用 JSON；舊 `chat_history.json` 只等待經確認的清理，不是 runtime 資料源。

## 未設定 `DB_*` 時的行為

`courses` 與 `reviews` **只存在於 MySQL**——種子資料已於 2026-08-02 移除，
`server/data/` 沒有對應的 JSON 檔。未設定 `DB_HOST` / `DB_USER` / `DB_NAME` 時，
`database.js` 會**丟出明確錯誤**，而不是回傳空陣列。

先前的行為是靜默回傳 `[]`（檔案根本不存在），排課因此回報「找不到符合條件的候選課程」
——看起來像篩選條件太嚴，實際上是資料庫沒接上。這是最難查的一種失敗。

`user_preferences` 不在此限：它有合法的本機 demo 資料，未接資料庫時仍可運作。

## MySQL Tables

SQL 查詢必須使用真實表名與欄位名稱，並用反引號包住大小寫或特殊字元欄位。

### #33 Privacy foundation

分析與聊天表只使用 `subject_id = "v1:" + HMAC-SHA-256(ANALYTICS_ID_SECRET, canonicalId)`，
不存學號，且刻意不對 `User_Profiles` 建 FK。HMAC secret 只存在環境／密鑰管理系統。

| Table | 主要欄位 | 用途 |
| --- | --- | --- |
| `Privacy_Subject_State` | `subject_id`, `last_active_at`, `service_withdrawn_at` | 保存期限與撤回狀態 |
| `Privacy_Consents` | `recorded_sequence`, `consent_id`, `subject_id`, `purpose`, `granted`, `policy_version`, `decided_at`, `source`, `request_id` | append-only 同意決定；sequence 決定同毫秒寫入的先後。`source` 目前有 `privacy_center`（使用者在隱私中心的決定）、`demo_seed`（三位 demo persona）、`persona_seed`（測試人物 9001～9010，由 `personaConsentSeed.js` 寫入）、`ab_test` |
| `Privacy_Audit_Log` | `audit_id`, `subject_id`, `action`, `resource_type`, `outcome`, `request_id`, `occurred_at`, `metadata_json` | 不含 payload 的稽核紀錄 |
| `Privacy_Data_Requests` | `request_id`, `subject_id`, `request_type`, `token_hash`, `expires_at`, `completed_at`, `status` | 短效、單次刪除確認；只存 token hash |
| `Chat_Messages` | `message_id`, `subject_id`, `role`, `ciphertext`, `iv`, `auth_tag`, `key_version`, `created_at`, `expires_at` | AES-256-GCM Raw Chat，30 天到期 |
| `Interaction_Events` | `event_id`, `subject_id`, `event_type`, `occurred_at`, `expires_at`, `idempotency_key`, `catalog_course_code`, `section_id`, `plan_id`, `variant_id`, `source`, `feedback_reason`, `rating`, `interest_feedback_json`, `exposure_json`, `tag_interest_snapshot_json` | Roadmap #2 原始互動與 Roadmap #43 當下標籤快照，180 天到期 |
| `Learned_Tag_Interests` | `subject_id`, `model_version`, `catalog_version`, `eligibility_version`, `prior_signature`, `profile_json`, `computed_at`, `expires_at` | Roadmap #43 可重算的使用者標籤興趣快取，180 天到期 |
| `Course_Neighbor_Builds` | `build_id`, `model_version`, `computed_at`, `contributor_count`, `real_contributor_count`, `eligible_real_contributor_count`, `neighbor_pair_count`, `gate_met`, `settings_json` | 協同過濾共現表的建立紀錄（2026-10-14 階段 7，migration 009）；只保留最新一次 |
| `Course_Neighbors` | `build_id`, `course_code`, `neighbor_code`, `similarity`, `co_count` | 每門課最相近的前 20 門（item-item）；只含共現 ≥ 3 人的配對；不含 subject 或學號 |

`ciphertext`、每筆獨立 96-bit `iv` 與 `auth_tag` 缺一不可；解密驗證失敗必須拒絕資料，
不得回傳部分內容。`key_version` 讓未來金鑰輪替可辨識資料使用哪一版金鑰。

四種 `purpose`：`service_processing`（必要）、`personalization_learning`（可選）、
`collaborative_learning`（可選，2026-10-14 新增；以 `personalization_learning` 為前提）、
`aggregate_research`（可選）。`purpose` 是 `VARCHAR(64)`，新增用途不需改表。#2 寫 interaction event 前必須檢查第二項，並將 #29 envelope
中的 canonical `userId` 換成 `subject_id`；不得將兩者一起持久化。

### `Interaction_Events`（Roadmap #2）

`server/migrations/003_interaction-events.up.sql`，由
`server/scripts/interactionEventsMigration.js` 套用（dry-run 為預設，`--apply` 另需
`--confirm-shared-mysql`）。

- **沒有任何學號欄位。** 只存 `subject_id`，與其他隱私表一致。
- `(subject_id, idempotency_key)` 為 UNIQUE：去重不只靠應用層純邏輯，並行請求擠過
  「檢查」與「寫入」之間的空隙時由資料庫擋下。
- `expires_at` = `occurred_at` + `PRIVACY_RETENTION.interactionEventDays`（180 天），
  由 `npm run cleanup:privacy` 一併清理。
- `exposure_json` 存 `surface`／`trigger`／ordered `candidateSet`／`displayedSet`。
- `tag_interest_snapshot_json` 由 server 依事件當時的課程 `rag_tag`、標籤目錄版本與該使用者必修 scope 產生；client 不得送入或覆寫。它保存 raw tag、可學習 canonical tag IDs、分類路徑與跨課配對資格。所有必修課都不提供興趣證據；已解析的 scope 用來區分本人必修與其他班級必修，scope 未解析時 fail closed。
- `rating` 只用於 `course_rated`（1～5）；`interest_feedback_json` 只用於 `interest_exploration_feedback` 與 `history_course_feedback`，保存回應類型與使用者明確選取的 canonical tag IDs（後者恆為空陣列）。兩者與 server 產生的標籤快照一起保留，讓匯出、冪等比較與重算可重現。
- 舊事件沒有標籤快照時不回頭依今天的目錄猜測；它們仍是 v2 等既有用途的事件，但不會進入 rag-tag 興趣重算。
- 歷史修課回饋（2026-10-14 起）使用 `history_course_feedback`，`source` 為 `history_review`，回應為 `liked`／`neutral`／`disliked`，針對使用者本人已通過的選修／通識／系外選修（伺服器依修課歷史核對）。不需改表：`event_type`、`source` 皆為 `VARCHAR(32)`，回應存在 `interest_feedback_json`。
- 當期無班次的歷史修課回饋以 `catalog_course_code` 辨識課程，`section_id` 為 `NULL`，不建立班次標籤快照。
- 初始探索事件使用 `interest_exploration_feedback`。新版 `paired_interested` 每門勾選課程一筆，`canonicalTagIds` 放 1～2 個伺服器驗證的代表標籤，快照保留 `feedbackResponse`，讓 S_tag 重算時對每個代表標籤各加 `+1` 後再套衰減。同題的兩門課各自保存。舊 `interested`／`not_interested`／`learn_more` 沿用原持久化與計分方式。`course_rated` 只把 4～5 分視為正向訊號，低分本身不推定為主題反感。
- `model_version` 與 `profile_schema_version` 由 server 當下的版本填入，不接受呼叫端宣告。
- **Roadmap #31**：`academic_year`／`semester` 從這輪起不再只是來源標記，也是
  `preferenceLearning.js` 時間衰減的**實質輸入**——`learnPreferenceWeights()` 用它們
  判定一筆事件是否屬於舊學期並降權（見下方 `Learned_Preference_Weights` 的說明）。

### `Course_Neighbor_Builds`、`Course_Neighbors`（協同過濾階段 7）

課程共現表，由 `server/src/services/courseNeighborService.js` 建立（migration `009_course-neighbors`，
`npm run migrate:course-neighbors`，預設 dry-run）。

- **貢獻者**：現行政策下同時同意 `personalization_learning` 與 `collaborative_learning`、未撤回服務的人。
  正式表只用真人（最後一次 `collaborative_learning` 同意來源為 `privacy_center`）；Persona／demo 只能在
  `npm run cf:build-neighbors -- --include-simulated` 的 dry-run 加入。
- **內容**：只有課號、相似度與共現人數；共現少於 3 人的配對不保留。學號只在建表時讀修課歷史用，不寫入。
- **重建**：伺服器每 24 小時整張重建（新 build 寫入後刪除舊 build，列由外鍵 `ON DELETE CASCADE` 一併刪除）；
  有人撤回 `collaborative_learning` 時提前重建。`CF_INTEREST_MODE=off` 時不重建。
- `Course_Neighbor_Builds.gate_met`：構想 4.6 的啟用門檻（真人 ≥ 15、每人有效互動 ≥ 3、共現 ≥ 3）是否達到。
- **階段 8 模擬共現表**（2026-10-15）：Persona 專用、只在伺服器記憶體，**不寫入這兩張表**，也沒有新欄位；
  見 `SCHEDULING_LOGIC.md` 的「階段 8 模擬演練」。

### `Learned_Tag_Interests`（Roadmap #43 階段 3）

`server/migrations/008_tag-interest-profile.up.sql`，由
`server/scripts/tagInterestMigration.js` 套用（預設 dry-run；shared MySQL 寫入須同時指定
`--apply --confirm-shared-mysql`）。`subject_id` 是對 `Privacy_Subject_State` 的 FK，表中
每個 subject 一列，存可重算的 profile JSON，不存學號。

- `Interaction_Events.tag_interest_snapshot_json` 是 rag-tag 興趣事件的來源快照；它跟原事件一同寫入、冪等及套用 180 天保存期限，分類目錄改版不會改寫新事件的標籤對應。
- `profile_json` 保存稀疏的 `categoryInterests`、`tagInterests`、正負證據、先驗、分數、來源與版本。它是快取，不是唯一真相；重算以互動事件快照和使用者明確偏好為準。
- `tag_score = (κ × p₀ + P − N) / (κ + P + N)`；目前原型 `κ=2`。只對精確對應的明確標籤偏好建立 tag prior；廣泛主分類／子分類只保留在 `categoryInterests`，不展開成底下所有標籤。2026-11-20 起另有一條依 ID 的來源：`preferences_json.values.interestSelections`（見 `user_preferences` 一節）每一筆的 `categoryId` 進 `categoryInterests`（仍不展開），使用者明確選的 `tagIds` 合併去重後得到 `p₀ = 1`，`tagPriors` 的該筆帶 `source: 'selection'`。只接受目錄裡存在、屬於所選分類、而且同時可學習與可跨課配對的標籤；不合格的項目被忽略。有負向證據時 `p₀ = 1` 不代表 `tag_score = 1`（例如 `N = 1` 時約為 0.333）。**例外（ADR-026）**：`categoryId` 為人工策畫選項 `curated_ai` 時，標籤對照它的人工清單，清單內的 `too_common` 標籤（人工智慧、機器學習）也建立先驗；`categoryInterests` 記成目錄的「資訊與計算／AI」子類別。這類先驗與對應的 `tagInterests` 項目帶 `selectionScoringExempt: true`，`scoreCourseTagInterest()` 對這位使用者把該標籤算進可配對標籤（目錄不允許跨課配對也一樣）；沒選的使用者計分不變，行為學習仍然不學 `too_common` 標籤。
- `P`、`N` 是每筆事件先乘 120 天半衰期與舊學期 `0.5` 折減，再把總權重平均分給事件快照中的合格標籤。required scope 未解析時，分類為必修的課程 fail closed，不更新興趣。
- 新課程興趣分只平均 `crossCourseMatchEligible=true` 的標籤。課程只有單課標籤時沒有跨課興趣分；該標籤仍可保留在個人興趣證據與課程內解釋。
- `expires_at` 沿用 180 天保存規則，`npm run cleanup:privacy` 同時清理到期標籤興趣快取；撤回 `personalization_learning`、重設個人化、刪除帳號與本人匯出都涵蓋此 profile。

### `Learned_Preference_Weights`（Roadmap #30）

`server/migrations/006_learned-preference-weights.up.sql`，由
`server/scripts/learnedWeightsMigration.js` 套用（同一套 dry-run／`--apply
--confirm-shared-mysql` 契約）。`subject_id` 對 `Privacy_Subject_State` 的 FK
與命名慣例都與 `Interaction_Events` 一致。

- **`subject_id` 是主鍵，不是外鍵欄位——一個使用者一列。** 這張表存的是
  **推導狀態**，不是像 `Interaction_Events` 那樣的事實紀錄：重算永遠整列覆寫
  （`INSERT ... ON DUPLICATE KEY UPDATE`），不保留歷史版本。真正的事實來源是
  互動事件本身，這裡的權重永遠可以從那裡重新推導——保留多版本歷史只會製造
  第二個要保持同步的真相來源。
- `interest_weight`／`compact_weight`／`easy_weight`：`DECIMAL(4,3)`，範圍
  `[0, 1]`，是**無號的學習強度**，不是排課要用的最終權重——`sufficiency_status`
  為 `insufficient` 時，這三個值等於使用者當時的顯式設定，不是半調子的學習值。
  **Roadmap #5B 起，`scheduler.js` 會讀取它們**（經
  `getSchedulingPreferenceWeights()` 與 `computeLearnedBoosts()` 換算成「超出
  顯式基準的部分」），但只用在方案層的 `evaluatePreference()`；方向仍然由
  `User_Profiles.preference_tags` 的 `#涼課優先`／`#挑戰難課` 決定，這三個欄位
  本身**不儲存也不需要儲存方向**（見下方 Roadmap #5B 更新）。
- `sufficiency_status`：`sufficient`／`insufficient`／不落地（未同意時整批不寫，
  與 `Interaction_Events` 同一個 consent-first 原則）。`usable_event_count`／
  `required_event_count` 讓「還差多少」可以直接查表回答，不必重新跑一次推導。
- `evidence_json`：`{ interest: [...], compact: [...], easy: [...] }`，每筆
  `{ ruleId, eventId, occurredAt, decay }`——每個非零權重都指得回是哪些事件、
  依哪條規則、以多少衰減係數算出來的（見 `server/src/skills/preferenceLearning.js`）。
- `expires_at` 沿用 `PRIVACY_RETENTION.interactionEventDays`（180 天）的語意，
  由 `npm run cleanup:privacy` 與 `Interaction_Events`、Raw Chat 一起清理。
- 刪除／匯出路徑已接上 `#33`：`DELETE /api/privacy/data` 會一併刪這張表，
  `GET /api/privacy/export` 的 `data.learnedPreferenceWeights` 會帶出目前存的
  那一列（從未算過則為 `null`，如實回報，不是空物件）。

**Roadmap #31 更新**：

- `model_version` 從這輪起是 `preference-learning-v2`（`#30` 留下的舊列是
  `v1`）——`foldAxis()` 的折疊公式改寫、加上時間衰減，語意已經不同，
  舊版本號的列在下一次讀取時會被視為過期並自動重算，**不需要 backfill 腳本**。
- `preferenceLearningService.js` 新增 `resetPersonalization()`：清空這張表的
  對應列**與** `Interaction_Events` 裡這個 subject 的全部事件，`User_Profiles`
  完全不受影響。連事件一起刪是刻意的——權重是事件的純推導，只刪推導出的
  那一列，下一次讀取（見下方過期判定）會用一模一樣的事件重新算出一模一樣的
  值，一個會自己復原的「重設」不成立。接進 `DELETE /api/privacy/personalization`
  與 `PUT /api/privacy/consents`（`personalization_learning` 從 true 改 false
  時自動觸發，等同硬性暫停）。
- 新增 `getPersonalizationSource()`：**已存 + 精確過期判定**，不是每次讀取都
  重算。已存列滿足以下任一條件就視為過期並在讀取時重算並覆寫：從沒算過、
  `model_version` 不是現行版本、有比 `computed_at` 新的事件、或 `computed_at`
  超過一天沒更新（純時間衰減即使沒有新事件也會讓結果隨時間改變，一天遠低於
  120 天半衰期，成本可忽略）。回傳 `source: no-consent|insufficient|explicit|learned`
  與 `appliedToScheduling`（見下一點）。
- **本輪不需要新的 migration。** 三個理由：(1) 學期戳記本來就在
  `Interaction_Events.academic_year`／`semester`，不需另外加欄位；(2) 衰減
  metadata（半衰期、有效樣本數等）只在讀取時計算，不持久化，唯一持久化的
  形狀變化是 `evidence_json` 多了 `decay` 欄位，那是 `JSON` 欄位可以直接容納；
  (3) 不需要「暫停」欄位，因為暫停就是 `Privacy_Consents` 裡的
  `personalization_learning` 那一列——它本來就有完整歷史與稽核，不需要另建
  狀態機。
- **`appliedToScheduling` 從 Roadmap #5B（2026-09-05）起恆為 `true`**：
  Roadmap #7 起，`scheduler.js` 的方案比較與單一門課排序都讀取這組權重。
  排課輸出與曝光事件會保存 `personalized-scoring-v1` policy 快照，以便回放。
- **時間衰減在今天的真實資料上是數學上的 no-op**：實測全部 92 筆互動事件
  都在 4 天內、全部標記 114 學年下學期（即當前學期），衰減係數 > 0.977、
  學期係數恆為 1，權重到小數第三位完全不變。半衰期與跨學期降權的邏輯已用
  合成事件驗證過（見 `server/test/preferenceLearning.test.js` 的 PL11–PL17），
  只是還沒有真實資料能顯出差異。

**Roadmap #5B 更新**：

- **方向來自 `User_Profiles.preference_tags`，不是這張表。** 新增兩個互斥標籤
  `#涼課優先`（`preferEasyCourses`，`#5A` 起就被排課引擎讀取但先前無 UI／儲存
  路徑可設定）與 `#挑戰難課`（`preferChallengingCourses`，全新）——見
  `server/src/data/preferenceTags.js`。事件 schema 的退課原因只有 `workload`
  （太重），沒有任何欄位能表達「太簡單、我要更難」，方向因此**只能宣告，
  不能從行為推論**。
- **`easy_weight` 只提供強度，不提供方向。** 排課端用
  `computeLearnedBoosts(storedWeights, explicitProfile)`
  （`server/src/skills/preferenceLearning.js`）換算成「學到的值超出顯式基準的
  部分」，恆 `>= 0`；`scheduler.js` 的 `axisWeight(方向, boost)` 再乘上顯式方向
  的正負號。**不能直接拿 `easy_weight` 原值當強度**——`foldAxis()`
  （`#30`）把輸出下限釘在顯式先驗，對已經勾了集中排課的使用者
  `compact_weight` 恆為 `1`，若排課端誤用原值會讓這類使用者在功能上線當天
  無證據地被加重權重。
- 本輪同樣**不需要 migration**：`easy_weight` 欄位的型別與範圍都沒變，
  它一直都是 `[0,1]` 的無號值，只是消費端（`scheduler.js`）多讀了它一次。

### `Courses`

| Column | Type | API mapping |
| --- | --- | --- |
| `course_id` | varchar(45) | `course.courseId`, `course.code` |
| `name` | varchar(45) | `course.name` |
| `credits` | decimal(3,1) | `course.credits` |
| `type` | varchar(45) | `course.category`, `course.type`（見「必修的意義」） |
| `dept` | varchar(45) | `course.department`，實際存的是**班級名稱**（見 `docs/DEPARTMENT_MAPPING.md`） |
| `subid3` | varchar(45) | `course.catalogCourseCode`，**真正的課號**（見下方說明） |

`Courses.type` 仍只有 `必修`／`選修`；`course.category` 是分類流程的衍生值，不等同
資料庫原始欄位。通識衍生欄位如下：

`Courses.dept` 的 562 個現行相異值由 `courseScope.parseClassName()` 解析。一般系所班級
為 A 類；71 個非系所班級由 `server/src/data/classKindCatalog.js` 明確列為 B～F 類；
另有 8 個不符合一般語法的 A 類專班／學位學程使用同檔案的明確對照。這些都是
應用程式衍生資料，未修改 MySQL schema。

| 應用程式欄位 | 型別 | 說明 |
| --- | --- | --- |
| `classGroup` | `A`～`F` \| null | 班級分組；未收錄的新名稱為 `null` |
| `classKind` | string | 結構化班級種類；未收錄時為 `unclassified` |
| `eligibility` | `eligible` \| `ineligible` \| `unknown` | 對目前學生的班級適用資格 |
| `eligibilityReason` | string | 判定或未知的可讀原因 |

| `eligibilitySource` | string | 判定套用的規則代號；B～F 依 2026-09-18 確認的規則判定時為 `class-catalog:owner-confirmed-2026-09-18`，沒有規則或資料不足時為 `class-catalog:unconfirmed-rules` |

`eligibility` 不代表學分是否可計入畢業。B～F 類依 roadmap #13C／#13D 的規則（專案負責人
2026-09-18 口頭確認，見 `docs/DEPARTMENT_MAPPING.md`）判定為 `eligible`／`ineligible`，
沒有規則的班級（`進修英班`、`大二進修英班`）或學生資料不足時為 `unknown`；
系外選修畢業認列仍由 `outsideElective` 獨立判定。

| 應用程式欄位 | 型別 | 說明 |
| --- | --- | --- |
| `generalEducationDomain` | string \| null | 111 以前的舊領域、112～114 的四領域；115 起因不分領域而為 `null` |
| `generalEducationRuleVersion` | string | `through-111`、`112-114` 或 `from-115` |
| `generalEducationRecognitionType` | string | `direct` 或 `cross_college` |
| `classificationReference` | string | 逢甲大學官方分類或認抵來源網址 |

114-2 直接通識課以 `Courses.dept` 的四個官方領域名稱分類；三門跨院認抵課以
`catalogCourseCode` 的正式對照表分類。不得只看 `GE*` 課號前綴。完整歷史畢業認列、
入學年度與認抵學分上限屬 roadmap #23，不由課程物件自行推導。

#### `course_id` 不是課程識別碼，`subid3` 才是

`course_id` 是「班級 + 課程」的組合，同一門課在不同班級有不同的 `course_id`：

| `course_id` | `subid3` | 課名 | 班級 | 教師 |
| --- | --- | --- | --- | --- |
| `CE07131-28010` | `IECS3002` | 計算機演算法 | 資訊三甲 | 許芳榮 |
| `CE07132-28010` | `IECS3002` | 計算機演算法 | 資訊三乙 | 黃秀芬 |
| `CE07133-28010` | `IECS3002` | 計算機演算法 | 資訊三丙 | 黃秀芬 |
| `CE07134-28010` | `IECS3002` | 計算機演算法 | 資訊三丁 | 許懷中 |

**判斷「是否為同一門課」必須用 `subid3`。** `subid3` 是 MySQL schema 的實體欄位名；
`database.js` 映射成應用程式與 API 的 `course.catalogCourseCode`，不輸出 `course.subid3`
alias。一門課可能由不同老師開在不同班次，學生只能選一個；用 `course_id` 或
`section_id` 比對會讓同一門課的多個班次同時排進課表。

`subid3` 的 `P` 後綴代表實習（`MATH1005P` 對應正課 `MATH1005`），兩者是不同課號、本來就該一起修（路線圖 `#15`，排課引擎的配對與原子排入邏輯見 `docs/SCHEDULING_LOGIC.md` 的「共同必修」一節）。

**已用真實 MySQL 資料驗證過的例外清單**（2026-08-20，重現 2026-08-05 稽核、15 天內數字零漂移）：全庫 3086 筆課程、2004 個相異 `subid3`；422 筆零學分課程中 187 筆以 `P` 結尾（大小寫敏感，全庫無小寫 `p`），46 個相異 `subid3` 以 `P` 結尾（跨所有學分區間）。已知例外：

| `subid3` | 課名 | 學分 | 例外原因 |
| --- | --- | --- | --- |
| `BUS1121P` | 統籌科目實習(二) | 0 | 全庫查無對應正課 `BUS1121` |
| `HY2073P` | 水質分析實驗 | 0 | 全庫查無對應正課 `HY2073` |
| `LAND2012P` | 測量平差實習 | **1.0**（非 0） | 正課 `LAND2012`（2.0 學分）存在且配對正確，但配對規則若加上「學分必須為 0」會漏掉這筆 |
| `MKT2020P` | （行銷相關實習） | 0 | 正課 `MKT2020` 存在，但兩者 `dept` 完全不重疊（合班命名差異）；配對規則不得用 `dept` 做交叉驗證 |

零學分且課名含「實習」／「實驗」但不以 `P` 結尾的課程：**0 筆**——`P` 後綴慣例在「有沒有漏標」這個方向上完全可靠。

#### 必修的意義

`type = '必修'` 是「**某個班級**的必修」，不是「**這位學生**的必修」。全校 2094 筆必修 section 分屬不同系所與年級，判定方式見 `docs/SCHEDULING_LOGIC.md` 的「必修範圍」。

### `Course_Sections`

每一筆 section 會被後端視為一門可排課項目。

| Column | Type | API mapping |
| --- | --- | --- |
| `section_id` | int | `course.id`, `course.sectionId` |
| `course_id` | varchar(45) | join `Courses.course_id` |
| `teacher` | varchar(45) | `course.instructor`, `course.teacher` |
| `room` | varchar(45) | `course.location`（`room`／`syllabus` 別名已於 2026-09-10 移除，全專案 grep 確認零消費者） |
| `time_str` | text | `course.timeStr`、`course.timeBlocks`，以及 `dayOfWeek` / `startPeriod` / `endPeriod` |
| `time_bitmask` | varchar(64) | `course.timeBitmask`，僅在 `time_str` 無法解析時作為後備 |
| `year` | int | `course.year` |
| `semester` | varchar(45) | `course.semester` |
| `current_amount` | int | `course.currentAmount` |
| `limit_amount` | smallint unsigned NULL | `course.capacity`；2026-09-10 前恆為 `null`（欄位不存在），組員新增後接上讀取，全庫目前仍 100% NULL（資料尚未登錄，非「確認額滿」） |
| `rag_context` | text | `course.description` |
| `rag_tag` | json | `course.ragTag` |
| `selection_code` | varchar(4) | `course.selectionCode` |
| `has_midterm` | tinyint NULL | `course.hasMidterm`；三態布林，`null`＝尚未登錄，不得當 `false` |
| `has_final` | tinyint NULL | `course.hasFinalExam`；三態布林 |
| `has_teamwork` | tinyint NULL | `course.hasTeamwork`；三態布林 |
| `has_presentation` | tinyint NULL | `course.hasPresentation`；三態布林 |
| `is_english_taught` | tinyint NULL | `course.isEnglishTaught`；三態布林 |
| `assessment_summary` | json NULL | `course.assessmentSummary`；格式未知，原樣帶出不強加結構 |

`has_midterm`／`has_final`／`has_teamwork`／`has_presentation`／`is_english_taught`／
`assessment_summary`／`limit_amount` 是組員 2026-09-10 新增到共用 MySQL 的欄位，
本專案接上讀取路徑但**未執行 DDL**。全庫目前 100% NULL；`CONTENT_PREFERENCE_RULES`
的 `noMidterm`／`noGroupReport`／`englishTaught` 已改為優先信任這些欄位、缺席時才退回
關鍵字比對（見 `docs/SCHEDULING_LOGIC.md`），資料補齊後自動生效，不需要再改程式。

### `Course_Reviews`

課程評價存放於 `Course_Reviews`，並透過 `selection_code` 對應到 `Course_Sections.selection_code`。
API 回傳的 `review.courseId` 是 join 後的 `Course_Sections.section_id`，不是課程主檔的 `Courses.course_id`。

| Column | Type | API mapping |
| --- | --- | --- |
| `Reviews_id` | int | `review.id` |
| `selection_code` | varchar(4) | `review.selectionCode`, join `Course_Sections.selection_code` |
| `Reviews_tags` | text | `review.keywords[]` |
| `Review_content` | text | `review.summary` |
| `sweetness` | int | `review.sweetness` |
| `coolness` | int | `review.coolness` |
| `workload` | int | `review.workload`, `review.difficultyRating` |
| `value` | int | `review.value` |
| `overall` | int | `review.overall`, `review.recommendScore` |
| `review_count` | int | `review.reviewCount` |
| `source` | varchar | `review.source` |
| `url` | text | `review.url` |
| `scraped_at` | datetime | `review.createdAt` |

情緒判定由 `overall` 推導：4 分以上為 positive，2 分以下為 negative，其餘為 neutral。

**實測現況（2026-08-17）**：`Course_Reviews` 共 181 列，對應 `Course_Sections` 3560 個 section
（覆蓋率 5.1%）。五個評分欄位（`sweetness`／`coolness`／`workload`／`overall`／`value`）0 個 null，
值域皆 1–5。`review_count` 落在 4–8、平均 5.40，總計 977 則評論。181 列**全部**是 114-下學期、
**全部**是「選修」（0 筆必修）。這批資料供排課引擎的涼度評分使用，見
`docs/SCHEDULING_LOGIC.md` 的「涼度評分與評價覆蓋率」與 `server/src/skills/courseReviewStats.js`。

**`Reviews_tags` 不得用來推導課程屬性欄位**：這是 Dcard 式的自由標籤，314 個相異值、長尾雜訊
（例如「教室很熱」「追星必備」「不用每次都出現」），不是結構化的課程性質。`has_midterm`
等 7 個評量特徵欄位已於 2026-09-10 由組員新增到 `Course_Sections`（見上方欄位表），
不必再從 `Reviews_tags` 猜測填入——曾經考慮過這個做法，因標籤雜訊過高而否決。

### `User_Profiles`

| Column | Type | API mapping |
| --- | --- | --- |
| `user_id` | int | 既有 MySQL 內部鍵；migration 前的資料庫邊界相容欄位，不是 API canonical ID |
| `student_id` | varchar(32), UNIQUE | `profile.userId`、`profile.studentId`；canonical ID（migration 目標欄位） |
| `department` | varchar(45) | `profile.department`（見下方說明） |
| `grade_level` | int | `profile.gradeLevel` |
| `name` | varchar(50) | `profile.displayName`；2026-09-10 接上，取代原本 `users.json.name`（已刪除，見下方） |
| `class_name` | varchar(45) | `profile.className`；**已完成**（見下方「`className`（班別）」，不再有 `users.json` 後備） |
| `profile_schema_version` | int | 只有寫入路徑會用（`updateMysqlUserPreference()`，且需欄位存在）；目前版本 `1`。讀取端的 `storedSchemaVersion` 已隨 v0 相容層於 2026-09-13 移除。migration 目標欄位，DDL 未套用 |
| `preference_tags` | json | `profile.preferenceTags`, `profile.preferredCategories` |
| `avoid_time` | json | `profile.blockedPeriods`（見下方說明） |
| `completed_courses` | json | **已停用**。本專案不再讀寫；歷史修課唯一來源為 `User_Course_History` |
| `max_credits` | int | `profile.targetCreditsMax` |
| `min_credits` / `target_credits_min` / `target_credits_max` | tinyint unsigned NULL | **零消費者**（2026-09-10 grep 確認）。三欄疑似複製自已放棄的舊 SQLite 設計（`server/src/db/schema.sql`），預設值 15／22 與現行校規常數 12／25 不一致。`profile.targetCreditsMin` 實際上不讀這些欄位，由 `resolveMinCredits(grade_level)`（`server/src/data/creditPolicy.js`）當場算出：四年級以上為 9、其餘為 12 |
| `admission_year` | smallint unsigned NULL | `profile.admissionYear`；入學學年度（民國），決定套用哪一版畢業規則（roadmap #23）。`NULL` 代表未知，此時 `resolveGraduationRule()` 退回最新版本並標示 `appliedFallbackVersion`。Migration 為 `005_admission-year`，執行方式見下方 |

`student_id` 與 `profile_schema_version` 的 DDL 與安全 migration 已備妥，
但 shared MySQL 尚未套用；必須先取得組員協調確認。程式會偵測欄位是否存在，
因此 rollout 前仍可讀既有資料列，rollout 後改以 `student_id` 查詢。
`class_name`、`name` 與 `admission_year` 已存在於 shared MySQL。

**選用欄位的偵測方式**：`database.js` 對 `class_name`、`profile_schema_version`、
`student_id`、`admission_year` 各有一支 `has...Column()`，用 `SHOW COLUMNS` 查一次並快取，
查詢失敗一律退回 `false`。欄位不存在時該值為 `null`，不猜、不推導、不補預設值。
組員新增欄位後重啟後端即自動生效，不需改程式。

`User_Profiles` 另有組員新增的 `program_type`、`enrolled_programs`、`college` 三個欄位，
已映射為 `profile.programType`、`profile.enrolledPrograms`、`profile.college` 並可由 Profile API
讀寫。這只是資料接線；因正式適用規則尚未取得，系統不會據此推定 B～F 類修課資格。

### Migration 007：已存課表與 Profile 擴充欄位（已套用）

2026-09-11 已實查 shared MySQL，`Saved_Schedules` 與下列欄位均已存在；本次未執行 DDL。
Migration 指令仍保留供新環境部署與 rollback 使用：

```text
npm run migrate:saved-schedules --prefix server
npm run migrate:saved-schedules --prefix server -- --apply --confirm-shared-mysql
npm run migrate:saved-schedules --prefix server -- --apply --rollback --confirm-shared-mysql
```

Migration 目標新增 `Saved_Schedules`，以 numeric `user_id` 連到
`User_Profiles.user_id`，並新增下列 Profile 欄位：

| Column | Type | 設計狀態 |
| --- | --- | --- |
| `must_take_courses` | JSON NULL | `profile.mustTakeCourses`；Profile API 已接讀寫 |
| `avoid_instructors` | JSON NULL | `profile.avoidInstructors`；持久化並接入排課限制 |
| `preferences_json` | JSON NULL | `profile.preferencesJson`；格式為 `{ schemaVersion: 1, values: {} }`。`values.preferredTrack`、`values.interests`、`values.preferredKeywords` 保存顯式興趣，讀取後映射為同名 profile 頂層欄位。**Roadmap #10 任務 3A** 另加 `values.useLearnedPreference`（布林，預設 `true`）：使用者的「只用我勾的偏好」開關。**Roadmap #23** 另加 `values.remainingSemesters`（1～8 的整數）：舊版使用者手填偏好，保留供舊呼叫端存取。設定頁已移除這個欄位；排課的剩餘學期由歷史修課、入學起點與當期推算，缺少可核對的起點時依年級及當期學期回退。各欄位只接受正式型別，更新時各自只動自己的鍵，互不覆蓋。**課程主題選擇（2026-11-20）** 另加 `values.interestSelections`：陣列，每筆 `{ group, categoryId, level, mode, tagIds }`，`group` 為 `department`／`generalEducation`／`outside`，以 `(group, categoryId)` 為鍵（同名分類在不同組別各自保存，取消一組不影響另一組）；`tagIds` 是使用者確認的標準標籤 ID，之後會合併去重成標籤興趣的先驗。形狀由 `interestPreferences.js` 正規化，是否存在於目錄與是否屬於所選組別由後續的保存驗證處理。**2026-11-22 起（ADR-027）** `tagIds` 只放使用者在課程主題問答中確認的具體主題，方向本身不展開（`tagIds` 可為空，代表只有方向）；新存的 `mode` 一律為 `followup`，舊資料的 `direct` 照舊有效。略過、保留、移除是作答當下的介面狀態，不另存欄位。**3A 的開關只做持久化，尚未被 `getSchedulingPreferenceWeights()` 消費**，接上是 3B 的事 |
| `password_hash` | varchar(255) NULL | 刻意不搬 `users.json.password` 明碼；雜湊方案另案處理 |
| `watchlist` | JSON NULL | 只建 schema；JSON 資料尚未遷移 |
| `skill_tree` | JSON NULL | 只建 schema；JSON 資料尚未遷移 |
| `overall_score` | smallint unsigned NULL | 只建 schema；JSON 資料尚未遷移 |
| `overall_score_max` | smallint unsigned NULL | 只建 schema；JSON 資料尚未遷移 |

`Saved_Schedules` 欄位為 `schedule_id`、`user_id`、`name`、`schedule_json`、
`total_credits`、`created_at`。設定 DB 連線時 runtime 直接讀寫此表，`schedule_json`
使用 `{ schemaVersion, term, courses }`；`total_credits` 由後端依 courses 重算，不信任前端總數。
未設定 DB 的測試環境才保留 JSON fallback。

興趣偏好沿用 `preferences_json`，沒有新增 `preferred_track` 等平行欄位。

首次設定使用 `preferences_json.values.initialSetupStage`。註冊後為 `history`，保存偏好後為
`schedule`，首次課表保存後為 `completed`。沒有進度欄位的舊帳號仍以已存的系所及年級判定。

長期排課進階條件保存於 `preferences_json.values.scheduleOptions`，讀取時映射到 profile 的同名欄位。
它可保存可上課／偏好時段、課程門數及學分、教師、類別、授課語言、班次及放寬順序。
類別配額以 `category` 識別，`minCourses`、`maxCourses`、`minCredits`、`maxCredits` 為可選整數。
`allowCreditOverload`（布林，2026-11-28 新增）表示使用者已申請超修，排課上限由 25 放寬到 30。
學分上限有欄位 `max_credits` 與 `scheduleOptions.maxCredits` 兩個位置（後者優先），寫入時由
`syncCreditLimit()` 保持一致。
指定或排除班次保存正整數 `sectionId`。一樣使用原有 JSON 欄位。

帳號的避開課程保存於 `preferences_json.values.scheduleAvoidances`，每筆包含 `sectionId`、`catalogCourseCode` 和 `courseName`。同課號只保留一筆。課號缺漏時以 `sectionId` 避開該班次。只有排課避開端點會更新這個清單。

手動加選及鎖定班次沿用帳號在瀏覽器的 `manualScheduleCourses`。鎖定班次以
`planningLocked` 標示，可用 `preserveManualAdd` 區別鎖定前已手動加入的班次。
解鎖時保留原有手動加選，這兩個標示由前端保留清單管理。

`GET /api/profile` 的 `interestSummary` 是以已保存的選擇對照正規化標籤目錄即時組成的顯示欄位，不寫入資料庫。

**2026-11-23 起（ADR-032）**：舊的文字興趣鍵 `values.interests`／`values.preferredKeywords` 已移除。21 個帳號的舊值先由 `server/scripts/legacyInterestMigration.js` 轉成 `interestSelections`，備份在 `server/backups/`（不進版控）後刪除；之後任何一次寫入都會刪掉殘留的這兩個鍵，讀取也不再回傳。

範例：

```json
{
  "schemaVersion": 1,
  "values": {
    "preferredTrack": "技術應用類",
    "interestSelections": [
      { "group": "outside", "categoryId": "main_…", "level": "main", "mode": "followup", "tagIds": ["tag_…"] }
    ],
    "remainingSemesters": 3
  }
}
```

`memoryService.updateUserPreferences()` 只合併本次有提供的受管理鍵，既有的學習結果或其他
`values` 成員保持不變。`profileSchema.normalizeProfile()` 再把興趣與剩餘學期展開到 Profile 頂層，
讓 REST 與 Agent 排課共用 `constraintService.js` 的既有合併邏輯。

### `Courses.target_grade` 與 `Courses.prerequisites`

`target_grade` 在 API 唯一映射為 `course.gradeLevel`：0＝全年級可修、1～4＝大一至大四、
5＝碩士／博士／研究所。課程查詢與 scheduler 皆使用同一欄位，年級不符時排除。
`prerequisites` 映射為 `course.prerequisites`；2026-09-11 實查 3,086/3,086 皆為 NULL，
因此 NULL 必須顯示為「尚未取得官方先修資料」，不得解讀成沒有先修。
2026-10-15 實查：3,058 門為空陣列 `[]`、28 門為物件
`{ rules: [{ name, course_id }], required_ids, course_code, course_name }`，NULL 0 門。前端以
`client/src/utils/coursePrerequisites.js` 統一顯示：NULL →「尚未取得官方先修資料」、空陣列或空 `rules` →「無」、
物件列出 `rules` 的課名（沒有課名時用課號）。

### `admission_year` 與版本化畢業規則（roadmap #23）

```text
npm run migrate:admission-year --prefix server
npm run migrate:admission-year --prefix server -- --apply --confirm-shared-mysql
npm run migrate:admission-year --prefix server -- --rollback --confirm-shared-mysql
```

回填**一律交叉驗證**：`grade_level + ACTIVE_TERM.academicYear` 推一次、
`User_Course_History` 最早的 `academic_year` 推一次，兩者一致才寫入。不一致或只有
單一來源時留 `NULL` 並在 dry-run 輸出說明理由——錯的入學年度會靜默選到錯的規則版本，
留 `NULL` 至少會誠實回報「入學年度未知」。重複執行只回填仍為 `NULL` 的列，
不覆蓋人工修正過的值。

### Profile schema v1 與 migration

API Profile 的 canonical shape 固定回傳 `schemaVersion: 1`，由
`server/src/data/profileSchema.js` 的集中式 normalizer 產生，欄位型別由 validator 檢查。
資料庫 migration 位於 `server/migrations/001_profile_schema_v1.*.sql`，執行器為
`server/scripts/profileSchemaMigration.js`。

**v0 相容層已於 2026-09-13 整組退役。** 退役的是下列 5 項，全部經 grep 確認零生產呼叫端：

| 項目 | 原位置 |
| --- | --- |
| `gradeLevel` 的 `?? profile.grade` 別名 | `profileSchema.js` |
| `targetCreditsMax` 的 `?? profile.maxCredits` 別名 | `profileSchema.js` |
| `blockedPeriods` 的 `?? profile.avoidTime` 別名 | `profileSchema.js` |
| `migrateProfileV0ToV1()`（輸出恆等於 `normalizeProfile()`） | `profileSchema.js` |
| `storedSchemaVersion`（v0 偵測欄位） | `database.js` 的 `mapUserProfileRow()` |

寫入端 `updateMysqlUserPreference()` 的兩個對應別名（`item.avoidTime`、`item.maxCredits`）
一併移除。**這是唯一一項對外行為變更**：這兩個名稱從未寫進 `docs/API_SPEC.md`，前端只送
v1 名稱，Agent 的 `update_preferences`／`update_student_profile` 工具 schema 是
`additionalProperties: false` 且只宣告 v1 名稱，因此沒有已知呼叫端受影響。

退役的依據是「v0 資料在這個系統裡不存在」：profile 的唯一儲存體是 `User_Profiles`，
欄位名為 `grade_level`／`max_credits`／`avoid_time`，經 `mapUserProfileRow()` 出來一律是
v1 名稱；`user_preferences.json` 已於 2026-08-11 刪除；版本偵測欄位
`profile_schema_version` 在共用 MySQL 根本不存在（見上方 migration 001 說明）。

**`maxCredits` 要與 v0 分清楚**：它同時是 constraints 命名空間裡活著的公開參數
（`POST /api/schedule/generate` 與 Agent 的 `run_csp_scheduler`），由
`services/constraintService.js` 與 profile 的 `targetCreditsMax` 銜接。這次移除的只是
「把 constraints 形狀的物件當 profile 正規化」這條沒人走的路，constraints 那邊完全不受影響。

`PROFILE_SCHEMA_VERSION` 與 `validateProfile()` 的版本檢查**刻意保留**——那是擋下
「繞過 normalize 自己組一份 profile」的防呆，不是遷移設施。
回歸測試見 `server/test/profileSchema.test.js` 的 `P3-B`，三組別名一起釘死，
避免重演 2026-09-11 只掃掉其中一組的半殘狀態。

```text
# 預設只做 dry-run，不修改資料庫
npm run migrate:profile --prefix server

# 取得 shared MySQL 協調確認後才可執行
npm run migrate:profile --prefix server -- --apply --confirm-shared-mysql

# 以 apply 前產生的備份檔進行 rollback
npm run migrate:profile --prefix server -- --rollback --confirm-shared-mysql --backup=<path>
```

執行前會備份 `User_Profiles` 到被 `.gitignore` 排除的 `server/backups/profile-schema/`。
migration 先檢查欄位，全部存在時不重複新增；偵測到部分套用狀態會停止並要求人工檢查，
避免半套 schema。rollback 移除這次新增的 unique index 與三個欄位；原始 row 備份保留供核對。

**`student_id` 回填的身分對應無法由程式自動證明**（adversarial review 修復，2026-08-20）：
`backfillStudentIds()` 用本機 `server/data/users.json` 的 `id` 欄位去比對 shared MySQL 的
`User_Profiles.user_id`——這是回填當下**唯一**兩邊都有的鍵，因為 `student_id` 本身正是這次
要被填入的目標欄位，還不能拿來反查。若這個本機 `id` 剛好對不上 shared MySQL 裡同一個
`user_id` 代表的真實學生（例如兩邊各自獨立匯入、或曾以不同順序重建過），程式**無法自行
偵測**——只能盡量讓錯誤盡快、盡響地暴露出來，而不是假裝有辦法證明對應正確：

- dry-run 與 `--apply` 都會先印出完整的 `user_id → studentId, className` 對照表，附上
  「這個對應無法由程式自動證明」的警告，操作者必須在下 `--apply` 前自行核對。
- 回填包在單一交易裡（`server/src/db/mysql.js` 的 `withTransaction()`），每筆 `UPDATE`
  都檢查 `affectedRows === 1`；任何一筆對不上就整批 rollback，不留下部分套用的中間狀態。
- 先前的版本每筆各自 autocommit、完全不檢查 affectedRows——半途失敗會留下半套資料，
  對錯學生也會靜默「成功」。詳見 `docs/DECISIONS.md` ADR-015。

### `className`（班別）

資工系不接受必修換班，必修範圍必須收斂到班別（`資訊三甲`／`資訊三乙`…），
見 `docs/COURSE_SELECTION_RULES.md` 第八節。

**已完成**（2026-09-10）：`User_Profiles.class_name` 是唯一儲存體，`users.json.className`
後備已刪除。該表與組員共用，本專案不自行 `ALTER TABLE`；欄位是否存在仍由
`hasUserProfileClassNameColumn()` 動態偵測（`SHOW COLUMNS`，結果快取於行程內，
新增欄位後需重啟後端才會生效），但已確認存在於 shared MySQL。

| 路徑 | 位置 |
| --- | --- |
| 欄位偵測 | `database.js` 的 `hasUserProfileClassNameColumn()` |
| 讀取 | `getMysqlUserPreferences()` 依偵測結果決定是否 SELECT `class_name`；`mapUserProfileRow()` 映射成 `profile.className` |
| 寫入 | `updateMysqlUserPreference()` 依偵測結果決定是否 UPDATE `class_name` |

`class_name` 不會被無條件寫進 SQL：欄位不存在時把它加進 `SELECT` 會讓整個查詢失敗，
等於所有 profile 一起壞掉。刪除 `users.json.className` 前已逐一核對兩邊既有資料值
完全一致（4 筆 demo 帳號），並 grep 全專案確認零消費者後才移除；`pickClassNameTarget()`
與其測試已隨後備一併刪除。班別現在無處可存時（欄位不存在）維持 `null`，
`upsertByField()` 據此拋錯——寧可讓寫入失敗，也不能「儲存成功」地把班別丟掉，
讓下一次排課無聲地退回系所 + 年級。

## Local JSON Collections

The following collections remain file-backed in `server/data/*.json` because the provided MySQL schema does not include equivalent tables:

- `users`
- `saved_schedules`

`chat_history` **不在此列**。舊 `server/data/chat_history.json` 只供經確認的清理工具
辨識，不得再由 runtime 讀取；新 Raw Chat 只存在 MySQL `Chat_Messages` 密文表。

`user_preferences` **不在此列**。`server/data/user_preferences.json` 已於 2026-08-11
刪除，profile 的唯一儲存體是 `User_Profiles`；未設定資料庫連線時
`getAll('user_preferences')` 與 `upsertByField()` 都會拋出明確錯誤，
不再靜默回空陣列或把檔案長回來。集合名稱 `user_preferences` 保留為這個
store 的邏輯名稱。

### `users.json` 的職責

`users.json` **只負責登入身分與尚未遷移的 demo 資料**：`id`、`studentId`、`password`
與 5 個尚未遷移的活躍欄位（`watchlist`、`skillTree`、`overallScore`、`overallScoreMax`；
密碼獨立列出因為 known-limitation #1 尚未解決）。`className` 與 `name` 已於 2026-09-09／
2026-09-10 移除，兩者唯一來源都是 `User_Profiles`，不再有 `users.json` 後備。
它也不再保存 `courseHistory`。
尚未配發正式帳密的 demo persona（目前 user 2、3）以 `studentId: null`、`password: null`
保存，不能從登入頁登入；身分層會退回各自的 numeric `id`，不得把多筆 null 轉成共用的
字串 `"null"`。user 4（黃思瑋）已配發 demo 學號 `D1249196`、密碼 `000`，隱私
subject 與互動資料因此以該 canonical studentId 衍生，不再使用 numeric `4`。

歷史修課唯一來源為 MySQL `User_Course_History`。已修課號、已修學分、分類學分彙總
一律由查出的 11 欄 `courseHistory` 物件呼叫 `server/src/data/courseHistory.js` 的
`getPassedCourseCodes()`／`getEarnedCredits()`／`getTotalEarnedCredits()`
當場算，不得在 JSON 或 profile 上保存衍生欄位。

### `User_Course_History`

資料庫以 snake_case 保存，`database.js` 映射為下列 `courseHistory` 項目：

| 欄位 | 型別 | 說明 |
| --- | --- | --- |
| `academicYear` | number | 學年度，例如 `112` |
| `semester` | number | 學期，例如 `1`、`2` |
| `courseCode` | string | 正式課程編碼，例如 `IECS2001`。與 MySQL `Courses.subid3`／應用程式 `course.catalogCourseCode` 同一值域、同一格式（已實測：兩側皆無前後空白、無非大寫、無空值），排課引擎比對時不做正規化 |
| `courseName` | string | 科目名稱 |
| `score` | number | 百分制成績 |
| `letterGrade` | string | 等第成績 |
| `credits` | number | 修習學分 |
| `passed` | boolean | 是否通過（`score >= 60`），於資料匯入時一次寫入，不由消費端各自用 `score` 現算——及格門檻是校規，未來可能有例外（抵免、停修等），收斂成單一欄位比讓每個呼叫端各自判斷不容易漂移 |
| `requirementType` | string | 成績資料中的修習別：`必修` 或 `選修` |
| `generalEducationCategory` | string \| null | 原始通識類別，例如 `(M)`、`(N)`；未標示時為 `null` |
| `graduationCategory` | string | 畢業分類：`required`、`elective`、`general`、`external` 或 `nonGraduation`。`nonGraduation`（體育、國防科技、班級活動等）不計入畢業學分，但**仍視為已修過**——`getPassedCourseCodes()` 不排除它，`getEarnedCredits()` 才排除其學分，兩者是不同的判定 |

以上 11 個欄位都是 `courseHistory` v1 的必要欄位。若同一 `courseCode` 有多筆紀錄，
以 `academicYear`、再以 `semester` 取最新一筆；最新 `passed: true` 視為完成，最新
`passed: false` 且 `requirementType: 必修` 才成為自動重補修來源。`withdrawn`、
`transferred`、`exempted` 等多狀態模型不屬於 #19，本次不新增欄位，改由 roadmap #23
在畢業認列規則與來源可追溯性一併設計。

`catalog_course_code` 不設 `Courses` FK，因為歷史課程可能已不在當期 catalog；只保留
`user_id → User_Profiles.user_id` FK。唯一鍵為使用者、穩定課號、學年度與學期。
Migration 為 `server/migrations/004_course-history-v1.*.sql`，執行方式：

```text
npm run migrate:course-history --prefix server
npm run migrate:course-history --prefix server -- --apply --confirm-shared-mysql
npm run migrate:course-history --prefix server -- --rollback --confirm-shared-mysql
```

查詢成功但 0 筆是合法空歷史；查詢失敗則回 `503 COURSE_HISTORY_UNAVAILABLE`，不得假裝
成空歷史繼續排課或計算畢業進度。

### 三位 demo persona 的成績匯入（2026-09-06）

`server/scripts/demoPersonasSeed.js` 將使用者提供的三份 Markdown 成績資料解析後寫入
`User_Course_History`，來源標記為 `demo_markdown_20260906`。user 2／3／4 分別為
55／55／58 筆，共 168 筆；完全相同的重複表格列只保留一次，沒有正式課號的
「專題研究(二)」與「大學基礎英文」列不匯入。

附件只有百分制成績，因此 `letterGrade` 為 null、`passed` 由數字成績是否達 60 分產生；
`credits` 固定保存「實際修習學分」。章節或當期課程資料無法證明必選修／畢業分類時，
使用 `未確認`／`unspecified`，不從課名猜測。附件的「計入畢業學分」若缺漏或與實修學分
不同會在 dry-run 顯示 warning；現有 v1 schema 無法表達逐門部分認列，留待 #23 依正式規則
擴充，不把 1 學分部分認列偷偷改寫成 2 學分已確認認列。

此 seed 同時建立三組明確標記為 demo 的 consent、去識別化互動與推導權重。預設只盤點：

```text
npm run seed:demo-personas --prefix server
npm run seed:demo-personas --prefix server -- --apply --confirm-shared-mysql
```

**不得**在此存放 `department` 與 `grade`。這兩個欄位的真相來源是
`user_preferences`／`User_Profiles.grade_level`；同一份資料存兩處只會各自漂移——
先前 `graduation.js` 讀 `users.json`、排課讀 `user_preferences`，兩邊可以依不同的系所
計算而毫無跡象，且手改 `users.json` 的年級完全不生效（見稽核報告 F16）。

## API Course Shape

`GET /api/courses` returns section-level course objects:

```json
{
  "id": 1,
  "sectionId": 1,
  "courseId": "CS101",
  "code": "CS101",
  "name": "資料結構",
  "instructor": "王小明",
  "department": "資工系",
  "credits": 3,
  "dayOfWeek": 1,
  "startPeriod": 2,
  "endPeriod": 4,
  "location": "B101",
  "category": "必修",
  "classGroup": "A",
  "classKind": "department",
  "eligibility": "eligible",
  "eligibilityReason": "班級系所、學制、年級及班別符合目前學生資料。",
  "timeStr": "(一)02-04",
  "timeBlocks": [
    { "dayOfWeek": 1, "startPeriod": 2, "endPeriod": 4 }
  ],
  "ragTag": ["資料結構", "演算法"]
}
```

### 課程時段欄位

`time_str` 的實際格式為 `(二)06-08`，同一門課可能含多個以空白分隔的時段，例如 `(四)01-04 (四)06-09 (五)01-04`。節次 `00` 代表尚未排定。

- `timeBlocks`：完整時段清單，每個元素含 `dayOfWeek`（1=週一 … 7=週日）、`startPeriod`、`endPeriod`。**衝堂與時間類限制判定必須使用此欄位。**
- `dayOfWeek` / `startPeriod` / `endPeriod`：`timeBlocks[0]` 的內容，僅供相容用途。無法解析時為 `null`。

### `avoid_time` 的兩種格式

同一欄位可能存在兩種格式，讀取時必須都支援：

| 來源 | 格式 | 範例 |
| --- | --- | --- |
| 外部匯入 | 時間字串陣列 | `["08:00"]` |
| 本系統寫回 | 排課引擎格式 | `[{ "day": 1, "period": 3 }]` |

排課引擎只認 `{ day, period }`。`server/src/utils/periods.js` 的 `normalizeBlockedPeriods()` 負責統一轉換，`database.js`（讀取已儲存偏好）與 `constraintService.js`（合併 request）兩處共用。

時間字串沒有星期資訊，視為**每天的該節次都要避開**，展開為 7 筆。時間對應節次採「第一個尚未結束的節次」，例如 `08:00` 對應第 1 節、`13:05` 對應第 6 節。

#### `avoid_time` 與 `#不排早八` 的分工

`avoid_time` 保存**第 1～14 節**，讀寫兩端都不篩掉任何節次。它與 `#不排早八`
標籤**不是同一件事，可以重疊，排課時取聯集**：

| 設定 | 涵蓋範圍 | 語意 |
| --- | --- | --- |
| `avoid_time` | 第 1～14 節，逐格指定星期 | 「星期三第 1 節我不要」 |
| `#不排早八` | 只有第 1 節，但跨整週 | 「每天第一節我都不要」 |

聯集是現成行為：`scheduler.js` 的 `hardConstraintReason()` 分別判定
`noMorningClasses`（`startPeriod <= 1`）與 `blockedPeriods`，互不干涉。

2026-08-11 前曾規定「第 1 節只能用標籤設定，`avoid_time` 只管第 2～14 節」，
讀寫時都把第 1 節剝掉，`POST /api/profile` 還會對含第 1 節的寫入回 `400`。
那是錯的：使用者可能只想避開某一天的早八，剝除等於讓他無法表達這個需求。
讀取時把 `avoid_time` 的第 1 節反推成 `#不排早八` 標籤同樣有害——那會把
「星期三第 1 節」放大成「每天第一節」，而且偏好面板上會出現使用者沒勾過的標籤。

### `department` 的引號正規化

匯入資料中 `User_Profiles.department` 曾存為 `'資訊工程學系'`——**包含字面單引號字元本身**，導致所有字串比對失敗（D3）。掃描全庫 19 個文字欄位後確認**只有此欄位**有此問題，屬單一欄位的匯入缺陷；`Courses.dept` 等課程端欄位皆乾淨。

`server/src/utils/text.js` 的 `normalizeDepartment()` 負責去除成對的包裹引號（半形 `'` `"` `` ` `` 與全形 `‘’` `“”` 「」 『』）並修剪空白，於三處套用：

| 路徑 | 位置 |
| --- | --- |
| MySQL 讀取 | `database.js` 的 `mapUserProfileRow()` |
| 本機 JSON 讀取 | `database.js` 的 `readCollectionBySource()` |
| 寫入（兩種來源共用） | `database.js` 的 `upsertByField()` |

只有真正成對時才剝除，因此 `O'Brien` 這類單邊引號不會被誤刪。資料庫中該筆資料已於 2026-08-02 清理。

**正規化不做型別轉換。** `normalizeDepartment()` 只接受字串，其餘型別一律回傳 `null`。若改用 `String(value)` 強制轉換，`{}` 會變成 `"[object Object]"`、`["資訊工程學系","電機工程學系"]` 會變成 `"資訊工程學系,電機工程學系"`、`123` 會變成 `"123"`——全都是看起來正常、實際上讓所有系所比對失敗的髒值。

寫入端有兩道檢查：

1. `POST /api/profile` 對非字串或空字串回 `400`。
2. 資料層 `upsertByField()` 丟棄型別錯誤的 `department` 並寫入警告，避免其他呼叫路徑繞過 API 檢查。

讀到需正規化的值時會寫入 `logger.warn`，不靜默修正。**去重鍵是「`user_id` + 原始值」**：只用 `user_id` 的話，同一位使用者第一次警告後，後續任何髒值都會被靜默處理，看不出上游匯入是否仍在寫入髒資料。日誌並附上本行程的累計正規化次數與相異髒值種類數。

### `ragTag`

`Course_Sections.rag_tag` 的 JSON 主題標籤陣列，資料庫中 100% 有值，例如 `["機器學習","圖像處理","物件偵測"]`。排課引擎的興趣比對會使用此欄位。

### rag_tag 興趣分類目錄與資格快照（階段 1／2）

`server/src/data/interestTagCatalog.json` 是版本化本機目錄，不是新增 MySQL 表。`catalogVersion` 表示分類／別名版本；`mainCategories`、`subcategories` 及 `canonicalTags[].categoryAssignments` 保存多對多分類路徑與原始工作表／列號。`canonicalTags[].id` 是穩定的 canonical tag ID；原始課程 `rag_tag` 不被覆寫。

每個 `canonicalTags[].eligibility` 保存：

| 欄位 | 型別 | 意義 |
| --- | --- | --- |
| `status` | string | `pending_post_alias_course_recount` 或 `reviewed_post_alias_course_recount` |
| `interestLearningEligible` | boolean／null | 是否能更新標籤興趣；只有明確 `true` 放行 |
| `crossCourseMatchEligible` | boolean／null | 是否能參與跨課匹配；只有明確 `true` 放行 |
| `exclusionReason` | string／null | `explicit_generic`、`too_common`、`single_course`；合格為 `null` |
| `courseCount` | integer | 別名合併、依穩定課號合併班次、單課 canonical 去重後的出現課數；待重算時可不存在 |
| `courseRatio` | number | `courseCount / 全部合併後課程數`；待重算時可不存在 |
| `version` | string | 此標籤資格所屬快照版本；待重算時可不存在 |

頂層 `eligibilityRecount` 記錄 `version`、`source`（`mysql-course-api`）、`computedAt`（UTC ISO 時間）、`reviewedOn`（人工核對日期）、`courseMembershipSha256`（排序後穩定課號及 canonical 標籤集合的 SHA-256）及 `summary`（班次／課程／標籤數、兩種資格數、各原因數、未知標籤數、略過班次數及門檻）。不在快照保存連線憑證或使用者資料。`generatedFrom.frequencySnapshotUsableForEligibility=false` 仍表示 Excel 的合併前頻率不可作資格依據；已核對的資格以 MySQL 快照為準。

2026-10-09 核對快照：3,560 班次合併成 2,004 個穩定課號，6,769 個 canonical tags；6,736 個可學習、2,144 個可跨課匹配。6 個通用、27 個高頻、4,592 個單課標籤。高頻規則是嚴格 `>2%`；單課可學習但不可跨課匹配。必修排除仍須依個別使用者 scope 在事件層實作。重新執行 Excel 匯入工具會重建 pending 目錄，之後需重新執行 MySQL 唯讀報表及人工核對才能寫回資格。

這份目錄的資格快照已接入興趣學習與排課（S_tag，見前文標籤興趣一節）。2026-11-20 起另接入設定頁：`GET /api/courses/interest-options` 依類別（本系子類別、通識與系外大類別）從候選課程池組出選單，`POST /api/profile/interest-followups` 依類別產生追問（2026-11-22 起設定頁改用 `POST /api/profile/interest-questions` 的逐題問答，ADR-027）；細項頁的群卡來自離線建檔的 `server/src/data/interestTagClusters.json`（ADR-028，`npm run interest:build-clusters --prefix server`），鍵是「方向 ID＋排序後的標籤 ID」，只是導覽用，不保存到使用者資料，使用者選的具體標籤保存在 `preferences_json.values.interestSelections` 並成為 S_tag 的先驗。選單、追問、保存驗證都用同一個 `isSelectableInterestTag`（可學習且可跨課配對）。

排課、課程詳情與評價 API 都使用 `sectionId` 作為路由與 request body 中的課程識別值。

## Constraint Schema（Roadmap #21）

`server/src/data/constraintSchema.js` 匯出的 `CONSTRAINTS`——排課引擎每個限制類型
（硬性與軟性都算）的正式登記表，供 `server/src/skills/scheduleValidator.js`（獨立
validator）與 `scheduler.js` 的結構化 conflict set／放寬階梯使用。**純資料表，不是
新的排除／評分邏輯**；實際執行仍由 `hardConstraintReason()`／`scoreCourse()` 負責，
登記表把「目前的行為分類」寫成可查詢的資料。以固定 id 為 key，例如
`NO_MORNING_CLASSES`、`BLOCKED_PERIODS`、`ELIGIBILITY_UNKNOWN`。每筆欄位：

| 欄位 | 型別 | 意義 |
| --- | --- | --- |
| `id` | string | 與 key 相同，固定代號 |
| `category` | `'hard'` \| `'soft'` | hard 會排除課程／方案；soft 只影響排序分數 |
| `relaxable` | boolean \| null | 只對 hard 有意義；是否可被 opt-in 放寬階梯納入放寬 |
| `exemptForRequiredCourses` | boolean \| null | 排入正式必修（`isRequiredForStudent()===true`）時是否無條件跳過這項檢查，與 `relaxable`／`allowRelaxation` 無關 |
| `weight` | number \| null | 可放寬條目的預設放寬順序；軟性條目為既有評分常數的字面鏡射（僅供文件說明） |
| `source` | string | `CONSTRAINT_SOURCE` 其中一個固定代號，這項限制的真實性來源 |
| `confidence` | number \| null | 系統對這項判定的偵測結果有多確定（不是「多嚴格」），結構性事實一律 `1`，只有 8 個內容偏好為 `null` |
| `overridableBy` | string（可選） | 使用者可用哪種方式繞過這項排除（目前只有 `CONSTRAINT_SOURCE.USER_EXPLICIT_SELECTION`） |
| `flag` | string（可選） | 對應到 `constraints` 上的旗標／清單名稱；3 個時段類舒適偏好是布林，`AVOID_INSTRUCTOR` 對應教師姓名清單 |
| `label` | string（可選） | 中文顯示標籤，供揭露警告與放寬訊息使用 |
| `enforced` | boolean | validator 是否真的檢查得到；`false` 的有先修／共修（`PREREQUISITE`／`COREQUISITE`，完全沒有資料來源），以及 `SAME_SERIES_SAME_TERM`（依課名推測的 (一)(二) 同學期規則，只在排課時執行，validator 不複查） |

`CONSTRAINT_SOURCE` 為固定列舉字串（例如 `'user:flag'`、`'academic-record:completed-courses'`），
比照 `resolveCourseEligibility()` 的 `ELIGIBILITY_SOURCE`「不得用裸字串」的紀律，但這是**限制類型
層級**的登記表，跟逐課程的 `eligibilitySource` 是不同軸，刻意不合併。

`DEFAULT_TIME_PREFERENCE_PRIORITY` 為放寬階梯在使用者未指定 `constraints.timePreferencePriority`
時的預設順序（`['NO_MORNING_CLASSES', 'LUNCH_BREAK_FREE', 'AVOID_INSTRUCTOR', 'NO_EVENING_CLASSES']`）。

詳見 `docs/SCHEDULING_LOGIC.md` 的「Hard/Soft Constraint Schema（Roadmap #21）」。

## InteractionEvent Schema v1（Roadmap #29）

`server/src/data/interactionEventSchema.js` 定義互動事件的正式資料契約、正規化、
validator、v0 draft → v1 migration 與 idempotency 純邏輯，並保持純函式。

**持久化由 Roadmap #2 完成**：`services/interactionEventService.js` 是唯一寫入位置，
`POST /api/interactions` 是唯一入口，`Interaction_Events` 是唯一儲存體。寫入前一律
檢查 `personalization_learning` consent，並把 canonical `userId` 換成 `subject_id`
——canonical ID 只存在於記憶體，不進資料庫。

```json
{
  "schemaVersion": 1,
  "eventId": "11111111-1111-4111-8111-111111111111",
  "eventType": "recommendation_exposed",
  "userId": "D1249697",
  "timestamp": "2026-08-21T01:02:03.000Z",
  "requestId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "actionId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  "idempotencyKey": "sha256:<64 lowercase hex>",
  "course": null,
  "term": { "academicYear": 114, "semester": "second" },
  "plan": { "planId": "plan-a", "variantId": "personalized" },
  "position": { "planRank": 1, "courseRank": null },
  "exposureContext": {
    "surface": "dashboard",
    "trigger": "initial_load",
    "candidateSet": [
      { "catalogCourseCode": "IECS3002", "sectionId": 101 },
      { "catalogCourseCode": "IECS3059", "sectionId": 102 }
    ],
    "displayedSet": [
      { "catalogCourseCode": "IECS3002", "sectionId": 101 }
    ],
    "displayedPlanIds": ["plan-a", "plan-b"],
    "planFeatureVersion": "plan-feature-v1",
    "planFeatures": [
      { "planId": "plan-a", "variantId": "personalized",
        "interest": 0.25, "compact": 0.5, "easy": 0.72 },
      { "planId": "plan-b", "variantId": "personalized_interest",
        "interest": 0.9, "compact": 0.25, "easy": null }
    ],
    "planPolicies": [
      {
        "planId": "plan-a",
        "variantId": "personalized",
        "version": "personalized-scoring-v1",
        "weights": { "interest": 1, "compact": 0, "easy": -1.4 },
        "categoryCoefficient": 0.35,
        "creditCoefficient": 1,
        "stopWhen": "no-credit-progress",
        "source": {
          "learnedApplied": true,
          "reason": "applied",
          "modelVersion": "preference-learning-v2"
        }
      }
    ]
  },
  "versionSnapshot": {
    "profileSchemaVersion": 1,
    "modelVersion": "personalized-scoring-v1",
    "recommendationReasonVersion": "2026-09-05.v2"
  },
  "source": "system_recommendation",
  "feedbackReason": null
}
```

### 欄位語意

| 欄位 | 型別 | 意義 |
| --- | --- | --- |
| `schemaVersion` | `1` | 事件契約版本；缺版本的 flat draft 經明確 migration 轉成 v1，未知未來版本拒絕讀取 |
| `eventId` | UUID | 單筆 event envelope 的唯一 ID，由 server 產生 |
| `eventType` | enum | 曝光、查看、收藏、選擇、接受、移除、退選或重新規劃 |
| `userId` | string | #29 純 schema 建立時是 authenticated canonical ID；#2 持久化前必須經 #33 boundary 換成 HMAC `subject_id`，持久層不得同時保存 canonical ID |
| `timestamp` | UTC ISO 8601 | server 認定的事件發生時間，不接受 client 覆寫 |
| `requestId` | UUID | 一次搜尋／推薦／排課請求；同一 response 產生的事件共用 |
| `actionId` | UUID | 一次 logical UI action；React 重送同一操作時沿用。`plan_chosen` 與 `course_withdrawn` 例外：由**伺服器**推導，見下一列 |
| `idempotencyKey` | `sha256:<hex>` | 由 request/action/event/plan/course subject 決定，不含 `eventId`／`timestamp`。**`plan_chosen` 用專屬 payload**：唯一性只由 `requestId + eventType` 決定，**不含被選方案**，因此同一次詢問只能產生一次有效學習——同方案重送為 `duplicate`，改選另一方案為 `conflict`。其 `actionId` 也由伺服器依 `requestId` 推導（`sha256("plan-chosen:" + requestId)` 轉 UUID 形狀），不採用前端送來的隨機值 |

**`course_withdrawn` 的 `actionId` 與冪等比較**（2026-09-21）

同一次移除會經過兩條路徑：使用者在畫面上按移除（`POST /api/interactions`，前端用隨機
UUID），以及他接著在 Chat 講同一件事（Agent 的 `record_schedule_feedback`，用確定性 UUID）。
`actionId` 算進 idempotency key，兩邊因此永遠撞不到同一個鍵，**同一個動作被寫成兩筆**。

修法與 `plan_chosen` 同一個模式：`actionId` 由伺服器依 `(requestId, sectionId)` 推導
（`courseWithdrawalActionId()`，`sha256("course-withdrawn:<requestId>|<sectionId>")` 轉 UUID
形狀），兩個 service 共用同一份，呼叫端送什麼都覆寫。

光是統一 `actionId` 還不夠：冪等比較原本也比 `source` 與 `versionSnapshot`，而兩條路徑的
`source` 本來就不同——前端依課程動態決定（`required`／`system_recommendation`／
`explicit_selection`），Agent 固定寫 `system_recommendation`。因此 `course_withdrawn`
另有專屬比較，只看 `requestId + sectionId + feedbackReason`：

| 情況 | 結果 |
| --- | --- |
| 同一次移除、同原因（即使 `source` 不同） | `duplicate` |
| 同一次移除、**改了原因** | `conflict`（使用者改了說法，不該靜默覆蓋） |
| `course` | object \| null | `catalogCourseCode` 是穩定課號，`sectionId` 是實際班次；非單課事件可為 null |
| `term` | object | `academicYear` + 正規化後的 `semester: first \| second` |
| `plan` | object \| null | `planId` 是具體方案，`variantId` 是 `personalized`／`personalized_easy` 等當次產生策略；方案不是固定五種 |
| `position` | object | `planRank`／`courseRank` 一律從 1 起算；不適用者為 null |
| `exposureContext` | object \| null | 畫面、觸發方式、依顯示順序保存的完整候選集與實際曝光清單；`displayedPlanIds` 列出所有顯示方案；`planPolicies`（Roadmap #7）逐一保存方案使用的 `variantId`、policy 版本、三軸權重、類別／學分係數、停止條件與學習來源，供後續回放與來源驗證 |
| `planFeatures` | array | **Roadmap #10 任務 3A**：每個展示方案的特徵向量 φ（Choice Perceptron 的輸入），見下方說明 |
| `versionSnapshot` | object | 當時的 Profile schema、排課模型與推薦理由版本 |
| `source` | enum \| null | `explicit_selection`／`required`／`system_recommendation`／`exploration` |
| `feedbackReason` | enum \| null | 只有移除／退選可用；原因為 `time`／`content`／`instructor`／`workload`／`full`／`eligibility`／`other` |

`source: exploration`（2026-10-03，Roadmap #10 任務 4）：使用者從「探索」頁把課加入課表時，
`course_selected` 的 `source` 記為 `exploration`。這個值先前就在 enum 裡，但沒有任何寫入者。
前端 `addCourse(course, { source })` 只接受這一個覆寫值；排課引擎判定為本人必修的課不會被改標。
探索清單本身（`GET /api/exploration`）不寫曝光事件，也沒有新增 `surface`。

`planPolicies` 是既有 JSON envelope 的附加欄位，因此事件 `schemaVersion` 維持 1，MySQL
也不需要 migration。

**2026-09-19（Roadmap #10 任務 1）**：`planPolicies` 每項可再帶 `archetype`
（`balanced`／`easy`／`challenge`／`interest`／`compact`）與 `solver`
（`{ method: "dinkelbach-milp", category: "optimal"|"limit-with-solution", rawStatus, approximate }`）；
MILP 方案的 `stopWhen` 為 `milp-optimized`，policy 版本升為 `personalized-scoring-v2`。
兩個欄位都是選填附加欄位：舊事件缺少時照舊驗證通過，`creditCoefficient` 仍接受歷史值
`1` 與 `3`、`stopWhen` 仍接受 `candidate-exhausted`，但新版產生器只會產生 `1`。歷史曝光缺少此欄位時正規化為空陣列，仍可重播；新曝光必須讓每個
policy 的 `planId` 對得上 `displayedPlanIds`，接受方案時也會核對 `variantId`。

**2026-09-22（Roadmap #10 任務 3B-0）**：`planPolicies` 每項新增**選填**的 `weightMode`，
為 Choice Perceptron 的 signed 權重預留契約。**目前是休眠的，沒有任何正式路徑會產生它。**

存在的理由：CP 產生的是**三軸都帶號**的權重，而下方的值域只允許 `easy` 為負
（`interest`／`compact` 必須 ≥ 0）。CP 一旦套用，曝光事件就會驗證失敗被拒，而
`plan_chosen` 需要真實曝光佐證——等於 CP 啟用的那一刻切斷自己的訓練資料來源。

| `weightMode` | 值域 |
| --- | --- |
| **缺席**（v2，今天唯一的情況） | `easy ∈ [-3, 3]`、`interest`／`compact ∈ [0, 3]` |
| `signed` | 三軸皆 `[-2, 2]`（`CHOICE_WEIGHT_LIMIT` 的投影界線） |

- **v2 不輸出這個 key**，連 `weightMode: null` 都不行：`resolveScoringPolicy()` 的回傳同時
  出現在課表 API 的 `generationPolicy` 與曝光事件的 `planPolicies`，多一個 key 兩邊都不再與
  改動前 deep-equal。正規化因此用**條件展開**，不是固定建欄位。
- `signed` 需要三項條件**同時**成立：`weightMode === 'signed'`、
  `version === 'personalized-scoring-v3-signed'`、`source.modelVersion === 'choice-perceptron-v1'`。
  三個版本軸互不相干（policy 版本管權重契約、`modelVersion` 管 learner、`planFeatureVersion`
  管特徵格式），不可互相代用。
- 明確寫 `weightMode: 'boost'` 也**拒絕**——這樣「v2 不得出現這個 key」才是可強制的不變式。
- 呼叫端無法自稱是 CP：曝光事件只有伺服器寫得進來（`allowExposureWrite`），`weightMode`
  由 `buildExposureDraft()` 依它實際用的 scoring policy 推導。

同樣是既有 JSON envelope 的選填欄位，事件 `schemaVersion` 維持 1，不需要 migration。

**2026-09-21（Roadmap #10 任務 3A）**：`exposureContext` 新增與 `planPolicies` **並列**的
`planFeatures` 與 `planFeatureVersion`。

- `planPolicies` 是**輸入**（生成這個方案用了什麼權重），`planFeatures` 是**輸出**
  （生成出來的方案量到什麼），兩者語意不同，且 `assertProvenance()` 拿 `planPolicies`
  當契約用，因此不合併。
- 每項為 `{ planId, variantId, interest, compact, easy }`。`interest`／`compact` 必為
  `[0, 1]` 的有限數；**`easy` 可以是 `null`**（該方案排入的課全無評價證據，是合法值，
  不是缺漏；補 0 等於把「查不到涼度」謊報成「完全不涼」）。
- **`planFeatureVersion` 是獨立常數**（目前 `plan-feature-v1`），不沿用
  `SCORING_POLICY_VERSION`：評分規則版本與 φ 的定義版本是兩件事。
- 相容三態：**沒有版本也沒有特徵** → 合法（舊事件可讀），但不得用於學習；
  **有支援的版本** → `displayedPlanIds` 與 `planFeatures[].planId` 必須一對一完全相符
  （Choice Perceptron 的更新式需要「其餘方案的平均」，少一筆就不是同一個 query set）；
  **有版本但只覆蓋一部分** → 直接拒絕寫入，不靜默略過。
- 產生端採「**要嘛覆蓋全部展示方案、要嘛整組不寫**」：任一方案缺特徵時退回舊形狀，
  曝光照常寫入，只是這一筆不能用於學習。
- 同樣是 JSON envelope 的附加欄位，事件 `schemaVersion` 維持 1，**MySQL 不需要 migration**。
- 寫入端與學習端**共用同一份版本判定**（`isSupportedPlanFeatureVersion()`）：未知版本的曝光
  既寫不進去、也不會被學習器採用。兩邊各自維護清單的話，未知的 φ 定義會混進同一個模型。

### Event types

| `eventType` | 意義 |
| --- | --- |
| `recommendation_exposed` | 推薦清單或方案已實際顯示；必須帶 `exposureContext`。**只能由伺服器在 `services/scheduleService.js` 產生排課結果時自己寫入**（Roadmap #2 對抗式審查修正），任何呼叫端經 `POST /api/interactions` 提交一律拒絕，即使格式合法——client 自己說「系統顯示了什麼」等於自己發證明給自己驗證 |
| `plan_chosen` | **Roadmap #10 任務 3A**：使用者在**看得到多個方案**的情況下挑了其中一個，是 Choice Perceptron 唯一的輸入。與 `recommendation_accepted` **刻意分成兩個型別而不是加旗標**——後者包含「Agent 只顯示主推方案、使用者說好」這種情況，那只代表接受推薦，不能證明使用者比較過整組方案；混在同一個型別裡日後就再也分不出哪些能餵給學習器。同一次操作會同時產生 `recommendation_accepted`（照舊）與 `plan_chosen`（新增），學習器只讀後者，不得把兩者算成兩次證據。伺服器端另外驗證：曝光存在、`planFeatureVersion` 受支援、`displayedPlanIds` 至少 2 個、被選方案有特徵且 `variantId` 相符、特徵覆蓋整組方案 |
| `course_viewed` | 開啟課程詳情 |
| `course_favorited`／`course_unfavorited` | 加入／移出收藏或關注 |
| `course_selected`／`course_deselected` | 手動加入／移出排課輸入 |
| `recommendation_accepted` | 接受系統推薦的課程或方案；至少指定一個 `course` 或 `plan`；`plan.planId` 必須出現在該 `requestId` 曝光紀錄的 `exposureContext.displayedPlanIds` 裡，對不上一律拒絕。**Roadmap #27 之前這裡只認曝光紀錄的 `plan.planId`（主推方案）一個值**——方案切換列上線後，使用者切到非主推的方案再接受會被誤判成偽造來源而拒絕寫入，這是瀏覽器實測時發現的真實 bug，修法是曝光時記下**這次顯示過的每一個方案**，不是只記主推的那個。舊曝光事件沒有 `displayedPlanIds` 時退回只認 `plan.planId`，維持向後相容 |
| `course_removed` | 在課表之外拒絕一個推薦。**本系統目前沒有這個介面，維持 forward contract，不埋** |
| `course_withdrawn` | **退掉課表上的課**。本專案不連學校正式選課系統，沒有「已正式選上」這個外部狀態，因此以「課已進入使用者的課表、之後又被拿掉」對應之——roadmap #2 的「加選後退選」由這個事件承接。`source: "system_recommendation"` 時同樣要對得上曝光紀錄的 `displayedSet`，`explicit_selection`／`required` 沒有可驗證的曝光對象，維持格式驗證 |
| `schedule_regenerated` | 修改條件後要求重新產生課表 |

`candidateSet` 與 `displayedSet` 必須分開，後者也必須是前者的子集；未顯示的候選
不得被解讀為「使用者看過但拒絕」。必修接受保留 `source=required`，衝堂移除保留
`feedbackReason=time`，讓後續 #30 不會把兩者錯當成興趣正／負回饋。

**Roadmap #27 之後，`displayedSet` 是這次曝光顯示過的每一個方案（`plans[]`）課程的聯集**，
不是只有主推方案 `schedule` 那一份——使用者能切到方案切換列裡任何一個方案，切過去
之後看到的課同樣算「顯示過」，`course_withdrawn` 的曝光比對（`displayedSectionIds`）
才不會誤判「這門課只存在於使用者切過去的方案裡，沒被顯示過」。

idempotency 的唯一範圍是 `(userId, idempotencyKey)`：不存在時可 append；相同 key
與相同 logical payload 回傳既有事件（duplicate）；相同 key 但 payload 不同則回
conflict，不靜默覆寫。`resolveIdempotentAppend()` 目前只對傳入陣列執行這項純邏輯，
不會自行寫入任何 runtime store。

## `Course_Syllabi` 歷年教學大綱（2026-10-15）

歷年 JSON 大綱存在同一個 MySQL 的獨立 `Course_Syllabi` 表，不寫入 `Course_Sections`。
`Course_Sections` 每一列都是排課候選；把舊學期班次插入該表會讓歷史班次進入目前候選，
因此大綱保存與排課班次分離。

**這張表由組員依《112-114學年度教學大綱資料匯入規格》建立並匯入（2026-10-15 23:06 建表）。**
本專案程式**只讀取**它，不提供建表或匯入工具；本專案先前另寫的 migration 010 與匯入腳本
欄位定義不同，已不使用，避免與現有表衝突。

匯入採新增歷史資料，不覆蓋 `Courses` 或 `Course_Sections` 的現有欄位。課名、學分、必選修、教師、時間與教室不重複保存；`course_code`、學年／學期與 `selection_code` 只用於課程及歷史班次關聯。

| Column | 型別 | 用途 |
| --- | --- | --- |
| `source_key` | `CHAR(64)`，主鍵 | 來源識別的 SHA-256；冪等 upsert 鍵 |
| `academic_year`、`semester` | `SMALLINT`、`TINYINT` | 民國學年；1 上學期、2 下學期 |
| `course_code` | `VARCHAR(45)`，可為 NULL | 來源 `info.sub_id3`，邏輯對應 `Courses.subid3`；缺值時為 NULL |
| `selection_code` | `VARCHAR(4)`，可為 NULL | 歷史選課代碼（保留前導 0），不覆蓋現行選課代碼 |
| `syllabus_content` | `JSON`，可為 NULL | 只存白名單內容：課程簡介與補充說明、評分明細／敘述、教學目標、每週進度與閱讀、教材、參考書、使用工具、核心能力等；不存教師聯絡、時間、教室、學術誠信或 SDGs 欄位 |
| `syllabus_text` | `LONGTEXT`，可為 NULL | 由白名單主題內容整理的文字；不含評分與作業規定 |
| `source_file` | `TEXT` | 相對來源檔名，供追溯 |
| `content_hash` | `CHAR(64)` | 白名單內容正規化後的 SHA-256 |

索引：`(course_code, academic_year, semester)`、`(academic_year, semester, selection_code)`。

實際筆數（唯讀查詢，2026-10-16）：

| 學期 | 筆數 | 缺課號 | 沒有主題正文 |
| --- | ---: | ---: | ---: |
| 113-1 | 4,537 | 48 | 853 |
| 113-2 | 4,414 | 49 | 890 |
| 114-1 | 3,979 | 1 | 345 |
| 114-2 | 3,560 | 0 | 11 |
| 合計 | 16,490 | 98 | 2,099 |

112 學年度尚未匯入。113-1 的 4,537 筆與來源 `113-1教學大綱.zip` 的 JSON 數完全相同；本專案先前盤點的 4,408 份
來自未解壓完整的資料夾（缺 zip 依檔名排序最後的 129 個檔案），不是資料庫多出重複資料。

文字向量服務只讀 `course_code`、`academic_year`、`semester`、`syllabus_text`、`source_key`：
每個穩定課號取最新且有內容的學期，再從該學期同課號班次挑最長的大綱文字。

## `Historical_Course_Tags` 歷史學期 rag_tag（migration 016，2026-11-29，#50）

`Course_Sections.rag_tag` 只有 114-2 班次。113-1、113-2、114-1 修過、但 114-2 沒開的課，原本查不到標籤，
在 s_vec 的修課證據中被記成 `historyWithoutVector` 而跳過。這張表保存這些學期的標籤，**只當歷史證據，不是可排的課**
（不放進 `Course_Sections`，否則排課會把舊學期的課當成候選）。

| 欄位 | 型別 | 說明 |
| --- | --- | --- |
| `course_code` | VARCHAR(45) | 正式課號；與 `Courses.subid3`、`Course_Syllabi.course_code` 同一套。主鍵之一 |
| `academic_year` | SMALLINT | 民國學年。主鍵之一 |
| `semester` | TINYINT | 1 上學期、2 下學期。主鍵之一 |
| `course_name` | VARCHAR(255) | 課名（114-2 班次或課綱檔名；交換課可能是英文） |
| `rag_tag` | JSON | 標準標籤陣列，格式同 `Course_Sections.rag_tag`；每個標籤都能以 `resolveInterestTag()` 解析 |
| `tag_source` | VARCHAR(32) | `reuse_114_2`（114-2 只有一種標籤組合，直接沿用）、`section_intersection`（114-2 多班次取交集）、`regenerated`（從課綱、限定標準標籤表重新產生）、`name_match`（無課綱正文，同課名沿用）、`semantic_match`（無課綱正文，課名語意比對確認為同一門課後沿用） |
| `source_ref` | VARCHAR(255) | 出處：114-2 班次、課綱鍵或沿用自哪門課 |
| `generation_version` | VARCHAR(64) | 產生批次，目前 `historical-rag-tags-2026-11-28` |
| `created_at` | DATETIME(3) | 寫入時間 |

- 首批 5,006 筆（113-1：713、113-2：2,171、114-1：2,122），使用者 2026-11-29 審核通過後匯入。
  不含整門不加標籤的課（論文、校外實習等 113 門）與找不到同一門課的無正文課程（383 筆）。
- 太常見與上課方式類的標準標籤照原樣保存，由後端既有規則處理（s_tag 只採可學習標籤；s_vec 以 idf 與降權名單處理）。
- 建表與匯入：`server/scripts/importHistoricalCourseTags.js`（預設 dry-run；`--apply --confirm-shared-mysql` 才寫入，
  `--rollback` 刪表）。產生流程與審查檔見 `docs/CHANGE_REPORTS/2026-11-29-historical-course-tags-import.md`。
- **後端讀取（2026-11-29）**：`database.js` 的 `getHistoricalCourseTags()` 第一次用到時讀整張表並一直留在記憶體（資料不會再改，不設過期）。
  `services/historicalCourseTagService.js` 依「修課學期 → 課號」查標籤：當學期（113-1～114-1 查本表、當期查 `Course_Sections`），
  查不到取同課號最接近的學期（同距離取較新）。用在 s_vec 的修課證據與回饋事件向量、歷史修課回饋視窗，以及
  `history_course_feedback` 事件的標籤快照（s_tag）。舊課只當證據，不進排課候選，也不改當期索引的 idf。

## 探索三種相近程度向量產物（2026-11-24，ADR-035）

Git checkout 隨附 `server/simulation-runs/course-exploration-embeddings/index.json`。
在專案根目錄執行 `npm --prefix server run exploration:index:audit` 可唯讀盤點，
`npm --prefix server run exploration:index:build` 會更新索引並為缺少快取的課程文字呼叫 OpenAI。
同目錄的 `text-embedding-3-large-512-cache.json` 以「模型＋維度＋文字」雜湊快取，留在本機。

```json
{ "schemaVersion": 1, "version": "course-exploration-vectors-v1", "model": "text-embedding-3-large",
  "dimension": 512, "generatedAt": "…", "actualTokens": 620957,
  "courses": [{ "courseCode": "IECS1001", "source": "catalog", "name": "資料結構",
    "vectors": { "name": "<base64 Float32>", "description": "<base64>|null", "topic": "<base64>|null" } }] }
```

- `source: "catalog"`：課程表的課號（2026-11-24 共 2,004 個），三欄依課名、最長的課程說明（最多 1,800 字）、主題類標籤名稱。
- `source: "history"`：只出現在 `User_Course_History` 的課號（24 個），只有課名向量；只取課號與課名，不含使用者或成績。
- 向量已正規化；請求時只讀檔與做內積。檔案約 17MB。

## 課程文字向量本機產物（2026-10-14，階段 4 原型；大綱來源為選配 v2）

本階段沒有建立 `Course_Text_Embeddings` MySQL 表。衍生資料預設放在
`server/simulation-runs/course-text-embeddings/index.json`（已由 `.gitignore` 排除），
可用 `COURSE_TEXT_EMBEDDINGS_PATH` 指定另一個絕對路徑。新 checkout 不會自動取得此產物；
應依 API 文件的空狀態處理，不假設語意比較已部署。

| 欄位 | 內容 |
| --- | --- |
| `schemaVersion` | `1`，本機產物契約版本 |
| `textVersion` | `course-text-vector-v1`，輸入文字正規化規則 |
| `catalogVersion` | 產生時的標籤目錄版本，須與 runtime 相同 |
| `embeddingModel`、`dimension` | 實際使用的模型與輸出維度，不混用不同模型 |
| `generatedAt`、`actualTokens` | 本次產生時間、此次執行的 API 實際 token 用量（快取重跑為 0） |
| `courses[]` | `{courseCode,contentHash,vector}`，每個穩定課號一筆；不含使用者資料 |

`course-text-vector-v1` 的文字來源為 MySQL 公開課程的課名、canonical 標籤名稱及簡介；
同課號取最長的非空名稱與簡介、標籤取去重聯集並排序，同長文字用字串排序解決平手。
選配的 `course-text-vector-v2` 另加入上述最新學期大綱文字。向量產生工具以
`--include-syllabi` 選擇 v2；執行時只在本機已有 v2 index 時讀取 `Course_Syllabi`，
既有 v1 index 不受大綱資料表缺席或未匯入影響。兩版本文字上限皆為 1,800 code points，超長時記錄截斷數。
`contentHash=SHA256(textVersion + 換行 + 實際送出的文字)`，讓內容變動後能逐門判斷舊向量失效。
相同課號不以班次數增加權重。向量值只接受有限數值、正範數與一致維度；讀取時 L2 正規化。

同資料夾 `<模型名稱>-cache.json` 保存依內容雜湊對應的原始向量，快取未命中才呼叫 API。
cache 與 index 都先寫暫存檔再 rename；中斷可由已完成的 batch 續做。目錄或模型改版後應離線重算，
探索請求本身不即時呼叫 API。任何使用者、subject、修課成績、教師或互動事件都不送進此腳本。

```powershell
cd server
node scripts/courseTextEmbeddingStage4.js          # SELECT 盤點，不呼叫 API
node scripts/courseTextEmbeddingStage4.js --apply  # 已取得公開課程傳送授權後才執行
node scripts/courseTextEmbeddingStage4.js --include-syllabi          # dry-run 大綱版輸入
node scripts/courseTextEmbeddingStage4.js --apply --include-syllabi   # 需另行確認大綱文字 API 授權
```

v2 向量尚未產生：需在另行確認大綱文字的 API 傳送與費用後執行 `--apply --include-syllabi`。探索流程仍使用現有 v1 本機產物。

本次實際產物：標籤目錄 v3、`text-embedding-3-large`、3,072 維、2,004 門課；3,560 班次合併。
2,004 門都有簡介，0 門截斷；首次建立實際消耗 658,197 tokens，固定字串排序後補算 1 門消耗 337 tokens，
兩次合計 658,534 tokens。此處記錄的是產物與管線狀態，
不是推薦成效指標。缺檔、版本不合或文件內容變動時的 API 行為見 `API_SPEC.md`。

### 階段 4 系外保留候選 context（2026-10-14）

`externalInterestReservation={source,modelVersion?,scores:Map<catalogCourseCode,{score,raw,positive,negative}>}`
是 request 期間的 server runtime 資料，不是 MySQL 表，不接受前端提交。
使用完整課程目錄與同意有效的本人歷史／事件建立向量，再對本次候選算 `s_vec`；未同意或失敗為空 Map。
回應只保留 `graduationPlanning.externalInterestReservation` 的來源、上限 5 與可用前五門 `{courseCode,score}`；
不傳出本人原始事件、歷史證據或向量。清單不代表實際入選，需看 `selected`；替代方案可能選別的系外課。

## 學生註冊與 MyFCU 歷史修課匯入（migration 010～015，2026-11-23 移植）

migration 檔自 `feature/myfcu-session-import` 移植到 `server/migrations/`，**共用 MySQL 已全部套用**（2026-11-23 唯讀查證：欄位、表與索引皆存在）；檔案只作紀錄，不可再對共用 DB 執行。013～015 只有 up，MySQL DDL 會隱含 commit，無法整批回滾。

| migration | 內容 |
| --- | --- |
| 010 | `User_Profiles.student_id` VARCHAR(32) UNIQUE；`User_Id_Allocator`（註冊配發 user_id，範圍 5～8999） |
| 011 | `User_Course_History.source_credit_record`：MyFCU 原始「取得學分記錄」，不是成績或通過證明 |
| 012 | `Local_History_Attestations`：本人聲明（信任等級、聲明版本、確認時間） |
| 013 | 歷史表新增 `course_id`、`source_payload` JSON；`passed`、`requirement_type`、`graduation_category` 可為 NULL；新增 `Unmatched_Course_History` |
| 014 | `Unmatched_Course_History.source_identity` 與 `(user_id, source_identity, academic_year, semester)` 唯一鍵 |
| 015 | 歷史表 `catalog_course_code` 可為 NULL（utf8mb4_bin）、新增 `source_course_code`、`source_attempt_key` 與唯一鍵 |

**帳號**：註冊流程建立的帳號在 `User_Profiles.password_hash` 存 argon2id 雜湊（Node 內建 `crypto.argon2`，需 Node ≥ 24.7）。demo 與 Persona 帳號有 `student_id` 但沒有雜湊，非 production 登入時退回 `users.json`（見 API_SPEC）。

MyFCU 自動匯入寫入 `source`=`myfcu_session` 或 `myfcu_self_attested`，修別與畢業分類為 NULL。原始課號以 `source_course_code` 保存；`myfcu_self_attested` 保留未匹配時 `catalog_course_code` 為 NULL 的規則。

已存的 `myfcu_session` 紀錄若兩個課號欄均為 NULL，重匯時可依同帳號、同學期的來源資料唯一確認同一次修課，再填入 `source_course_code` 和 `catalog_course_code`。更新保留 `history_id`、`source_attempt_key` 和原始修課事實，並在 `source_payload` 保存來源課號及獨立的目錄比對結果。

`myfcu_session` 將合法來源課號保存至 `catalog_course_code`，比對結果獨立保存至 `source_payload.catalogMatchStatus`（`matched`／`unmatched`）。比對順序為原學期班次、原學期課綱、其他學期班次、其他學期課綱。班次比對需同課號、同課名，允許只差結尾 `(Online)`。無課名可核對的課綱可用同課號作為證據。可核對的班次名稱明確衝突時列入預檢衝突。

`source_payload.catalogMatchEvidence` 保存匹配證據的 `term`（`學年:學期`）和 `source`（`section`／`syllabus`），未匹配時為 null。`matchReason` 保留匹配失敗原因。重匯只更新本人同一次修課的空白正式課號，或將新取得證據的狀態更新為已匹配。原始修課學期與成績等資料沿用既有值。

歷史列表會依比對狀態與學期覆蓋顯示既有提示。讀取 Profile 時，缺新狀態的既有資料沿用原規則。明確為 `unmatched` 的紀錄不加入非必修歷史興趣證據，亦不列入歷史喜好回饋資格。

**讀取規則**（`getUserCourseHistory()`，2026-11-23 團隊決定）：
- `catalog_course_code` 或 `passed` 為 NULL 的列不進推薦、排課與畢業計算（仍可在歷史修課列表看到）。
- 修別或畢業分類為 NULL 時，只在讀取時依序補分類，不寫回資料庫（2026-11-24 擴充）：
  1. 課名是體育、國防科技、班級活動 → `nonGraduation`（修別「必修」）；
  2. 資工必選修、通識基礎必修 → `classifyHistoryEntryByCurriculum()`；
  3. 課程表裡是通識課 → `general`（修別「通識」）；
  4. 課程表查得到、且不是本系開的課 → `external`（修別「選修」）。依使用者決定「都先算系外」：別系必修、語言中心等非系所單位、只有進修部班次的課都先算系外，不套用系外選修的機械認列條件；是否計入畢業仍須向系辦確認；
  5. 其餘（課程表查不到、本系課號但不在科目表）→ `未確認`／`unspecified`。
  課程表與學生系所只為分類空白的列查一次；查詢失敗時只用 1、2 步，不讓整份修課紀錄載入失敗。

# 變更報告清單

本清單依變更報告新增時間排序，從新到舊排列。

## 2026-12-07

- [備選視窗、首次設定學分、方案常駐、回饋儲存加速、等待畫面](./2026-12-07-alternatives-onboarding-plans-loading.md)

## 2026-12-05

- [Agent 工具全面修正：查課範圍與欄位、評價、涼課、假設句、核對備用回答](./2026-12-05-agent-tool-scope-edge-cases.md)
- [一行指令、一個網址啟動 demo（打包版含 MyFCU 匯入）](./2026-12-05-single-port-demo-start.md)

## 2026-12-04

- [課程主題文案預先產生、啟動預熱、Profile 只查一人、方案重新整理後保留](./2026-12-04-precomputed-copy-warmup-plan-restore.md)
- [課程表快取、排課狀態跨頁保留、載入失敗可重試、移除 Python 提示](./2026-12-04-course-cache-scheduling-state.md)
- [首頁版面位移歸零、App.css 依頁面拆分](./2026-12-04-dashboard-cls-css-split.md)
- [首頁只載入最新一份已存課表](./2026-12-04-saved-schedule-latest-only.md)

## 2026-12-03

- [Lighthouse 開頁優化](./2026-12-03-lighthouse-page-load.md)
- [首頁方案改回下拉選單、刪除首頁課程主題區塊](./2026-12-03-plan-dropdown-remove-dashboard-topics.md)
- [課程主題直接調整、畢業頁拆核心與一般選修、隱私頁說明收合](./2026-12-03-topic-edit-elective-breakdown-privacy.md)

## 2026-11-29

- [校外、企業實習不主動推薦](./2026-11-29-exclude-application-internships.md)
- [歷史修課標籤接進 s_tag 與 s_vec（#50 後半）](./2026-11-29-historical-tags-into-stag-svec.md)
- [歷史學期 rag_tag 產生與匯入共用 MySQL（#50）](./2026-11-29-historical-course-tags-import.md)

## 2026-11-28

- [換課只改目前方案、2選1 放回首次流程、問答拿掉中沙漏、備選加速](./2026-11-28-plan-swap-onboarding-quiz-alternatives.md)
- [學分補到上限、探索候選範圍、起點分類、設定頁與課程主題問答](./2026-11-28-credits-explore-setup-quiz.md)
- [畢業學分頁深色主題修正](./2026-11-28-graduation-dark-theme.md)
- [設定頁可修改系所、年級、班級](./2026-11-28-edit-student-scope.md)
- [首頁、Agent、查詢、探索與設定頁的 10 項修改](./2026-11-28-dashboard-agent-ux.md)

## 2026-11-27

- [MyFCU 部分匯入擴及六個分類、欄位格式與擷取診斷；深色主題對比修正](./2026-11-27-myfcu-all-category-partial-import-and-dark-theme.md)

## 2026-11-24

- [Agent 讀取並修改課程主題偏好（ADR-037）](./2026-11-24-agent-topic-interests.md)
- [Agent：查課修正、聊天偏好直接存、找替代課與換課（ADR-036）](./2026-11-24-agent-query-prefs-swap.md)
- [拿掉首頁「本學期課程主題」區塊、補回 AGENTS.md 的 om 一節](./2026-11-24-remove-topic-tree-and-restore-om.md)
- [PR #41 合入最新 main 並解衝突](./2026-11-24-pr41-merge-main.md)
- [探索頁排除全校共同必修](./2026-11-24-explore-exclude-common-required.md)
- [探索頁起點選單：「沒有課程資料」改為「尚未建立比較資料」](./2026-11-24-explore-unavailable-label.md)
- [探索頁「從一門課出發」改用課名、說明、主題三種相近程度（ADR-035）](./2026-11-24-explore-three-similarities.md)
- [MyFCU 匯入的修課紀錄：讀取時補分類擴充為五步](./2026-11-24-imported-history-classification.md)

## 2026-11-23

- [整合隊友的學生註冊與 MyFCU 歷史修課匯入（ADR-034）](./2026-11-23-integrate-myfcu-history.md)
- [探索頁主題門檻：停用「共同用詞」、要求相同主題與最低分數（ADR-033）](./2026-11-23-explore-topic-gate.md)
- [探索頁逐課檢查：D1249697 從一門課出發與修課輪廓](./2026-11-23-explore-page-audit-D1249697.md)
- [移除舊的文字興趣欄位 interests／preferredKeywords（先轉移再刪除）](./2026-11-23-remove-legacy-interest-fields.md)
- [修法 A：AI 聊天這次有給關鍵字時，興趣軸只用這次的關鍵字](./2026-11-23-interest-pipeline-fix-a.md)
- [課程主題問答接管線第 4 段：排課興趣軸納入勾選的標籤](./2026-11-23-interest-pipeline-scoring-policy.md)

## 2026-11-22

- [課程主題問答接管線：s_vec 段](./2026-11-22-interest-pipeline-s-vec.md)
- [課程主題問答接管線：S_tag 段（服務層測試與排課實測）](./2026-11-22-interest-pipeline-s-tag.md)
- [課程主題問答接管線第 1 段：探索卡依問答結果挑課](./2026-11-22-interest-pipeline-exploration-cards.md)
- [課程主題問答：三層沙漏細項頁（預算分群、熱門、搜尋）](./2026-11-22-interest-questionnaire-funnel-detail-page.md)
- [課程主題問答 v1 第一階段：出題服務、取消自動展開、設定頁問答；歷史修課視窗全部展開](./2026-11-22-interest-questionnaire-v1-stage1.md)

## 2026-11-20

- [課程主題選單新增「人工智慧」選項、明確選擇的太常見標籤計分，並補路由測試](./2026-11-20-curated-ai-topic-and-route-tests.md)
- [課程主題選擇改版 Step G：驗收、「調整」對話框修正與 student_id 回填](./2026-11-20-interest-selections-step-g.md)
- [課程主題選擇改版 Step F：ADR、資料結構與測試計畫文件](./2026-11-20-interest-selections-step-f.md)
- [課程主題選擇改版 Step E：設定頁三組選單與追問對話框](./2026-11-20-interest-selections-step-e.md)
- [課程主題選擇改版 Step D：追問服務與保存驗證](./2026-11-20-interest-selections-step-d.md)
- [課程主題選擇改版 Step C 後續：本系隱藏清單與內容命名](./2026-11-20-interest-selections-step-c-followup.md)
- [課程主題選擇改版 Step C：選單分組、設定檔與候選池快取](./2026-11-20-interest-selections-step-c.md)
- [課程主題選擇改版 Step B：interestSelections 進入 S_tag 先驗](./2026-11-20-interest-selections-step-b.md)
- [課程主題選擇改版 Step A：interestSelections 資料模型](./2026-11-20-interest-selections-step-a.md)
- [設定頁「剩餘學期數」標籤註明包含當學期](./2026-11-20-remaining-semesters-label.md)

## 2026-10-26

- [UI／UX 全面檢查：導覽列統一、方案切換與說明恢復、移除方案比較與橘色通知](./2026-10-26-ui-ux-audit.md)
- [設定頁恢復「主要修課路徑」「想接觸的課程主題」選項與「重新探索課程主題」按鈕](./2026-10-26-setup-interest-options-restored.md)

## 2026-10-16

- [同意頁「個人化來源」顯示錯誤，以及已設定使用者每次登入都要重走引導流程](./2026-10-16-onboarding-source-label-and-setup-state.md)
- [課程文字向量 v2（含教學大綱）產生與探索／排課 A/B](./2026-10-16-course-text-vector-v2-ab.md)

## 2026-10-15

- [歷年教學大綱：讀取組員匯入的 Course_Syllabi 與文字向量 v2 接線](./2026-10-15-course-syllabi-db-import.md)
- [課程詳情「先修條件」顯示成 [object Object] 的修正](./2026-10-15-course-prerequisites-display.md)
- [協同過濾階段 8：用 10 位 Persona 模擬演練 CF active 與 #32 比較](./2026-10-15-cf-stage8-persona-rehearsal.md)
- [Persona 實測剩餘 6 項發現的修正（探索、查詢、推薦理由、儲存提示、個人化來源、語意相似與系列課）](./2026-10-15-persona-findings-fixes.md)
- [AI 對話推薦品質修正（忠實度檢查誤判、查詢次數上限、無效的資料更新提議）](./2026-10-15-ai-chat-recommendation-quality.md)
- [s_vec／s_cf 切 active，以及四類測試與 10 位 Persona UX 實測](./2026-10-15-active-switch-and-persona-ux-test.md)

## 2026-10-14

- [協同過濾與 User Embedding：階段 7 協同過濾同意、課程共現表與 s_cf shadow](./2026-10-14-collaborative-filtering-stage7.md)
- [協同過濾與 User Embedding：階段 6 s_vec 以 shadow 接入排課與 α 總和檢查](./2026-10-14-vector-interest-shadow-stage6.md)
- [協同過濾與 User Embedding：階段 5 歷史修課回饋視窗（含 Codex 階段 4 審查）](./2026-10-14-history-feedback-stage5.md)
- [階段 4：系外保留候選改用 s_vec](./2026-10-14-external-reservation-stage4.md)

1. [階段 4：課程文字向量本機原型與探索 A/B](./2026-10-14-course-text-exploration-stage4.md)
2. [rag_tag 同義詞合併（標籤目錄 v3）](./2026-10-14-tag-synonym-merge.md)
3. [標籤相近表：中英對照重算（試驗，不採用）](./2026-10-14-tag-neighbors-bilingual-trial.md)
4. [協同過濾與 User Embedding：階段 4 探索功能改用 s_vec](./2026-10-14-explore-by-profile-stage4.md)
5. [標籤向量降權套用與同義詞合併候選](./2026-10-14-tag-downweights-and-synonym-candidates.md)
6. [協同過濾與 User Embedding：階段 3 使用者向量與 s_vec（離線）](./2026-10-14-user-tag-vector-stage3.md)
7. [協同過濾與 User Embedding：階段 2 標籤相近表（文字 embedding）](./2026-10-14-tag-embedding-stage2.md)
8. [協同過濾與 User Embedding：階段 1 標籤空間課程向量](./2026-10-14-tag-vector-stage1.md)
9. [協同過濾與 User Embedding：階段 0 現況量測](./2026-10-14-cf-embedding-stage0-baseline.md)
10. [構想：協同過濾與 User Embedding 的搭建方式，以及如何接進排課流程](./2026-10-14-cf-user-embedding-design.md)

## 2026-10-11

1. [實驗：「CP ＋ 標籤興趣」對「v2 ＋ 標籤興趣」，10 位 Persona](./2026-10-11-cp-plus-tag-interest-persona-experiment.md)
2. [把 main（PR #27）合併進 backend；修正搜尋頁切換分頁後殘留舊結果](./2026-10-11-merge-main-pr27-and-search-stale-results.md)
3. [rag-tag-interest-v1 階段 6：Persona scheduler off／active 重播](./2026-10-11-rag-tag-interest-stage6-persona-replay.md)

## 2026-10-10

1. [rag-tag-interest-v1 階段 6 第三階段：候選層計分接線](./2026-10-10-rag-tag-interest-candidate-ranking-stage6.md)
2. [rag-tag-interest-v1 階段 6 第二階段：同意感知的 profile shadow 資料流](./2026-10-10-rag-tag-interest-ranking-stage2.md)
3. [rag-tag-interest-v1 階段 6 第一階段：純候選計分核心](./2026-10-10-rag-tag-interest-ranking-stage1.md)
4. [rag-tag-interest-v1 階段 6：三個候選池與候選分數資料流](./2026-10-10-rag-tag-interest-three-pools-score-flow.md)
5. [rag-tag-interest-v1 階段 6：初始興趣倍率設為 0.6](./2026-10-10-rag-tag-interest-alpha-initial-0-6.md)
6. [rag-tag-interest-v1 階段 6：對稱可調興趣倍率](./2026-10-10-rag-tag-interest-symmetric-adjustable-multiplier.md)
7. [rag-tag-interest-v1 階段 6：候選興趣分數方向修訂](./2026-10-10-rag-tag-interest-candidate-score-direction.md)
8. [rag-tag-interest-v1：10 位 Persona 四組排序比較](./2026-10-10-rag-tag-interest-persona-comparison.md)
9. [rag-tag-interest-v1 MySQL 服務層與探索頁瀏覽器驗收](./2026-10-10-rag-tag-interest-mysql-integration.md)
10. [rag-tag-interest-v1 階段 6 排課介接設計稿](../PLANS/2026-10-10-rag-tag-interest-v1-stage6-interface-design.md)

## 2026-10-09

1. [rag-tag-interest-v1 階段 5：合成情境與離線評估就緒度](./2026-10-09-rag-tag-interest-offline-evaluation-stage5.md)
2. [rag_tag「其他／待人工確認」完整重分類](./2026-10-09-rag-tag-pending-reclassification.md)
3. [rag_tag 興趣資格定稿與 MySQL 重算（階段 2 完成）](./2026-10-09-rag-tag-interest-eligibility-finalized.md)

## 2026-10-08

1. [rag_tag 逐課資格計算器與唯讀報表（階段 2）](./2026-10-08-rag-tag-interest-eligibility-stage2.md)
2. [rag_tag 興趣目錄與多路徑標籤解析（階段 1）](./2026-10-08-rag-tag-interest-catalog-stage1.md)
3. [rag_tag 語意同義詞合併確認](./2026-10-08-rag-tag-semantic-aliases-approved.md)
4. [rag_tag 排除清單 Excel 修訂：子分類拆分與同義詞對照](./2026-10-08-rag-tag-exclusions-excel-revision.md)
5. [rag_tag 排除清單 Excel 版與主分類／子分類對照](./2026-10-08-rag-tag-exclusions-excel.md)
6. [rag_tag 排除清單與保留標籤分類](./2026-10-08-rag-tag-exclusions.md)

## 2026-10-07

1. [rag_tag 興趣詞彙整理與候選流程（階段 1）](./2026-10-07-rag-tag-vocabulary.md)
2. [對照組（現行 v2）與實驗組（Choice Perceptron）的詳細比較](./2026-10-07-cp-vs-v2-detailed-comparison.md)
3. [修復 v2 偏好學習對 MILP 方案收不到訊號的問題](./2026-10-07-v2-learner-archetype-attribution.md)
4. [排課候選池納入系外選修；興趣比對改嚴；保留一個名額給系外](./2026-10-07-outside-electives-in-pool-and-stricter-interest-match.md)
5. [首頁排課不再用固定的 25 學分蓋掉個人學分上限](./2026-10-07-dashboard-respects-personal-credit-cap.md)
6. [Roadmap #10 任務 3B：Persona 帳號與同意紀錄、多使用者評估管線、模擬選擇腳本（試跑階段）](./2026-10-07-roadmap-10-3b-persona-simulation.md)

## 2026-10-03

1. [Roadmap #10 任務 4：系外與通識探索清單（Pardos & Jiang 2020）](./2026-10-03-roadmap-10-task4-exploration-list.md)

## 2026-10-02

1. [把 main 合併進 backend，解決 PR #24 的衝突](./2026-10-02-merge-main-into-backend.md)
2. [三個 demo persona 的年級由四年級更正為三年級](./2026-10-02-demo-persona-grade-correction.md)
3. [修復互動事件整合測試未關閉 MySQL pool，導致 npm test 延遲退出](./2026-10-02-fix-test-hang-mysql-pool.md)
4. [設定頁移除避開特定時段的大型時段格](./2026-10-02-remove-avoid-periods-settings-ui.md)
5. [PR #24 設定頁衝突：保留新版收合介面並整合興趣與剩餘學期](./2026-10-02-pr24-setup-conflict-resolution.md)
6. [畢業配額排完後補到最低學分；benchmark 載入器對齊線上路徑；修課紀錄分類回填](./2026-10-02-graduation-quota-credit-floor-top-up.md)

## 2026-10-01

1. [Roadmap #10 任務 2：以 D_bin 目標取代暫時的方案挑選器](./2026-10-01-roadmap-10-task2-dbin-subset-selection.md)

## 2026-09-22

1. [Roadmap #10 任務 3B-0（第一段）：pilot 的兩個阻塞前提與 CP sufficiency codec](./2026-09-22-roadmap-10-3b0-pilot-prerequisites.md)

## 2026-09-21

1. [移除課程後的「本次避開清單」＋ Chat Agent 取得規劃狀態](./2026-09-21-session-avoidance-and-planning-context.md)
2. [依畢業缺口與剩餘學期分配本學期選修／通識／系外課程](./2026-09-21-graduation-aware-semester-allocation.md)
3. [Roadmap #10 任務 3A：Choice Perceptron 的資料層與 shadow learner](./2026-09-20-roadmap-10-choice-perceptron-3a.md)

## 2026-09-20

1. [Roadmap #10 任務 1 修正：主軸訊號判定（評價下限、可達範圍、no-signal 與不可行的界線）](./2026-09-20-roadmap-10-axis-signal-correction.md)

## 2026-09-19

1. [Roadmap #10 任務 1：HiGHS MILP＋Dinkelbach 候選池](./2026-09-19-roadmap-10-milp-candidate-generation.md)
2. [Roadmap #10 任務 1：HiGHS 求解器 spike（真實候選池量測，GO）](./2026-09-19-roadmap-10-highs-spike.md)

## 2026-09-18

1. [Roadmap #10 方案塌縮診斷：去重前逐策略對帳入選與未入選原因](./2026-09-18-roadmap-10-collapse-diagnostics.md)
2. [Roadmap #10 多方案量化驗收：真實 MySQL 唯讀 benchmark 與正式門檻](./2026-09-18-roadmap-10-acceptance.md)
3. [實作 roadmap #13C／#13D：B～F 班級適用規則、同系跨年級選修、本系優先排序](./2026-09-18-implement-13c-13d-eligibility-rules.md)
4. [更新 DEPARTMENT_MAPPING.md：記錄 #13C 待確認問題的答案](./2026-09-18-department-mapping-13c-answers.md)
5. [修復 K5／P0-4：已通過的課號放進指定清單時不再讓整份請求失敗](./2026-09-18-fix-k5-p0-4-already-taken-must-take.md)

## 2026-09-17

1. [修復 K3／P0-3：學習權重在排課路徑生效](./2026-09-17-fix-k3-p0-3-learned-weights-on-scheduling-path.md)
2. [修復 K2／P0-2：Dashboard 用固定字串覆寫忠實度檢查過的 Agent 回覆](./2026-09-17-fix-k2-dashboard-reply-override.md)
3. [修復 K25／P0-0：`getMysqlCourses()` 欄位名稱與共用資料庫不符](./2026-09-17-fix-k25-course-sections-columns.md)
4. [修正 D3／D4／D6／D26–D29（過時文件與註解）](./2026-09-17-resolve-d3-d4-d6-d26-d29.md)
5. [修正 D24／D25／D30，刪除 D5（過時文件）](./2026-09-17-resolve-d5-d24-d25-d30.md)
6. [刪除 project-guide 專案說明文件集（與 application-portfolio 功能重複）](./2026-09-17-remove-project-guide.md)

## 2026-09-13

1. [新增 project-guide 專案說明文件集（12 檔）](./2026-09-13-project-guide-documentation-set.md)
2. [退役 Profile v0 相容層](./2026-09-13-retire-profile-v0-compatibility.md)
3. [Profile 欄位去重、課程評量欄位接線與 v0 相容層修復](./2026-09-13-profile-field-dedup-and-evaluation-columns.md)

## 2026-09-11

1. [專案外部資料需求 PDF](./2026-09-11-project-external-data-requirements-pdf.md)
2. [課程年級、Profile 擴充與已存課表接線](./2026-09-11-course-grade-profile-saved-schedules.md)

## 2026-09-10

1. [Saved_Schedules／Profile 擴充 migration 與避開教師限制](./2026-09-10-saved-schedules-profile-extras-avoid-instructors.md)

## 2026-09-08

1. [Roadmap #36（二輪）：修正 preference sensitivity sweep 的量測方法](./2026-09-08-roadmap-36-sensitivity-sweep-fix.md)

## 2026-09-07

1. [Roadmap #40：補齊個人化學習訊號缺口](./2026-09-07-roadmap-40-preference-signal-gaps.md)
2. [Roadmap #35：排課引擎 feasibility／constraint violation benchmark](./2026-09-07-roadmap-35-scheduler-benchmark.md)
3. [Roadmap #34：Agent 自然語言需求理解 eval](./2026-09-07-roadmap-34-agent-understanding-eval.md)
4. [Roadmap #41（第二段）：課程指涉解析到 section 實體](./2026-09-07-roadmap-41-course-reference-resolution.md)
5. [Roadmap #41（第一段）：tool retry 的 terminal 語意](./2026-09-07-roadmap-41-tool-retry-terminal-outcome.md)

## 2026-09-06

1. [Roadmap #37：explanation faithfulness 與 hallucination tests](./2026-09-06-roadmap-37-explanation-faithfulness.md)
2. [Roadmap #36：personalization baseline 與 preference sensitivity A/B](./2026-09-06-roadmap-36-personalization-baseline-ab.md)
3. [三組 demo persona 與歷史修課資料](./2026-09-06-demo-personas-and-course-history.md)

## 2026-09-05

1. [Roadmap #5B：per-user 加權方向（同一評價分數對不同使用者相反符號）](./2026-09-05-roadmap-5b-per-user-preference-direction.md)

## 2026-09-04

1. [Roadmap #31：冷啟動、偏好重設、時間衰減與資料不足策略](./2026-09-04-roadmap-31-cold-start-reset-decay-and-source.md)
2. [Roadmap #30：可重現的 per-user preference update pipeline](./2026-09-04-roadmap-30-preference-learning-pipeline.md)

## 2026-09-03

1. [Roadmap #28：雙帳號資料隔離驗收](./2026-09-03-roadmap-28-account-isolation.md)
2. [Roadmap #27：多方案比較 UI 與 counterfactual explanation](./2026-09-03-roadmap-27-plan-comparison-and-counterfactual.md)
3. [解決 PR #14（多格式課表匯出）與 main 的合併衝突](./2026-09-03-pr14-schedule-export-conflict-resolution.md)

## 2026-08-31

1. [Roadmap #26：每門推薦課的證據導向理由](./2026-08-31-roadmap-26-evidence-based-reason.md)
2. [Roadmap #10：修復多方案塌縮（variant 權重表、涼度來源標記）](./2026-08-31-roadmap-10-plan-diversity.md)
3. [Roadmap #25：Tool allowlist、工具結果信封與非法課程 id 過濾](./2026-08-31-roadmap-25-tool-allowlist-and-envelope.md)
4. [Roadmap #23 第二輪：通識畢業認列、推薦候選範圍與過期文件更正](./2026-08-31-roadmap-23-general-education-recognition.md)
5. [Roadmap #23：版本化畢業規則、逐門認列追溯與補學分推薦修正](./2026-08-31-roadmap-23-versioned-graduation-rules.md)
6. [Roadmap #24 第二輪：結構性矛盾完整化、理解回講與 golden set](./2026-08-31-roadmap-24-golden-set-and-interpretation.md)
7. [Roadmap #24：永久寫入確認閘門、身分更正與排課前矛盾偵測](./2026-08-31-roadmap-24-requirement-gate.md)

## 2026-08-30

1. [`intent` 不再謊報工具成功，並放寬 Agent 步數上限](./2026-08-30-honest-intent-and-step-limit.md)
2. [AI Agent 改用 OpenAI 與原生 tool calling](./2026-08-30-openai-native-tool-calling.md)
3. [Roadmap #22：bounded backtracking 排課修復](./2026-08-30-roadmap-22-bounded-backtracking-repair.md)

## 2026-08-29

1. [移除退課原因略過選項並完成 Roadmap #21 責任交接](./2026-08-29-remove-withdrawal-skip-option.md)
2. [Roadmap #22 實作計畫文件](./2026-08-29-roadmap-22-plan-documentation.md)

## 2026-08-26

1. [埋互動 log：推薦曝光、最終選擇與退選原因（Roadmap #2）](./2026-08-26-interaction-logging.md)

## 2026-08-23

1. [讓 PR #11 與後續 backend pull request 執行 GitHub Actions CI](./2026-08-23-pr11-backend-ci.md)
2. [補齊 PR #3 的加退選、持久化關注、搜尋重設與登入／選單 UI/UX](./2026-08-23-pr3-ui-ux-alignment.md)

## 2026-08-22

1. [選擇性整合 PR #3：修復搜尋加選、課表儲存與關注同步](./2026-08-22-pr3-course-search-schedule-sync.md)
2. [建立互動資料隱私、匿名化、consent 與保存規則（Roadmap #33）](./2026-08-22-interaction-data-privacy.md)

## 2026-08-21

1. [定義 InteractionEvent schema 與回饋原因（Roadmap #29）](./2026-08-21-interaction-event-schema.md)

## 2026-08-20

1. [修復共同必修（Roadmap #15）的 adversarial review 發現（3 項）](./2026-08-20-corequisite-adversarial-review-fixes.md)
2. [實習課程需與同名正課一併排入（Roadmap #15）](./2026-08-20-corequisite-internship-pairing.md)
3. [修復 backend 分支的 adversarial review 發現（3 項）](./2026-08-20-adversarial-review-fixes.md)
4. [建立 hard/soft constraint schema、獨立 validator、放寬階梯、conflict set（Roadmap #21）](./2026-08-20-hard-soft-constraint-schema.md)

## 2026-08-19

1. [個人化路線圖狀態對齊](./2026-08-19-roadmap-status-alignment.md)
2. [內容偏好從硬過濾改成軟懲罰（Roadmap #3）](./2026-08-19-content-preference-soft-scoring.md)

## 2026-08-17

1. [評價驅動的涼度評分（Roadmap #4）](./2026-08-17-review-driven-easiness.md)

## 2026-08-15

1. [#20 Active Term 過濾與候選課程可追溯 metadata](./2026-08-15-active-term-and-eligibility-metadata.md)

## 2026-08-07

1. [任務進度追蹤同步](./2026-08-07-progress-tracking-update.md)
2. [#12A 課程分類與搜尋一致性](./2026-08-07-course-category-consistency.md)

## 2026-08-06

1. [F7 課程搜尋班級契約修正](./2026-08-06-course-search-grade-class-contract.md)
2. [個人歷年修課成績資料匯入](./2026-08-06-personal-course-history-import.md)
3. [F13 畢業進度缺少歷史修課資料提示](./2026-08-06-graduation-history-data-warning.md)

## 2026-08-04

1. [班別收斂、核心選修分類、系外選修條件與畢業學分分離](./2026-08-04-class-scope-core-electives-and-credit-split.md)
2. [以官方選課規則取代寫死的學分數字](./2026-08-04-official-course-selection-rules.md)
3. [department 寫入型別檢查與髒值警告去重修正（D3 後續）](./2026-08-04-department-write-validation.md)

## 2026-08-02

1. [修復同一門課的多個班次被同時排入](./2026-08-02-one-section-per-course.md)
2. [依系所與年級收斂必修範圍（#13）](./2026-08-02-required-course-scope.md)
3. [修復 department 含字面單引號（D3）](./2026-08-02-department-quote-d3.md)
4. [修復 avoid_time 格式不符導致封鎖時段靜默失效（D2）](./2026-08-02-avoid-time-format.md)

## 2026-08-01

1. [PR #1 稽核與自動化測試](./2026-08-01-pr-audit-and-tests.md)
2. [修復無時間課程被無限排入（#14）](./2026-08-01-unscheduled-courses.md)
3. [統一評價統計與星期顯示](./2026-08-01-review-stats-and-weekday-consistency.md)
4. [資料庫完整稽核](./2026-08-01-database-audit.md)
5. [修復評價資料表名稱錯誤（D1）](./2026-08-01-fix-course-reviews-d1.md)
6. [系所簡稱對照表確認更新](./2026-08-01-department-mapping-confirmation.md)
7. [排課演算法與資料庫對齊](./2026-08-01-align-scheduler-with-database.md)
8. [接上 MySQL 並修復課程時間解析](./2026-08-01-mysql-connection-and-time-parsing.md)
9. [新增 commit-push 提交流程 skill](./2026-08-01-commit-push-skill.md)
10. [前後端對接稽核與修復追蹤（持續更新）](./2026-08-01-frontend-backend-alignment-audit.md)
11. [個人化推薦演算法改造路線圖（持續更新）](./2026-08-01-personalization-roadmap.md)

## 2026-06-11

1. [MySQL 資料庫存取](./2026-06-11-mysql-database-access.md)

## 2026-06-08

1. [調整變更報告索引排序](./2026-06-08-change-report-index-order.md)
2. [更新 Demo 登入帳密](./2026-06-08-update-demo-login-credentials.md)
3. [Git Commit / Push 說明規範](./2026-06-08-git-commit-push-summary-rule.md)
4. [Lint、排課邏輯、中文編碼與瀏覽器測試](./2026-06-08-lint-scheduling-encoding-browser-test.md)

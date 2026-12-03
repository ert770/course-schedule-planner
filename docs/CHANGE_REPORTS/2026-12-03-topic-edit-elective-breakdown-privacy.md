# 課程主題直接調整、畢業頁拆核心與一般選修、隱私頁說明收合（含第二輪調整）

- 日期：2026-12-03
- 是否 commit／push：否

## 修改檔案

| 檔案 | 內容 |
| --- | --- |
| `client/src/components/Profile/InterestQuestionnaire.jsx` | 新增 `directEdit`：已有保存的主題時直接列出方向與具體主題，可移除方向、取消勾選主題後保存；「新增其他方向或主題」才進問答 |
| `client/src/pages/SetupPage.jsx`、`client/src/pages/DashboardPage.jsx` | 完成首次設定後的設定頁與首頁「編輯課程主題」改用直接調整；首次設定仍走問答 |
| `server/src/routes/graduation.js` | 新增 `buildElectiveBreakdown()` 與回應欄位 `electiveBreakdown` |
| `client/src/pages/GraduationPage.jsx` | 「尚缺本系選修」卡片顯示核心選修、一般選修兩行 |
| `client/src/pages/PrivacyPage.jsx`、`client/src/App.css` | 四個用途的說明改成標題右側的 ⓘ；Raw Chat、結構化偏好、研究三段收進「資料保存方式」；移除「目前的個人化來源」，「重設學到的偏好」移到下方操作列 |
| `client/src/pages/OnboardingPage.jsx` | 移除「目前個人化來源」 |
| `server/test/electiveBreakdown.test.js` | 新增 4 項測試 |
| `docs/API_SPEC.md` | 補 `electiveBreakdown` 欄位 |

## 規則

- 核心選修依 `csCurriculum.js`（114 學年度必選修科目表 `c.` 清單）以課號 `IECS` 開頭且課名相符認列；其餘本系選修算一般選修。
- 核心選修超過 12 學分的部分計入一般選修（使用者決定），兩個缺口相加等於 `gaps.elective`。
- 只有資訊工程學系有分類資料，其他系所不顯示拆分。

## 影響範圍

- 不影響排課與畢業學分總數；`gaps.elective` 不變。
- `PreferenceSourceBadge.jsx` 已沒有頁面使用，檔案保留。

## 測試與驗證

- `npm run lint`、`npm run build` 通過；前端工具單元測試 23 項通過。
- 後端 `node --check`；`npm test` 2,126 項：2,112 通過、14 略過、0 失敗。
- 瀏覽器（本機 server＋client，示範帳號）：
  - 畢業頁：本系選修缺 6 學分 → 核心選修已達標（12/12）、一般選修尚缺 6（10/16），與 API 一致。
  - 隱私頁：4 個 ⓘ；按 ⓘ 展開說明但勾選不變；「資料保存方式」可展開收合；不再出現個人化來源；重設按鈕在操作列。
  - 設定頁「課程興趣」與首頁「編輯課程主題」都直接顯示 12 個方向、43 個主題的勾選清單；未修改時保存鈕停用，取消勾選或移除方向後可保存；「新增其他方向或主題」進入第 1／3 題。驗證時沒有按保存，示範帳號資料未變。
  - console 只有既有的 `controlled-browser/config` 404（本機未開放 MyFCU 匯入）。
- 首次設定的問答流程沒有實際跑（需新帳號），程式路徑未改。

## 第二輪調整（同日）

| 檔案 | 內容 |
| --- | --- |
| `client/src/pages/SetupPage.jsx` | 完成首次設定後，「課程探索」成為獨立區塊（與基本資料、課程興趣並列），頁尾的探索按鈕移除 |
| `client/src/pages/GraduationPage.jsx`、`client/src/App.css` | 補救建議改用尋找課程頁的課程卡（多「可補○○」標籤）；刪除「尚缺自由選修」卡片與「我的關注課程」區塊；核心／一般選修改為展開後顯示，格式同通識細節拆解 |
| `server/src/routes/graduation.js` | 畢業頁補救建議由 3 門改為 20 門（`GRADUATION_RECOMMENDATION_LIMIT`） |
| `client/src/components/Profile/CreditRangeInput.jsx` | 學分視窗只留「最高學分」下拉選單；最低學分沿用已存值，若選的最高低於最低則一併調低 |
| `client/src/components/Profile/PreferenceSourceBadge.jsx` | 刪除（已無頁面使用），並移除相關 CSS |

驗證：lint、build 通過；前端工具測試 23 項、後端 `npm test` 2,126 項（2,112 通過、14 略過、0 失敗）。
瀏覽器（示範帳號，只看不保存）：畢業頁 4 張缺口卡（無自由選修）、無關注課程區塊、補救建議 20 張課程卡（本系選修 10、通識 10）、本系選修展開後顯示核心 12/12、一般 10/16；
設定頁 3 個區塊，「課程探索」內有開始探索按鈕，頁尾不再有探索按鈕；首頁學分視窗只有 1 個最高學分下拉、沒有輸入框。

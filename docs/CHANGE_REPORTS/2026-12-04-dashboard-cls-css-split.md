# 首頁版面位移歸零、App.css 依頁面拆分

## 修改日期

2026-12-04

## 背景

打包版首頁的 Lighthouse 報告還剩下三項：版面位移、無用的 CSS 和無用的 JavaScript。DOM 大小由使用者決定不處理。

## 修改檔案

- `client/src/pages/DashboardPage.jsx`：處理版面位移（見下方「版面位移」）。
- `client/src/App.css`：從 78 KB 縮成約 28 KB，只留首頁與共用元件會用到的樣式。
- 新增各頁或各元件自己的 CSS，由該頁或該元件 import：
  - `pages/AuthPages.css`：登入、註冊
  - `pages/OnboardingPage.css`、`pages/SetupPage.css`、`pages/PrivacyPage.css`、`pages/GraduationPage.css`、`pages/SearchPage.css`、`pages/ExplorePage.css`
  - `pages/CourseHistoryPages.css`：歷史修課頁與開發用 mock 頁
  - `components/Profile/InterestQuestionnaire.css`
  - `components/CourseCard/CourseList.css`：搜尋、探索、畢業三頁共用的課卡樣式，由 `CourseActions` 載入，因為三頁都會用到它
  - `components/Chat/ChatPanel.css`、`components/Setup/AvoidTimePicker.css`
- 上面 import 這些 CSS 的頁面與元件各加了一行 import。

## 主要改動

### 版面位移

量測方式：打包版首頁，用 `PerformanceObserver` 讀 `layout-shift`。

| 尺寸 | 改前 | 改後 |
| --- | --- | --- |
| 手機 375×812 | 0.2047 | 0 |
| 桌面 1350×940 | 0.0072 | 0 |

使用者那份報告量到 0.013，比上表的桌面數字高，應該是在不同的視窗尺寸下量的。

找到四個來源，處理方式如下：

1. **方案／避開課程的工具列在課表載入後才出現**，把課表往下推 47px。
   - 改成載入完成後才一起顯示工具列。
   - 課表外框用 `key` 在載入完成時換成新節點，新節點出現不算位移。
2. **學分標籤要等 Profile 回來才出現**。它從短字串變成長字串，桌面版的標題列因此從一行換成兩行。
   - 載入前先放同樣文字的隱形標籤佔位，標題列一開始就是最終的排法。
3. **手機版排在課表下方的「我的排課偏好」面板**，標籤載入後從 36px 長到 300px，把聊天面板往下推。
   - 載入中先保留 300px 高度（`aria-busy="true"` 時 `min-height: 300px`，只在 ≤1100px 生效）。
4. **聊天輸入區上方的「查看範例」**在對話紀錄載入後才出現，把輸入框往上推。
   - 載入中先放一份隱形的範例列佔位。
   - 已知取捨：沒有任何對話紀錄的新使用者，佔位消失時輸入框會往下移一次。多數使用者有紀錄，所以選這個方向。

### 無用的 CSS

原本 `App.css` 不論開哪一頁都整份載入，裡面混著各頁的樣式。

拆分規則：
- 逐條規則找出它的 class 在哪些檔案用到；`@media` 區塊裡的規則逐條拆開判斷。
- **留在 `App.css`**：首頁（含 main bundle）會用到的。
- **搬到該頁或該元件的 CSS**：只有其他頁或元件用到的。
- **刪除**：class 在整個前端（含 `server/src`、`index.html`）都找不到的規則，約 13.7 KB。例如舊版的 onboarding、技能樹、`course-browser`、已不存在的關注清單區塊。

搬到另一個檔案後，該檔案會比 `App.css` 晚載入，可能改變樣式的覆蓋順序。為此：
- 跟後面留在 `App.css`、共用同一個 class 的規則有衝突的，就不搬。
- 同一組頁面的規則合併在同一個檔案，保留原本的先後順序。

| 檔案 | 改前 | 改後 |
| --- | --- | --- |
| 首頁主 CSS（`index-*.css`） | 70.99 KB（gzip 12.42 KB） | 30.91 KB（gzip 6.52 KB） |

### 無用的 JavaScript（不修改）

用 source map 拆解首頁主檔 `index.js`（212 KB）：
- `react-dom` 178 KB，約佔 84%。
- `ScheduleContext` 17 KB，首頁要用到。
- 其餘每個模組都不到 4 KB。

Lighthouse 報的 26 KB 主要是 React DOM 在首頁載入期間沒執行到的程式碼。把模組移出主檔，首頁照樣要下載，只是換到另一個檔案，所以不改。

## 影響範圍

- 首頁載入時：
  - 學分標籤、方案工具列和課表會在資料載入完才顯示，載入期間這些位置是空白（已佔好空間）。
  - 載入完成後的畫面與改前相同。
- 各頁的樣式維持不變（見驗證）。
- 有三個元件沒有任何頁面引用：`CourseCard.jsx`、`ChatPanel.jsx`、`AvoidTimePicker.jsx`。它們的樣式搬到各自的 CSS，不會被載入。這次沒有刪除這些元件。

## 測試與驗證

- `npm run lint`、`npm run build` 都通過。
- `npm test`：2127 項，2113 通過，0 失敗。
- 版面位移：用打包版（4173，接使用者的後端 27151）實測，數字見上方表格。
- 樣式逐元素比對：
  - 方法：另外打包一份改動前的版本（4174）。在新版頁面上，把 CSS 換成舊版的 CSS，比對每個元素 44 項 computed style（尺寸、間距、顏色、字型、邊框、排版等）。DOM 完全相同，只有 CSS 不同，所以能直接看出差異。
  - 桌面寬度：首頁、隱私頁、設定頁（三個分頁加上「修改基本資料」展開）、畢業頁、搜尋頁（含搜尋結果課卡）、探索頁、歷史修課頁、登入頁、註冊頁，全部 0 差異。
  - 登入、註冊頁用 `http://[::1]:4173` 開啟，避開 localhost 的登入 cookie，不必登出使用者的帳號。
  - 手機寬度：首頁、畢業頁、設定頁、探索頁、歷史修課頁，0 差異。
  - 比對時抓到一個錯誤並已修正：畢業、搜尋、探索三頁共用的課卡樣式一開始掛在 `CourseCard.jsx` 上，但它沒有任何頁面引用，導致畢業頁課卡沒有樣式（361 個元素有差異）。改掛在三頁都會載入的 `CourseActions.jsx` 後，差異歸零。
- 沒有比對到的頁面：
  - `/interest-exploration`：開啟時會向後端要探索卡片，可能留下紀錄，因此略過。它的 CSS 原本就獨立，這次沒有動。
  - `/onboarding/schedule`、`/history-import`：開啟時可能觸發排課或匯入，因此略過。它們用到的樣式都留在 `App.css`。
  - 只在操作後才出現的彈窗或狀態，除了上面列出的，其餘沒有逐一展開。
- 驗證期間用 demo 帳號 D1249697，只讀不存。驗證用的伺服器與暫存檔都已清除，`.claude/launch.json` 已還原。

## Commit 與 Push

已 commit 並 push 至 `origin backend`。

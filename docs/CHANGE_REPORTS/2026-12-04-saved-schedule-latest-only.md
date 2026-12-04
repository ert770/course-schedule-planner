# 首頁只載入最新一份已存課表

## 修改日期

2026-12-04

## 背景

打包版首頁的 Lighthouse 報告中，`GET /api/schedule/saved` 一支請求就佔了 3,476 KiB，約為整頁流量的 95%。

原因有兩個：
- 前端每次課表變更都會自動保存，而 `saveSchedule` 每次都新增一筆，不會覆蓋。
- 讀取時把該帳號的所有歷史版本全部傳回，但首頁只用最新的一份。

demo 帳號已累積 116 份。

## 修改檔案

- `server/src/services/memoryService.js`：新增 `getLatestSavedSchedule`。
  - MySQL：`ORDER BY created_at DESC, schedule_id DESC LIMIT 1`。
  - JSON 後備：用同樣的規則排序後取第一筆。
  - 這個規則和前端 `latestSavedSchedule` 一致。
- `server/src/routes/schedule.js`：`GET /schedule/saved` 支援 `?latest=1`。
  - 帶參數時回傳 `{ schedules: [最新一份] }`，沒有已存課表時回空陣列。
  - 不帶參數時照舊回傳全部。
- `client/src/services/api.js`：`scheduleAPI.getSaved` 改成帶 `latest=1`。
- `server/test/accountIsolation.test.js`：新增 AC1b，驗證以下三點。
  - `latest=1` 只回登入者自己最新的那份，不會拿到別人較新的課表。
  - 沒存過課表時回空陣列。
  - 不帶參數仍回傳全部。
- `docs/API_SPEC.md`：補上 `latest` 參數的說明。

## 影響範圍

- 首頁（`ScheduleContext`）載入已存課表時只下載一份。前端選最新一份的邏輯沒有改，回應格式也沒有改。
- 資料匯出（`GET /api/privacy/export`）和刪除帳號仍然處理全部歷史版本。
- 歷史版本仍然會持續累積。這次沒有清理資料庫內的舊資料，因為那會改動共用 MySQL 的資料，需要另外決定。

## 測試與驗證

- `node --check` 檢查了修改的兩個後端檔案。
- `npm test`：2127 項，2113 通過，0 失敗，其餘為原本就跳過的項目。
- 前端 `npm run lint`、`npm run build` 都通過。
- 瀏覽器驗證：另外開一組後端（3001，連本機 `.env` 的 MySQL）和前端（5175），用 demo 帳號 D1249697 登入。

| 請求 | 筆數 | 傳輸大小 | 耗時 |
| --- | --- | --- | --- |
| `/schedule/saved`（改前，全部） | 116 | 3,650,050 bytes | 1,461 ms |
| `/schedule/saved?latest=1`（改後） | 1 | 42,547 bytes | 440 ms |

- 首頁載入實際送出的是 `latest=1`，課表照常顯示 10 門課。
- `latest=1` 取回的課表（id 228），和前端從全部版本中挑出的那份完全相同。
- 重新整理頁面後，沒有新增任何保存請求，最新 id 仍是 228，證明載入時不會多寫一筆。
- console 沒有新的錯誤。出現的 401 是登入前的 `auth/me`。`controlled-browser/config` 回 404，是因為驗證用的一般後端沒有開 MyFCU 功能，與這次修改無關。
- 驗證期間只讀取，沒有保存任何資料。
- 這次沒有重跑 Lighthouse。使用者自己開的後端（27151）沒有自動重載，要重啟後才會載入新程式，之後由使用者重量。

## Commit 與 Push

已 commit 並 push 至 `origin backend`。

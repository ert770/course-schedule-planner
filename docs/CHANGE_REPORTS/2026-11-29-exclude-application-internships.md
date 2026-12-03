# 校外、企業實習不主動推薦

日期：2026-11-29

## 背景

試用問卷 6 人中有 3 人指出推薦了別系實習、企業實習，或「實習課不應直接加選」。查證：自動排課、備選、兩門課比較與畢業頁補學分建議
都沒有過濾；探索頁只排除課名結尾是「實習」的課，「校外專業實習(三)」這類以序號結尾的會漏掉。

## 修改檔案

| 檔案 | 內容 |
| --- | --- |
| `server/src/data/internshipCourse.js`（新） | `isApplicationInternship()`：須另外申請的職場實習判斷規則 |
| `server/src/skills/scheduler.js` | 候選前處理排除（`INTERNSHIP_APPLICATION_REQUIRED`）；使用者指定與重補修保留 |
| `server/src/services/replacementService.js` | 備選與 Agent 換課排除，原因 `internship` |
| `server/src/services/explorationService.js` | 起點與候選都排除 |
| `server/src/services/interestExplorationService.js` | 兩門課比較的候選排除 |
| `server/src/routes/graduation.js` | 補學分建議排除 |
| `server/test/internshipCourse.test.js`（新） | IN1～IN6，9 項 |
| `docs/SCHEDULING_LOGIC.md` | 新增規則一節 |

API 與資料格式沒有改，前端沒有改。

## 影響範圍

- 只影響系統主動推薦。搜尋、查課、手動加入與指定必排照舊；手動加選沒有另外擋。
- 校內實作課、必修實驗、正課搭配的實習（課號加 P）與「…實習導論」不受影響。
- 四年級可選的課變少，部分帳號的方案數會變。

## 測試與驗證

- `npm test`：2,122 項，2,108 通過、14 略過、0 失敗；修改檔案 `node --check` 通過。前端未改，未跑 lint／build。
- **A/B**（唯讀，記憶體計算，7 位真實學生＋10 位 Persona，同一份資料分別用 HEAD 與修改後的程式；只開 s_vec，未開 s_tag／s_cf）：
  修改前 17 個帳號中 6 個的方案含實習課（校外專業實習(二)(三)、企業實習），修改後 0 個；全部帳號都能排出課表。
- **瀏覽器**（Persona 9007、9010，前端 5173＋重新載入後的後端 27151；寫入請求攔截，未寫資料庫）：9007 備選 8 門、
  探索、補學分建議、兩門課比較候選都沒有實習課。console 只有登入前的 401 與既有的 `controlled-browser/config` 404。
  沒有在瀏覽器按「套用偏好排課」（會寫入推薦曝光），排課以上面的 A/B 驗證。

## Commit 與 push

未 commit、未 push（依使用者指示）。

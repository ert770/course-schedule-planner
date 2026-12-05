// 由後端直接提供打包好的前端（`client/dist`），demo 時只需要一個伺服器、一個網址（2026-12-05）。
//
// 先前打包版要另外開 `vite preview`（4173），再把 `/api` 轉給後端；兩邊 port 對不上時登入頁只顯示
// 「Unknown error」。現在 `npm start` 先打包，再由這裡送出網頁，`/api` 與網頁同一個來源。
//
// 規則：
//   - `client/dist/index.html` 不存在（還沒 build）時不掛任何東西，行為與先前相同。
//   - `assets/` 檔名帶雜湊，長快取；`index.html` 不快取，重新 build 後立刻看到新版。
//   - 不是 `/api` 開頭的 GET／HEAD 一律回 `index.html`，前端路由（/setup、/graduation…）重新整理才不會 404。
//   - `/api` 底下找不到的路徑回 404 JSON，不回網頁，避免前端把 HTML 當成 API 回應。

import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

export function resolveClientDistDir(env = process.env, serverSrcDir) {
  return env.CLIENT_DIST_DIR
    ? path.resolve(env.CLIENT_DIST_DIR)
    : path.resolve(serverSrcDir, '..', '..', 'client', 'dist');
}

export function hasClientBuild(distDir) {
  return fs.existsSync(path.join(distDir, 'index.html'));
}

/** 掛在所有 `/api` 路由之後。回傳是否有掛上前端。 */
export function mountClientBuild(app, distDir) {
  app.use('/api', (_req, res) => res.status(404).json({ error: '找不到這個 API' }));
  if (!hasClientBuild(distDir)) return false;

  const indexFile = path.join(distDir, 'index.html');
  app.use(express.static(distDir, {
    index: false,
    setHeaders(res, filePath) {
      if (filePath.startsWith(path.join(distDir, 'assets') + path.sep)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }));
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(indexFile);
  });
  return true;
}

export default { resolveClientDistDir, hasClientBuild, mountClientBuild };

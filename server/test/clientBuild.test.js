// 後端直接提供打包好的前端（2026-12-05，`npm start` 單一網址 demo）。
// 用暫存資料夾當假的 client/dist，在小型 express app 上驗證掛載行為，不碰真正的 client/dist。

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { hasClientBuild, mountClientBuild, resolveClientDistDir } from '../src/clientBuild.js';

async function startApp(distDir) {
  const app = express();
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  const mounted = mountClientBuild(app, distDir);
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  return { server, mounted, base: `http://127.0.0.1:${server.address().port}` };
}

describe('後端提供打包好的前端', () => {
  let dir;
  let withBuild;
  let withoutBuild;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'client-dist-'));
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>app</title>');
    fs.writeFileSync(path.join(dir, 'assets', 'a.js'), 'console.log(1)');
    withBuild = await startApp(dir);
    withoutBuild = await startApp(path.join(dir, 'missing'));
  });

  after(async () => {
    await new Promise(resolve => withBuild.server.close(resolve));
    await new Promise(resolve => withoutBuild.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('CB1 有 build 時：首頁與前端路由都回 index.html，且不快取', async () => {
    assert.equal(withBuild.mounted, true);
    for (const route of ['/', '/setup', '/graduation']) {
      const res = await fetch(withBuild.base + route);
      assert.equal(res.status, 200, route);
      assert.match(await res.text(), /<title>app<\/title>/u, route);
      assert.equal(res.headers.get('cache-control'), 'no-cache', route);
    }
  });

  test('CB2 assets 檔案照原樣送出，並帶長快取', async () => {
    const res = await fetch(`${withBuild.base}/assets/a.js`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'console.log(1)');
    assert.match(res.headers.get('cache-control'), /immutable/u);
  });

  test('CB3 API 不受影響；找不到的 API 回 404 JSON，不回網頁', async () => {
    const health = await fetch(`${withBuild.base}/api/health`);
    assert.deepEqual(await health.json(), { status: 'ok' });
    const missing = await fetch(`${withBuild.base}/api/does-not-exist`);
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('content-type'), /application\/json/u);
    assert.equal(typeof (await missing.json()).error, 'string');
  });

  test('CB4 沒有 build 時不掛前端：首頁照舊 404，API 照常', async () => {
    assert.equal(withoutBuild.mounted, false);
    assert.equal((await fetch(`${withoutBuild.base}/`)).status, 404);
    assert.equal((await fetch(`${withoutBuild.base}/api/health`)).status, 200);
    assert.equal((await fetch(`${withoutBuild.base}/api/does-not-exist`)).status, 404);
  });

  test('CB5 路徑解析：CLIENT_DIST_DIR 優先，否則是專案的 client/dist', () => {
    assert.equal(resolveClientDistDir({ CLIENT_DIST_DIR: dir }, '/x/server/src'), path.resolve(dir));
    assert.equal(resolveClientDistDir({}, path.join('/x', 'server', 'src')), path.resolve('/x', 'client', 'dist'));
    assert.equal(hasClientBuild(dir), true);
    assert.equal(hasClientBuild(path.join(dir, 'missing')), false);
  });
});

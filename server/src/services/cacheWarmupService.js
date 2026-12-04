// 伺服器啟動時預先載入常用快取，並定期在背景更新（2026-12-04）。
//
// 為什麼：課程表、評價、標籤索引、歷史標籤對照、課程共現表都有 10 分鐘左右的快取，
// 但只有「第一個請求」才會觸發載入。伺服器剛啟動或快取剛過期時，那位使用者要多等好幾秒
// （實測：history-feedback 冷 5 秒／熱 0.5 秒；排課冷的時候協同過濾一項就 4.3 秒）。
// 這裡在啟動後立刻載一次，之後每分鐘檢查一次：快取還有效時各個載入函式直接回傳記憶體內容，
// 幾乎不花時間；過期了就由這個背景工作重新載入，使用者遇到冷快取的機會只剩過期後不到一分鐘。
//
// 這些載入都是唯讀查詢；任何一項失敗只記錄，不影響其他項目，也不擋伺服器啟動。

import { getAll } from '../db/database.js';
import { isMysqlConfigured } from '../db/mysql.js';
import { resolveCfInterestMode } from '../skills/interestAlphas.js';
import { logger } from '../utils/logger.js';
import { getCachedCourseCatalog } from './courseCatalogCache.js';
import { loadLatestCourseNeighbors, loadSimulatedCourseNeighbors } from './courseNeighborService.js';
import { loadHistoryTagLookup } from './historicalCourseTagService.js';
import { getCourseTagIndex } from './userTagVectorService.js';

export const CACHE_WARMUP_INTERVAL_MS = 60 * 1000;

function buildTasks() {
  const tasks = [
    ['courses', () => getAll('courses')],
    ['reviews', () => getAll('reviews')],
    ['courseCatalog+tagIndex', async () => getCourseTagIndex(await getCachedCourseCatalog())],
    ['historyTagLookup', () => loadHistoryTagLookup()],
  ];
  if (resolveCfInterestMode(process.env.CF_INTEREST_MODE) !== 'off') {
    tasks.push(['courseNeighbors', () => loadLatestCourseNeighbors()]);
    tasks.push(['simulatedCourseNeighbors', () => loadSimulatedCourseNeighbors()]);
  }
  return tasks;
}

/** 依序跑一輪預熱，回傳各項耗時（毫秒）與失敗項目。 */
export async function warmCaches({ tasks = buildTasks() } = {}) {
  const timings = {};
  const failed = [];
  for (const [name, run] of tasks) {
    const started = Date.now();
    try {
      await run();
    } catch (error) {
      failed.push(name);
      logger.warn(`快取預熱失敗（${name}）：${error.message}`, { label: 'Warmup' });
    }
    timings[name] = Date.now() - started;
  }
  return { timings, failed };
}

let timer = null;

export function startCacheWarmup({ intervalMs = CACHE_WARMUP_INTERVAL_MS } = {}) {
  if (timer || !isMysqlConfigured() || process.env.NODE_ENV === 'test' || process.env.CACHE_WARMUP === 'off') return false;
  let running = false;
  const run = async (initial) => {
    if (running) return;
    running = true;
    try {
      const { timings } = await warmCaches();
      if (initial) {
        const total = Object.values(timings).reduce((sum, ms) => sum + ms, 0);
        logger.info(`快取預熱完成，共 ${total} ms：${JSON.stringify(timings)}`, { label: 'Warmup' });
      }
    } finally {
      running = false;
    }
  };
  void run(true);
  timer = setInterval(() => { void run(false); }, intervalMs);
  timer.unref?.();
  return true;
}

export function stopCacheWarmup() {
  if (timer) clearInterval(timer);
  timer = null;
}

export default { warmCaches, startCacheWarmup, stopCacheWarmup, CACHE_WARMUP_INTERVAL_MS };

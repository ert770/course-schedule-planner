// 課程主題問答的預先產生文案（`scripts/buildInterestQuestionnaireCopy.js` 產生）。
//
// 作答時即時請語言模型改寫，第一次要等 5～9 秒（2026-12-04 實測）；文案只依分類名稱與標籤名稱決定，
// 所以事先做好一輪，執行時查得到就直接用。檔案不存在或查不到時回 null，呼叫端照原本的流程處理。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'interestQuestionnaireCopy.generated.json');

export function directionCopyKey(group, categoryId) {
  return `${group}|${categoryId}`;
}

export function topicCopyKey(group, categoryId, tagId) {
  return `${group}|${categoryId}|${tagId}`;
}

let data;
function load() {
  if (data !== undefined) return data;
  try {
    data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    data = null;
  }
  return data;
}

/** 測試用：注入或清除資料（傳 undefined 表示下次重新讀檔）。 */
export function setPrecomputedCopyForTests(value) {
  data = value;
}

export function getPrecomputedDirectionCopy(group, categoryId) {
  return load()?.directions?.[directionCopyKey(group, categoryId)] ?? null;
}

export function getPrecomputedTopicCopy(group, categoryId, tagId) {
  return load()?.topics?.[topicCopyKey(group, categoryId, tagId)] ?? null;
}

export function getPrecomputedCardQuestion(group, categoryId) {
  return load()?.cardQuestions?.[directionCopyKey(group, categoryId)] ?? null;
}

export default {
  directionCopyKey,
  topicCopyKey,
  getPrecomputedDirectionCopy,
  getPrecomputedTopicCopy,
  getPrecomputedCardQuestion,
  setPrecomputedCopyForTests,
};

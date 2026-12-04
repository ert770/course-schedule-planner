// 預先產生課程主題問答的選項文案，寫進 `src/data/interestQuestionnaireCopy.generated.json`。
//
// 用法：
//   node scripts/buildInterestQuestionnaireCopy.js --dry-run   只統計批次數，不呼叫語言模型
//   node scripts/buildInterestQuestionnaireCopy.js             產生一輪（已有的鍵略過）
//   node scripts/buildInterestQuestionnaireCopy.js --force     全部重新產生
//
// 為什麼：作答時即時請語言模型改寫，第一次打開要等 5～9 秒（2026-12-04 實測）。
// 文案只依「分類名稱＋標籤名稱」決定、與學生無關，所以可以事先做好。執行時查得到就直接用，
// 查不到（新方向、新標籤）才走原本的即時改寫／固定文案。
//
// 範圍：掃過所有系所×年級×班別的候選池（唯讀）。主問題的方向在不同班別底下的代表主題不同，
// 這裡取跨班別最常出現的主題當描述依據。子問題（方向底下的具體主題）每個「方向×主題」一筆。
//
// 隱私：送給 OpenAI 的只有分類名稱、標籤名稱與臨時編號（o1、o2…），沒有學生資料。
// 驗證失敗的批次重試一次；仍失敗就拆成單項重送，單項也失敗才不存，執行時退回原本的作法。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(scriptDir, '..', '.env'), quiet: true });

const { DEPARTMENT_TO_ABBREVIATIONS } = await import('../src/data/departmentMapping.js');
const { getClassNames } = await import('../src/skills/courseQuery.js');
const { getInterestTopicGroups } = await import('../src/services/interestMenuService.js');
const {
  buildDetailDirection, buildQuestionInput, normalizeQuestionOutput, orderDirections,
  QUESTIONNAIRE_INSTRUCTIONS, QUESTIONNAIRE_SCHEMA,
} = await import('../src/services/interestQuestionnaireService.js');
const { DEFAULT_DIRECTION_COPY, GROUP_QUESTIONS } = await import('../src/data/interestQuestionnaireCopy.js');
const { QUESTIONNAIRE_TOPIC_LABELS_PER_DIRECTION } = await import('../src/data/interestMenuConfig.js');
const { getOpenAIClient, getOpenAIModel } = await import('../src/services/openaiClient.js');
const { closePool } = await import('../src/db/mysql.js');
const { directionCopyKey, topicCopyKey } = await import('../src/data/interestQuestionnairePrecomputed.js');

const OUT = path.resolve(scriptDir, '..', 'src', 'data', 'interestQuestionnaireCopy.generated.json');
export const PRECOMPUTED_PROMPT_VERSION = 'questionnaire-copy-v1';
const BATCH_SIZE = 10;
const CONCURRENCY = 4;
const TIMEOUT_MS = 60_000;

const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run');
const force = args.has('--force');

function hasDefault(group, option) {
  const names = new Set([option.name, ...(option.catalogNames ?? [])]);
  return (DEFAULT_DIRECTION_COPY[group] ?? []).some(item => names.has(item.name));
}
function categoryLabelOf(option) {
  return option.nameSource === 'content' ? option.mainCategories.join('、') : option.name;
}

// ── 1. 收集所有班別會出現的方向與主題 ───────────────────────────────────────
const directions = new Map(); // key -> { group, categoryLabel, topicCounts: Map(name -> count) }
const cardGroups = new Map(); // directionKey -> { group, categoryId, parentLabel, title, topics: Map(tagId -> name) }
let scopes = 0;
let ready = 0;
for (const department of DEPARTMENT_TO_ABBREVIATIONS.keys()) {
  for (const gradeLevel of [1, 2, 3, 4, 5]) {
    for (const className of await getClassNames(department, gradeLevel)) {
      scopes += 1;
      let menu;
      try { menu = await getInterestTopicGroups({ department, gradeLevel, className }); } catch { continue; }
      if (!menu.scopeReady) continue;
      ready += 1;
      for (const group of menu.topicGroups) {
        for (const option of orderDirections(group.key, group.options ?? [])) {
          const block = buildDetailDirection(menu, { group: group.key, categoryId: option.id });
          const tags = block?.tags ?? [];
          const dKey = directionCopyKey(group.key, option.id);
          if (!hasDefault(group.key, option)) {
            if (!directions.has(dKey)) directions.set(dKey, { group: group.key, categoryLabel: categoryLabelOf(option), topicCounts: new Map() });
            const entry = directions.get(dKey);
            for (const tag of tags) entry.topicCounts.set(tag.name, (entry.topicCounts.get(tag.name) ?? 0) + 1);
          }
          if (block && tags.length) {
            if (!cardGroups.has(dKey)) {
              cardGroups.set(dKey, { group: group.key, categoryId: option.id, parentLabel: block.categoryLabel, title: block.title, topics: new Map() });
            }
            for (const tag of tags) cardGroups.get(dKey).topics.set(tag.tagId, tag.name);
          }
        }
      }
    }
  }
}

// ── 2. 組批次（已有的鍵略過，除非 --force）──────────────────────────────────
const existing = !force && fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { directions: {}, topics: {}, cardQuestions: {} };
const batches = [];
for (const group of ['department', 'generalEducation', 'outside']) {
  const items = [...directions.entries()]
    .filter(([key, entry]) => entry.group === group && !existing.directions[key])
    .map(([key, entry]) => ({
      key,
      categoryLabel: entry.categoryLabel,
      topicLabels: [...entry.topicCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, QUESTIONNAIRE_TOPIC_LABELS_PER_DIRECTION).map(([name]) => name),
    }));
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    batches.push({ kind: 'direction', stage: 'group', group, questionTemplate: GROUP_QUESTIONS[group], items: items.slice(i, i + BATCH_SIZE) });
  }
}
for (const [dKey, entry] of cardGroups) {
  const items = [...entry.topics.entries()]
    .filter(([tagId]) => !existing.topics[topicCopyKey(entry.group, entry.categoryId, tagId)])
    .map(([tagId, name]) => ({ key: topicCopyKey(entry.group, entry.categoryId, tagId), categoryLabel: entry.parentLabel, topicLabels: [name] }));
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    batches.push({
      kind: 'topic', stage: 'card', group: entry.group, parentLabel: entry.parentLabel, directionKey: dKey,
      questionTemplate: `「${entry.title}」裡，你想先接觸哪些主題？`, items: items.slice(i, i + BATCH_SIZE),
    });
  }
}

const topicItems = [...cardGroups.values()].reduce((sum, entry) => sum + entry.topics.size, 0);
console.log(JSON.stringify({
  scopes, readyScopes: ready, directions: directions.size, directionTopicPairs: topicItems,
  batches: batches.length, directionBatches: batches.filter(b => b.kind === 'direction').length,
  topicBatches: batches.filter(b => b.kind === 'topic').length, dryRun,
}, null, 2));
if (dryRun || batches.length === 0) {
  await closePool?.();
  process.exit(0);
}

// ── 3. 呼叫語言模型（每批最多兩次）─────────────────────────────────────────
const client = getOpenAIClient();
if (!client) throw new Error('沒有 OPENAI_API_KEY，無法產生文案');
const model = getOpenAIModel();

async function runBatch(batch) {
  const input = buildQuestionInput(batch);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await client.responses.create({
        model,
        instructions: QUESTIONNAIRE_INSTRUCTIONS,
        input,
        text: { format: { type: 'json_schema', name: 'interest_question', strict: true, schema: QUESTIONNAIRE_SCHEMA } },
      }, { timeout: TIMEOUT_MS });
      const value = normalizeQuestionOutput(JSON.parse(String(response?.output_text ?? '').trim()), batch.items.length);
      if (value) return value;
    } catch {
      // 重試一次；仍失敗就不存。
    }
  }
  return null;
}

const result = {
  promptVersion: PRECOMPUTED_PROMPT_VERSION,
  model,
  generatedAt: new Date().toISOString(),
  directions: { ...existing.directions },
  topics: { ...existing.topics },
  cardQuestions: { ...existing.cardQuestions },
};
const failed = [];
let done = 0;
let next = 0;
async function worker() {
  while (next < batches.length) {
    const batch = batches[next++];
    const value = await runBatch(batch);
    done += 1;
    // 一批之中只要一項不合格（例如英文標籤名稱超過標題長度上限），整批都會被退回。
    // 兩次都失敗時拆成一項一項重送，只讓真正不合格的那一項退回執行時的作法。
    const parts = value ? [[batch, value]] : [];
    if (!value && batch.items.length > 1) {
      for (const item of batch.items) {
        const single = { ...batch, items: [item] };
        const singleValue = await runBatch(single);
        if (singleValue) parts.push([single, singleValue]);
        else failed.push([item.key]);
      }
    } else if (!value) {
      failed.push(batch.items.map(item => item.key));
    }
    for (const [part, partValue] of parts) {
      part.items.forEach((item, index) => {
        const target = part.kind === 'direction' ? result.directions : result.topics;
        target[item.key] = partValue.copies[index];
      });
      // 拆開重送的單項題幹只描述一個主題，不拿來當這個方向的題幹。
      if (part.kind === 'topic' && part.items.length > 1 && partValue.question && !result.cardQuestions[part.directionKey]) {
        result.cardQuestions[part.directionKey] = partValue.question;
      }
    }
    if (done % 20 === 0) console.log(`進度 ${done}/${batches.length}`);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));

fs.writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify({
  written: path.relative(process.cwd(), OUT),
  directions: Object.keys(result.directions).length,
  topics: Object.keys(result.topics).length,
  cardQuestions: Object.keys(result.cardQuestions).length,
  failedItems: failed.flat().length,
  failedKeys: failed.flat().slice(0, 30),
}, null, 2));
await closePool?.();
process.exit(0);

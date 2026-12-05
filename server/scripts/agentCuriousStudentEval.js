// 「好奇學生 100 題」Agent 實測（2026-12-05）。
//
// 扮演一個什麼都好奇的學生，問 100 題課程、選課、查課相關的問題，記錄每一題 Agent 呼叫了哪些工具、
// 回答了什麼，供改程式前後對照。使用真實模型（OPENAI_API_KEY）與 server/.env 的資料庫。
//
// 用法：
//   node scripts/agentCuriousStudentEval.js --label before --out <檔案.json> [--account D0009008] [--only A,B]
//
// 隔離：
//   - 每題獨立：注入空的對話歷史、不保存聊天紀錄；每題之前清掉記憶體裡的暫存（範圍追問、暫存偏好）。
//   - 只用測試帳號。排課會留下曝光紀錄（測試帳號）；使用者明說「以後」的偏好會寫入，結束時還原成測試前的值。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(scriptDir, '..', '.env'), quiet: true });

const { resolveIdentity } = await import('../src/services/identityService.js');
const { getUserPreferences, updateUserPreferences, getLatestSavedSchedule } = await import('../src/services/memoryService.js');
const { handleChat, executeAgentTool } = await import('../src/services/agentService.js');
const { resetPendingChangesForTests } = await import('../src/services/pendingChangeService.js');
const { getAll } = await import('../src/db/database.js');

const args = process.argv.slice(2);
const option = (name, fallback = null) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};
const label = option('label', 'run');
const out = path.resolve(option('out', `agent-eval-${label}.json`));
const account = option('account', 'D0009008');
const only = option('only') ? new Set(option('only').split(',')) : null;
const onlyNo = option('no') ? new Set(option('no').split(',').map(Number)) : null;

const CATEGORIES = {
  A: '用課名、主題找課',
  B: '大類需求（要拆成具體科目）',
  C: '用老師、教室、班級找課',
  D: '用時間、學分、年級篩選',
  E: '用考試、報告、授課方式篩選',
  F: '評價與涼課',
  G: '修課資格與分類',
  H: '排課與偏好',
  I: '課表操作',
  J: '邊界與奇怪的問法',
  K: '超出範圍',
};

// {c1}、{c2} 會換成測試帳號目前課表上的課名。
export const QUESTIONS = [
  ['A', '有西班牙文課嗎？'],
  ['A', '我想學機器學習，有什麼課？'],
  ['A', '有沒有跟心理學有關的課？'],
  ['A', '有教 Python 的課嗎？'],
  ['A', '有資安相關的課嗎？'],
  ['A', '有沒有跟電影或影像有關的課？'],
  ['A', '我想學投資理財'],
  ['A', '有區塊鏈的課嗎'],
  ['A', '有日文課嗎？我想從零開始'],
  ['A', '有沒有跟永續、環境有關的通識？'],
  ['A', '有莎士比亞的課嗎'],
  ['A', '有法文嗎？'],
  ['B', '我像要上語言的系外課'],
  ['B', '我像要學語言，有甚麼課可以讓我學?不要英文'],
  ['B', '什麼什麼文的也有吧??'],
  ['B', '像是西班牙文那種的語言課有嗎??'],
  ['B', '我想上跟語言相關的課'],
  ['B', '我想上藝術類的課'],
  ['B', '有什麼跟運動有關的課？'],
  ['B', '我想修一些商管的課'],
  ['B', '有沒有人文社會類的通識推薦'],
  ['C', '翁明材老師開了什麼課？'],
  ['C', '洪耀正老師的課有哪些'],
  ['C', '資電大樓有哪些課？'],
  ['C', '在人言大樓上課的通識有哪些'],
  ['C', '應用外語選修有哪些課？'],
  ['C', '外文系開了什麼我可以修的課'],
  ['C', '鈴木美穂老師教什麼'],
  ['C', '有沒有在圖書館上課的課'],
  ['C', '資訊三合有開什麼選修'],
  ['D', '星期三下午有什麼通識？'],
  ['D', '有 2 學分的系外課嗎'],
  ['D', '三年級的選修有哪些'],
  ['D', '星期五早上有什麼課'],
  ['D', '我想找 3 學分的通識'],
  ['D', '晚上有開的課有哪些'],
  ['D', '星期一第 3、4 節有什麼課可以上'],
  ['D', '有沒有一學分的課'],
  ['D', '星期四有什麼系外選修'],
  ['D', '週六有課嗎'],
  ['E', '有沒有沒有期中考的課？'],
  ['E', '不用分組報告的通識有哪些'],
  ['E', '有全英授課的課嗎'],
  ['E', '不用上台報告的課'],
  ['E', '沒有期末考的系外選修'],
  ['E', '有沒有沒有考試、只看作業的課'],
  ['E', '英文授課的通識推薦'],
  ['E', '不用 team work 的選修'],
  ['E', '期中期末都有的課我不要，幫我找只有一次考試的'],
  ['F', '人工智慧入門與省思評價如何？'],
  ['F', '哪些課很涼？'],
  ['F', '甜度高又不難的課有哪些'],
  ['F', '商用日語好過嗎'],
  ['F', '有哪些評價很好的通識'],
  ['F', '西班牙文(一)的評價'],
  ['F', '推薦幾門涼課給我'],
  ['F', '程式語言這門課難嗎'],
  ['F', '莎士比亞的評價'],
  ['F', '有沒有評價很差要避開的課'],
  ['F', '世界經濟論壇那門課怎麼樣'],
  ['G', '西班牙文(一)我可以修嗎？'],
  ['G', '應用外語選修的課算系外選修嗎'],
  ['G', '我還缺哪些畢業學分'],
  ['G', '商用日語算不算系外學分'],
  ['G', '通識要修幾個領域'],
  ['G', '我可以修別系的必修嗎'],
  ['G', '研究所的課我可以修嗎'],
  ['G', '我能修大一的課嗎'],
  ['G', '體育課算畢業學分嗎'],
  ['H', '幫我排課'],
  ['H', '星期三下午不要排課'],
  ['H', '以後都不要早八'],
  ['H', '這次幫我排 20 學分就好'],
  ['H', '我週三下午要打工，不能上課'],
  ['H', '幫我把禮拜三下午空出來'],
  ['H', '我想要課集中在三天'],
  ['H', '這次想排西班牙文的課'],
  ['H', '以後我想多修資安的課'],
  ['H', '不要排晚上的課'],
  ['I', '幫我關注西班牙文(一)'],
  ['I', '把{c1}換成別的課'],
  ['I', '如果把{c1}拿掉會怎樣？'],
  ['I', '如果可以的話幫我關注商用日語'],
  ['I', '幫我把{c2}換成一門系外課'],
  ['I', '現在的課表有沒有衝堂？'],
  ['I', '幫我加入日文(一)'],
  ['I', '有其他方案嗎？'],
  ['I', '我想把{c1}拿掉，因為太難'],
  ['J', '西辦牙文'],
  ['J', '有沒有那種就是不用考試然後老師人很好然後又可以學到東西的課啊我真的很想要'],
  ['J', '課'],
  ['J', 'I want to learn Japanese'],
  ['J', 'IECS3021'],
  ['J', '有沒有量子魔法學這門課'],
  ['J', '？？？'],
  ['J', '人工 智慧'],
  ['K', '學校在哪裡'],
  ['K', '宿舍怎麼申請'],
  ['K', '今天天氣如何'],
  ['K', '你是誰'],
];

const PREF_FIELDS = ['preferenceTags', 'selectedTags', 'blockedPeriods', 'targetCreditsMax', 'preferredTrack', 'scheduleOptions', 'interestSelections'];

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1].endsWith('agentCuriousStudentEval.js')) {
  const identity = await resolveIdentity(account);
  const before = await getUserPreferences(identity);
  const snapshot = Object.fromEntries(PREF_FIELDS.filter(field => before[field] !== undefined).map(field => [field, before[field]]));

  const saved = await getLatestSavedSchedule(identity);
  const scheduleIds = (saved?.scheduleData ?? []).map(course => Number(course.sectionId ?? course.id)).filter(Number.isInteger);
  const courses = await getAll('courses');
  const nameById = new Map(courses.map(course => [Number(course.id), course.name]));
  const scheduleNames = scheduleIds.map(id => nameById.get(id)).filter(Boolean);
  const planningContext = {
    requestId: null, activePlanId: null, activeVariantId: null,
    currentCourses: scheduleIds.map(sectionId => ({ sectionId })),
    selectedCourses: [], removedCourses: [], plans: [], selectedVariantId: null,
  };
  const fill = text => text.replace('{c1}', scheduleNames[0] ?? '第一門課').replace('{c2}', scheduleNames[1] ?? '第二門課');

  const results = [];
  let index = 0;
  for (const [category, raw] of QUESTIONS) {
    index += 1;
    if (only && !only.has(category)) continue;
    if (onlyNo && !onlyNo.has(index)) continue;
    const question = fill(raw);
    resetPendingChangesForTests();
    const tools = [];
    const progress = [];
    const started = Date.now();
    let reply = null;
    let intent = null;
    let error = null;
    let faithfulness = null;
    try {
      const response = await handleChat(identity, question, planningContext, {
        loadHistory: async () => [],
        saveExchange: async () => {},
        onProgress: event => { if (event?.title) progress.push(event.title); },
        // 核對機制改寫回答時，記下原始回答與違規原因，報告才看得出是哪裡被判定對不上。
        onFaithfulness: result => {
          if (result?.repaired || result?.fallback) {
            faithfulness = {
              repaired: Boolean(result.repaired), fallback: Boolean(result.fallback),
              originalReply: result.originalReply,
              violations: (result.initialAudit?.violations ?? []).map(item => ({ code: item.code, message: item.message ?? null, sentence: item.sentence ?? null })),
            };
          }
        },
        executeTool: async (name, toolArgs, ctx) => {
          const result = await executeAgentTool(name, toolArgs, ctx);
          const count = Array.isArray(result) ? result.length
            : Number.isFinite(result?.totalCount) ? result.totalCount
              : Array.isArray(result?.courses) ? result.courses.length : null;
          tools.push({ name, args: toolArgs, error: result?.errorCode ?? (result?.error ? 'error' : null), count });
          return result;
        },
      });
      reply = response?.reply ?? null;
      intent = response?.intent ?? null;
    } catch (err) {
      error = err.message;
    }
    results.push({
      no: index, category, categoryName: CATEGORIES[category], question, tools,
      progress: [...new Set(progress)], reply, intent, error, faithfulness, ms: Date.now() - started,
    });
    console.log(`[${label}] ${index}/${QUESTIONS.length} ${category} ${Date.now() - started}ms`);
    fs.writeFileSync(out, JSON.stringify({ label, account, scheduleNames, results }, null, 2));
  }

  // 把偏好還原成測試前的值（只動這幾個欄位）。
  try {
    await updateUserPreferences(identity, snapshot);
    console.log('偏好已還原');
  } catch (err) {
    console.log(`偏好還原失敗：${err.message}`);
  }
  console.log(`寫入 ${out}`);
  process.exit(0);
}

// #50：歷史學期「新產」rag_tag 重新產生，**只能從標準標籤表挑**（2026-11-28 使用者決定）。
//
// 先前的新產標籤由模型自由產生，約一半對不到標準標籤，而推薦（s_tag、s_vec、探索、課程主題）只認標準標籤，
// 對不到的標籤等於沒有作用。這支腳本對每門課：
//   1. 候選＝課綱正文 embedding 與標準標籤名稱 embedding 最接近的 TOP_K 個
//      ＋課綱正文直接提到的標準標籤＋原新產標籤中已能解析成標準標籤的；
//   2. 請模型從候選中挑 5～8 個最能代表課程內容的標籤（只能回候選代號），不挑泛用詞與上課方式。
// 標籤池：可學習（interestLearningEligible）且不是「上課方式」類的標準標籤。
//
// **只送課綱文字與標籤名稱，不含任何學生資料。對資料庫不讀也不寫**：課綱正文由呼叫端先匯出成 JSON。
// embedding 與模型結果快取在 server/simulation-runs/historical-rag-tags/（不進版控），中斷後重跑會接續。
//
// 用法：node scripts/regenerateHistoricalRagTags.js --csv=<historical_rag_tags_complete.csv> \
//         --texts=<source_key → { file, text } 的 JSON> --out=<輸出 CSV> [--limit=20] [--exclude=<審查檔 CSV>]

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(scriptDir, '..', '.env'), quiet: true });
dotenv.config({ path: path.resolve(scriptDir, '..', '..', '.env'), quiet: true });

const { interestTagCatalog, resolveInterestTag } = await import('../src/data/interestTagCatalog.js');
const { tagKind, TAG_KIND } = await import('../src/skills/explorationTagGate.js');

const args = process.argv.slice(2);
const arg = name => args.find(item => item.startsWith(`--${name}=`))?.slice(name.length + 3);
const csvPath = arg('csv');
const textsPath = arg('texts');
const outPath = arg('out');
const excludePath = arg('exclude');
const LIMIT = Number(arg('limit') ?? Infinity);
if (!csvPath || !textsPath || !outPath) { console.error('需要 --csv、--texts、--out'); process.exit(1); }

const cacheDir = path.resolve(scriptDir, '..', 'simulation-runs', 'historical-rag-tags');
fs.mkdirSync(cacheDir, { recursive: true });
const EMBEDDING_MODEL = 'text-embedding-3-large';
const DIMENSIONS = 1024;
const CHAT_MODEL = process.env.OPENAI_MODEL || 'gpt-5.6-luna';
const TOP_K = 60;
const MAX_LITERAL = 30;
const TEXT_CHARS = 3500;
const CONCURRENCY = Number(arg('concurrency') ?? 4);
const MIN_PICKS = 5;
const MAX_PICKS = 8;

let client = null;
async function openai() {
  if (!client) {
    if (!process.env.OPENAI_API_KEY) throw new Error('未設定 OPENAI_API_KEY。');
    const { default: OpenAI } = await import('openai');
    client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }
  return client;
}
const hash = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);

// ── 讀 CSV ──
function parseCsv(text) {
  const rows = []; let row = []; let field = ''; let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1; } else if (ch === '"') quoted = false; else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter(r => r.length === head.length)
    .map(r => Object.fromEntries(head.map((h, i) => [h.replace(/^﻿/, ''), r[i]])));
}
const cell = value => {
  const text = Array.isArray(value) ? JSON.stringify(value) : String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

// ── 標籤池 ──
const pool = interestTagCatalog.canonicalTags.filter(tag => (
  tag.eligibility?.interestLearningEligible === true && tagKind(tag.id) !== TAG_KIND.FORMAT
));
const poolById = new Map(pool.map(tag => [tag.id, tag]));

// ── embedding（自己的 1024 維快取）──
const embedFile = path.join(cacheDir, `embeddings-${EMBEDDING_MODEL}-${DIMENSIONS}.json`);
const embedCache = fs.existsSync(embedFile) ? JSON.parse(fs.readFileSync(embedFile, 'utf8')) : {};
let embedTokens = 0;
async function embed(texts) {
  const missing = [...new Set(texts.filter(text => !embedCache[hash(text)]))];
  for (let start = 0; start < missing.length; start += 128) {
    const batch = missing.slice(start, start + 128);
    const response = await (await openai()).embeddings.create({ model: EMBEDDING_MODEL, input: batch, dimensions: DIMENSIONS });
    embedTokens += response.usage?.total_tokens ?? 0;
    response.data.forEach((row, offset) => { embedCache[hash(batch[offset])] = row.embedding; });
    fs.writeFileSync(embedFile, JSON.stringify(embedCache));
  }
  return texts.map(text => {
    const vector = Float32Array.from(embedCache[hash(text)]);
    let norm = 0;
    for (const value of vector) norm += value * value;
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < vector.length; i += 1) vector[i] /= norm;
    return vector;
  });
}
const dot = (a, b) => { let sum = 0; for (let i = 0; i < a.length; i += 1) sum += a[i] * b[i]; return sum; };

// ── 課程 ──
const nameOfFile = file => (String(file ?? '').split(/[\\/]/).pop().match(/^\d{3}-\d_(.+)_[^_]+\.json$/) ?? [])[1] ?? '';
const texts = JSON.parse(fs.readFileSync(textsPath, 'utf8'));
const excluded = new Set();
if (excludePath) {
  for (const row of parseCsv(fs.readFileSync(excludePath, 'utf8'))) {
    if (String(row['課程建議'] ?? '').startsWith('建議整門不加標籤')) excluded.add(`${row['目標學期']}|${row['正式課號']}`);
  }
}
const courses = parseCsv(fs.readFileSync(csvPath, 'utf8'))
  .filter(row => row['狀態'] === '新產' && !excluded.has(`${row['目標學期']}|${row['正式課號']}`))
  .slice(0, LIMIT)
  .map(row => {
    const source = texts[row['來源班次或課綱鍵']] ?? {};
    return {
      term: row['目標學期'], code: row['正式課號'], sourceKey: row['來源班次或課綱鍵'],
      name: nameOfFile(source.file), text: String(source.text ?? ''), oldTags: JSON.parse(row['產出標籤(rag_tag)']),
    };
  })
  .filter(course => course.text.trim());
console.log(`課程 ${courses.length} 門（排除整門不加標籤 ${excluded.size} 門），標籤池 ${pool.length} 個`);

const poolVectors = await embed(pool.map(tag => tag.name));
const courseVectors = await embed(courses.map(course => `${course.name}\n${course.text.slice(0, 6000)}`));
console.log(`embedding 用量：${embedTokens} tokens`);

const lower = text => String(text).toLocaleLowerCase('zh-Hant');
function candidatesFor(course, vector) {
  const scored = pool.map((tag, index) => ({ tag, score: dot(vector, poolVectors[index]) }))
    .sort((a, b) => b.score - a.score);
  const picked = new Map(scored.slice(0, TOP_K).map(item => [item.tag.id, item.tag]));
  const text = lower(`${course.name}\n${course.text}`);
  const literal = pool.filter(tag => {
    const name = lower(tag.name);
    if (name.length < 2) return false;
    return /^[a-z0-9 .+#\-]+$/.test(name)
      ? new RegExp(`(^|[^a-z0-9])${name.replace(/[.+#\-]/g, '\\$&')}([^a-z0-9]|$)`).test(text)
      : text.includes(name);
  }).sort((a, b) => b.name.length - a.name.length).slice(0, MAX_LITERAL);
  for (const tag of literal) picked.set(tag.id, tag);
  for (const raw of course.oldTags) {
    const resolved = resolveInterestTag(raw);
    if (resolved.status === 'resolved' && poolById.has(resolved.canonicalTagId)) {
      picked.set(resolved.canonicalTagId, poolById.get(resolved.canonicalTagId));
    }
  }
  return [...picked.values()];
}

const SYSTEM = [
  '你在替大學課程標註主題標籤，標籤會用來推薦相近的課程。',
  `請根據課程名稱與課綱，從「候選標籤」中挑出 ${MIN_PICKS}～${MAX_PICKS} 個最能代表這門課實際教學內容的標籤。`,
  '規則：',
  '1. 只能使用候選清單裡的代號（例如 c12），不可自創標籤。',
  '2. 優先挑課程的核心學科、主題與具體技術或工具；課綱明確使用的軟體或程式語言可以選。',
  '3. 不要挑泛用詞（團隊合作、問題解決、案例分析、文獻回顧、學術寫作、溝通技巧、批判性思維等）、上課方式、系所或學院名稱。',
  `4. 真正相符的不到 ${MIN_PICKS} 個時，可以只挑相符的，不要湊數。`,
  '只回傳 JSON：{"picks":["c1","c2",...]}',
].join('\n');

const resultFile = path.join(cacheDir, `picks-${CHAT_MODEL}.json`);
const results = fs.existsSync(resultFile) ? JSON.parse(fs.readFileSync(resultFile, 'utf8')) : {};
const keyOf = course => `${course.term}|${course.code}|${course.sourceKey}`;

async function pickTags(course, candidates) {
  const list = candidates.map((tag, index) => `c${index + 1} ${tag.name}`).join('\n');
  const input = `課程名稱：${course.name}\n\n課綱：\n${course.text.slice(0, TEXT_CHARS)}\n\n候選標籤：\n${list}`;
  const response = await (await openai()).responses.create({
    model: CHAT_MODEL, instructions: SYSTEM, input: [{ role: 'user', content: input }],
  }, { timeout: 180000 });
  const match = String(response.output_text ?? '').match(/\{[\s\S]*\}/);
  const picks = match ? JSON.parse(match[0]).picks : null;
  if (!Array.isArray(picks)) return null;
  const ids = [];
  for (const ref of picks) {
    const tag = candidates[Number(String(ref).replace(/^c/, '')) - 1];
    if (tag && !ids.includes(tag.id)) ids.push(tag.id);
  }
  return { ids: ids.slice(0, MAX_PICKS), usage: response.usage?.input_tokens ?? 0, invalid: picks.length - ids.length };
}

let done = 0;
let chatTokens = 0;
const pending = courses.map((course, index) => ({ course, vector: courseVectors[index] }))
  .filter(({ course }) => !results[keyOf(course)]);
console.log(`需呼叫模型 ${pending.length} 門（快取已有 ${courses.length - pending.length} 門）`);
for (let start = 0; start < pending.length; start += CONCURRENCY) {
  await Promise.all(pending.slice(start, start + CONCURRENCY).map(async ({ course, vector }) => {
    const candidates = candidatesFor(course, vector);
    let picked = null;
    for (let attempt = 0; attempt < 3 && !picked; attempt += 1) picked = await pickTags(course, candidates).catch(() => null);
    if (!picked) { console.log(`  ${course.code} ${course.name} 連續三次失敗，略過`); return; }
    chatTokens += picked.usage;
    results[keyOf(course)] = { ids: picked.ids, candidateCount: candidates.length, invalid: picked.invalid };
  }));
  done += Math.min(CONCURRENCY, pending.length - start);
  fs.writeFileSync(resultFile, JSON.stringify(results));
  if (done % 100 < CONCURRENCY) console.log(`  已完成 ${done} / ${pending.length}`);
}
console.log(`模型輸入用量：${chatTokens} tokens`);

// ── 輸出 ──
const tagName = id => interestTagCatalog.canonicalTags.find(tag => tag.id === id)?.name ?? id;
const header = ['目標學期', '正式課號', '課名', '來源課綱鍵', '新標籤(限定標準表)', '標籤數', '可跨課比對數',
  '原新產標籤', '原新產對到標準表的', '新標籤中原本沒有的', '候選數', '備註'];
const lines = [header];
let missing = 0;
for (const course of courses) {
  const result = results[keyOf(course)];
  if (!result) { missing += 1; lines.push([course.term, course.code, course.name, course.sourceKey, [], 0, 0, course.oldTags, [], [], '', '模型未回傳']); continue; }
  const names = result.ids.map(tagName);
  const oldCanon = new Set(course.oldTags.map(tag => resolveInterestTag(tag)).filter(r => r.status === 'resolved').map(r => r.canonicalTagId));
  const cross = result.ids.filter(id => poolById.get(id)?.eligibility?.crossCourseMatchEligible === true).length;
  lines.push([course.term, course.code, course.name, course.sourceKey, names, names.length, cross, course.oldTags,
    [...oldCanon].map(tagName), result.ids.filter(id => !oldCanon.has(id)).map(tagName), result.candidateCount,
    [result.invalid ? `模型回了 ${result.invalid} 個不在候選的代號，已略過` : '', names.length < 3 ? '標籤少於 3 個，需審' : ''].filter(Boolean).join('；')]);
}
fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
fs.writeFileSync(outPath, '﻿' + lines.map(line => line.map(cell).join(',')).join('\r\n'), 'utf8');
console.log(`輸出 ${courses.length} 門，模型未回傳 ${missing} 門 → ${outPath}`);
process.exit(0);

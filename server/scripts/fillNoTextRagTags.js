// #50：「無正文略過」的課（多為交換或外校課程，所有學期都沒有課綱正文）用語意比對補 rag_tag。
//
// 做法：
//   1. 內容依學生或實習單位而定的課（論文、實習、獨立研究，含英文）不補。
//   2. 課名與課程池中的課完全相同（去空白與括號、不分大小寫）→ 直接沿用。
//   3. 其餘以課名 embedding 找課程池最接近的 TOP_K 門，請模型判斷哪一門與它是「同一門課」
//      （同一學科、同一層級，例如 DIGITAL MARKETING ＝ 數位行銷），只是相關或層級不同就回 0；確認了才沿用該課的標籤。
// 課程池由 buildHistoricalRagTagFinal.js 產生，標籤都是可用標準標籤。
// **只送課名與課號，不含學生資料；對資料庫不讀也不寫。** 快取在 server/simulation-runs/historical-rag-tags/。
//
// 用法：node scripts/fillNoTextRagTags.js --csv=<historical_rag_tags_complete.csv> --files=<syl_files.json> \
//         --pool=<課程池 JSON> --out=<輸出 CSV>

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(scriptDir, '..', '.env'), quiet: true });
dotenv.config({ path: path.resolve(scriptDir, '..', '..', '.env'), quiet: true });

const args = process.argv.slice(2);
const arg = name => args.find(item => item.startsWith(`--${name}=`))?.slice(name.length + 3);
const [csvPath, filesPath, poolPath, outPath] = ['csv', 'files', 'pool', 'out'].map(arg);
if (!csvPath || !filesPath || !poolPath || !outPath) { console.error('需要 --csv、--files、--pool、--out'); process.exit(1); }

const cacheDir = path.resolve(scriptDir, '..', 'simulation-runs', 'historical-rag-tags');
fs.mkdirSync(cacheDir, { recursive: true });
const EMBEDDING_MODEL = 'text-embedding-3-large';
const DIMENSIONS = 1024;
const CHAT_MODEL = process.env.OPENAI_MODEL || 'gpt-5.6-luna';
const TOP_K = 8;
const BATCH = 10;
const CONCURRENCY = Number(arg('concurrency') ?? 4);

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

const embedFile = path.join(cacheDir, `embeddings-${EMBEDDING_MODEL}-${DIMENSIONS}.json`);
const embedCache = fs.existsSync(embedFile) ? JSON.parse(fs.readFileSync(embedFile, 'utf8')) : {};
let embedTokens = 0;
async function embed(texts) {
  const missing = [...new Set(texts.filter(text => !embedCache[hash(text)]))];
  for (let start = 0; start < missing.length; start += 256) {
    const batch = missing.slice(start, start + 256);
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

const nameOfFile = file => (String(file ?? '').split(/[\\/]/).pop().match(/^\d{3}-\d_(.+)_[^_]+\.json$/) ?? [])[1] ?? '';
const files = new Map(JSON.parse(fs.readFileSync(filesPath, 'utf8')).map(item => [item.source_key, item]));
const pool = JSON.parse(fs.readFileSync(poolPath, 'utf8'));
const norm = name => String(name ?? '').normalize('NFKC').replace(/[\s()（）]/g, '').toUpperCase();
const poolByName = new Map();
for (const item of pool) if (!poolByName.has(norm(item.name))) poolByName.set(norm(item.name), item);

// 內容依學生或實習單位而定：不補（與新產審查的「整門不加標籤」同一個原則）。
const NOISY = /論文|獨立研究|專題研究$|書報討論|實習|服務學習|DISSERTATION|THESIS|INTERNSHIP|PRACTICUM|INDEPENDENT\s+STUDY|WORK\s+PLACEMENT|FIELD\s*WORK|CO-?OP/i;

const targets = parseCsv(fs.readFileSync(csvPath, 'utf8'))
  .filter(row => row['狀態'] === '無正文略過')
  .map(row => ({ term: row['目標學期'], code: row['正式課號'], name: nameOfFile(files.get(row['來源班次或課綱鍵'])?.source_file) }));

const results = new Map();
const semantic = [];
for (const target of targets) {
  const key = `${target.term}|${target.code}`;
  if (!target.name) { results.set(key, { method: '無課名，無法比對' }); continue; }
  if (NOISY.test(target.name)) { results.set(key, { method: '不補：內容依學生或實習單位而定' }); continue; }
  const exact = poolByName.get(norm(target.name));
  if (exact) { results.set(key, { method: '同課名', match: exact, similarity: 1 }); continue; }
  semantic.push(target);
}
console.log(`無正文 ${targets.length} 筆：同課名 ${[...results.values()].filter(r => r.method === '同課名').length}、`
  + `不補 ${[...results.values()].filter(r => r.method.startsWith('不補')).length}、語意比對 ${semantic.length}`);

const poolVectors = await embed(pool.map(item => item.name));
const targetVectors = await embed(semantic.map(item => item.name));
console.log(`embedding 用量：${embedTokens} tokens`);
const candidatesOf = semantic.map((target, index) => pool
  .map((item, poolIndex) => ({ item, similarity: dot(targetVectors[index], poolVectors[poolIndex]) }))
  .sort((a, b) => b.similarity - a.similarity).slice(0, TOP_K));

const SYSTEM = [
  '你在比對大學課程。每一題給一門「目標課程」（可能是英文或外校課名）與幾門本校候選課程。',
  '請判斷哪一門候選與目標是「同一門課」：同一學科、同一主題範圍、程度相近，只是語言或寫法不同。',
  '例如 DIGITAL MARKETING ＝ 數位行銷、INTERMEDIATE MICROECONOMICS ≈ 個體經濟學、PRINCIPLES OF MARKETING ＝ 行銷學。',
  '只是相關（行銷學 vs 消費者行為）、範圍不同（經濟學 vs 國際經濟學）、或語言課的語種或級數不同，都不算同一門課。',
  '每題回傳候選編號；沒有同一門課就回 0。只回傳 JSON：{"answers":[...]}，順序與題目相同。',
].join('\n');
const voteFile = path.join(cacheDir, `notext-matches-${CHAT_MODEL}.json`);
const votes = fs.existsSync(voteFile) ? JSON.parse(fs.readFileSync(voteFile, 'utf8')) : {};
const voteKey = (target, candidates) => hash(`${target.name}|${candidates.map(c => `${c.item.name}|${c.item.code}`).join(';')}`);

async function ask(batch) {
  const input = batch.map(({ target, candidates }, i) => `第 ${i + 1} 題 目標：${target.name}（${target.code}）\n`
    + candidates.map((c, j) => `  ${j + 1}. ${c.item.name}（${c.item.code}）`).join('\n')).join('\n\n');
  const response = await (await openai()).responses.create({
    model: CHAT_MODEL, instructions: SYSTEM, input: [{ role: 'user', content: `共 ${batch.length} 題：\n${input}` }],
  }, { timeout: 180000 });
  const match = String(response.output_text ?? '').match(/\{[\s\S]*\}/);
  const answers = match ? JSON.parse(match[0]).answers : null;
  return Array.isArray(answers) && answers.length === batch.length
    && answers.every(value => Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= TOP_K)
    ? answers.map(Number) : null;
}

const work = semantic.map((target, index) => ({ target, candidates: candidatesOf[index] }))
  .filter(({ target, candidates }) => votes[voteKey(target, candidates)] === undefined);
console.log(`需呼叫模型 ${work.length} 題`);
const batches = [];
for (let start = 0; start < work.length; start += BATCH) batches.push(work.slice(start, start + BATCH));
for (let group = 0; group < batches.length; group += CONCURRENCY) {
  await Promise.all(batches.slice(group, group + CONCURRENCY).map(async batch => {
    let answers = null;
    for (let attempt = 0; attempt < 3 && !answers; attempt += 1) answers = await ask(batch).catch(() => null);
    if (!answers) { console.log(`  「${batch[0].target.name}」起的一批連續三次失敗，略過`); return; }
    batch.forEach(({ target, candidates }, i) => { votes[voteKey(target, candidates)] = answers[i]; });
  }));
  fs.writeFileSync(voteFile, JSON.stringify(votes));
}

semantic.forEach((target, index) => {
  const candidates = candidatesOf[index];
  const answer = votes[voteKey(target, candidates)];
  const key = `${target.term}|${target.code}`;
  if (answer === undefined) { results.set(key, { method: '模型未回傳', candidates }); return; }
  if (answer === 0) { results.set(key, { method: '語意比對：沒有同一門課', candidates }); return; }
  const chosen = candidates[answer - 1];
  results.set(key, { method: '語意比對', match: chosen.item, similarity: chosen.similarity, candidates });
});

const header = ['目標學期', '正式課號', '課名(課綱檔名)', '補法', '沿用自', '相似度', '最終標籤(可用標準標籤)', '標籤數', '最接近的候選(參考)'];
const lines = [header];
const counts = {};
for (const target of targets) {
  const result = results.get(`${target.term}|${target.code}`);
  counts[result.method] = (counts[result.method] ?? 0) + 1;
  const tags = result.match?.tags ?? [];
  lines.push([target.term, target.code, target.name, result.method,
    result.match ? `${result.match.name}（${result.match.code}，${result.match.source}）` : '',
    result.similarity == null ? '' : result.similarity.toFixed(3), tags, tags.length,
    (result.candidates ?? []).slice(0, 3).map(c => `${c.item.name}（${c.similarity.toFixed(2)}）`).join('、')]);
}
const order = method => (method === '同課名' ? 0 : method === '語意比對' ? 1 : 2);
const [head, ...body] = lines;
body.sort((a, b) => order(a[3]) - order(b[3]) || String(a[2]).localeCompare(String(b[2])));
fs.writeFileSync(outPath, '﻿' + [head, ...body].map(line => line.map(cell).join(',')).join('\r\n'), 'utf8');
console.log(JSON.stringify(counts, null, 1));
process.exit(0);

// #50：把沿用、待核對、新產（限定標準表重產）整理成「只含可用標準標籤」的最終結果，並輸出已確認標籤的課程池，
// 供無正文課程做語意比對（fillNoTextRagTags.js）。
//
// 可用標準標籤＝能解析成標準標籤、可用於興趣學習（interestLearningEligible），且不是「上課方式」類。
// 一律輸出標準名稱（別名與同義寫法會收成標準名稱、去重）。
// 規則：
//   - 沿用：114-2 標籤過濾成可用標準標籤；不到 3 個的課改用重產結果（課綱限定標準表）。
//   - 待核對：建議標籤（交集）過濾；不到 3 個時補過半班次標籤；仍不到 3 個改用重產結果。
//   - 新產：限定標準表重產的結果（5 號檔）。
// 對資料庫不讀也不寫；輸入都是先前匯出的檔案。
//
// 用法：node scripts/buildHistoricalRagTagFinal.js --dir=<output/rag_tag_history> --regen=<重產 98 門的 CSV> \
//         --sections=<db_dump2.json> --out-pool=<課程池 JSON>

import fs from 'node:fs';
import path from 'node:path';

const { resolveInterestTag, interestTagCatalog } = await import('../src/data/interestTagCatalog.js');
const { tagKind, TAG_KIND } = await import('../src/skills/explorationTagGate.js');

const args = process.argv.slice(2);
const arg = name => args.find(item => item.startsWith(`--${name}=`))?.slice(name.length + 3);
const dir = arg('dir');
const regenPath = arg('regen');
const sectionsPath = arg('sections');
const poolPath = arg('out-pool');
if (!dir || !regenPath || !sectionsPath || !poolPath) { console.error('需要 --dir、--regen、--sections、--out-pool'); process.exit(1); }

const byId = new Map(interestTagCatalog.canonicalTags.map(tag => [tag.id, tag]));
export function usableName(raw) {
  const resolved = resolveInterestTag(raw);
  if (resolved.status !== 'resolved') return null;
  const tag = byId.get(resolved.canonicalTagId);
  if (!tag || tagKind(tag.id) === TAG_KIND.FORMAT || tag.eligibility?.interestLearningEligible !== true) return null;
  return tag.name;
}
const usableList = raws => [...new Set(raws.map(usableName).filter(Boolean))];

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
const read = name => parseCsv(fs.readFileSync(path.join(dir, name), 'utf8'));
const cell = value => {
  const text = Array.isArray(value) ? JSON.stringify(value) : String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const writeCsv = (name, header, rows) => fs.writeFileSync(path.join(dir, name),
  '﻿' + [header, ...rows].map(row => row.map(cell).join(',')).join('\r\n'), 'utf8');

const regen = new Map(parseCsv(fs.readFileSync(regenPath, 'utf8'))
  .map(row => [`${row['目標學期']}|${row['正式課號']}`, { tags: usableList(JSON.parse(row['新標籤(限定標準表)'])), source: row['來源課綱鍵'] }]));

const final = [];
const stats = {};
const bump = key => { stats[key] = (stats[key] ?? 0) + 1; };

for (const row of read('1_沿用_可直接採用.csv')) {
  const key = `${row['目標學期']}|${row['正式課號']}`;
  let tags = usableList(JSON.parse(row['標籤']));
  let method = '沿用 114-2（可用標準標籤）';
  if (tags.length < 3 && regen.has(key)) { tags = regen.get(key).tags; method = '沿用不足 3 個，改由課綱重產'; }
  bump(method);
  final.push({ term: row['目標學期'], code: row['正式課號'], name: row['課名'], status: '沿用', method, source: `114-2 班次 ${row['來源班次']}`, tags });
}
for (const row of read('2_待核對_班次交集.csv')) {
  const key = `${row['目標學期']}|${row['正式課號']}`;
  let tags = usableList(JSON.parse(row['建議標籤']));
  let method = '待核對：班次交集（可用標準標籤）';
  if (tags.length < 3) { tags = usableList([...JSON.parse(row['建議標籤']), ...JSON.parse(row['過半班次標準標籤'])]); method = '待核對：交集不足，補過半班次標籤'; }
  if (tags.length < 3 && regen.has(key)) { tags = regen.get(key).tags; method = '待核對：仍不足 3 個，改由課綱重產'; }
  bump(method);
  final.push({ term: row['目標學期'], code: row['正式課號'], name: row['課名'], status: '待核對', method, source: `114-2 ${row['114-2有標籤班次數']} 個班次`, tags });
}
for (const row of read('5_新產_限定標準標籤.csv')) {
  const tags = usableList(JSON.parse(row['新標籤(限定標準表)']));
  bump('新產：限定標準表重產');
  final.push({ term: row['目標學期'], code: row['正式課號'], name: row['課名'], status: '新產', method: '新產：限定標準表重產', source: `課綱 ${row['來源課綱鍵']}`, tags,
    review: row['建議再看(籠統或泛用)'] ?? '' });
}

writeCsv('6_最終_沿用待核對新產.csv',
  ['目標學期', '正式課號', '課名', '狀態', '處理方式', '來源', '最終標籤(可用標準標籤)', '標籤數', '備註'],
  final.map(item => [item.term, item.code, item.name, item.status, item.method, item.source, item.tags, item.tags.length,
    [item.tags.length < 3 ? '可用標籤少於 3 個，需審' : '', item.review ? `建議再看：${item.review}` : ''].filter(Boolean).join('；')]));

// 課程池：已確認標籤的課（114-2 現有班次＋上面的最終結果），供語意比對沿用。
const dump = JSON.parse(fs.readFileSync(sectionsPath, 'utf8'));
const pool = new Map();
const add = (name, code, tags, source) => {
  if (!name || tags.length < 3) return;
  const key = `${name}|${code}`;
  if (!pool.has(key)) pool.set(key, { name, code, tags, source });
};
for (const item of final) add(item.name, item.code, item.tags, `${item.term} ${item.status}`);
const sectionsByCode = new Map();
for (const section of dump.sections) {
  if (!section.subid3) continue;
  if (!sectionsByCode.has(section.subid3)) sectionsByCode.set(section.subid3, []);
  sectionsByCode.get(section.subid3).push(section);
}
for (const [code, sections] of sectionsByCode) {
  // 多班次時取過半班次都有的可用標籤
  const counts = new Map();
  for (const section of sections) for (const tag of usableList(section.rag_tag ?? [])) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  const tags = [...counts.entries()].filter(([, n]) => n * 2 >= sections.length).map(([tag]) => tag);
  add(sections[0].name, code, tags, '114-2 現有班次');
}
fs.writeFileSync(poolPath, JSON.stringify([...pool.values()]));
const short = final.filter(item => item.tags.length < 3).length;
console.log(JSON.stringify(stats, null, 1));
console.log(`最終 ${final.length} 筆，可用標籤少於 3 個 ${short} 筆；課程池 ${pool.size} 門`);
process.exit(0);

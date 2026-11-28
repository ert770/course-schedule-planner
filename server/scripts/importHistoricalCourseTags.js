// #50：建立 Historical_Course_Tags 並匯入 113-1～114-1 的歷史 rag_tag（使用者 2026-11-29 審核通過）。
//
// 資料來源（output/rag_tag_history/，使用者審核過的四份）：
//   1_沿用_可直接採用.csv          → tag_source = reuse_114_2（欄位「標籤」）
//   2_待核對_班次交集.csv          → section_intersection（欄位「建議標籤」）
//   5_新產_限定標準標籤.csv        → regenerated（欄位「新標籤(限定標準表)」）
//   4_無正文_語意比對補標籤.csv    → name_match／semantic_match（欄位「最終標籤(可用標準標籤)」；沒有標籤的列不匯入）
//
// 預設 dry-run：只檢查資料（標籤都能解析成標準標籤、主鍵不重複）並印出要寫入的筆數。
// 修改 shared MySQL 需要同時加上 --apply 與 --confirm-shared-mysql；--rollback 會刪除整張表。
// 寫入用 INSERT ... ON DUPLICATE KEY UPDATE，重跑結果相同。
//
// 用法：node scripts/importHistoricalCourseTags.js --dir=../output/rag_tag_history [--apply --confirm-shared-mysql] [--rollback]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '..', '.env'), quiet: true });
dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env'), quiet: true });

const { closePool, queryRows } = await import('../src/db/mysql.js');
const { resolveInterestTag } = await import('../src/data/interestTagCatalog.js');

const argv = process.argv.slice(2);
const flags = new Set(argv);
const dir = argv.find(item => item.startsWith('--dir='))?.slice(6);
const apply = flags.has('--apply');
const rollback = flags.has('--rollback');
const confirmed = flags.has('--confirm-shared-mysql');
const TABLE = 'Historical_Course_Tags';
const VERSION = 'historical-rag-tags-2026-11-28';
const migration = path.resolve(__dirname, '..', 'migrations',
  rollback ? '016_historical-course-tags.down.sql' : '016_historical-course-tags.up.sql');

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

function term(text) {
  const match = String(text).match(/^(\d{3})-([12])$/);
  if (!match) throw new Error(`無法解析學期：${text}`);
  return { academicYear: Number(match[1]), semester: Number(match[2]) };
}

export function loadRecords(baseDir) {
  const read = name => parseCsv(fs.readFileSync(path.join(baseDir, name), 'utf8'));
  const records = [];
  const push = (row, name, tags, source, ref) => {
    if (!tags.length) return;
    records.push({ ...term(row['目標學期']), code: String(row['正式課號']).trim(), name: name || null, tags, source, ref });
  };
  for (const row of read('1_沿用_可直接採用.csv')) push(row, row['課名'], JSON.parse(row['標籤']), 'reuse_114_2', `114-2 班次 ${row['來源班次']}`);
  for (const row of read('2_待核對_班次交集.csv')) push(row, row['課名'], JSON.parse(row['建議標籤']), 'section_intersection', `114-2 ${row['114-2有標籤班次數']} 個班次交集`);
  for (const row of read('5_新產_限定標準標籤.csv')) push(row, row['課名'], JSON.parse(row['新標籤(限定標準表)']), 'regenerated', `課綱 ${row['來源課綱鍵']}`);
  for (const row of read('4_無正文_語意比對補標籤.csv')) {
    const source = row['補法'] === '同課名' ? 'name_match' : row['補法'] === '語意比對' ? 'semantic_match' : null;
    if (source) push(row, row['課名(課綱檔名)'], JSON.parse(row['最終標籤(可用標準標籤)']), source, `沿用自 ${row['沿用自']}`.slice(0, 255));
  }
  return records;
}

function validate(records) {
  const keys = new Map();
  const duplicates = [];
  const unresolved = [];
  for (const record of records) {
    const key = `${record.code}|${record.academicYear}|${record.semester}`;
    if (keys.has(key)) duplicates.push(`${key}（${keys.get(key)}／${record.source}）`);
    keys.set(key, record.source);
    for (const tag of record.tags) if (resolveInterestTag(tag).status !== 'resolved') unresolved.push(`${record.code}：${tag}`);
  }
  return { duplicates, unresolved };
}

async function tableExists() {
  const rows = await queryRows(
    'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [TABLE]);
  return rows.length > 0;
}

async function run() {
  if (!dir) throw new Error('需要 --dir=<output/rag_tag_history>');
  const records = rollback ? [] : loadRecords(path.resolve(dir));
  const { duplicates, unresolved } = validate(records);
  const bySource = records.reduce((acc, r) => ({ ...acc, [r.source]: (acc[r.source] ?? 0) + 1 }), {});
  const exists = await tableExists();
  console.log(JSON.stringify({
    mode: apply ? (rollback ? 'rollback' : 'apply') : 'dry-run',
    migration: path.basename(migration), tableExists: exists,
    records: records.length, bySource, tags: records.reduce((n, r) => n + r.tags.length, 0),
    duplicates: duplicates.slice(0, 10), duplicateCount: duplicates.length,
    unresolvedTags: unresolved.slice(0, 10), unresolvedCount: unresolved.length,
  }, null, 2));
  if (duplicates.length || unresolved.length) throw new Error('資料檢查未通過，未寫入。');
  if (!apply) return;
  if (!confirmed) throw new Error('修改 shared MySQL 前必須加上 --confirm-shared-mysql');

  if (rollback) {
    if (!exists) throw new Error(`${TABLE} 不存在，沒有可回復的 schema。`);
    await queryRows(fs.readFileSync(migration, 'utf8').trim());
    console.log('rollback 完成。');
    return;
  }
  if (!exists) {
    await queryRows(fs.readFileSync(migration, 'utf8').trim());
    console.log(`已建立 ${TABLE}。`);
  }
  const BATCH = 500;
  for (let start = 0; start < records.length; start += BATCH) {
    const batch = records.slice(start, start + BATCH);
    await queryRows(
      `INSERT INTO \`${TABLE}\` (course_code, academic_year, semester, course_name, rag_tag, tag_source, source_ref, generation_version)
       VALUES ${batch.map(() => '(?, ?, ?, ?, CAST(? AS JSON), ?, ?, ?)').join(', ')}
       ON DUPLICATE KEY UPDATE course_name = VALUES(course_name), rag_tag = VALUES(rag_tag), tag_source = VALUES(tag_source),
         source_ref = VALUES(source_ref), generation_version = VALUES(generation_version)`,
      batch.flatMap(r => [r.code, r.academicYear, r.semester, r.name, JSON.stringify(r.tags), r.source, r.ref, VERSION]),
    );
  }
  const [count] = await queryRows(`SELECT COUNT(*) AS n FROM \`${TABLE}\` WHERE generation_version = ?`, [VERSION]);
  console.log(`匯入完成：${TABLE} 本批次 ${count.n} 筆。`);
}

run().catch(err => { console.error(err.message); process.exitCode = 1; }).finally(() => closePool());

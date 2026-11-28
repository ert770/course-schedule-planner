// #50：修過的課依「學期 → 課號」取得 rag_tag，接進 s_vec 與歷史修課回饋（s_tag）。
//
// 查表順序（2026-11-29 使用者決定：先比對學期，再比對課號）：
//   1. 當學期：學期＋課號。113-1～114-1 查 Historical_Course_Tags；當期（114-2）查 Course_Sections。
//   2. 當學期查不到：同課號的其他學期（歷史表與當期班次一起比），取離修課學期最近的；同距離取較新的。
//   3. 都查不到：null。
// 當期多個班次標籤不同時，取過半班次都有的標籤；不足 3 個時取班次數最多的那一組（與 #50 待核對同一規則）。
// 課號只做空白與大小寫正規化，不做同名異碼的對應（2026-11-27 規則）。

import { ACTIVE_TERM, normalizeSemesterLabel } from '../data/activeTerm.js';
import { getPassedNonRequiredAttempts } from '../data/courseHistory.js';
import { getHistoricalCourseTags } from '../db/database.js';
import { getCachedCourseCatalog } from './courseCatalogCache.js';
import { vectorForRawTags } from '../skills/tagVectorSpace.js';
import { logger } from '../utils/logger.js';

export const HISTORY_TAG_SOURCE = Object.freeze({ SAME_TERM: 'same-term', NEAREST_TERM: 'nearest-term' });
const MIN_TAGS = 3;

const normalizeCode = value => String(value ?? '').trim().toUpperCase();
function semesterNumber(value) {
  const label = normalizeSemesterLabel(value);
  return label === 'first' ? 1 : label === 'second' ? 2 : null;
}
const ordinal = (year, semester) => Number(year) * 2 + (Number(semester) === 2 ? 1 : 0);

// 當期同課號多個班次：過半班次都有的標籤；不足 3 個時取出現次數最多的那組標籤。
export function consensusTags(tagLists) {
  const lists = tagLists.filter(list => Array.isArray(list) && list.length > 0);
  if (lists.length === 0) return [];
  if (lists.length === 1) return [...lists[0]];
  const counts = new Map();
  for (const list of lists) for (const tag of new Set(list)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  const majority = [...counts.entries()].filter(([, n]) => n * 2 >= lists.length).map(([tag]) => tag);
  if (majority.length >= MIN_TAGS) return majority;
  const groups = new Map();
  for (const list of lists) {
    const key = JSON.stringify([...new Set(list)].sort());
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  const [best] = [...groups.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return JSON.parse(best[0]);
}

/**
 * 建立查表索引：課號 → [{ academicYear, semester, ragTag }]（一個學期一筆）。
 * @param historicalRows getHistoricalCourseTags() 的結果
 * @param currentCourses 當期課程（getCachedCourseCatalog()），用 catalogCourseCode 與 ragTag
 */
export function buildHistoryTagLookup(historicalRows = [], currentCourses = [], activeTerm = ACTIVE_TERM) {
  const byCode = new Map();
  const add = (code, entry) => {
    if (!code || !entry.ragTag?.length) return;
    if (!byCode.has(code)) byCode.set(code, []);
    byCode.get(code).push(entry);
  };
  for (const row of historicalRows) {
    add(normalizeCode(row.courseCode), {
      academicYear: Number(row.academicYear), semester: Number(row.semester), ragTag: row.ragTag ?? [],
    });
  }
  const activeYear = Number(activeTerm.academicYear);
  const activeSemester = semesterNumber(activeTerm.semester);
  const currentByCode = new Map();
  for (const course of currentCourses) {
    const code = normalizeCode(course.catalogCourseCode);
    if (!code) continue;
    if (!currentByCode.has(code)) currentByCode.set(code, []);
    currentByCode.get(code).push(course.ragTag ?? []);
  }
  for (const [code, lists] of currentByCode) {
    add(code, { academicYear: activeYear, semester: activeSemester, ragTag: consensusTags(lists) });
  }
  return byCode;
}

/** 依學期與課號取標籤。@returns `{ ragTag, source, academicYear, semester }` 或 null。 */
export function resolveHistoryTags(lookup, courseCode, academicYear, semester) {
  const entries = lookup.get(normalizeCode(courseCode));
  if (!entries?.length) return null;
  const year = Number(academicYear);
  const sem = semesterNumber(semester);
  if (Number.isInteger(year) && sem) {
    const same = entries.find(entry => entry.academicYear === year && entry.semester === sem);
    if (same) return { ...same, source: HISTORY_TAG_SOURCE.SAME_TERM };
  }
  const target = Number.isInteger(year) && sem ? ordinal(year, sem) : null;
  const [nearest] = [...entries].sort((a, b) => {
    const da = target === null ? 0 : Math.abs(ordinal(a.academicYear, a.semester) - target);
    const db = target === null ? 0 : Math.abs(ordinal(b.academicYear, b.semester) - target);
    return da - db || ordinal(b.academicYear, b.semester) - ordinal(a.academicYear, a.semester);
  });
  return { ...nearest, source: HISTORY_TAG_SOURCE.NEAREST_TERM };
}

/**
 * 修過、但當期索引沒有向量的非必修課：用歷史標籤依索引的 idf／降權建向量。
 * @returns Map<課號, { weights, norm, source, academicYear, semester }>
 */
export function historyTagVectors(courseHistory, index, lookup) {
  const vectors = new Map();
  for (const entry of getPassedNonRequiredAttempts(courseHistory)) {
    const code = normalizeCode(entry.courseCode);
    if (!code || index?.vectors?.get(code)?.norm > 0) continue;
    const resolved = resolveHistoryTags(lookup, code, entry.academicYear, entry.semester);
    if (!resolved) continue;
    const vector = vectorForRawTags(resolved.ragTag, index);
    if (vector.norm > 0) vectors.set(code, { ...vector, source: resolved.source, academicYear: resolved.academicYear, semester: resolved.semester });
  }
  return vectors;
}

const lookupMemo = { historical: null, current: null, lookup: null };

/** 正式路徑用：讀歷史表與當期目錄建查表索引。讀取失敗時回空索引，不讓推薦整個失敗。 */
export async function loadHistoryTagLookup({
  loadHistorical = getHistoricalCourseTags,
  loadCurrent = getCachedCourseCatalog,
} = {}) {
  try {
    const [historical, current] = await Promise.all([loadHistorical(), loadCurrent()]);
    // 兩份來源都是快取的同一個陣列時不重建索引。
    if (lookupMemo.historical === historical && lookupMemo.current === current) return lookupMemo.lookup;
    const lookup = buildHistoryTagLookup(historical, current);
    Object.assign(lookupMemo, { historical, current, lookup });
    return lookup;
  } catch (error) {
    logger.warn(`歷史課程標籤讀取失敗，本次只用當期標籤：${error.message}`, { label: 'HistoryTags' });
    return new Map();
  }
}

export default { buildHistoryTagLookup, resolveHistoryTags, historyTagVectors, loadHistoryTagLookup, consensusTags };

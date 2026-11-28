// #50 驗收：歷史標籤接進 s_vec／s_tag 的改前改後對照。**唯讀**：只讀 MySQL，不寫入任何資料。
//
// 對象：預設為 User_Profiles 中所有非 Persona 帳號；--accounts=all-d 為所有 D 開頭的帳號（含 Persona）。
// 沒有修課紀錄或讀取失敗的帳號列在 skipped，附原因。
// s_vec：同一份資料只切換是否傳入歷史向量（historyVectors），比較修課證據、使用者向量與候選課分數。
// s_tag：每個帳號從自己修過、有標籤的非必修課中，在記憶體模擬 10 筆「喜歡」、3 筆「不喜歡」的歷史修課回饋，
//        改前（當期沒開的課沒有標籤快照，等同舊行為）與改後（改查歷史標籤）各算一次 s_tag profile。
//
// 用法：node scripts/historicalTagsAB.js [--accounts=all-d] [--out=<報告 JSON>]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(scriptDir, '..', '.env'), quiet: true });
dotenv.config({ path: path.resolve(scriptDir, '..', '..', '.env'), quiet: true });

const { getAll } = await import('../src/db/database.js');
const { closePool } = await import('../src/db/mysql.js');
const { ACTIVE_TERM } = await import('../src/data/activeTerm.js');
const { isPersonaAccount } = await import('../src/data/simulatedAccounts.js');
const { getPassedNonRequiredAttempts } = await import('../src/data/courseHistory.js');
const { getUserPreferences } = await import('../src/services/memoryService.js');
const { getCachedCourseCatalog } = await import('../src/services/courseCatalogCache.js');
const { getCourseTagIndex, getTagSimilarity } = await import('../src/services/userTagVectorService.js');
const { getInteractionEventsForExport, hasPersonalizationConsent } = await import('../src/services/interactionEventService.js');
const { historyTagVectors, loadHistoryTagLookup, resolveHistoryTags } = await import('../src/services/historicalCourseTagService.js');
const { buildUserTagVector, scoreCoursesForUser } = await import('../src/skills/userTagVector.js');
const { buildTagInterestSnapshot, computeTagInterestProfile } = await import('../src/skills/tagInterestLearning.js');
const { buildStudentScope } = await import('../src/skills/courseScope.js');

const outArg = process.argv.slice(2).find(arg => arg.startsWith('--out='))?.slice(6);
const allD = process.argv.slice(2).includes('--accounts=all-d');
const LIKED = 10;
const DISLIKED = 3;
const normalizeCode = value => String(value ?? '').trim().toUpperCase();
const now = new Date();

const catalog = await getCachedCourseCatalog();
const index = getCourseTagIndex(catalog);
const similarity = getTagSimilarity();
const lookup = await loadHistoryTagLookup();
const candidateCodes = [...new Set(catalog.filter(course => course.category !== '必修')
  .map(course => normalizeCode(course.catalogCourseCode)).filter(Boolean))];
const currentByCode = new Map();
for (const course of catalog) {
  const code = normalizeCode(course.catalogCourseCode);
  if (code && !currentByCode.has(code)) currentByCode.set(code, course);
}

function topCodes(scores, k = 10) {
  return [...scores.entries()].filter(([, item]) => item.score !== null)
    .sort((a, b) => b[1].score - a[1].score || a[0].localeCompare(b[0])).slice(0, k).map(([code]) => code);
}

// s_tag 模擬事件：before 只用當期班次的標籤（當期沒開 → 沒有快照，與舊行為相同）；after 依學期→課號查。
function simulatedEvents(attempts, scope, useArchive) {
  return attempts.map(({ entry, response }, i) => {
    const code = normalizeCode(entry.courseCode);
    const event = {
      eventId: randomUUID(), eventType: 'history_course_feedback', source: 'history_review',
      timestamp: new Date(now.getTime() - (attempts.length - i) * 1000).toISOString(),
      course: { catalogCourseCode: code, sectionId: currentByCode.get(code)?.sectionId ?? null },
      interestFeedback: { response, canonicalTagIds: [] },
    };
    const current = currentByCode.get(code);
    let course = current ? { ...current, category: '選修' } : null;
    if (!course && useArchive) {
      const resolved = resolveHistoryTags(lookup, code, entry.academicYear, entry.semester);
      if (resolved) course = { sectionId: null, catalogCourseCode: code, category: '選修', ragTag: resolved.ragTag };
    }
    event.tagInterestSnapshot = course ? buildTagInterestSnapshot(event, course, scope) : null;
    return event;
  });
}

function tagSummary(profile, likedTagIds, dislikedTagIds) {
  const observed = profile.tagInterests.filter(tag => tag.hasEvidence);
  return {
    tagsWithEvidence: observed.length,
    likedTagsPositive: [...likedTagIds].filter(id => observed.find(tag => tag.canonicalTagId === id)?.score > 0).length,
    dislikedTagsNegative: [...dislikedTagIds].filter(id => observed.find(tag => tag.canonicalTagId === id)?.score < 0).length,
  };
}

const rows = [];
const skipped = [];
const profiles = (await getAll('user_preferences')).filter(item => item?.userId);
for (const stored of profiles) {
  const numericId = Number(stored.mysqlUserId ?? stored.id);
  const persona = isPersonaAccount({ id: numericId });
  if (allD ? !/^D/i.test(String(stored.userId)) : persona) continue;
  const identity = { canonicalId: String(stored.userId), studentId: String(stored.userId), numericId };
  let prefs;
  try { prefs = await getUserPreferences(identity); } catch (error) {
    skipped.push({ account: stored.userId, persona, reason: `讀取失敗：${error.message}` });
    continue;
  }
  const courseHistory = Array.isArray(prefs.courseHistory) ? prefs.courseHistory : [];
  if (courseHistory.length === 0) { skipped.push({ account: stored.userId, persona, reason: '沒有修課紀錄' }); continue; }
  const consented = await hasPersonalizationConsent(identity).catch(() => false);
  const events = consented ? await getInteractionEventsForExport(identity).catch(() => []) : [];

  // s_vec
  const archived = historyTagVectors(courseHistory, index, lookup);
  const base = { courseHistory, events, prefs, index, activeTerm: ACTIVE_TERM, now: now.toISOString() };
  const before = buildUserTagVector(base);
  const after = buildUserTagVector({ ...base, historyVectors: archived });
  const scoresBefore = scoreCoursesForUser(before, index, candidateCodes, { similarity });
  const scoresAfter = scoreCoursesForUser(after, index, candidateCodes, { similarity });
  const covered = scores => [...scores.values()].filter(item => item.score !== null).length;
  const topBefore = topCodes(scoresBefore);
  const topAfter = topCodes(scoresAfter);

  // s_tag
  const tagged = getPassedNonRequiredAttempts(courseHistory).filter(entry => {
    const code = normalizeCode(entry.courseCode);
    return currentByCode.has(code) || resolveHistoryTags(lookup, code, entry.academicYear, entry.semester);
  });
  // 優先挑當期沒開的課（這次改動的對象），再挑當期有開的。
  tagged.sort((a, b) => Number(currentByCode.has(normalizeCode(a.courseCode))) - Number(currentByCode.has(normalizeCode(b.courseCode))));
  const picks = [
    ...tagged.slice(0, LIKED).map(entry => ({ entry, response: 'liked' })),
    ...tagged.slice(LIKED, LIKED + DISLIKED).map(entry => ({ entry, response: 'disliked' })),
  ];
  const scope = buildStudentScope(prefs);
  const simBefore = simulatedEvents(picks, scope, false);
  const simAfter = simulatedEvents(picks, scope, true);
  const idsOf = (simulated, response) => new Set(simulated
    .filter(event => event.interestFeedback.response === response)
    .flatMap(event => event.tagInterestSnapshot?.evidenceTagIds ?? []));
  const sTagBefore = computeTagInterestProfile(simBefore, prefs, { now: now.toISOString(), activeTerm: ACTIVE_TERM });
  const sTagAfter = computeTagInterestProfile(simAfter, prefs, { now: now.toISOString(), activeTerm: ACTIVE_TERM });

  rows.push({
    account: stored.userId,
    persona,
    consented,
    passedNonRequired: getPassedNonRequiredAttempts(courseHistory).length,
    sVec: {
      historyCourses: [before.sources.historyCourses, after.sources.historyCourses],
      historyWithoutVector: [before.sources.historyWithoutVector, after.sources.historyWithoutVector],
      historyFromArchive: after.sources.historyFromArchive,
      userVectorTags: [before.positive.size, after.positive.size],
      candidateCoverage: [covered(scoresBefore), covered(scoresAfter), candidateCodes.length],
      top10Changed: topAfter.filter(code => !topBefore.includes(code)).length,
    },
    sTag: {
      simulated: { liked: picks.filter(p => p.response === 'liked').length, disliked: picks.filter(p => p.response === 'disliked').length },
      eventsWithSnapshot: [simBefore.filter(e => e.tagInterestSnapshot).length, simAfter.filter(e => e.tagInterestSnapshot).length],
      before: tagSummary(sTagBefore, idsOf(simAfter, 'liked'), idsOf(simAfter, 'disliked')),
      after: tagSummary(sTagAfter, idsOf(simAfter, 'liked'), idsOf(simAfter, 'disliked')),
      likedTagIds: idsOf(simAfter, 'liked').size,
      dislikedTagIds: idsOf(simAfter, 'disliked').size,
    },
  });
}

const sum = (pick) => rows.reduce((total, row) => total + pick(row), 0);
const totals = {
  accounts: rows.length,
  historyWithoutVector: [sum(r => r.sVec.historyWithoutVector[0]), sum(r => r.sVec.historyWithoutVector[1])],
  historyCourses: [sum(r => r.sVec.historyCourses[0]), sum(r => r.sVec.historyCourses[1])],
  historyFromArchive: sum(r => r.sVec.historyFromArchive),
  accountsWithTop10Change: rows.filter(r => r.sVec.top10Changed > 0).length,
  sTagEventsWithSnapshot: [sum(r => r.sTag.eventsWithSnapshot[0]), sum(r => r.sTag.eventsWithSnapshot[1])],
  sTagTagsWithEvidence: [sum(r => r.sTag.before.tagsWithEvidence), sum(r => r.sTag.after.tagsWithEvidence)],
};
const report = { generatedAt: now.toISOString(), activeTerm: ACTIVE_TERM, totals, rows, skipped };
if (outArg) fs.writeFileSync(outArg, JSON.stringify(report, null, 2));
console.log(JSON.stringify(totals, null, 1));
for (const row of rows) {
  console.log([row.account, row.persona ? 'Persona' : '一般', row.consented ? '同意' : '未同意', `修過非必修 ${row.passedNonRequired}`,
    `s_vec 修課證據 ${row.sVec.historyCourses.join('→')}`, `無向量 ${row.sVec.historyWithoutVector.join('→')}`,
    `向量標籤 ${row.sVec.userVectorTags.join('→')}`, `候選有分數 ${row.sVec.candidateCoverage[0]}→${row.sVec.candidateCoverage[1]}/${row.sVec.candidateCoverage[2]}`,
    `前10變 ${row.sVec.top10Changed}`,
    `s_tag 模擬 ${row.sTag.simulated.liked}喜/${row.sTag.simulated.disliked}不`,
    `有快照 ${row.sTag.eventsWithSnapshot.join('→')}`, `有證據標籤 ${row.sTag.before.tagsWithEvidence}→${row.sTag.after.tagsWithEvidence}`,
    `喜歡標籤為正 ${row.sTag.before.likedTagsPositive}→${row.sTag.after.likedTagsPositive}/${row.sTag.likedTagIds}`,
    `不喜歡標籤為負 ${row.sTag.before.dislikedTagsNegative}→${row.sTag.after.dislikedTagsNegative}/${row.sTag.dislikedTagIds}`,
  ].join('｜'));
}
for (const item of skipped) console.log(`略過｜${item.account}｜${item.persona ? 'Persona' : '一般'}｜${item.reason}`);
await closePool();

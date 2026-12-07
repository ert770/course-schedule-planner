// 協同過濾與 User Embedding 構想階段 5：歷史修課回饋視窗的資料來源。
// 構想見 docs/CHANGE_REPORTS/2026-10-14-cf-user-embedding-design.md 3.4。
//
// 設定頁列出最新一次已通過的選修／通識／系外選修。
// 首頁主動詢問有可比對標籤的課：當期有班次的用當期標籤；當期沒開的用歷史標籤（#50，2026-11-29）。
// 每門課附上目前的回答（未到期事件中最後一次）。唯讀：回答本身由 POST /api/interactions 寫入。

import { ACTIVE_TERM, normalizeSemesterLabel } from '../data/activeTerm.js';
import { getPassedNonRequiredAttempts } from '../data/courseHistory.js';
import { PRIVACY_RETENTION } from '../data/privacyPolicy.js';
import { getCachedCourseCatalog } from './courseCatalogCache.js';
import { getHistoryFeedbackEvents, hasPersonalizationConsent } from './interactionEventService.js';
import { getUserPreferences } from './memoryService.js';
import { getCourseTagIndex } from './userTagVectorService.js';
import { historyTagVectors, loadHistoryTagLookup } from './historicalCourseTagService.js';

const normalizeCode = value => String(value ?? '').trim().toUpperCase();

function termKey(entry) {
  const year = Number(entry?.academicYear) || 0;
  const semester = normalizeSemesterLabel(entry?.semester) === 'second' ? 2 : 1;
  return year * 10 + semester;
}

// 當學期、有上課時間的班次，課號 → 班次 ID（取最小的，結果可重現）。
function currentSectionByCode(courses) {
  const byCode = new Map();
  for (const course of courses) {
    const code = normalizeCode(course.catalogCourseCode);
    const id = Number(course.sectionId ?? course.id);
    if (!code || !Number.isInteger(id)) continue;
    if (Number(course.year) !== Number(ACTIVE_TERM.academicYear)
      || normalizeSemesterLabel(course.semester) !== normalizeSemesterLabel(ACTIVE_TERM.semester)) continue;
    if (!byCode.has(code) || id < byCode.get(code)) byCode.set(code, id);
  }
  return byCode;
}

function latestResponses(events, now) {
  const retentionMs = PRIVACY_RETENTION.interactionEventDays * 86400000;
  const latest = new Map();
  const sorted = [...events]
    .filter(event => event.eventType === 'history_course_feedback')
    .filter(event => {
      const time = Date.parse(event.timestamp ?? '');
      return Number.isFinite(time) && now - time <= retentionMs;
    })
    .sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
  for (const event of sorted) {
    latest.set(normalizeCode(event.course?.catalogCourseCode), {
      response: event.interestFeedback?.response ?? null,
      answeredAt: event.timestamp,
    });
  }
  return latest;
}

/**
 * @param deps 測試用注入：`{ loadProfile, loadCourses, loadConsent, loadEvents, loadHistoryLookup, now }`。
 * @returns `{ consented, term, groups: [{ academicYear, semester, courses: [...] }], pendingCount, excluded }`
 */
export async function getHistoryFeedbackCourses(identity, deps = {}) {
  const now = deps.now ? Number(deps.now()) : Date.now();
  // 五份資料互不相依，同時讀（2026-12-07：原本依序讀，冷啟動時開視窗要 4～5 秒）。
  // 同意狀態一起讀；沒同意時其他結果直接丟掉，不回傳任何內容。
  const loadEvents = deps.loadEvents ?? getHistoryFeedbackEvents;
  const [consented, profile, courses, events, lookup] = await Promise.all([
    deps.loadConsent ? deps.loadConsent(identity) : hasPersonalizationConsent(identity),
    deps.loadProfile ? deps.loadProfile(identity) : getUserPreferences(identity),
    deps.loadCourses ? deps.loadCourses() : getCachedCourseCatalog(),
    loadEvents(identity),
    (deps.loadHistoryLookup ?? (deps.loadCourses ? async () => new Map() : loadHistoryTagLookup))(),
  ]);
  const base = { consented, term: { academicYear: ACTIVE_TERM.academicYear, semester: ACTIVE_TERM.semester } };
  if (!consented) return { ...base, groups: [], pendingCount: 0, excluded: { noTags: 0, notOfferedThisTerm: 0 } };

  const index = getCourseTagIndex(courses);
  const sections = currentSectionByCode(courses);
  const responses = latestResponses(events, now);
  const archived = historyTagVectors(profile?.courseHistory ?? [], index, lookup);

  const excluded = { noTags: 0, notOfferedThisTerm: 0 };
  const groups = new Map();
  for (const entry of getPassedNonRequiredAttempts(profile?.courseHistory ?? [])) {
    const code = normalizeCode(entry.courseCode);
    const sectionId = sections.get(code) ?? null;
    const hasTags = index.vectors.get(code)?.norm > 0;
    // 當期沒開但有歷史標籤的課也能詢問；sectionId 仍是 null，事件的標籤快照改查歷史標籤。
    const hasArchivedTags = sectionId === null && archived.has(code);
    const availableForInitialReview = (sectionId !== null && hasTags) || hasArchivedTags;
    if (sectionId === null && !hasArchivedTags) excluded.notOfferedThisTerm += 1;
    else if (sectionId !== null && !hasTags) excluded.noTags += 1;
    const key = termKey(entry);
    if (!groups.has(key)) {
      groups.set(key, { academicYear: Number(entry.academicYear) || null, semester: Number(entry.semester) || null, courses: [] });
    }
    groups.get(key).courses.push({
      courseCode: code,
      name: entry.courseName ?? index.courseNames.get(code) ?? code,
      sectionId,
      availableForInitialReview,
      graduationCategory: entry.graduationCategory,
      response: responses.get(code)?.response ?? null,
      answeredAt: responses.get(code)?.answeredAt ?? null,
    });
  }
  const sortedGroups = [...groups.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([, group]) => ({ ...group, courses: group.courses.sort((a, b) => a.courseCode.localeCompare(b.courseCode)) }));
  const pendingCount = sortedGroups.reduce((sum, group) => sum + group.courses.filter(
    course => course.availableForInitialReview && course.response === null
  ).length, 0);
  return { ...base, groups: sortedGroups, pendingCount, excluded };
}

export default { getHistoryFeedbackCourses };

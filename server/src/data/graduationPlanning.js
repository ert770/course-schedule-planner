import { ACTIVE_TERM, normalizeSemesterLabel } from './activeTerm.js';
import { getEarnedCredits, getTotalEarnedCredits } from './courseHistory.js';
import { normalizeAdmissionYear, resolveGraduationRule } from './graduationRuleVersions.js';

export const GRADUATION_BUCKETS = Object.freeze([
  'required', 'elective', 'general', 'external', 'unspecified',
]);

export function toCreditBreakdown(requirement) {
  if (!requirement) return null;
  return {
    required: Number(requirement.deptRequired) || 0,
    elective: Number(requirement.deptElective) || 0,
    general: (Number(requirement.generalBasic) || 0) + (Number(requirement.generalElective) || 0),
    external: Number(requirement.outsideElective) || 0,
    unspecified: Number(requirement.unspecified) || 0,
  };
}

export function resolveRequiredCredits(requirement) {
  if (!requirement) {
    return { required: null, totalRequired: null, warning: '此系所不存在，請檢查是否輸入錯誤' };
  }
  return {
    required: toCreditBreakdown(requirement),
    totalRequired: requirement.total ?? null,
    warning: null,
  };
}

export function inferRemainingSemesters(profile = {}, activeTerm = ACTIVE_TERM) {
  const gradeLevel = Number(profile.gradeLevel);
  const validGrade = Number.isInteger(gradeLevel) && gradeLevel >= 1 && gradeLevel <= 4;
  const semester = normalizeSemesterLabel(activeTerm?.semester);
  if (semester === null) return { value: null, source: 'unknown' };

  const activeYear = normalizeAdmissionYear(activeTerm?.academicYear);
  const gradeAdmissionYear = activeYear !== null && validGrade ? activeYear - gradeLevel + 1 : null;
  const admissionYear = normalizeAdmissionYear(profile.admissionYear);
  const startYear = admissionYear ?? gradeAdmissionYear;
  const semesterOffset = semester === 'second' ? 1 : 0;
  if (activeYear !== null && startYear !== null) {
    const elapsed = (activeYear - startYear) * 2 + semesterOffset;
    const history = Array.isArray(profile.courseHistory) ? profile.courseHistory : [];
    // Without an admission year, require a first-term record that agrees with the student's grade.
    const hasHistoryAnchor = elapsed >= 0 && elapsed < 8 && history.some(record => {
      const year = normalizeAdmissionYear(record?.academicYear);
      const term = normalizeSemesterLabel(record?.semester);
      if (year === null || term === null) return false;
      const recordOffset = (year - startYear) * 2 + (term === 'second' ? 1 : 0);
      return admissionYear === null ? recordOffset === 0 : recordOffset >= 0 && recordOffset <= elapsed;
    });
    if (hasHistoryAnchor) return { value: 8 - elapsed, source: 'course-history-and-active-term' };
  }

  if (!validGrade) return { value: null, source: 'unknown' };
  const value = (4 - gradeLevel) * 2 + 2 - semesterOffset;
  return { value, source: 'grade-and-active-term' };
}

export function buildGraduationPlanning(profile = {}, activeTerm = ACTIVE_TERM) {
  const rule = resolveGraduationRule({
    program: profile.department,
    admissionYear: profile.admissionYear ?? null,
  });
  const { required, totalRequired, warning } = resolveRequiredCredits(rule.requirement);
  const courseHistoryAvailable = Array.isArray(profile.courseHistory) && profile.courseHistory.length > 0;
  const earned = courseHistoryAvailable ? getEarnedCredits(profile.courseHistory) : null;
  const totalEarned = courseHistoryAvailable ? getTotalEarnedCredits(profile.courseHistory) : null;
  const gaps = courseHistoryAvailable && required
    ? Object.fromEntries(Object.entries(required).map(([key, value]) => [
      key, Math.max(0, Number(value || 0) - Number(earned[key] || 0)),
    ]))
    : null;
  const remaining = inferRemainingSemesters(profile, activeTerm);
  const enabled = Boolean(gaps && remaining.value);
  const semesterTargets = enabled
    ? Object.fromEntries(['elective', 'general', 'external'].map(key => [
      key, Number(gaps[key] || 0) / remaining.value,
    ]))
    : null;
  const warnings = [];
  if (warning) warnings.push(warning);
  if (!courseHistoryAvailable) warnings.push('缺少歷史修課資料，無法依畢業缺口分配本學期課程。');
  if (remaining.value === null) warnings.push('剩餘學期數無法判定，未啟用畢業缺口配額。');
  if (rule.appliedFallbackVersion && rule.fallbackReason) warnings.push(rule.fallbackReason);

  return {
    enabled,
    rule,
    ruleVersion: rule.ruleVersion,
    ruleSource: rule.ruleSource,
    appliedFallbackVersion: rule.appliedFallbackVersion,
    courseHistoryAvailable,
    totalRequired,
    totalEarned,
    required,
    earned,
    gaps,
    remainingSemesters: remaining.value,
    remainingSemestersSource: remaining.source,
    semesterTargets,
    warnings,
  };
}

// 首次設定的預設學分（2026-12-07 使用者要求）：(畢業總學分 − 已修學分) ÷ 剩餘學期，無條件進位。
// 下限是年級最低學分（floor），上限一般 25；範圍取「平均值～平均值＋3」。
// 缺畢業總學分、修課紀錄或剩餘學期時回 null，前端沿用原本的預設範圍。
export function suggestSemesterCredits(planning, { floor = 12, ceiling = 25 } = {}) {
  const totalRequired = Number(planning?.totalRequired);
  const totalEarned = Number(planning?.totalEarned);
  const semesters = Number(planning?.remainingSemesters);
  if (!planning?.courseHistoryAvailable || !(totalRequired > 0) || !Number.isFinite(totalEarned) || !(semesters > 0)) {
    return null;
  }
  const remainingCredits = Math.max(0, totalRequired - totalEarned);
  const average = Math.ceil(remainingCredits / semesters);
  const min = Math.min(Math.max(average, floor), ceiling);
  const max = Math.min(Math.max(average + 3, min), ceiling);
  return { min, max, average, remainingCredits, remainingSemesters: semesters, totalRequired, totalEarned };
}

export default {
  GRADUATION_BUCKETS,
  toCreditBreakdown,
  resolveRequiredCredits,
  inferRemainingSemesters,
  buildGraduationPlanning,
};

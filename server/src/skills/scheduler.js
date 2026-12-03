// Skill 3: scheduling engine
// Rule-based scheduler that keeps hard constraints verifiable and leaves
// explanation/comparison to the AI Agent.

import {
  resolveScoringPolicy, normalizeCourseFeatures, computePreferenceComponents,
  EASY_DIRECTION, resolveEasyDirection,
} from './scoringPolicy.js';
import { buildPlanStrategies, buildDiverseArchetypes } from './planStrategies.js';
import { normalizeBlockedPeriods } from '../utils/periods.js';
import {
  buildStudentScope,
  isCrossYearOwnDepartmentElective,
  isOwnDepartmentClass,
  isOwnDepartmentElective,
  isRequiredForStudent,
  isOtherStudentsRequiredCourse,
  parseClassName,
} from './courseScope.js';
import { annotateCourseCategory, refineOutsideElectiveScopeReason } from './courseCategory.js';
import { evaluateOutsideElective } from './outsideElective.js';
import { INTERNSHIP_EXCLUSION_REASON, isApplicationInternship } from '../data/internshipCourse.js';
import { ACTIVE_TERM } from '../data/activeTerm.js';
import {
  countsTowardGraduation,
  getNonGraduationCategory,
  UNRECOGNIZED_OUTSIDE_ELECTIVE,
} from '../data/generalEducation.js';
import {
  getFailedRequiredCourseCodes,
  getFailedRequiredCourses,
  getPassedCourseCodes,
} from '../data/courseHistory.js';
import {
  buildReviewIndex,
  buildReviewPrior,
  deriveReviewEvidence,
  getNeutralEasyScore,
  EASY_SCORE_MAX,
} from './courseReviewStats.js';
import { CONSTRAINTS, DEFAULT_TIME_PREFERENCE_PRIORITY } from '../data/constraintSchema.js';
import { resolveInterestTags } from '../data/interestTagCatalog.js';
import { courseGradeLevelLabel, isCourseGradeEligible } from '../data/courseGradeLevel.js';
import { validateScheduleAgainstConstraints } from './scheduleValidator.js';
import {
  buildRecommendationReason, buildAlternatives, COMPETITION_STATUS,
} from './recommendationReason.js';
import {
  solveWithBoundedBacktracking,
  seededStableHash,
  DEFAULT_SOLVER_TIMEOUT_MS,
  DEFAULT_SOLVER_MAX_NODES,
  DEFAULT_SOLVER_SEED,
} from './scheduleSolver.js';
import { resolveMinCredits } from '../data/creditPolicy.js';
import {
  scheduleOptionCourseViolation, scheduleOptionScore, scheduleOptionRankingCount, SCHEDULE_OPTION_SCORE,
  categoryQuotaStatus, categoryQuotaViolations, scheduleCategory,
} from '../data/scheduleOptions.js';
import { generateDiverseCandidates } from './optimization/diversePlanSolver.js';
import { selectDiverseSubset, SUBSET_BASE_ID, SUBSET_SELECTION_METHOD } from './optimization/diverseSubsetSelector.js';
import { checkMilpPlan } from './optimization/milpPlanChecks.js';
import { solveLpTextSync } from './optimization/highsRuntime.js';
import {
  DEFAULT_TAG_INTEREST_PLAN_ALPHA,
  scoreCandidateWithTagInterest,
  scorePlanTagInterest,
} from './tagInterestRanking.js';
import {
  attachVectorInterestShadowStats,
  createVectorInterestShadowStats,
  recordVectorShadowPoolRanking,
  scorePlanVectorInterest,
} from './vectorInterestShadow.js';

let configuredHighsRuntime = null;

export function setSchedulingHighsRuntime(runtime) {
  configuredHighsRuntime = runtime || null;
}

// 校規：每學期上限 25 學分、下限 12 學分（四年級 9，見 `data/creditPolicy.js`），
// 超修申請後至多 30。見 `docs/COURSE_SELECTION_RULES.md`。先前寫死的 15／22 沒有出處。
const DEFAULT_MAX_CREDITS = 25;
const OVERLOAD_MAX_CREDITS = 30;
// 資料庫實際含週六與週日課程（週六 81 筆、週日 9 筆），因此以七天為準。
const WEEK_DAYS = 7;
const MAX_EASY_COURSE_SCORE = 100;
const PREFERENCE_SCORE_EPSILON = 0.001;
const UNSCHEDULED_NAMES_IN_WARNING = 3;
// roadmap #26：每個決策點記幾名落選者。記太多會讓回應變胖又幫不上忙——
// 使用者想知道的是「差一點的是誰」，不是完整排名。
const GREEDY_RUNNERS_UP_RECORDED = 3;
const DIAGNOSTIC_TOP_CANDIDATES = GREEDY_RUNNERS_UP_RECORDED + 1;
// 涼度覆蓋率低於此比例時，主推方案要提醒使用者「涼度只由少數幾門課推得」，
// 不能讓使用者把它當成整份課表的涼度。
const LOW_REVIEW_COVERAGE_RATIO = 0.5;

// 候選池中某內容偏好的關鍵字命中率低於此比例：幾乎沒有課符合，加分近乎無效。
const CONTENT_PREFERENCE_LOW_SIGNAL_RATIO = 0.05;
// 高於此比例：幾乎每門課都符合，等於不篩選，使用者卻可能以為有效。
const CONTENT_PREFERENCE_HIGH_SIGNAL_RATIO = 0.95;

const CATEGORY_PRIORITY = {
  '必修': 0,
  '核心選修': 1,
  '一般選修': 2,
  // 尚未能由正式規則細分的 MySQL 原始選修保留相同優先度。
  '選修': 2,
  '通識': 3,
  '系外選修': 4,
};

// 一個類別級距的基準分。variant 權重表以此為底再乘上自己的係數。
const CATEGORY_WEIGHT = 120;

// **本人必修的絕對優先，不受 variant 權重表影響。**
//
// roadmap #10：類別分變成 variant 可調之後，「必修排最前面」不能再靠
// `CATEGORY_PRIORITY['必修'] = 0` 這個相對關係——一旦某個 variant 把類別係數調低，
// 一門替代涼度很高的一般選修就可能壓過必修。必修先排是**規則**不是偏好，
// 因此抽成與 `requiredIds` 同級的固定加分。
//
// 判定直接沿用 `getEffectiveCategoryPriority()` 的結果（priority 為 0 才給），
// 不另寫一份 `isRequiredForStudent()` 判斷——否則「非本人必修要降級」這條規則
// 會有兩個實作，遲早漂移。
const REQUIRED_COURSE_BONUS = 5000;

// **本系優先的排序階層**（Roadmap #13C／#13D，2026-09-18 專案負責人決定）：
//
//   本人必修（+5,000）→ 本年級的本系選修（0）→ 他年級的本系選修（-2,500）
//   → 非本系課程：B～F 班級、通識、外系課（-5,000）
//
// 候選池放寬（學院綜合班、學分學程、外語選修…）之後實測發現，涼課或英文授課
// 偏好會讓外語與通識課塞滿課表，資工系學生只剩 1 門資工課——那些課有評價，
// 資工選修多半沒有。這是「偏好照設計運作」，但不符合本系統「資工系個人化課表」
// 的定位，因此改成先排本系課，學分還沒滿才補非本系課。
//
// 階層間距 2,500 大於偏好各項能造成的最大分差（興趣、集中各 ±480、涼度 ±240、
// 八項內容偏好 ±320、學分係數約 72，合計約 2,150），所以階層之間不會被偏好翻轉；
// 偏好只在同一階層內決定順序。只在學生系所年級可判定時生效，範圍不明時維持舊排序。
const CROSS_YEAR_ELECTIVE_PENALTY = -2500;
const OUTSIDE_OWN_DEPARTMENT_PENALTY = -5000;

function departmentTierComponents(course, scope, categoryPriority) {
  if (!scope?.resolved || categoryPriority === CATEGORY_PRIORITY['必修']) {
    return { crossYearElective: 0, outsideOwnDepartment: 0 };
  }
  if (isOwnDepartmentClass(course, scope)) {
    return {
      crossYearElective: isCrossYearOwnDepartmentElective(course, scope) ? CROSS_YEAR_ELECTIVE_PENALTY : 0,
      outsideOwnDepartment: 0,
    };
  }
  return { crossYearElective: 0, outsideOwnDepartment: OUTSIDE_OWN_DEPARTMENT_PENALTY };
}

// 警告訊息中只列出前幾個課名。全部列出會有數十行，反而讓其他警告看不到。
function summarizeNames(names, limit = UNSCHEDULED_NAMES_IN_WARNING) {
  const shown = names.slice(0, limit).join('、');
  return names.length > limit ? `${shown} 等 ${names.length} 門` : shown;
}

function toArray(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function toIdSet(value) {
  return new Set(toArray(value).map(Number).filter(Number.isFinite));
}

// 課名結尾的 (一)(二)…，例如 `日文(一)` 與 `日文(二)` 屬於同一系列 `日文`。
// 只認中文數字：`程式設計(III)`／`(IV)` 這類羅馬數字的必修是學校安排同學期修的，
// 不該被這條推測規則誤傷。
const SERIES_SUFFIX = /^(.+?)\s*[（(]([一二三四五六七八九十])[)）]\s*$/u;

function getCourseSeriesKey(course) {
  const match = String(course?.name || '').trim().match(SERIES_SUFFIX);
  return match ? match[1].trim() : null;
}

function getCategoryPriority(course) {
  return CATEGORY_PRIORITY[course.category] ?? 5;
}

// 排序與評分用的類別優先度。
//
// `Courses.type = '必修'` 只代表「某個班級的必修」。若不是這位學生的必修，
// 就不該享有必修的最高優先度——否則通識、共同科目與跨系班級的必修會在選修填充
// 階段直接壓過本系選修，課表照樣出現 `商創一(RMIT)` 這種學生修不到的課。
// 這類課程仍保留為候選（適用對象規則尚未確認，見 #13），只是不再優先。
//
// 僅在學生範圍可判定時才降級。範圍不明時沒有更好的訊號，維持既有的必修優先排序，
// 而不是把所有必修一起打成選修——後者會讓未帶 profile 的呼叫端結果無聲變差。
function getEffectiveCategoryPriority(course, scope) {
  if (scope?.resolved && course.category === '必修' && !isRequiredForStudent(course, scope)) {
    return CATEGORY_PRIORITY['一般選修'];
  }
  return getCategoryPriority(course);
}

export const GRADUATION_BUCKET = Object.freeze({
  REQUIRED: 'required',
  ELECTIVE: 'elective',
  GENERAL: 'general',
  EXTERNAL: 'external',
  OTHER: 'other',
});

// 畢業配額用的類別。這和畫面上的「核心選修／一般選修」不同：兩者在畢業規則裡
// 都屬於本系選修。本人必修仍由既有 isRequiredForStudent() 判定，不能只看資料庫 type。
export function getGraduationBucket(course, scope) {
  if (isRequiredForStudent(course, scope)) return GRADUATION_BUCKET.REQUIRED;
  if (course?.category === '通識') return GRADUATION_BUCKET.GENERAL;
  if (course?.category === '系外選修') return GRADUATION_BUCKET.EXTERNAL;
  if (isOwnDepartmentElective(course, scope)) return GRADUATION_BUCKET.ELECTIVE;
  return GRADUATION_BUCKET.OTHER;
}

function scheduledCourses(plan) {
  return [...plan.schedule, ...plan.unscheduledCourses];
}

function graduationBucketSummary(plan, scope) {
  const summary = Object.fromEntries(
    Object.values(GRADUATION_BUCKET).map(key => [key, { courses: 0, credits: 0 }])
  );
  for (const course of scheduledCourses(plan)) {
    const bucket = getGraduationBucket(course, scope);
    summary[bucket].courses += 1;
    summary[bucket].credits += Number(course.credits) || 0;
  }
  return summary;
}

// 通識／系外最多兩門。每次把一個名額分給「本學期尚未覆蓋的需求」較大者，
// 因而只會得到 1+1、2+0、0+2；若一門就已覆蓋本學期目標，保留一門而不硬塞第二門。
//
// **保留一個名額給系外（2026-10-07 專案負責人決定）。** 只照「目標較大者」分，通識的本學期
// 目標幾乎永遠大於系外（實測 4.8 對 1.2、7.33 對 3），兩個名額都會給通識，系外選修即使在
// 候選池裡也排不進去——修金融科技微學程、說了對管理金融有興趣的學生仍然一門商管課都沒有。
// 因此在 `reserveExternal` 為 true 且系外仍有缺口時，保證其中一個名額是系外：
// 原本沒有系外名額就把最後一個換成系外（不足兩個則補上）。
// 正式 service 以正向 s_vec 的系外保留清單判定；keyword A/B 與純函式舊呼叫仍可用關鍵字。
// 沒有正向訊號或系外缺口為 0 時，不額外保留名額。
export function buildBreadthSequence(graduationPlanning, { reserveExternal = false } = {}) {
  if (!graduationPlanning?.enabled) return [];
  const remaining = {
    general: Math.max(0, Number(graduationPlanning.semesterTargets?.general) || 0),
    external: Math.max(0, Number(graduationPlanning.semesterTargets?.external) || 0),
  };
  const gaps = graduationPlanning.gaps || {};
  const sequence = [];
  for (let slot = 0; slot < 2; slot += 1) {
    const available = ['general', 'external'].filter(key => (
      Number(gaps[key] || 0) > 0 && remaining[key] > 0
    ));
    if (available.length === 0) break;
    available.sort((a, b) => remaining[b] - remaining[a] || a.localeCompare(b));
    const chosen = available[0];
    sequence.push(chosen);
    // 通識常見 2 學分；這裡只負責分配門數，實際學分會在選中課程後計算。
    remaining[chosen] = Math.max(0, remaining[chosen] - 2);
  }
  if (reserveExternal && Number(gaps.external || 0) > 0 && !sequence.includes('external')) {
    if (sequence.length >= 2) sequence[sequence.length - 1] = 'external';
    else sequence.push('external');
  }
  return sequence;
}

// 這次的興趣有沒有命中任何可排的系外選修。候選已經過 prepareCandidates()，
// 不能認列的系外選修（非使用者指定）不在裡面。
function interestHitsOutsideElective(candidates, constraints, scope) {
  if (interestTermCount(constraints) === 0) return false;
  return candidates.some(course => (
    getGraduationBucket(course, scope) === GRADUATION_BUCKET.EXTERNAL
    && collectInterestHits(course, constraints).length > 0
  ));
}

const EXTERNAL_INTEREST_RESERVATION_LIMIT = 5;

// 名額優先清單不是計分項。只從已通過資格／時間／已修排除的候選取正 s_vec，
// 課號去重、每系一門；同一課號的不同班次仍可逐一嘗試。
export function rankExternalReservationCandidates(candidates, scope, context) {
  const ranked = candidates.filter(course => getGraduationBucket(course, scope) === GRADUATION_BUCKET.EXTERNAL
    && course.countsTowardGraduation !== false
    && Number.isFinite(context?.scores?.get(course.catalogCourseCode)?.score)
    && context.scores.get(course.catalogCourseCode).score > 0)
    .sort((a, b) => context.scores.get(b.catalogCourseCode).score - context.scores.get(a.catalogCourseCode).score
      || String(a.catalogCourseCode).localeCompare(String(b.catalogCourseCode)) || Number(a.id) - Number(b.id));
  const codes = new Set();
  const departments = new Set();
  const selected = [];
  for (const course of ranked) {
    const unit = parseClassName(course.department).department ?? course.department;
    if (codes.has(course.catalogCourseCode) || departments.has(unit)) continue;
    selected.push({ courseCode: course.catalogCourseCode, score: context.scores.get(course.catalogCourseCode).score });
    codes.add(course.catalogCourseCode);
    departments.add(unit);
    if (selected.length >= EXTERNAL_INTEREST_RESERVATION_LIMIT) break;
  }
  return selected;
}

function createGraduationAllocationState(plan, constraints, scope, candidates = [], reservation = null) {
  const planning = constraints.graduationPlanning;
  if (!planning?.enabled) return null;
  const preferred = reservation?.source === 's_vec'
    ? rankExternalReservationCandidates(candidates, scope, reservation) : [];
  const reserveExternal = Number(planning.gaps?.external || 0) > 0
    && (reservation ? preferred.length > 0 : interestHitsOutsideElective(candidates, constraints, scope));
  const state = {
    planning,
    scope,
    breadthSequence: buildBreadthSequence(planning, { reserveExternal }),
    reserveExternal,
    preferred,
    unavailable: new Set(),
    topUp: [],
  };
  // 用**總學分**判斷，不用類別缺口：修課紀錄的類別可能沒分類（缺口會被高估），
  // 但已取得的總學分是可靠的。
  const totalRequired = Number(planning.totalRequired);
  const totalEarned = Number(planning.totalEarned);
  const totalGap = planning.totalRequired != null && planning.totalEarned != null
    && Number.isFinite(totalRequired) && Number.isFinite(totalEarned)
    ? Math.max(0, totalRequired - totalEarned)
    : null;
  state.creditFloorOnly = totalGap !== null && totalGap < plan.minCredits;
  plan.graduationPlanning = {
    enabled: true,
    ruleVersion: planning.ruleVersion,
    appliedFallbackVersion: planning.appliedFallbackVersion,
    remainingSemesters: planning.remainingSemesters,
    remainingSemestersSource: planning.remainingSemestersSource,
    gapsBefore: { ...planning.gaps },
    semesterTargets: { ...planning.semesterTargets },
    breadthSequence: [...state.breadthSequence],
    externalReservedForInterest: reserveExternal,
    externalInterestReservation: {
      source: reservation?.source ?? 'keyword',
      candidateLimit: EXTERNAL_INTEREST_RESERVATION_LIMIT,
      preferredCourses: preferred,
    },
    selected: graduationBucketSummary(plan, scope),
    totalGap,
    creditFloorOnly: state.creditFloorOnly,
  };
  for (const warning of planning.warnings || []) {
    if (!plan.warnings.includes(warning)) plan.warnings.push(warning);
  }
  const initial = plan.graduationPlanning.selected;
  if (initial.elective.courses > 3
    || initial.elective.credits > Number(planning.semesterTargets?.elective || 0)) {
    plan.warnings.push(
      '你明確指定的本系選修已超過本學期自動配額；系統保留指定課程，但不再自動增加本系選修。'
    );
  }
  return state;
}

function nextGraduationPhase(plan, state) {
  const selected = graduationBucketSummary(plan, state.scope);
  const electiveTarget = Math.max(0, Number(state.planning.semesterTargets?.elective) || 0);
  if (!state.unavailable.has(GRADUATION_BUCKET.ELECTIVE)
    && electiveTarget > 0
    && selected.elective.courses < 3
    && selected.elective.credits < electiveTarget) {
    return GRADUATION_BUCKET.ELECTIVE;
  }

  const selectedBreadth = {
    general: selected.general.courses,
    external: selected.external.courses,
  };
  for (const bucket of state.breadthSequence) {
    if (selectedBreadth[bucket] > 0) {
      selectedBreadth[bucket] -= 1;
      continue;
    }
    if (!state.unavailable.has(bucket)) return bucket;
  }
  return null;
}

function refreshGraduationPlanningResult(plan, state) {
  if (!state || !plan.graduationPlanning) return;
  plan.graduationPlanning.selected = graduationBucketSummary(plan, state.scope);
  plan.graduationPlanning.unavailableBuckets = [...state.unavailable];
  // 配額之外、為了達到最低學分而補的課。說明可以據此區分「畢業需要」與「補足學分」。
  plan.graduationPlanning.creditFloorTopUp = {
    courses: state.topUp.length,
    credits: state.topUp.reduce((sum, course) => sum + (Number(course.credits) || 0), 0),
    sectionIds: state.topUp.map(course => Number(course.id)),
  };
  if (state.topUp.length > 0 && !state.topUpWarned) {
    state.topUpWarned = true;
    plan.warnings.push(
      (plan.fillToMaxCredits
        ? `本學期的畢業配額已排完；依你設定的最高 ${plan.maxCredits} 學分，另補 ${state.topUp.length} 門課`
        : `本學期畢業缺口只需要部分學分；為達最低 ${plan.minCredits} 學分，另補 ${state.topUp.length} 門課`)
      + '（優先選仍可計入畢業學分的類別）。'
    );
  }
}

// 補足最低學分時的候選：優先取「畢業缺口還沒補完」的類別（選修／通識／系外），
// 這些課修了仍然算進畢業學分；都沒有時才退回任何還排得進去的課。
// 正式必修不在這裡補——必修由前面的必修階段處理。
function creditFloorTopUpCandidates(remaining, state, selectedBuckets, scope) {
  const gaps = state.planning.gaps || {};
  const stillNeeded = bucket => (
    Number(gaps[bucket] || 0) - Number(selectedBuckets[bucket]?.credits || 0) > 0
  );
  const countable = remaining.filter(course => {
    const bucket = getGraduationBucket(course, scope);
    return bucket !== GRADUATION_BUCKET.REQUIRED && stillNeeded(bucket);
  });
  return countable.length > 0 ? countable : [...remaining];
}

function getCourseStatus(course, constraints) {
  const courseStates = constraints.courseStates || {};
  const explicit = courseStates[course.id] || course.status || course.state;
  if (explicit === 'watching' || explicit === '關注') return 'watching';
  if (explicit === 'selected' || explicit === '加選') return 'selected';

  const watchingIds = toIdSet(constraints.watchingCourseIds);
  if (watchingIds.has(Number(course.id))) return 'watching';

  return 'selected';
}

function isWatching(course, constraints) {
  return getCourseStatus(course, constraints) === 'watching';
}

function textIncludesAny(text, keywords) {
  if (!text) return false;
  return keywords.some(keyword => text.includes(keyword));
}

// 內容偏好設定表（roadmap #3）：8 個以課程描述關鍵字判定的「盡量要／盡量不要」
// 偏好。這些原本是 hardConstraintReason() 的硬性排除條件，但關鍵字比對對
// 3560 筆真實課程描述的命中率兩極化——weightDaily 僅 1.7% 命中（未命中即排除
// 模式下等於候選集幾乎全滅）、learnMore 97.6% 命中（等於幾乎不篩選卻回報
// 已生效）、noMidterm 僅 0.1% 命中（「免期中考」幾乎從未真正排除任何課，是
// 靜默假承諾）。關鍵字比對的可靠度不足以支撐「不符合就整批排除」的硬性判定，
// 因此全部改為軟性加分，見 `getContentPreferenceScore()`。
//
// mode: 'avoid'  -> 命中代表課程有這個特徵，使用者想避免 -> 命中扣分
// mode: 'prefer' -> 命中代表課程有這個特徵，使用者想要   -> 命中加分
//
// **這是軟性評分，不是 roadmap #21 的正式 hard/soft schema**——沒有 weight、
// relaxable、source、confidence 欄位，那是分開的任務。
const CONTENT_PREFERENCE_RULES = [
  // 2026-09-10：組員已在 Course_Sections 新增 has_midterm／has_teamwork／
  // is_english_taught 三個真實欄位（見 `database.js` 的 `mapCourseRow()`），
  // 對應這裡的 noMidterm／noGroupReport／englishTaught。`extra` 一律優先於
  // 關鍵字：欄位有值（true）時直接採信，欄位是 null（全庫目前仍 100% 如此）
  // 時才退回關鍵字猜——與 `resolveEasiness()` 的 reviews-優先-proxy 同一個
  // 「有真證據先用真的，沒有才退而求其次」原則，不是兩套邏輯。
  // 其餘 5 個旗標沒有對應欄位，維持純關鍵字。
  {
    flag: 'noMidterm', mode: 'avoid', label: '免期中考', keywords: ['期中', '期中考'],
    extra: course => course.hasMidterm === true,
  },
  {
    flag: 'noGroupReport', mode: 'avoid', label: '免分組報告', keywords: ['分組', '團體報告', '小組'],
    extra: course => course.hasTeamwork === true,
  },
  { flag: 'discussion', mode: 'prefer', label: '討論課', keywords: ['討論', '互動', '參與'] },
  { flag: 'noRollCall', mode: 'prefer', label: '不點名', keywords: ['不點名', '不會點名', '無須點名', '免點名'] },
  { flag: 'weightDaily', mode: 'prefer', label: '重視平時成績', keywords: ['平時', '作業', '出席'] },
  { flag: 'practicalExam', mode: 'prefer', label: '實作評量', keywords: ['實作', '實驗', '專題'] },
  { flag: 'finalReport', mode: 'prefer', label: '期末報告', keywords: ['期末報告', '報告', '專題'] },
  // 先前 extra 判斷式寫的是 `course.language === 'English'`，但組員實際加的
  // 欄位是布林的 `is_english_taught`，不是字串 `language`——那個判斷式從
  // 加進來那天就沒有生效過（`course.language` 從未被賦值）。這裡改成直接
  // 讀對應的真實欄位。
  {
    flag: 'englishTaught', mode: 'prefer', label: '英文授課', keywords: ['英文'],
    extra: course => course.isEnglishTaught === true,
  },
  { flag: 'learnMore', mode: 'prefer', label: '學到較多內容', keywords: ['實作', '專題', '深入', '進階', '應用'] },
];

function matchesContentPreference(course, rule) {
  if (typeof rule.extra === 'function' && rule.extra(course)) return true;
  const desc = course.description || '';
  return textIncludesAny(desc, rule.keywords);
}

// 內容偏好的軟性加分，不分 PLAN_VARIANT 一律套用（見 scoreCourse()）。
//
// **未命中不給負分，avoid／prefer 兩種 mode 都適用**：關鍵字沒出現在描述裡，
// 代表「描述沒提到」，不代表「這門課真的沒有這個特徵」——跟 #4 對缺席評價
// 「不當成 0 分」是同一個誠實原則的延伸（見 docs/DECISIONS.md ADR-010）。
// 完全沒有設定任何內容偏好時，這個函式對每門課都回傳 0，排序與改動前
// （8 個旗標全 undefined/false）逐項一致。
// roadmap #26：命中的內容偏好本身就是「為什麼推薦這門課」的證據，
// 但先前只回傳加總後的分數，命中了哪幾項算完就丟。改成回傳命中明細，
// `getContentPreferenceScore()` 退化成「把明細加總」的薄包裝——
// **判定只有一份**，解釋與評分不會各自漂移。
function collectContentPreferenceHits(course, constraints) {
  const hits = [];
  for (const rule of CONTENT_PREFERENCE_RULES) {
    if (!constraints[rule.flag]) continue;
    if (!matchesContentPreference(course, rule)) continue;
    hits.push({
      preferenceId: rule.flag,
      label: rule.label,
      mode: rule.mode,
      score: (rule.mode === 'avoid' ? -1 : 1) * Object.values(CONSTRAINTS)
        .find(entry => entry.flag === rule.flag && entry.category === 'soft').weight,
    });
  }
  return hits;
}

function getContentPreferenceScore(course, constraints) {
  return collectContentPreferenceHits(course, constraints)
    .reduce((total, hit) => total + hit.score, 0);
}

// 候選池中每個「使用者實際啟用」的內容偏好旗標，其關鍵字命中率。獨立於任何
// 一個排課方案——所有生成策略共用同一批候選池，這個訊號對所有方案
// 完全相同，因此只算一次（見 prepareCandidates()），不必等特定方案選出來。
function computeContentPreferenceSignal(courses, constraints) {
  if (courses.length === 0) return [];
  return CONTENT_PREFERENCE_RULES
    .filter(rule => constraints[rule.flag])
    .map(rule => {
      const hits = courses.filter(course => matchesContentPreference(course, rule)).length;
      return { flag: rule.flag, label: rule.label, hits, total: courses.length, ratio: hits / courses.length };
    });
}

// 命中率過低或過高都代表關鍵字比對其實無法有效區分課程（過低=幾乎排不到
// 任何課、過高=幾乎每門課都符合），應該讓使用者知道這個偏好的訊號很弱，
// 結果可能不準——不是靜默失敗，也不是靜默假裝已滿足。
function buildContentPreferenceWarnings(signals) {
  return signals
    .filter(s => s.ratio < CONTENT_PREFERENCE_LOW_SIGNAL_RATIO || s.ratio > CONTENT_PREFERENCE_HIGH_SIGNAL_RATIO)
    .map(s => {
      const pct = Math.round(s.ratio * 1000) / 10;
      return s.ratio < CONTENT_PREFERENCE_LOW_SIGNAL_RATIO
        ? `偏好「${s.label}」目前以課程描述關鍵字判定，候選課程中僅 ${s.hits}/${s.total} 門`
          + `（${pct}%）符合這個判定，訊號極弱，這項偏好對排序幾乎不起作用，結果可能不如預期。`
        : `偏好「${s.label}」目前以課程描述關鍵字判定，候選課程中有 ${s.hits}/${s.total} 門`
          + `（${pct}%）符合這個判定，幾乎每門課都符合，這項偏好實際上無法有效區分課程，效果接近沒有設定。`;
    });
}

// `reason` 字串 -> `constraintSchema.js` 的 constraintId 對照。`hardConstraintReason()`
// 的回傳值維持字串（既有呼叫端與 S7 等測試都靠字串比對），這張表只給需要
// 結構化資訊的呼叫端（`addCourseToPlan()` 的 conflictSet 標籤、
// `scheduleValidator.js` 的時段檢查）反查用，避免同一組對照散落多處。
const HARD_REASON_TO_CONSTRAINT_ID = {
  '不符合不上早八限制': 'NO_MORNING_CLASSES',
  '不符合不上晚課限制': 'NO_EVENING_CLASSES',
  '位於封鎖時段': 'BLOCKED_PERIODS',
  '不符合午休保留偏好': 'LUNCH_BREAK_FREE',
  '不符合避開教師限制': 'AVOID_INSTRUCTOR',
  '該班次已指定不排': 'SCHEDULE_OPTION',
  '上課時間不在指定時段': 'SCHEDULE_OPTION',
  '課程類別不在指定範圍': 'SCHEDULE_OPTION',
  '課程類別已指定不排': 'SCHEDULE_OPTION',
  '必修課與指定避開的類別衝突': 'SCHEDULE_OPTION',
  '授課教師不在指定範圍': 'SCHEDULE_OPTION',
  '課程學分不符': 'SCHEDULE_OPTION',
  '課程授課語言不符': 'SCHEDULE_OPTION',
};

function constraintIdForHardReason(reason) {
  return HARD_REASON_TO_CONSTRAINT_ID[reason] ?? null;
}

function normalizedInstructorName(value) {
  return String(value ?? '').trim().toLocaleLowerCase('zh-TW');
}

function isAvoidedInstructor(course, constraints) {
  const instructor = normalizedInstructorName(course.instructor ?? course.teacher);
  if (!instructor) return false;
  return toArray(constraints.avoidInstructors)
    .some(value => normalizedInstructorName(value) === instructor);
}

// ---------------------------------------------------------------------------
// 本次規劃的避開清單：使用者剛在畫面上移除的課，下一次重排要立即避開。
//
// 與上面的 `avoidInstructors` 差在「這次」與「永久」：那是 `User_Profiles` 的
// 持久化欄位，這是 request-scoped 狀態，這次排完就沒有（見 `constraintService.js`）。
//
// 每一筆的 `scope` 由**後端**依退課原因推導（`data/planningContextSchema.js`），
// 不接受呼叫端指定——否則送 `{ reason: 'time', scope: 'catalog_course' }`
// 就能把「這個時段不方便」放大成排除整門課。
// ---------------------------------------------------------------------------

function buildSessionAvoidanceRules(constraints) {
  const rules = [];
  for (const entry of toArray(constraints.sessionAvoidances)) {
    const sectionId = Number(entry?.sectionId);
    if (!Number.isInteger(sectionId) || sectionId <= 0) continue;

    const catalogCourseCode = String(entry?.catalogCourseCode ?? '').trim();
    const instructor = normalizedInstructorName(entry?.instructor);
    let scope = entry?.scope ?? 'section';
    // 放大範圍需要對應的識別資料。課號或教師解析不出來時**退回只排除該班次**，
    // 而不是整筆放棄——使用者按了移除，最起碼那個班次不該再出現。
    if (scope === 'catalog_course' && !catalogCourseCode) scope = 'section';
    if (scope === 'instructor' && !instructor) scope = 'section';

    rules.push({
      sectionId,
      reason: entry?.reason ?? null,
      // 「還沒問到原因」與「使用者說不想講」都是 `reason === null`，但前者要再問、
      // 後者不該再問。因此這個旗標由呼叫端決定，不從 `reason` 推。
      pendingReason: entry?.pendingReason !== false && (entry?.reason ?? null) === null,
      scope,
      catalogCourseCode,
      instructor,
      // 執行過程中填寫，最後由 `generateSchedule()` 回報給前端。
      status: 'not-found',
      matchedSectionIds: [],
      protectedCourses: [],
    });
  }
  return rules;
}

function matchSessionAvoidance(course, rules) {
  for (const rule of rules) {
    if (rule.scope === 'catalog_course') {
      if (String(course.catalogCourseCode || '').trim() === rule.catalogCourseCode) return rule;
      continue;
    }
    if (rule.scope === 'instructor') {
      if (normalizedInstructorName(course.instructor ?? course.teacher) === rule.instructor) return rule;
      continue;
    }
    if (Number(course.id) === rule.sectionId) return rule;
  }
  return null;
}

// 避開清單**不能**靜默排除的課。
//
// 刻意不用 `collectExplicitCourseIds()`：那個集合還含 `explicitCourseIds`
// （`POST /api/schedule/generate` 的 `courseIds`——使用者在課程瀏覽器勾選的課，
// 而 `SchedulePage` 每次排課都把目前課表整批重送）。它的用途只是讓這些課**繞過
// 資格與學期過濾**、不要被靜默剔除，並不代表「一定要排進課表」。若避開清單讓位
// 給它，使用者在那一頁移除課程後重排，那門課會原封不動被保留——正是這次要修的症狀。
function collectProtectedCourseIds(constraints) {
  return toIdSet([
    ...toArray(constraints.selectedCourseIds),
    ...toArray(constraints.mustTakeCourseIds),
    ...toArray(constraints.mustTakeCourses),
  ]);
}

// 回傳「為什麼不能排除」的人話，沒有理由時回 null。
function protectedAvoidanceReason(course, scope, protectedIds, failedRequiredCodes) {
  if (isRequiredForStudent(course, scope)) return '是你本學期的必修';
  if (failedRequiredCodes.has(course.catalogCourseCode)) return '是你需要重補修的必修';
  if (protectedIds.has(Number(course.id))) return '同時被你指定為一定要修的課';
  return null;
}


// roadmap #21：`options.skipTimePreferences` 讓呼叫端（`addCourseToPlan()`）
// 對正式必修課無條件豁免 3 個時段類「舒適偏好」——`不排早八`／`不排晚課`／
// `午休保留`是使用者比較希望的事，不是外部事實；必修課本學期一定要修，
// 不該因為這種偏好被排除。`blockedPeriods`（真實的外部不可用時段，例如
// 學生有工作）**不受此參數影響，永遠檢查**，即使是必修課也一樣——這正是
// roadmap #21 驗收標準舉的例子：「盡量不排早八」可放寬、「週一絕對不能
// 上課」不可放寬。豁免只在呼叫端明確帶入時生效，預設（不帶 options 或
// `skipTimePreferences` 為 false）行為與改動前逐位元組相同。
function hardConstraintReason(course, constraints, options = {}) {
  if (isWatching(course, constraints)) return null;

  // 時間類限制必須檢查課程的每一個時段，否則多時段課程只會被檢查第一段。
  // 這 4 項是對課程時段的結構化事實判定，不是對自由文字做關鍵字猜測，
  // 沒有「命中率」這種失效模式，資料本身可信，維持硬性（roadmap #3 範圍
  // 只涵蓋內容偏好關鍵字判定，不含這 4 項）。
  const blocks = getTimeBlocks(course);
  const skipTimePreferences = options.skipTimePreferences === true;
  const optionViolation = scheduleOptionCourseViolation(course, constraints.scheduleOptions, blocks, skipTimePreferences);
  if (optionViolation) return optionViolation;

  // 真實 Course_Sections.teacher 目前 1,248 個相異值都只有單一教師，沒有
  // 逗號、頓號、斜線等多人分隔格式，因此採去除前後空白後的完整名稱比對。
  // 與三個時段舒適偏好相同，正式必修可豁免；關注課已在函式開頭整條略過。
  if (!skipTimePreferences && isAvoidedInstructor(course, constraints)) {
    return '不符合避開教師限制';
  }

  if (!skipTimePreferences
    && constraints.noMorningClasses && blocks.some(block => block.startPeriod <= 1)) {
    return '不符合不上早八限制';
  }

  if (!skipTimePreferences
    && constraints.noEveningClasses && blocks.some(block => block.startPeriod >= 12)) {
    return '不符合不上晚課限制';
  }

  for (const bp of toArray(constraints.blockedPeriods)) {
    for (const block of blocks) {
      if (block.dayOfWeek !== bp.day) continue;
      if (bp.period >= block.startPeriod && bp.period <= block.endPeriod) {
        return '位於封鎖時段';
      }
    }
  }

  if (!skipTimePreferences
    && constraints.lunchBreakFree
    && blocks.some(block => block.startPeriod <= 5 && block.endPeriod >= 5)) {
    return '不符合午休保留偏好';
  }

  return null;
}

// 課程違反了哪些「可豁免舒適偏好」（不含 blockedPeriods——那是絕對限制，
// 不受必修豁免規則影響）。只用來組出必修豁免發生時的揭露警告文字，刻意與
// `hardConstraintReason()` 的排除判斷分開：一個回答「該不該擋」，一個回答
// 「擋的話警告要講什麼」，避免兩件事混在同一個函式裡。
// 「早八」「午休」「晚課」的節次界線。roadmap #27 的方案比較要數「這個方案有
// 幾門早八」，與這裡回答的「這門課違反了不排早八嗎」必須是同一條界線——
// 兩處各寫一個 `startPeriod <= 1` 遲早會分岔（比較表說 0 門早八、限制檢查卻
// 說違反不排早八，使用者無從判斷誰對）。抽成常數讓兩邊共用同一個定義。
const MORNING_LAST_PERIOD = 1;
const LUNCH_PERIOD = 5;
const EVENING_FIRST_PERIOD = 12;

function isMorningBlock(block) {
  return block.startPeriod <= MORNING_LAST_PERIOD;
}

function isLunchBlock(block) {
  return block.startPeriod <= LUNCH_PERIOD && block.endPeriod >= LUNCH_PERIOD;
}

function isEveningBlock(block) {
  return block.startPeriod >= EVENING_FIRST_PERIOD;
}

function getViolatedRequiredCoursePreferences(course, constraints) {
  const blocks = getTimeBlocks(course);
  const violated = [];

  if (constraints.noMorningClasses && blocks.some(isMorningBlock)) {
    violated.push({
      constraintId: 'NO_MORNING_CLASSES',
      label: CONSTRAINTS.NO_MORNING_CLASSES.label,
    });
  }
  if (constraints.lunchBreakFree && blocks.some(isLunchBlock)) {
    violated.push({
      constraintId: 'LUNCH_BREAK_FREE',
      label: CONSTRAINTS.LUNCH_BREAK_FREE.label,
    });
  }
  if (constraints.noEveningClasses && blocks.some(isEveningBlock)) {
    violated.push({
      constraintId: 'NO_EVENING_CLASSES',
      label: CONSTRAINTS.NO_EVENING_CLASSES.label,
    });
  }

  if (isAvoidedInstructor(course, constraints)) {
    violated.push({
      constraintId: 'AVOID_INSTRUCTOR',
      label: CONSTRAINTS.AVOID_INSTRUCTOR.label,
    });
  }

  return violated;
}

// 一門課可能有多個時段，例如 `(四)01-04 (四)06-09 (五)01-04`。
// 資料庫中約 9% 的課程屬於此類，只比對第一段會漏判衝堂。
function getTimeBlocks(course) {
  if (Array.isArray(course.timeBlocks) && course.timeBlocks.length > 0) {
    return course.timeBlocks;
  }
  if (course.dayOfWeek == null || course.startPeriod == null) {
    return [];
  }
  return [{
    dayOfWeek: course.dayOfWeek,
    startPeriod: course.startPeriod,
    endPeriod: course.endPeriod ?? course.startPeriod,
  }];
}

function blocksOverlap(a, b) {
  if (a.dayOfWeek !== b.dayOfWeek) return false;
  return !(a.endPeriod < b.startPeriod || b.endPeriod < a.startPeriod);
}

function timeConflict(courseA, courseB) {
  const blocksA = getTimeBlocks(courseA);
  const blocksB = getTimeBlocks(courseB);
  return blocksA.some(a => blocksB.some(b => blocksOverlap(a, b)));
}

function getUsedDays(course) {
  return new Set(getTimeBlocks(course).map(block => block.dayOfWeek));
}

// 節次 `00`（例如 `(一)00`）代表尚未排定時間。這類課程解析後沒有任何時段，
// 因此不佔時段、不衝堂、也不受時間類限制。若讓它們參與貪婪填充，
// 會因為毫無限制而被無限塞入——實測 3560 筆資料時，主推方案 86 門課中有 65 門屬此類。
function hasScheduledTime(course) {
  return getTimeBlocks(course).length > 0;
}

function conflictsWithSchedule(course, schedule) {
  return schedule.find(existing => timeConflict(existing, course)) || null;
}

// 同一門課的識別。
//
// `Courses.course_id` **不是**課程識別碼，而是「班級 + 課程」的組合：
// 計算機演算法在資訊三甲／乙／丙／丁分別是 `CE07131-28010`、`CE07132-28010`、
// `CE07133-28010`、`CE07134-28010`，四筆各自不同。真正的課號在 `catalogCourseCode`，
// 四筆都是 `IECS3002`。
//
// 一門課可能由不同老師開在不同班次，但學生只能選其中一個班次。先前排課引擎
// 把每個 section 當成獨立課程，實測課表因此出現兩門計算機演算法（許芳榮、黃秀芬）。
//
// 實習與正課是不同課號（`MATH1005P` 對 `MATH1005`），不會被誤判為同一門課
// ——它們本來就該一起修（見路線圖 #15）。
function getCourseKey(course) {
  const code = String(course.catalogCourseCode || '').trim();
  if (code) return `code:${code}`;

  const name = String(course.name || '').trim();
  if (name) return `name:${name}`;

  return `id:${course.id}`;
}

// roadmap #15：正課與實習的配對規則純粹以 `subid3`／`catalogCourseCode` 的
// `P` 後綴（大小寫敏感，已用真實 MySQL 資料確認全庫無小寫 p）為準，
// **不看課名、學分或系所**——`LAND2012P`（實際 1.0 學分，一般實習慣例是 0）
// 與 `MKT2020P`↔`MKT2020`（dept 完全不重疊，合班命名差異）都是真實例外，
// 任何加上學分或 dept 條件的判斷式都會誤判其中一種。
//
// 回傳去掉 `P` 後的課號字串；不是 `P` 後綴或空字串一律回傳 null——呼叫端
// 還要另外查詢這個去尾碼的課號是否真的存在於候選池，本函式只做字串推導，
// 不做存在性判斷（存在性判斷需要看整個候選池，不屬於單一課程的純函式）。
function deriveBaseCourseCode(catalogCourseCode) {
  const code = String(catalogCourseCode || '').trim();
  if (!code || !code.endsWith('P')) return null;
  return code.slice(0, -1);
}

// 把配對結果寫回課程物件本身，而不是回傳另一份對照表——這樣
// `buildPlan()`／`scheduleValidator.js` 讀到的每個課程物件天生帶著這個
// 資訊，且 `addCourseToPlan()` 的 `{ ...course, ... }` 展開語法會讓這些
// 欄位自動流進 `plan.schedule`／`unscheduledCourses`，validator 因此不需要
// 任何額外接線就能看到它們。
//
// `allCandidateCodes` 必須是候選池的**原始輸入**（未經 term／eligibility
// 過濾），否則某門課的搭檔若因非本學期或資格未知被排除，會誤判成
// 「找不到搭檔」，即使它其實只是被別的規則擋掉，不是真的不存在。
function annotateCorequisite(course, allCandidateCodes) {
  const code = String(course.catalogCourseCode || '').trim();
  if (!code) {
    course.corequisiteCode = null;
    course.corequisiteRole = null;
    return;
  }

  const baseCode = deriveBaseCourseCode(code);
  if (baseCode) {
    // 這門課本身是 P 後綴——`BUS1121P`／`HY2073P` 這類「P 後綴但候選池
    // 中沒有對應正課」的例外，落在 corequisiteRole:null，視為一般課程，
    // 不受任何共同必修規則影響。
    if (allCandidateCodes.has(baseCode)) {
      course.corequisiteCode = baseCode;
      course.corequisiteRole = 'internship';
    } else {
      course.corequisiteCode = null;
      course.corequisiteRole = null;
    }
    return;
  }

  // 這門課不是 P 後綴，檢查是否有人拿它當正課。
  const pCode = `${code}P`;
  if (allCandidateCodes.has(pCode)) {
    course.corequisiteCode = pCode;
    course.corequisiteRole = 'regular';
  } else {
    course.corequisiteCode = null;
    course.corequisiteRole = null;
  }
}

// 涼度分數 0-100，來自課程評價（見 `courseReviewStats.deriveReviewEvidence`）。
//
// **回傳 null 代表「沒有評價可判斷」，不是「不涼」。** 呼叫端自己決定要用
// 中性值（排序時每門課都得有名次）還是排除（聚合統計不必也不該猜）。
//
// 先前這裡靠課程描述的「涼／容易／輕鬆／高分／甜」關鍵字計分。實測 3560 筆
// 只有 26 筆命中（0.7%），且「教室很涼」這類敘述會被判成涼課——關鍵字法在
// 真實資料上既幾乎不動作，動作時還是錯的。
function getEasyCourseScore(course) {
  return course.reviewEvidence?.easyScore ?? null;
}

// roadmap #10：沒有評價時的涼度**替代訊號**。
//
// **這不是證據，是排序用的推估。** #4 當初刻意廢掉關鍵字判定涼度（真實命中率
// 0.7%，還會把「教室很涼」誤判成涼課），本函式沒有推翻那個結論——它的用途只有
// 一個：讓「涼課優先」方案在評價稀薄時仍然排得出一份**不同**的課表，而不是拿
// 一個常數中性分假裝有偏好、最後被去重掉。
//
// 實測 demo 帳號：實際參與競爭的 10 門課裡只有 1 門有評價（其餘 9 門走 proxy），
// 評價幾乎無法區分課程，涼度分數趨近常數。
//
// 因此：
//   - 產出一律標記 `easinessSource: 'proxy'`，
//   - **不得**灌進 `plan.reviewCoverage` 或方案層 `preferenceBreakdown.easy`
//     （那兩者只認真實評價，見 SCHEDULING_LOGIC.md 的方案層涼度說明），
//   - Agent 對使用者只能說「依課程屬性推估」，不得說涼／好拿分
//     （見 docs/PROMPT_DESIGN.md 的評價證據使用限制）。
//
// **只用實測有區分力的訊號。** 對 demo 帳號 16 門可修課量測各關鍵字組的命中數：
// 討論／互動／參與 8/16（剛好切一半，最有效）、實作／實驗／專題 13/16（偏斜但可用）、
// 學分數 2 種值；而期中考 0/16、期末報告 0/16、深入進階應用 16/16 **完全無法區分**，
// 加進來只是雜訊，因此排除。關鍵字重用 `CONTENT_PREFERENCE_RULES` 已定義的組別，
// 不另外發明一套詞表。
const PROXY_EASINESS_BASE = EASY_SCORE_MAX / 2;
const PROXY_DISCUSSION_BONUS = 20;
const PROXY_PROJECT_PENALTY = 15;
const PROXY_CREDIT_PENALTY = 5;

function findContentRule(flag) {
  return CONTENT_PREFERENCE_RULES.find(rule => rule.flag === flag);
}

function getProxyEasinessScore(course) {
  const description = course.description || '';
  if (!description) return null;

  let score = PROXY_EASINESS_BASE;
  // 以討論／參與為主的課，通常考試壓力較低。
  if (textIncludesAny(description, findContentRule('discussion').keywords)) {
    score += PROXY_DISCUSSION_BONUS;
  }
  // 實作／實驗／專題型的課，通常投入時間較長。
  if (textIncludesAny(description, findContentRule('practicalExam').keywords)) {
    score -= PROXY_PROJECT_PENALTY;
  }
  // 學分越高，投入時間通常越多。
  score -= (Number(course.credits) || 0) * PROXY_CREDIT_PENALTY;

  return Math.max(0, Math.min(EASY_SCORE_MAX, score));
}

// 涼度分數與它的來源。排序用這個分數，對使用者的宣稱只能用 `source === 'reviews'`。
function resolveEasiness(course) {
  const fromReviews = getEasyCourseScore(course);
  if (fromReviews !== null && fromReviews !== undefined) {
    return { score: fromReviews, source: 'reviews' };
  }

  const proxy = getProxyEasinessScore(course);
  if (proxy !== null) return { score: proxy, source: 'proxy' };

  return { score: null, source: 'none' };
}

function collectInterestKeywords(constraints) {
  return [
    ...toArray(constraints.preferredKeywords),
    ...toArray(constraints.interests),
    constraints.preferredTrack,
  ].filter(Boolean);
}

function normalizeInterestText(value) {
  return String(value ?? '').trim().toLowerCase();
}

// 一個興趣關鍵字算不算命中這門課。
//
// **2026-10-07 以前**是把課名、課號、教師、系所、分類、整段課程說明、修課路徑與主題標籤
// 接成一個字串做包含比對。實測「管理」命中 101 門課，其中絕大多數與商管無關：
// 主題標籤「系統管理」「健康管理」「水資源管理」、以及課程說明裡隨手一句「專案管理」
// 都算數。結果是 UNIX、養生文化與水資源通識在「對管理、金融有興趣」的學生面前拿到最高
// 的興趣分數，而這個分數同時是方案的興趣軸特徵（Choice Perceptron 的 φ）。
//
// 現在只看三個「這門課自己宣告主題」的位置：
//   - 課名：包含關鍵字。
//   - 修課路徑、主題標籤：與關鍵字相同，或**以關鍵字開頭**（「金融」命中「金融科技」，
//     「管理」不命中「系統管理」）。中文複合詞的修飾語在前，以關鍵字開頭才是在講那個領域；
//     關鍵字在後面通常是「某某的管理」。
// 英文不分大小寫。不再比對課號、教師、系所、分類與課程說明。
//
// 已知的漏網：關鍵字只出現在標籤後半（例如「離散數學」之於「數學」）時，要靠課名命中。
// 這是字面比對，不是語意判斷——同義詞（「理財」之於「金融」）一樣比不到。
export function matchesInterestKeyword(course, keyword) {
  const needle = normalizeInterestText(keyword);
  if (!needle) return false;
  if (normalizeInterestText(course?.name).includes(needle)) return true;
  return [course?.track, ...toArray(course?.ragTag)].some(tag => {
    const text = normalizeInterestText(tag);
    return text !== '' && (text === needle || text.startsWith(needle));
  });
}

// 課程主題問答勾選的標籤（`constraints.interestTagIds`，ADR-031）。
// 與關鍵字一起構成「興趣」軸。兩種來源**各自**算命中比例，取較大者（見 interestFraction）：
// 合併成一個分母會稀釋關鍵字——2026-11-22 全帳號實測，有 2 個關鍵字的帳號加上 9 個勾選標籤後，
// 關鍵字課的興趣分由 188 掉到 17，AI 聊天單次排課的關鍵字（「這次想排資安」）也會被同樣稀釋。
// 關鍵字比字面（見上），標籤比 ID，不會因同名或改名而誤判。
function selectedInterestTags(constraints) {
  return toArray(constraints.interestTagIds).filter(tag => tag && typeof tag.id === 'string');
}

// 課程的標準標籤 ID 依課程物件快取：同一次排課會對同一門課問很多次。
const courseTagIdCache = new WeakMap();
function courseCanonicalTagIds(course) {
  if (!course || typeof course !== 'object') return new Set();
  let ids = courseTagIdCache.get(course);
  if (!ids) {
    ids = new Set(resolveInterestTags(toArray(course.ragTag)).tags.map(tag => tag.canonicalTagId));
    courseTagIdCache.set(course, ids);
  }
  return ids;
}

// 這門課命中的勾選標籤名稱（推薦理由列出時用 preferenceId 'interestSelections'）。
function collectSelectedTagHits(course, constraints) {
  const selected = selectedInterestTags(constraints);
  if (selected.length === 0) return [];
  const ids = courseCanonicalTagIds(course);
  return selected.filter(tag => ids.has(tag.id)).map(tag => tag.name);
}

function interestTermCount(constraints) {
  return collectInterestKeywords(constraints).length + selectedInterestTags(constraints).length;
}

// 單門課的興趣程度（0～1）：max(關鍵字命中數／關鍵字數, 勾選標籤命中數／勾選標籤數)。
// 只有關鍵字時與 2026-11-22 以前的「命中數／關鍵字數」完全相同。
function interestFraction(course, constraints) {
  const keywords = collectInterestKeywords(constraints);
  const tags = selectedInterestTags(constraints);
  const keywordPart = keywords.length ? collectKeywordHits(course, constraints).length / keywords.length : 0;
  const tagPart = tags.length ? collectSelectedTagHits(course, constraints).length / tags.length : 0;
  return clamp01(Math.max(keywordPart, tagPart));
}

// 回傳這門課實際命中的興趣關鍵字（roadmap #26 的解釋原料）。
function collectKeywordHits(course, constraints) {
  const keywords = collectInterestKeywords(constraints);

  if (keywords.length === 0) return [];

  return keywords.filter(keyword => matchesInterestKeyword(course, keyword));
}

// 興趣軸的命中：關鍵字命中＋勾選標籤命中。
function collectInterestHits(course, constraints) {
  return [...collectKeywordHits(course, constraints), ...collectSelectedTagHits(course, constraints)];
}


// roadmap #5B：難度方向的判定（`EASY_DIRECTION`／`resolveEasyDirection`）已搬進
// `scoringPolicy.js`，這裡與 `resolveScoringPolicy()` 共用同一份實作，不重寫
// 第二份——見該檔案的說明。

// 生成與比較共用原始使用者權重；替代策略不能用自己加重過的權重替自己評分。
// 供 #36 的離線量測重用同一份正式偏好權重公式；不改變生產排課路徑。
export function buildPreferenceProfile(constraints) {
  return resolveScoringPolicy(constraints).weights;
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function getInterestCoverage(plan, constraints) {
  if (interestTermCount(constraints) === 0 || plan.schedule.length === 0) return 0;

  // 命中明細是解釋的原料，分數由同一份判定（interestFraction）算出，不讓解釋與評分各自實作。
  return clamp01(plan.schedule
    .reduce((sum, course) => sum + interestFraction(course, constraints), 0) / plan.schedule.length);
}

function getCompactness(plan) {
  const courseCount = plan.schedule.length;
  if (courseCount === 0) return 0;

  const usedDays = new Set(plan.schedule.flatMap(course => [...getUsedDays(course)])).size;
  if (usedDays === 0) return 0;

  const maxDays = Math.min(WEEK_DAYS, courseCount);
  if (maxDays <= 1) return 1;

  return clamp01((maxDays - usedDays) / (maxDays - 1));
}

// 方案層的涼度：**只在有評價證據的課上平均**，回傳 null 代表整個方案沒有
// 任何一門課帶評價。
//
// 這裡刻意與 `scoreCourse()`／`getEasyCourseScore()` 的「無證據給中性分」不
// 同調——兩者回答的是不同問題：排序需要對每門候選課給名次，所以無證據時
// 要有分數；這裡是**對使用者的宣稱**（「這個方案涼度 68%」），用非證據支撐
// 宣稱是不誠實的，因此只採有證據的課，覆蓋率另外由 `plan.reviewCoverage` 回報。
// 與 `weightedAverageScore()` 丟棄缺值而不當成 0 是同一個原則。
function getEasiness(plan) {
  const scores = plan.schedule
    .map(course => getEasyCourseScore(course))
    .filter(score => score !== null);

  if (scores.length === 0) return null;

  const average = scores.reduce((sum, score) => sum + score, 0) / scores.length;
  return clamp01(average / MAX_EASY_COURSE_SCORE);
}

// roadmap #27：方案之間拿來比較的指標。
//
// 學分、偏好符合度、評價涵蓋率原本就算好了，這裡補的是「上課天數、早八、空堂」
// 三項。**刻意算在後端**：`getCompactness()` 已經在用 `getUsedDays()` 決定
// 「用了幾天」，前端若自己從 `timeBlocks` 再算一次，兩邊對「什麼算一天」的
// 定義遲早分岔，而比較表正是最容易讓人相信數字的地方。同 #26 抽
// `computeScoreComponents()` 的理由：一份定義，兩個出口。
//
// `gapPeriods` 定義為**每天第一節到最後一節之間沒有課的節次總和**，不含
// 上課日之前與之後的空檔——「早上沒課」不是空堂，那是使用者要的結果。
function computePlanMetrics(plan) {
  const blocksByDay = new Map();
  let morningCourses = 0;
  let eveningCourses = 0;

  for (const course of plan.schedule) {
    const blocks = getTimeBlocks(course);
    if (blocks.some(isMorningBlock)) morningCourses += 1;
    if (blocks.some(isEveningBlock)) eveningCourses += 1;

    for (const block of blocks) {
      if (!blocksByDay.has(block.dayOfWeek)) blocksByDay.set(block.dayOfWeek, []);
      blocksByDay.get(block.dayOfWeek).push(block);
    }
  }

  let gapPeriods = 0;
  for (const blocks of blocksByDay.values()) {
    const occupied = new Set();
    for (const block of blocks) {
      for (let period = block.startPeriod; period <= block.endPeriod; period += 1) {
        occupied.add(period);
      }
    }
    const first = Math.min(...occupied);
    const last = Math.max(...occupied);
    for (let period = first; period <= last; period += 1) {
      if (!occupied.has(period)) gapPeriods += 1;
    }
  }

  return {
    courseCount: plan.schedule.length + plan.unscheduledCourses.length,
    scheduledCourseCount: plan.schedule.length,
    totalCredits: plan.totalCredits,
    graduationCredits: plan.graduationCredits,
    usedDays: blocksByDay.size,
    morningCourses,
    eveningCourses,
    gapPeriods,
    preferenceScore: plan.preferenceScore,
    preferenceBreakdown: plan.preferenceBreakdown,
    reviewCoverage: plan.reviewCoverage,
    ...(Object.hasOwn(plan, 'planTagScore') ? {
      planTagScore: plan.planTagScore,
      tagInterestCoverage: plan.tagInterestCoverage,
      planTagMultiplier: plan.planTagMultiplier,
      combinedPlanScore: plan.combinedPlanScore,
      alphaPlan: plan.alphaPlan,
      freeChoiceCourseCount: plan.freeChoiceCourseCount,
      evidenceCourseCount: plan.evidenceCourseCount,
    } : {}),
  };
}

// roadmap #5B：權重可能帶號（見 `buildPreferenceProfile()`）。**大小**決定這個軸
// 在加權平均裡佔多少（取絕對值才不會讓負權重被 `> 0` 濾掉或把 weightSum 弄壞），
// **符號**只決定要不要把軸值翻面——同一個 0.8 的涼度，對想要涼課的人是 0.8 分，
// 對想挑戰難課的人就是 0.2 分。兩者分開處理，score 才會維持在 [0,1]，
// `comparePlans()`、`PREFERENCE_SCORE_EPSILON` 與「偏好符合度 N%」都不必跟著改。
// 權重全為正時 `Math.abs(w) === w` 且這裡回傳原值，算術與翻面之前逐位元相同。
function orientAxisValue(value, weight) {
  return weight >= 0 ? value : 1 - value;
}

// 供 #36 以同一把尺重新評估不同條件的方案；只讀既有方案資料。
export function evaluatePreference(plan, constraints, profile) {
  const breakdown = {
    interest: getInterestCoverage(plan, constraints),
    compact: getCompactness(plan),
    // number|null；null = 排入的課全部沒有評價證據，見 getEasiness() 的說明。
    // **這是測量值，不是偏好值**：不論使用者要涼還是要硬，這裡永遠是涼度。
    // 方向只作用在下面的 score，不作用在這裡——否則同一份課表在兩個人眼中
    // 會看到不同的「涼度」，那是把偏好偽裝成事實，`#27` 的方案比較表也會
    // 對不同使用者代表不同意思。
    easy: getEasiness(plan),
  };

  // 無證據的軸連同它的權重一起排除，不是以 0 分參與加權。以 0 參與會讓
  // 「查不到涼度」直接扣掉使用者的偏好符合度，連帶稀釋其他有證據的軸——
  // 那是用資料缺口懲罰使用者，不是誠實回報「這個維度無法評分」。
  // 判定用絕對值：權重非零就是「有表達」，不論正負。
  const axes = [
    { value: breakdown.interest, weight: profile.interest },
    { value: breakdown.compact, weight: profile.compact },
    { value: breakdown.easy, weight: profile.easy },
  ].filter(axis => Math.abs(axis.weight) > 0 && axis.value !== null);
  const rankingCount = scheduleOptionRankingCount(constraints.scheduleOptions);
  if (rankingCount) {
    const optional = scheduledCourses(plan).filter(course => !course.formallyRequired);
    breakdown.explicit = optional.reduce((sum, course) =>
      sum + scheduleOptionScore(course, constraints.scheduleOptions, getTimeBlocks(course)), 0
    ) / (SCHEDULE_OPTION_SCORE * rankingCount * Math.max(1, optional.length));
    axes.push({ value: breakdown.explicit, weight: 2 });
  }

  const weightSum = axes.reduce((sum, axis) => sum + Math.abs(axis.weight), 0);
  const score = weightSum === 0
    ? 0
    : axes.reduce(
      (sum, axis) => sum + orientAxisValue(axis.value, axis.weight) * Math.abs(axis.weight), 0
    ) / weightSum;

  return { score, breakdown };
}

// roadmap #26：分數的**組成**，不只是總分。
//
// `scoreCourse()` 退化成「把這裡的元件加總」，因此公式只有一份——解釋用的版本
// 與排序用的版本不可能漂移。這個專案已經被「同一份邏輯兩個實作」咬過好幾次
// （`constraintService` 的抽出就是為此），不重蹈覆轍。
//
// 每個元件都來自版本化 policy，數值已乘上本次生成策略的係數，
// 因此「這門課贏在哪一項」直接讀得出來，也看得出換一個方案為什麼結果不同。
function computeScoreComponents(
  course, schedule, constraints, variant, requiredIds, scope,
  neutralEasyScore = EASY_SCORE_MAX / 2,
  tagInterestScoring = null
) {
  const policy = variant.scoringPolicy ?? resolveScoringPolicy(constraints);
  const categoryPriority = getEffectiveCategoryPriority(course, scope);
  const usedDays = new Set(schedule.flatMap(c => [...getUsedDays(c)]));
  const courseDays = [...getUsedDays(course)];
  const features = normalizeCourseFeatures({
    // normalizeCourseFeatures 算 interestHits／interestCount；直接給 0～1 的比例與 1。
    interestHits: interestFraction(course, constraints),
    interestCount: interestTermCount(constraints) > 0 ? 1 : 0,
    easiness: resolveEasiness(course).score,
    neutralEasiness: neutralEasyScore,
    easyMax: EASY_SCORE_MAX,
    overlappingDays: courseDays.filter(day => usedDays.has(day)).length,
    courseDays: courseDays.length,
  });
  const components = {
    base: 1000,
    requiredSelection: requiredIds.has(Number(course.id)) ? 10000 : 0,
    requiredCourse: categoryPriority === CATEGORY_PRIORITY['必修'] ? REQUIRED_COURSE_BONUS : 0,
    ...departmentTierComponents(course, scope, categoryPriority),
    category: -categoryPriority * CATEGORY_WEIGHT * policy.categoryCoefficient,
    credits: (course.credits || 0) * 12 * policy.creditCoefficient,
    contentPreference: getContentPreferenceScore(course, constraints),
    ...(constraints.scheduleOptions ? {
      explicitPreference: scheduleOptionScore(course, constraints.scheduleOptions, getTimeBlocks(course)),
    } : {}),
    ...computePreferenceComponents(features, policy),
  };

  // 標籤模型只改可選課候選的軟性分數。分池後不再跨池套用課程類別／非本系扣分；
  // 已確認保留的跨年級扣分只在本系選修池內生效。未同意先驗、已學 profile
  // 都由上游 service 建立；profile unavailable 時整個標籤排序回退舊分數。
  if (
    tagInterestScoring?.mode === 'active'
    && tagInterestScoring.context?.profileSource !== 'unavailable'
  ) {
    const bucket = getGraduationBucket(course, scope);
    const poolCandidate = [
      GRADUATION_BUCKET.ELECTIVE,
      GRADUATION_BUCKET.GENERAL,
      GRADUATION_BUCKET.EXTERNAL,
    ].includes(bucket);
    if (!poolCandidate) return addActiveInterestComponents(components, course, requiredIds, scope, tagInterestScoring);

    const requiredOrFixed = requiredIds.has(Number(course.id))
      || isRequiredForStudent(course, scope)
      || course.corequisiteRole === 'internship';
    const sectionId = String(course?.id ?? course?.sectionId ?? '').trim();
    const courseTagScore = poolCandidate && !requiredOrFixed
      ? tagInterestScoring.context?.coursesBySectionId?.[sectionId]?.score ?? null
      : null;
    const candidate = scoreCandidateWithTagInterest({
      poolBaseScore: components.base,
      courseTagScore,
      creditScore: components.credits,
      textPreferenceMatchScore: components.contentPreference,
      legacyInterestKeywordScore: components.interest,
      compactPreferenceScore: components.compact,
      easePreferenceScore: components.easy,
    });

    return addActiveInterestComponents({
      ...components,
      // Same-year priority is a within-own-department-elective rule only.
      crossYearElective: bucket === GRADUATION_BUCKET.ELECTIVE
        ? components.crossYearElective
        : 0,
      outsideOwnDepartment: 0,
      category: 0,
      tagInterest: candidate.tagAdjustedBaseScore - candidate.poolBaseScore,
    }, course, requiredIds, scope, tagInterestScoring);
  }

  return addActiveInterestComponents(components, course, requiredIds, scope, tagInterestScoring);
}

// 構想 5.1：s_vec、s_cf 啟用（active）時各自加一項 α × 基礎分 × s，不先混成一個分數，
// 推薦理由的分數明細看得出各加了多少。適用範圍與標籤興趣相同（vectorInterestShadowDelta）。
function addActiveInterestComponents(components, course, requiredIds, scope, interestScoring) {
  const extras = interestScoring?.extra ?? [];
  if (extras.length === 0) return components;
  const added = { ...components };
  for (const context of extras) {
    added[context.componentKey] = vectorInterestShadowDelta(course, context, requiredIds, scope);
  }
  return added;
}

// 單課計分用的興趣設定：標籤興趣（active 時）＋已啟用的 s_vec／s_cf。都沒有時回傳 null，維持原計分。
function buildInterestScoring(tagInterestContext, tagActive, activeInterestContexts = []) {
  if (!tagActive && activeInterestContexts.length === 0) return null;
  return {
    mode: tagActive ? 'active' : 'off',
    context: tagInterestContext,
    extra: activeInterestContexts,
  };
}

function sumScoreComponents(components) {
  return Object.values(components).reduce((total, value) => total + value, 0);
}

/**
 * 換課備選的排序：課表上其他課固定，用與排課相同的單課分數（基礎分、偏好、s_tag、啟用中的 s_vec／s_cf）
 * 由高到低排。只排序，不做可不可以修的判斷（那在 `replacementService.js`）。
 */
export function rankReplacementCandidates(candidates = [], {
  schedule = [], constraints = {}, tagInterestContext = null, vectorInterestContext = null, cfInterestContext = null,
} = {}) {
  const scope = buildStudentScope(constraints);
  const scoring = buildInterestScoring(
    tagInterestContext,
    tagInterestContext?.mode === 'active',
    activeInterestContextsOf({ vectorInterestContext, cfInterestContext })
  );
  return candidates
    .map(course => ({
      course,
      score: scoreCourse(course, schedule, constraints, {}, new Set(), scope, EASY_SCORE_MAX / 2, scoring),
    }))
    .sort((a, b) => b.score - a.score || Number(a.course.id) - Number(b.course.id))
    .map(entry => entry.course);
}

function diagnosticCourse(course) {
  return {
    sectionId: course?.id ?? course?.sectionId ?? null,
    catalogCourseCode: course?.catalogCourseCode ?? null,
    name: course?.name ?? null,
    department: course?.department ?? null,
    category: course?.category ?? null,
    credits: Number(course?.credits) || 0,
    dayOfWeek: course?.dayOfWeek ?? null,
    startPeriod: course?.startPeriod ?? null,
    endPeriod: course?.endPeriod ?? null,
  };
}

function enablePlanDiagnostics(plan) {
  Object.defineProperty(plan, '_generationDiagnostics', {
    configurable: true,
    enumerable: false,
    writable: true,
    value: {
      decisionSteps: [],
      skippedReasons: new Map(),
    },
  });
}

function recordDiagnosticSkip(plan, course, constraintId, reason) {
  const diagnostics = plan._generationDiagnostics;
  if (!diagnostics) return;
  const sectionId = Number(course?.id ?? course?.sectionId);
  if (!Number.isFinite(sectionId) || diagnostics.skippedReasons.has(sectionId)) return;
  diagnostics.skippedReasons.set(sectionId, { constraintId, reason });
}

function scoreCourse(
  course, schedule, constraints, variant, requiredIds, scope,
  neutralEasyScore = EASY_SCORE_MAX / 2, tagInterestScoring = null
) {
  return sumScoreComponents(computeScoreComponents(
    course, schedule, constraints, variant, requiredIds, scope, neutralEasyScore, tagInterestScoring
  ));
}

function recordShadowPoolRanking(stats, candidates, legacyScore, tagScore) {
  if (!stats || candidates.length < 2) return;
  const sortBy = score => [...candidates].sort((left, right) => (
    score(right) - score(left) || Number(left.id) - Number(right.id)
  ));
  const legacyOrder = sortBy(legacyScore).map(course => Number(course.id));
  const tagOrder = sortBy(tagScore).map(course => Number(course.id));
  stats.poolComparisons += 1;
  stats.comparedCandidates += candidates.length;
  if (legacyOrder.some((id, index) => id !== tagOrder[index])) stats.changedPoolComparisons += 1;
}

function createTagInterestShadowStats(tagInterestContext) {
  if (tagInterestContext?.mode !== 'shadow') return null;
  const stats = {
    poolComparisons: 0,
    changedPoolComparisons: 0,
    comparedCandidates: 0,
    candidates: { positive: 0, neutral: 0, negative: 0, noEligibleTags: 0, unavailable: 0 },
    plans: {
      compared: 0,
      positive: 0,
      neutral: 0,
      negative: 0,
      noEvidence: 0,
      changedPositions: 0,
      orderChanged: false,
    },
  };
  for (const entry of Object.values(tagInterestContext.coursesBySectionId || {})) {
    if (entry.score === null || !Number.isFinite(entry.score)) {
      if (entry.reason === 'no_cross_course_match_tags') stats.candidates.noEligibleTags += 1;
      else stats.candidates.unavailable += 1;
    } else if (entry.score > 0) stats.candidates.positive += 1;
    else if (entry.score < 0) stats.candidates.negative += 1;
    else stats.candidates.neutral += 1;
  }
  return stats;
}

function attachTagInterestShadowStats(result, stats) {
  if (!result || !stats) return result;
  Object.defineProperty(result, 'tagInterestShadowStats', {
    configurable: true,
    enumerable: false,
    value: {
      ...stats,
      candidates: { ...stats.candidates },
      plans: { ...stats.plans },
    },
  });
  return result;
}

function getFreeChoicePlanCourses(plan, constraints, scope) {
  const fixedCourseIds = toIdSet([
    ...toArray(constraints.selectedCourseIds),
    ...toArray(constraints.mustTakeCourseIds),
    ...toArray(constraints.mustTakeCourses),
  ]);
  const failedRequiredCodes = new Set(getFailedRequiredCourseCodes(constraints.courseHistory));
  const planCourses = [...(plan.schedule || []), ...(plan.unscheduledCourses || [])];

  return planCourses.filter(course => {
    const sectionId = Number(course?.sectionId ?? course?.id);
    const catalogCourseCode = String(course?.catalogCourseCode ?? '').trim();
    return !isWatching(course, constraints)
      && course?.scheduleState !== 'watching'
      && !fixedCourseIds.has(sectionId)
      && !course?.formallyRequired
      && !course?.recommendationReason?.formallyRequired
      && !course?.recommendationReason?.requiredSelection
      && !isRequiredForStudent(course, scope)
      && !(catalogCourseCode && failedRequiredCodes.has(catalogCourseCode))
      && course?.corequisiteRole !== 'internship';
  });
}

function calculatePlanTagInterest(plan, tagInterestContext, constraints, scope, alphaPlan) {
  return scorePlanTagInterest({
    freeChoiceCourses: getFreeChoicePlanCourses(plan, constraints, scope),
    coursesBySectionId: tagInterestContext?.coursesBySectionId ?? {},
    preferenceScore: plan.preferenceScore,
    alphaPlan,
  });
}

function applyPlanTagInterest(plan, tagInterestContext, constraints, scope, alphaPlan) {
  if (
    tagInterestContext?.mode !== 'active'
    || tagInterestContext.profileSource === 'unavailable'
  ) return plan;

  const metrics = calculatePlanTagInterest(
    plan, tagInterestContext, constraints, scope, alphaPlan
  );
  if (metrics.planTagScore !== null && metrics.alphaPlan === 0) {
    throw new RangeError('active 模式有方案標籤分時，alphaPlan 必須大於 0');
  }
  Object.assign(plan, metrics);
  plan.planMetrics = computePlanMetrics(plan);
  return plan;
}

function updatePlanTagInterestShadowStats(
  plans, tagInterestContext, constraints, scope, alphaPlan, stats
) {
  if (
    !stats
    || tagInterestContext?.profileSource === 'unavailable'
    || !Array.isArray(plans)
    || plans.length === 0
  ) return;

  const scoredPlans = plans.map((plan, index) => ({
    plan,
    index,
    metrics: calculatePlanTagInterest(
      plan, tagInterestContext, constraints, scope, alphaPlan
    ),
  }));
  const planStats = stats.plans;
  planStats.compared = scoredPlans.length;
  for (const { metrics } of scoredPlans) {
    if (metrics.planTagScore === null) planStats.noEvidence += 1;
    else if (metrics.planTagScore > 0) planStats.positive += 1;
    else if (metrics.planTagScore < 0) planStats.negative += 1;
    else planStats.neutral += 1;
  }

  const shadowOrder = scoredPlans
    .map(entry => ({
      ...entry,
      rankedPlan: { ...entry.plan, combinedPlanScore: entry.metrics.combinedPlanScore },
    }))
    .sort((left, right) => comparePlans(left.rankedPlan, right.rankedPlan));
  planStats.changedPositions = shadowOrder.reduce(
    (count, entry, rank) => count + (entry.index === rank ? 0 : 1),
    0
  );
  planStats.orderChanged = planStats.changedPositions > 0;
}

// 階段 6、7：s_vec／s_cf 若啟用時會加的分數（構想 5.1 的 α × 基礎分 × s）。shadow 只用來比較順序，
// 不進入實際計分。適用範圍與標籤興趣相同：只有可選課池的非必修、非指定、非實習課。
function vectorInterestShadowDelta(course, vectorContext, requiredIds, scope) {
  const sectionId = String(course?.id ?? course?.sectionId ?? '').trim();
  const score = vectorContext?.coursesBySectionId?.[sectionId]?.score;
  if (!Number.isFinite(score)) return 0;
  const bucket = getGraduationBucket(course, scope);
  if (![GRADUATION_BUCKET.ELECTIVE, GRADUATION_BUCKET.GENERAL, GRADUATION_BUCKET.EXTERNAL].includes(bucket)) return 0;
  if (requiredIds.has(Number(course.id)) || isRequiredForStudent(course, scope)
    || course.corequisiteRole === 'internship') return 0;
  // 1000 是 computeScoreComponents() 的池內基礎分 `base`。
  return vectorContext.alpha * 1000 * score;
}

// 已啟用（active）的 s_vec／s_cf。componentKey 是推薦理由分數明細的欄位名稱。
function activeInterestContextsOf(runtimeOptions = {}) {
  return [
    ['vectorInterest', runtimeOptions.vectorInterestContext],
    ['cfInterest', runtimeOptions.cfInterestContext],
  ].filter(([, context]) => context?.mode === 'active')
    .map(([componentKey, context]) => ({ ...context, componentKey }));
}

// 構想 5.1 方案層：方案分 = 方案偏好分 × (1 + α_tag × 平均 s_tag + α_vec × 平均 s_vec + α_cf × 平均 s_cf)。
// 標籤興趣已由 applyPlanTagInterest 算進 combinedPlanScore，這裡再各自加上 方案偏好分 × α × 平均 s；
// 平均只計入有分數的自由選擇課，涵蓋率分開記錄。
function applyPlanActiveInterest(plan, activeInterestContexts, constraints, scope) {
  if (!plan || activeInterestContexts.length === 0) return plan;
  const freeChoice = getFreeChoicePlanCourses(plan, constraints, scope);
  const preference = Number(plan.preferenceScore) || 0;
  // 從「方案偏好分 × 標籤倍數」重算，同一個方案重複套用（放寬限制時會發生）也不會重複加分。
  let combined = Number.isFinite(plan.planTagMultiplier) ? preference * plan.planTagMultiplier : preference;
  for (const context of activeInterestContexts) {
    const metrics = scorePlanVectorInterest(freeChoice, context);
    plan[`${context.componentKey}PlanScore`] = metrics.planVecScore;
    plan[`${context.componentKey}Coverage`] = metrics.vectorInterestCoverage;
    if (metrics.planVecScore !== null) combined += preference * context.alpha * metrics.planVecScore;
  }
  plan.combinedPlanScore = combined;
  plan.planMetrics = computePlanMetrics(plan);
  return plan;
}

// 方案層 shadow：方案分 + 方案偏好分 × α_vec × 平均 s_vec，與實際名次比較。
function updatePlanVectorInterestShadowStats(plans, vectorContext, constraints, scope, stats) {
  if (!stats || !Array.isArray(plans) || plans.length === 0) return;
  const scored = plans.map((plan, index) => {
    const metrics = scorePlanVectorInterest(getFreeChoicePlanCourses(plan, constraints, scope), vectorContext);
    const current = Number.isFinite(plan.combinedPlanScore) ? plan.combinedPlanScore : plan.preferenceScore;
    const shadowScore = metrics.planVecScore === null
      ? current
      : current + (Number(plan.preferenceScore) || 0) * vectorContext.alpha * metrics.planVecScore;
    return { index, metrics, rankedPlan: { ...plan, combinedPlanScore: shadowScore } };
  });
  const planStats = stats.plans;
  planStats.compared = scored.length;
  planStats.withEvidence = scored.filter(entry => entry.metrics.planVecScore !== null).length;
  const coverages = scored.map(entry => entry.metrics.vectorInterestCoverage).filter(Number.isFinite);
  planStats.meanCoverage = coverages.length > 0
    ? coverages.reduce((sum, value) => sum + value, 0) / coverages.length
    : null;
  const shadowOrder = [...scored].sort((left, right) => comparePlans(left.rankedPlan, right.rankedPlan));
  planStats.changedPositions = shadowOrder.reduce(
    (count, entry, rank) => count + (entry.index === rank ? 0 : 1),
    0
  );
  planStats.orderChanged = planStats.changedPositions > 0;
  planStats.recommendedChanged = shadowOrder[0]?.index !== 0;
}

// 單一課程的放置判斷。greedy 與 roadmap #22 repair 必須共用這一個入口，
// 否則新增限制時很容易只改到其中一邊，最後 solver 找到一份自己認為合法、
// final validator 卻拒絕的課表。
function evaluateCoursePlacement(plan, course, constraints, options = {}) {
  if (isWatching(course, constraints)) return { allowed: true, watching: true };

  // 一門課只能選一個班次。同一門課的其他班次即使時段不衝突也不得再排入。
  const courseKey = getCourseKey(course);
  if (plan.placedCourseKeys.has(courseKey)) {
    const placed = plan.placedCourseKeys.get(courseKey);
    const message = `已排入同一門課的其他班次（${placed.department}／${placed.instructor || '未定'}）`;
    return { allowed: false, message, constraintId: 'DUPLICATE_SECTION', conflictingCourse: placed };
  }

  // 同一系列的 (一)(二)… 不排在同一學期（2026-09-18 專案負責人決定）。
  // 資料庫沒有先修資料（`prerequisites` 全為空），這是依課名推測的規則，不是校方
  // 規定，因此本人必修（學校可能本來就安排同學期修，例如 程式設計(III)/(IV)）
  // 與使用者明確指定的課不受限制，獨立驗證器也不複查這一條。
  const seriesKey = getCourseSeriesKey(course);
  if (seriesKey && options.formallyRequired !== true && options.required !== true) {
    const explicitIds = collectExplicitCourseIds(constraints);
    const sibling = [...plan.placedCourseKeys.values()].find(placed => (
      getCourseSeriesKey(placed) === seriesKey && getCourseKey(placed) !== courseKey
    ));
    if (sibling && !explicitIds.has(Number(course.id)) && !explicitIds.has(Number(sibling.id))) {
      return {
        allowed: false,
        message: `與「${sibling.name}」是同一系列的課，不排在同一學期`,
        constraintId: 'SAME_SERIES_SAME_TERM',
        conflictingCourse: sibling,
      };
    }
  }

  // roadmap #21：正式必修（`isRequiredForStudent()===true`，見 buildPlan()
  // 的 currentRequiredCourses 排入迴圈）無條件豁免 3 個時段舒適偏好與
  // 避開指定教師偏好。
  // `options.formallyRequired` 與 `options.required` 是兩個獨立欄位——
  // 後者仍然只綁定 `requiredIds`（使用者手動指定的必排課）與 plan.failures
  // 回報，語意完全不變，因此 mustTakeCourseIds 類的課（例如 S10）不受影響。
  const skipTimePreferences = options.formallyRequired === true;
  const hardReason = hardConstraintReason(course, constraints, { skipTimePreferences });
  if (hardReason) {
    return {
      allowed: false,
      message: hardReason,
      constraintId: constraintIdForHardReason(hardReason),
    };
  }
  const categoryQuotas = constraints.scheduleOptions?.categoryQuotas;
  if (categoryQuotas?.length) {
    const violations = categoryQuotaViolations(
      [...scheduledCourses(plan), course], categoryQuotas.filter(quota => quota.category === scheduleCategory(course)),
      { checkMinimum: false }
    );
    if (violations.length) return { allowed: false, message: violations[0], constraintId: 'CATEGORY_QUOTA' };
  }

  // 豁免只在課程真的被排入時才揭露——若稍後因衝堂或學分上限等其他原因
  // 排不進去，揭露豁免反而誤導使用者以為問題出在時段偏好。
  const violatedPreferences = skipTimePreferences
    ? getViolatedRequiredCoursePreferences(course, constraints)
    : [];

  const conflict = conflictsWithSchedule(course, plan.schedule);
  if (conflict) {
    const message = `與「${conflict.name}」衝堂`;
    return { allowed: false, message, constraintId: 'TIME_CONFLICT', conflictingCourse: conflict };
  }

  if (plan.totalCredits + course.credits > plan.maxCredits) {
    const message = `超過學分上限 ${plan.maxCredits}`;
    return { allowed: false, message, constraintId: 'CREDIT_CEILING' };
  }

  // 單日課程數需計入課程佔用的每一天，多時段課程可能橫跨多天。
  for (const day of getUsedDays(course)) {
    const dayCount = plan.schedule.filter(c => getUsedDays(c).has(day)).length;
    if (dayCount >= plan.maxCoursesPerDay) {
      const message = `超過每日 ${plan.maxCoursesPerDay} 門課限制`;
      return { allowed: false, message, constraintId: 'DAILY_COURSE_CAP' };
    }
  }

  return { allowed: true, courseKey, skipTimePreferences, violatedPreferences };
}

function addCourseToPlan(plan, course, constraints, reason, options = {}) {
  const decision = evaluateCoursePlacement(plan, course, constraints, options);
  if (!decision.allowed) {
    plan.excludedCourses.push({
      course,
      reason: decision.message,
      constraintId: decision.constraintId,
      ...(decision.conflictingCourse ? { pairedCourse: decision.conflictingCourse } : {}),
    });
    if (options.required) {
      plan.failures.push(`必要課程「${course.name}」${decision.message}`);
    }
    return false;
  }

  if (decision.watching) {
    plan.watchedCourses.push({ ...course, scheduleState: 'watching' });
    return true;
  }

  plan.placedCourseKeys.set(decision.courseKey, course);

  if (decision.violatedPreferences.length > 0) {
    for (const { label } of decision.violatedPreferences) {
      plan.warnings.push(
        `必修課「${course.name}」不符合「${label}」偏好，但必修優先，已排入課表。`
      );
    }
  }

  // 通識共同必修（軍訓國防科技 1、體育 2、班級活動）要排進課表，但**不計入畢業學分**。
  // 學期學分（12～25 上下限）仍然計入，因為那些課實際要修、也真的佔學分。
  // 見 `docs/COURSE_SELECTION_RULES.md` 第四節。
  const credits = course.credits || 0;
  const nonGraduationCategory = getNonGraduationCategory(course);
  const placed = {
    ...course,
    scheduleState: 'selected',
    reason,
    // roadmap #26：證據導向的推薦理由。`reason` 那個字串保留不動——既有呼叫端
    // 與測試都還在讀它；這裡是它的結構化版本，不是取代。
    //
    // 掛在這裡是因為**放置當下才知道的事實**都在這個函式裡：舒適偏好豁免
    // （`decision.violatedPreferences`）、是否使用者指名（`options.required`）、
    // 是否本人必修（`decision.skipTimePreferences`）。搬到外面組裝就得把這些
    // 再傳一次，等於製造第二個真相來源。
    recommendationReason: buildRecommendationReason({
      course,
      placementReason: reason,
      scoreComponents: options.scoreComponents ?? null,
      scoringPolicy: options.scoringPolicy ?? null,
      contentHits: collectContentPreferenceHits(course, constraints),
      interestHits: collectKeywordHits(course, constraints),
      selectedTagHits: collectSelectedTagHits(course, constraints),
      alternatives: options.alternatives ?? null,
      // 必修無條件豁免舒適偏好是**付出的代價**，不是附帶說明：
      // 使用者設了不排早八或避開教師卻拿到該課，要看得到原因。既有三個
      // 時段偏好的 type 保持不變，新增教師偏好使用獨立代號。
      tradeoffs: decision.violatedPreferences.map(({ constraintId, label }) => ({
        type: constraintId === 'AVOID_INSTRUCTOR'
          ? 'instructor-preference-exempted'
          : 'time-preference-exempted',
        label,
        because: 'REQUIRED_COURSE_PRIORITY',
      })),
      requiredSelection: Boolean(options.required),
      formallyRequired: Boolean(decision.skipTimePreferences),
    }),
    countsTowardGraduation: nonGraduationCategory === null,
    nonGraduationCategory,
    // roadmap #21：這門課是否透過必修對時段偏好的無條件豁免排入。標在課程
    // 物件上（而非只留在函式區域變數），讓 `scheduleValidator.js` 的自我
    // 檢查（以及外部呼叫端）能就事論事判斷這門課的時段偏好違規是不是刻意
    // 允許的結果，而不必重新計算一次 scope／isRequiredForStudent()。
    formallyRequired: decision.skipTimePreferences,
  };

  // 尚未排定時間的課程仍會被排入（班級活動、論文等屬必要課程），但不放進
  // 課表格的 schedule，避免與有時段的課程混在一起造成畫面與學分對不上。
  if (!hasScheduledTime(course)) {
    plan.unscheduledCourses.push(placed);
  } else {
    plan.schedule.push(placed);
  }

  plan.totalCredits += credits;
  if (nonGraduationCategory === null) {
    plan.graduationCredits += credits;
  } else {
    plan.nonGraduationCredits += credits;
  }
  return true;
}

// roadmap #15：正課與實習必須整組成功才算數，任一失敗則兩者皆不排入。
// 刻意不改 addCourseToPlan()——它已經很密集且被 roadmap #21 期間新增的
// 大量 regression 測試釘住；改用快照/回滾包一層，讓 addCourseToPlan()
// 本身邏輯完全不變，只是被連續呼叫兩次，第二次失敗時把第一次的效果撤銷。
//
// 安全性：plan.schedule／unscheduledCourses／excludedCourses／failures／
// warnings 皆為 push-only 陣列（addCourseToPlan() 從不 splice 或重排），
// 因此只記錄長度、失敗時把陣列截回原長度即可精確復原，不論成功的那次
// 呼叫把課推進 schedule 還是 unscheduledCourses。placedCourseKeys 是唯一
// 非陣列的可變狀態，用淺拷貝 Map 記錄快照。
//
// `options` 是同一個物件傳給兩次 addCourseToPlan() 呼叫，讓 `formallyRequired`
// 自動從正課傳給實習——正課因必修豁免時段偏好時，實習不會被同一個時段
// 偏好單獨擋下，否則就違反「兩者要嘛都排、要嘛都不排」。
//
// Codex adversarial review 修正（2026-08-20）：這個函式本身**刻意不再
// 寫入 excludedCourses／failures**——只做「試一次、失敗就靜默回滾」。
// 原因：呼叫端（`placeCourseWithCorequisite()`）可能對同一門正課逐一嘗試
// 多個實習班次，若每次失敗都在這裡留下訊息，前面失敗的嘗試會在後面某個
// 班次成功排入後仍然殘留在 plan 裡，讓最終驗證器誤判整組不完整（即使
// plan.schedule 裡其實已經同時有正課與某個成功排入的實習班次）。訊息只
// 應該在「所有候選班次都試過且全部失敗」時才由呼叫端統一寫入一次。
function attemptCorequisitePair(plan, regularCourse, internshipCourse, constraints, reason, options = {}) {
  const snapshot = {
    scheduleLength: plan.schedule.length,
    unscheduledLength: plan.unscheduledCourses.length,
    excludedLength: plan.excludedCourses.length,
    failuresLength: plan.failures.length,
    warningsLength: plan.warnings.length,
    totalCredits: plan.totalCredits,
    graduationCredits: plan.graduationCredits,
    nonGraduationCredits: plan.nonGraduationCredits,
    placedCourseKeys: new Map(plan.placedCourseKeys),
  };

  const regularPlaced = addCourseToPlan(plan, regularCourse, constraints, reason, options);
  const internshipPlaced = regularPlaced
    && addCourseToPlan(plan, internshipCourse, constraints, reason, options);

  if (regularPlaced && internshipPlaced) return true;

  plan.schedule.length = snapshot.scheduleLength;
  plan.unscheduledCourses.length = snapshot.unscheduledLength;
  plan.excludedCourses.length = snapshot.excludedLength;
  plan.failures.length = snapshot.failuresLength;
  plan.warnings.length = snapshot.warningsLength;
  plan.totalCredits = snapshot.totalCredits;
  plan.graduationCredits = snapshot.graduationCredits;
  plan.nonGraduationCredits = snapshot.nonGraduationCredits;
  plan.placedCourseKeys = snapshot.placedCourseKeys;
  return false;
}

// roadmap #15 + Codex adversarial review 修正（2026-08-20）：把「正課帶
// 對應實習、逐一嘗試候選班次、整組原子排入」的邏輯抽成單一共用函式，讓
// 本學期必修排入迴圈、貪婪填充、不及格必修重補修三個呼叫端共用同一套
// 規則——原本重補修路徑完全沒有接上這套邏輯（Codex 抓到的第二個 bug：
// 重修正課排入了、對應實習卻被貪婪填充的「實習不得單獨排入」規則擋下，
// 排出「有正課沒實習」的不合法課表，被驗證器攔下來變成整批失敗）。
//
// 對候選實習班次逐一呼叫 attemptCorequisitePair()（失敗即靜默回滾，見
// 上方註解），只有全部班次都試過且全部失敗，才在這裡統一寫入一次
// excludedCourses／failures，修正 Codex 抓到的第一個 bug：多班次重試時
// 不會再被中途失敗的嘗試污染最終判定。
function placeCourseWithCorequisite(plan, regularCourse, internshipCandidates, constraints, reason, options = {}) {
  if (internshipCandidates.length === 0) {
    const message = `此課程需與實習（課號 ${regularCourse.corequisiteCode}）一併排入，`
      + '但候選課程中找不到對應實習班次，兩者皆不排入';
    plan.excludedCourses.push({ course: regularCourse, reason: message, constraintId: 'COREQUISITE_PAIR_INCOMPLETE' });
    if (options.required) {
      plan.failures.push(`必要課程「${regularCourse.name}」${message}`);
    }
    return false;
  }

  for (const internship of internshipCandidates) {
    if (attemptCorequisitePair(plan, regularCourse, internship, constraints, reason, options)) {
      return true;
    }
  }

  const message = `此課程需與實習（課號 ${regularCourse.corequisiteCode}）一併排入，`
    + '但所有候選實習班次皆無法一併排入，兩者皆不排入';
  plan.excludedCourses.push(
    { course: regularCourse, reason: message, constraintId: 'COREQUISITE_PAIR_INCOMPLETE' },
    ...internshipCandidates.map(internship => ({
      course: internship, pairedCourse: regularCourse,
      reason: message, constraintId: 'COREQUISITE_PAIR_INCOMPLETE',
    })),
  );
  if (options.required) {
    plan.failures.push(`必要課程「${regularCourse.name}」${message}`);
  }
  return false;
}

function createEmptyPlan(variant, constraints, { includeDiagnostics = false } = {}) {
  const plan = {
    id: variant.id,
    title: variant.title,
    description: variant.description,
    generationPolicy: variant.scoringPolicy ?? resolveScoringPolicy(constraints),
    stopWhen: variant.stopWhen ?? 'no-credit-progress',
    schedule: [],
    unscheduledCourses: [],
    watchedCourses: [],
    excludedCourses: [],
    failures: [],
    warnings: [],
    // 已排入的課號 -> 該班次，用於擋掉同一門課的其他班次。
    placedCourseKeys: new Map(),
    // 學期修習學分，用於 12～25 學分的上下限檢查。含通識共同必修。
    totalCredits: 0,
    // 計入畢業的學分，用於畢業進度。不含通識共同必修（軍訓、體育、班級活動）。
    graduationCredits: 0,
    nonGraduationCredits: 0,
    minCredits: constraints.minCredits ?? defaultMinCredits(constraints),
    maxCredits: constraints.maxCredits ?? defaultMaxCredits(constraints),
    // 使用者明確設定過學分範圍時，目標是最高學分（2026-11-28 使用者決定）：
    // 畢業配額排完、或本學期只需補到最低學分時，仍繼續補課直到接近上限。
    fillToMaxCredits: constraints.fillToMaxCredits === true,
    // 每日課程數上限沒有校方依據，預設不限制；呼叫端仍可自行指定。
    maxCoursesPerDay: constraints.maxCoursesPerDay ?? Infinity,
  };
  if (includeDiagnostics) enablePlanDiagnostics(plan);
  return plan;
}

// 四年級的學分下限為 9（其餘年級 12）——判斷式見 `data/creditPolicy.js`，
// 與 `database.js` 載入 Profile 時共用同一份，避免兩處各自判斷而漂移。
function defaultMinCredits(constraints) {
  return resolveMinCredits(constraints.gradeLevel);
}

// 超修須由使用者明確選擇，不得預設開啟。
function defaultMaxCredits(constraints) {
  return constraints.allowCreditOverload ? OVERLOAD_MAX_CREDITS : DEFAULT_MAX_CREDITS;
}

function addScopeWarnings(plan, otherRequired, scope) {
  if (!scope.resolved) {
    // 「沒填」與「填了但對不到系所對照表」是兩種問題：前者要使用者去補，
    // 後者是資料錯誤（系所名稱打錯，或 A 表少了一個單位）。合併成同一句
    // 「未設定系所或年級」會讓後者永遠查不出來。
    if (scope.departmentUnmapped) {
      plan.failures.push(
        `系所「${scope.department}」不在系所對照表中，無法判定必修範圍。`
        + '請確認個人資料的系所名稱是否正確；若確為本校單位，需補進 `docs/DEPARTMENT_MAPPING.md` 的 A 表。'
      );
      return;
    }

    const missing = [
      scope.departmentMissing ? '系所' : null,
      scope.gradeMissing ? '年級' : null,
    ].filter(Boolean).join('與');
    plan.warnings.push(
      `未設定${missing}，無法判定必修範圍；本方案只會排入明確指定的課程與一般候選課程。`
    );
    return;
  }

  // 必修不得換班（資工系明文）。沒有班別時只能收斂到年級，同年級其他班的必修
  // 仍會進入候選，但學生實際上選不到——這件事必須講出來。
  if (scope.classMismatch) {
    plan.warnings.push(
      `班別「${scope.className}」不屬於 ${scope.department}，已忽略班別設定，`
      + '必修僅依系所與年級判定。'
    );
  } else if (scope.gradeOverriddenByClass) {
    // 年級以班別為準，但兩份資料不一致本身就是要修的問題，必須講出來。
    plan.warnings.push(
      `班別「${scope.className}」為 ${scope.gradeLevel} 年級，與個人資料的 `
      + `${scope.profileGrade} 年級不一致；已依班別判定。請確認個人資料的年級是否需要更新。`
    );
  } else if (!scope.classSuffix) {
    plan.warnings.push(
      '未設定班別，必修僅收斂到系所與年級。系上不接受必修換班，'
      + '請補上班別（例如 資訊三甲）才能排出你實際選得到的必修。'
    );
  }

  if (otherRequired.length > 0) {
    const scopeLabel = scope.classSuffix
      ? `依 ${scope.className} 判定`
      : `依 ${scope.department} ${scope.gradeLevel} 年級判定`;
    plan.warnings.push(
      `已排除 ${otherRequired.length} 門其他系所、學制、年級或班別的必修課（${scopeLabel}）。`
    );
  }

}

// 使用者明確指定的課程 id。
//
// `POST /api/schedule/generate` 的 `courseIds` 是「使用者在課程瀏覽器勾選的課」，
// 它同時決定候選池，但**不會**進入 `selectedCourseIds`。若只看 `selectedCourseIds`，
// 手動選課流程送進來的課會被當成系統自己撿的候選而遭系外選修條件靜默剔除。
function collectExplicitCourseIds(constraints) {
  return toIdSet([
    ...toArray(constraints.explicitCourseIds),
    ...toArray(constraints.selectedCourseIds),
    ...toArray(constraints.mustTakeCourseIds),
    ...toArray(constraints.mustTakeCourses),
  ]);
}

// 候選課程前處理。五個方案共用同一批候選，因此類別解析與系外選修認列判定
// 只做一次——放進 buildPlan 會對 3560 筆課程重複解析五遍。
//
// 產出：
//   courses     解析過類別（核心選修／系外選修）與修課路徑的候選課程
//   exclusions  依系外選修認列條件排除的課程與原因
//   warnings    需提醒但不排除的事項
function prepareCandidates(candidateCourses, scope, explicitIds = new Set(), reviewContext = {}, constraints = {}) {
  const reviewIndex = reviewContext.index ?? new Map();
  const reviewPrior = reviewContext.prior ?? { easiness: null, courseCount: 0, reviewCount: 0 };
  const neutralEasyScore = getNeutralEasyScore(reviewPrior);

  const courses = [];
  const exclusions = [];
  const warnings = [];
  const unrecognizedExplicit = [];
  const unknownEligibilityNames = new Set();
  const unknownEligibilityExplicit = [];
  const ineligibleNames = new Set();
  const ineligibleExplicit = [];
  const offTermNames = new Set();
  const offTermExplicit = [];
  const gradeMismatchNames = new Set();
  const failedRequiredCodes = new Set(getFailedRequiredCourseCodes(constraints.courseHistory));
  // 本次規劃的避開清單。`rules` 會在迴圈裡被就地更新（`status`／`matchedSectionIds`／
  // `protectedCourses`），最後隨 `prepared` 一起回傳給 `generateSchedule()` 回報前端。
  const sessionAvoidanceRules = buildSessionAvoidanceRules(constraints);
  const persistentAvoidances = toArray(constraints.scheduleAvoidances);
  const avoidedCodes = new Set(persistentAvoidances.map(entry => entry.catalogCourseCode).filter(Boolean));
  const avoidedSections = new Set(persistentAvoidances.map(entry => Number(entry.sectionId)));
  const avoidedRequired = new Map();
  const passedCourseCodes = persistentAvoidances.length ? new Set(getPassedCourseCodes(constraints.courseHistory)) : null;
  const protectedCourseIds = collectProtectedCourseIds(constraints);
  const avoidanceProtectedNames = new Set();
  // 有評價卻因資格待確認（#13C）而被排除的課程要單獨統計。使用者看到
  // 「涼課方案沒有通識」時，必須分得出來是「沒抓到評價」還是「抓到了但規則擋住」。
  let unknownEligibilityWithReviews = 0;
  let unknownEligibilityReviewCount = 0;
  // roadmap #15：P 後綴但候選池中找不到對應正課的課程（例如 BUS1121P／
  // HY2073P），彙總成一則警告，不逐課發。
  const orphanedInternshipNames = new Set();

  // roadmap #15：配對存在性必須看候選池的**原始輸入**，不能看下面迴圈過濾後
  // 的 `courses` 輸出——否則某門課的實習若因非本學期／資格未知被 term/
  // eligibility gate `continue` 掉，這門課本身永遠不會進入 `courses`，用
  // `courses` 當索引會誤判成「找不到搭檔」，即使它其實只是被別的規則排除。
  const allCandidateCodes = new Set(
    candidateCourses
      .map(course => String(course.catalogCourseCode || '').trim())
      .filter(Boolean)
  );

  for (const raw of candidateCourses) {
    const course = annotateCourseCategory(raw, scope);
    // 評價證據在候選前處理階段附上，五個 variant 共用同一份結果。刻意放在
    // term gate 與 eligibility gate **之前**——被排除的課也要帶著它，
    // 才能統計「有評價但因資格待確認而未納入」的門數。
    course.reviewEvidence = deriveReviewEvidence(reviewIndex, reviewPrior, course);
    // roadmap #10：涼度分數的**來源**。`'reviews'` 才是證據，`'proxy'` 是依課程
    // 屬性推估的排序訊號，對使用者的措辭不同（見 resolveEasiness() 的說明）。
    course.easinessSource = resolveEasiness(course).source;

    // roadmap #15：共同必修配對同樣要在任何排除 continue 之前標記，
    // 理由與上面 reviewEvidence 相同——被排除的那一半也要帶著這個資訊，
    // 另一半才查得到「我曾經有配對，只是被別的規則擋住」。
    annotateCorequisite(course, allCandidateCodes);
    if (deriveBaseCourseCode(course.catalogCourseCode) && course.corequisiteRole === null) {
      orphanedInternshipNames.add(`${course.name}（${course.catalogCourseCode}）`);
    }

    const catalogCode = String(course.catalogCourseCode ?? '').trim();
    if (avoidedCodes.has(catalogCode) || avoidedSections.has(Number(course.id))) {
      if (!passedCourseCodes.has(catalogCode)
        && (failedRequiredCodes.has(catalogCode) || isRequiredForStudent(course, scope))) {
        avoidedRequired.set(catalogCode || String(course.id), course);
      }
      exclusions.push({ course, reason: '你已設定日後避開這門課', constraintId: 'USER_EXCLUDED_COURSE' });
      continue;
    }

    // 本次規劃的避開清單：使用者剛移除的課，這一次重排就不該再出現。
    //
    // 刻意放在年級／學期／資格閘門**之前**——使用者明確的操作是最清楚的解釋，
    // 讓它被「非本學期」這類系統原因蓋掉，畫面上的說明會答非所問。
    const avoidRule = sessionAvoidanceRules.length > 0
      ? matchSessionAvoidance(course, sessionAvoidanceRules)
      : null;
    if (avoidRule) {
      avoidRule.matchedSectionIds.push(Number(course.id));
      const protectedReason = protectedAvoidanceReason(
        course, scope, protectedCourseIds, failedRequiredCodes
      );
      if (protectedReason) {
        // 必修不得靜默移除：保留課程並明講衝突，讓使用者自己決定要放棄哪一邊。
        // 回報時這一筆的狀態是 `protected-conflict`，**不是**「已避開」——
        // 前端若照樣顯示成已避開，畫面說的跟課表做的就對不上。
        avoidRule.status = 'protected-conflict';
        avoidRule.protectedCourses.push({ sectionId: Number(course.id), name: course.name, reason: protectedReason });
        avoidanceProtectedNames.add(`${course.name}（${protectedReason}）`);
      } else {
        // 一筆規則可能同時命中保留與可排除的班次（例如整個課號裡有一班是必修）。
        // 只要有任何一班被保留，整筆就維持 `protected-conflict`。
        if (avoidRule.status !== 'protected-conflict') avoidRule.status = 'applied';
        exclusions.push({
          course,
          reason: '本次已由使用者移除',
          constraintId: 'USER_REMOVED_THIS_SESSION',
        });
        continue;
      }
    }

    // 校外、企業實習須另外申請，系統不自動排入；使用者明確指定的保留。
    if (isApplicationInternship(course) && !explicitIds.has(Number(course.id))
      && !failedRequiredCodes.has(course.catalogCourseCode)) {
      exclusions.push({ course, reason: INTERNSHIP_EXCLUSION_REASON, constraintId: 'INTERNSHIP_APPLICATION_REQUIRED' });
      continue;
    }

    // 同系選修的 target_grade 是開課年級，不是限修年級（#13C-5）：放行，
    // 排序交給 CROSS_YEAR_ELECTIVE_PENALTY。
    // 不及格必修的重補修一定是回頭修低年級開的課，年級限制不適用（2026-09-19 修正：
    // 先前二年級重修一年級必修會被這裡整批排除，S4 重補修實際上排不進去）。
    if (
      isCourseGradeEligible(course, scope.gradeLevel) === false
      && !isOwnDepartmentElective(course, scope)
      && !failedRequiredCodes.has(course.catalogCourseCode)
    ) {
      gradeMismatchNames.add(`${course.name}（${courseGradeLevelLabel(course.gradeLevel)}）`);
      exclusions.push({
        course,
        reason: `課程限 ${courseGradeLevelLabel(course.gradeLevel)}，不符合學生年級`,
        constraintId: 'COURSE_GRADE_MISMATCH',
      });
      continue;
    }

    // Roadmap #20：term 是比 eligibility 更外層的閘門——這門課這學期根本沒開，
    // 不管系所年級班別是否符合都不該被排入。這一段只處理繞過
    // `courseQuery.js`（已在那邊統一過濾掉非本學期候選）、直接查
    // `getAll('courses')` 的兩條路徑：`scheduleService.js` 的明確 courseIds
    // 與 #19 重補修 union，因此沿用與 eligibility=unknown 相同的
    // 「系統自撿排除＋原因、使用者明確指定保留＋警告」模式。
    if (!course.term.isActiveTerm) {
      const label = `${course.name}（${course.department}）`;

      if (!explicitIds.has(Number(course.id))) {
        offTermNames.add(label);
        exclusions.push({ course, reason: course.scopeReason, constraintId: 'OFF_TERM' });
        continue;
      }

      offTermExplicit.push(course);
    }

    if (course.eligibility === 'unknown') {
      const label = `${course.name}（${course.department}）`;

      // unknown 不是確定不可修，但也不能讓自動排課把它當成確定可修。
      // 使用者明確指定時保留並警告；否則保守排除。
      if (!explicitIds.has(Number(course.id))) {
        unknownEligibilityNames.add(label);
        exclusions.push({ course, reason: course.eligibilityReason, constraintId: 'ELIGIBILITY_UNKNOWN' });
        if (course.reviewEvidence) {
          unknownEligibilityWithReviews += 1;
          unknownEligibilityReviewCount += course.reviewEvidence.reviewCount;
        }
        continue;
      }

      unknownEligibilityExplicit.push(course);
    }

    // #13C／#13D：B～F 依適用規則判定不可修。一般候選池已經不放這類課
    // （`courseQuery.js` 的 schedulingPool），會走到這裡的是繞過候選池查詢的
    // 兩條路徑：使用者明確勾選的 courseIds 與重補修 union。處理方式與 unknown 相同。
    if (course.eligibility === 'ineligible' && course.classGroup && course.classGroup !== 'A') {
      const label = `${course.name}（${course.department}）`;

      if (!explicitIds.has(Number(course.id))) {
        ineligibleNames.add(label);
        exclusions.push({ course, reason: course.eligibilityReason, constraintId: 'ELIGIBILITY_INELIGIBLE' });
        continue;
      }

      ineligibleExplicit.push(course);
    }

    const outside = evaluateOutsideElective(course, scope);
    const refinedScopeReason = refineOutsideElectiveScopeReason(outside);
    if (refinedScopeReason) course.scopeReason = refinedScopeReason;

    if (!outside.checked) {
      courses.push(course);
      continue;
    }

    if (!outside.eligible) {
      // 系統自己撿的候選：不推薦不能認列的課，整個剔除。
      if (!explicitIds.has(Number(course.id))) {
        exclusions.push({ course, reason: outside.reasons[0], constraintId: 'OUTSIDE_ELECTIVE_INELIGIBLE' });
        continue;
      }

      // 使用者自己指定的課：**保留**。這條規則講的是「能不能計入畢業學分」，
      // 不是「能不能修」——把使用者親手勾的課靜默刪掉，畫面上只會少一門課，
      // 沒有任何線索。改為排入但標記不計入畢業學分，由使用者自行決定去留。
      const marked = {
        ...course,
        nonGraduationCategory: UNRECOGNIZED_OUTSIDE_ELECTIVE,
        outsideElectiveRecognized: false,
        outsideElectiveReasons: outside.reasons,
      };
      unrecognizedExplicit.push(marked);
      courses.push(marked);
      continue;
    }

    // 系外選修的提醒掛在課程上，等課真的排進某個方案才說（見 outsideElectiveWarnings()）。
    // 候選池納入系外選修之後，每位學生有一兩百門這類候選；照舊在這裡統計會讓每一次排課
    // 都出現「候選課程中有 190 門系外選修須向系辦確認」，而課表裡可能一門都沒有。
    // 不能認列而被剔除的課不再另外發一則統計警告，原因仍逐門記在 excludedCourses。
    courses.push({
      ...course,
      outsideElectiveNotice: {
        needsOfficeConfirmation: outside.needsOfficeConfirmation,
        freshmanLevel: outside.warnings.some(warning => warning.type === 'difficulty'),
      },
    });
  }

  if (gradeMismatchNames.size > 0) {
    warnings.push(
      `已依開課年級排除 ${gradeMismatchNames.size} 門課程`
      + `（${summarizeNames([...gradeMismatchNames])}）；標示「全年級可修」的課程不受此限制。`
    );
  }

  if (unrecognizedExplicit.length > 0) {
    const detail = unrecognizedExplicit
      .slice(0, UNSCHEDULED_NAMES_IN_WARNING)
      .map(course => `${course.name}（${course.outsideElectiveReasons[0]}）`)
      .join('；');
    const rest = unrecognizedExplicit.length > UNSCHEDULED_NAMES_IN_WARNING
      ? ` 等 ${unrecognizedExplicit.length} 門`
      : '';
    // 警告是純文字，直接顯示在畫面上，不得使用 markdown 語法——`**` 會原樣印出來。
    warnings.push(
      `你指定的課程中有 ${unrecognizedExplicit.length} 門不符合系外選修認列條件：`
      + `${detail}${rest}。已排入課表，但學分不計入畢業，請自行決定是否移除。`
    );
  }

  if (unknownEligibilityNames.size > 0) {
    warnings.push(
      `已保守排除 ${unknownEligibilityNames.size} 門資格待確認的 B～F 類課程`
      + `（${summarizeNames([...unknownEligibilityNames])}）。`
      + '這些班級沒有適用規則，或你的系所、年級資料不足以判定，不會自動把它們排入課表。'
    );
  }

  if (ineligibleNames.size > 0) {
    warnings.push(
      `已排除 ${ineligibleNames.size} 門依適用規則你不能修的 B～F 類課程`
      + `（${summarizeNames([...ineligibleNames])}）。`
    );
  }

  if (ineligibleExplicit.length > 0) {
    const detail = ineligibleExplicit
      .slice(0, UNSCHEDULED_NAMES_IN_WARNING)
      .map(course => `${course.name}（${course.eligibilityReason}）`)
      .join('；');
    const rest = ineligibleExplicit.length > UNSCHEDULED_NAMES_IN_WARNING
      ? ` 等 ${ineligibleExplicit.length} 門`
      : '';
    warnings.push(
      `你指定的課程中有 ${ineligibleExplicit.length} 門依適用規則你不能修：${detail}${rest}。`
      + '本方案依你的指定保留，但請先向開課單位確認能否修習。'
    );
  }

  if (unknownEligibilityExplicit.length > 0) {
    const detail = unknownEligibilityExplicit
      .slice(0, UNSCHEDULED_NAMES_IN_WARNING)
      .map(course => `${course.name}（${course.eligibilityReason}）`)
      .join('；');
    const rest = unknownEligibilityExplicit.length > UNSCHEDULED_NAMES_IN_WARNING
      ? ` 等 ${unknownEligibilityExplicit.length} 門`
      : '';
    warnings.push(
      `你指定的課程中有 ${unknownEligibilityExplicit.length} 門資格待確認：${detail}${rest}。`
      + '本方案保留這些課程，但請先向開課單位確認能否修習。'
    );
  }

  if (unknownEligibilityWithReviews > 0) {
    warnings.push(
      `已保守排除的資格待確認課程中有 ${unknownEligibilityWithReviews} 門有課程評價`
      + `（共 ${unknownEligibilityReviewCount} 則），因資格無法判定而未納入涼度評分。`
    );
  }

  if (offTermNames.size > 0) {
    warnings.push(
      `已排除 ${offTermNames.size} 門非本學期（${ACTIVE_TERM.academicYear}學年${ACTIVE_TERM.semester}）`
      + `開課的候選課程（${summarizeNames([...offTermNames])}）。`
    );
  }

  if (offTermExplicit.length > 0) {
    const detail = offTermExplicit
      .slice(0, UNSCHEDULED_NAMES_IN_WARNING)
      .map(course => `${course.name}（${course.scopeReason}）`)
      .join('；');
    const rest = offTermExplicit.length > UNSCHEDULED_NAMES_IN_WARNING
      ? ` 等 ${offTermExplicit.length} 門`
      : '';
    warnings.push(
      `你指定的課程中有 ${offTermExplicit.length} 門非本學期開課：${detail}${rest}。`
      + '本方案仍保留這些課程，請自行確認是否可加選。'
    );
  }

  // 內容偏好的關鍵字命中率是候選池本身的性質，所有生成策略共用同一批
  // 候選池、這個訊號對所有方案完全相同，因此在候選層算一次即可（不必等某個
  // 方案選出來才算，也不必逐一方案重算五次）。
  warnings.push(...buildContentPreferenceWarnings(computeContentPreferenceSignal(courses, constraints)));

  if (avoidanceProtectedNames.size > 0) {
    warnings.push(
      `你要求本次避開的課程中有 ${avoidanceProtectedNames.size} 門仍保留在課表裡`
      + `（${summarizeNames([...avoidanceProtectedNames])}）。`
      + '請決定要保留必修，還是取消這項避開條件。'
    );
  }
  const avoidedRequirements = [...avoidedRequired.values()].map(course => ({
    type: 'required-course',
    courseIds: [Number(course.id)],
    constraintIds: ['USER_EXCLUDED_COURSE'],
    reason: `必修或重補修尚未滿足：${course.name}已列入避開清單。`,
    adjustable: true,
  }));
  warnings.push(...avoidedRequirements.map(item => item.reason));

  if (orphanedInternshipNames.size > 0) {
    warnings.push(
      `${orphanedInternshipNames.size} 門課程符合實習／實驗代碼慣例（課號以 P 結尾）`
      + `但找不到對應正課（${summarizeNames([...orphanedInternshipNames])}），`
      + '本規則對這些課程不生效，視為一般課程處理。'
    );
  }

  return {
    courses, exclusions, warnings, scope, explicitIds, neutralEasyScore, sessionAvoidanceRules, avoidedRequirements,
  };
}

// roadmap #26：把「其實也排進來了」的課從落選清單裡剔除。
//
// 貪婪迴圈記錄落選者的時間點是**做決定的當下**，那時還不知道排在後面的課
// 稍後會不會也被排入。實測 demo 帳號：18 筆記錄裡有 16 筆（89%）最後自己也
// 進了課表——把它們說成「輸給了某某課」是假的。
//
// 放在 `finalizePlan()` 是因為它是 greedy 與 `#22` repair 的共同出口，
// 兩條路徑都會被修剪到，不會有一條漏掉。
function reconcileAlternatives(plan) {
  const placedIds = new Set(
    [...plan.schedule, ...plan.unscheduledCourses].map(course => Number(course.id))
  );
  // 落選者最後為什麼不在課表裡——分數輸了是一回事，被硬限制擋掉是另一回事。
  // 少了這一句，「A 輸給 B」講不完整：實測 demo 帳號真正的落選者全都是
  // **與勝出者衝堂**，那才是使用者要的「為什麼是這門不是那門」。
  const exclusionReason = new Map(
    (plan.excludedCourses || []).map(item => [Number(item.course?.id), item.reason])
  );

  for (const course of [...plan.schedule, ...plan.unscheduledCourses]) {
    const alternatives = course.recommendationReason?.alternativesRejected;
    if (!alternatives || alternatives.candidates.length === 0) continue;

    const stillRejected = alternatives.candidates
      .filter(candidate => !placedIds.has(Number(candidate.sectionId)))
      .map(candidate => ({
        ...candidate,
        notScheduledBecause: exclusionReason.get(Number(candidate.sectionId)) ?? null,
      }));

    course.recommendationReason.alternativesRejected = stillRejected.length > 0
      ? { ...alternatives, candidates: stillRejected }
      // 全部都排進來了＝這個決策點其實沒有人真的落選。
      : { status: COMPETITION_STATUS.NO_COMPETITORS, candidates: [] };
  }
}

// 方案裡實際排入的系外選修要提醒的事。greedy／repair 與 MILP 兩條出口共用。
function outsideElectiveWarnings(plan) {
  const noticed = scheduledCourses(plan).filter(course => course.outsideElectiveNotice);
  const names = predicate => [...new Set(noticed.filter(predicate).map(course => course.name))];
  const warnings = [];
  const confirm = names(course => course.outsideElectiveNotice.needsOfficeConfirmation);
  if (confirm.length > 0) {
    warnings.push(
      `課表中的 ${summarizeNames(confirm)} 是系外選修，依系上規定須先向系辦公室確認是否計入畢業學分。`
    );
  }
  const freshman = names(course => course.outsideElectiveNotice.freshmanLevel);
  if (freshman.length > 0) {
    warnings.push(
      `課表中的系外選修 ${summarizeNames(freshman)} 屬大一層級課程，難度是否不低於本系課程需自行確認。`
    );
  }
  return warnings;
}

function finalizePlan(plan, prepared, constraints, otherRequired = []) {
  const candidateCourses = prepared.courses;
  const { scope } = prepared;

  reconcileAlternatives(plan);

  plan.schedule.sort((a, b) => {
    if (a.dayOfWeek !== b.dayOfWeek) return a.dayOfWeek - b.dayOfWeek;
    return a.startPeriod - b.startPeriod;
  });

  addScopeWarnings(plan, otherRequired, scope);
  plan.warnings.push(...prepared.warnings);
  plan.warnings.push(...outsideElectiveWarnings(plan));

  if (plan.nonGraduationCredits > 0) {
    const labels = [...new Set(
      [...plan.schedule, ...plan.unscheduledCourses]
        .map(course => course.nonGraduationCategory)
        .filter(Boolean)
    )].join('、');
    plan.warnings.push(
      `方案「${plan.title}」的 ${plan.totalCredits} 學分中有 ${plan.nonGraduationCredits} 學分`
      + `（${labels}）不計入畢業學分，計入畢業的為 ${plan.graduationCredits} 學分。`
    );
  }

  if (plan.totalCredits < plan.minCredits) {
    plan.warnings.push(`目前方案僅 ${plan.totalCredits} 學分，低於最低目標 ${plan.minCredits} 學分`);
  }

  if (constraints.preferredTrack && !candidateCourses.some(course => course.track)) {
    plan.warnings.push(
      `候選課程中沒有屬於「${constraints.preferredTrack}」的課程，`
      + '修課路徑偏好對本次排課沒有作用。'
    );
  }

  if (constraints.digitalCreditsNeeded && !candidateCourses.some(course => course.digitalCredits)) {
    plan.warnings.push('目前課程資料缺少 digitalCredits 欄位，尚無法完整檢查數位課程畢業門檻');
  }

  plan.watchOnly = plan.schedule.length === 0
    && plan.unscheduledCourses.length === 0
    && plan.watchedCourses.length > 0;
  plan.success = plan.failures.length === 0
    && (plan.schedule.length > 0
      || plan.unscheduledCourses.length > 0
      || plan.watchedCourses.length > 0);
  plan.courseCount = plan.schedule.length + plan.unscheduledCourses.length;

  if (plan.watchOnly) {
    plan.warnings.push('目前沒有排入任何正式加選課程，課表上只有關注課程。');
  }

  if (plan.unscheduledCourses.length > 0) {
    const uniqueNames = [...new Set(plan.unscheduledCourses.map(course => course.name))];
    const shown = uniqueNames.slice(0, UNSCHEDULED_NAMES_IN_WARNING).join('、');
    const rest = uniqueNames.length > UNSCHEDULED_NAMES_IN_WARNING
      ? `等 ${uniqueNames.length} 種課程`
      : '';
    plan.warnings.push(
      `有 ${plan.unscheduledCourses.length} 門課尚未排定上課時間，不會顯示在課表格上：${shown}${rest}`
    );
  }

  delete plan.placedCourseKeys;
  return plan;
}

// 使用者指定必排的課程 id（`selectedCourseIds` ＋ `mustTakeCourseIds`／`mustTakeCourses`），
// 已經修過並通過的先拿掉。
//
// **為什麼不能留著。** 已修排除是硬性限制，那門課一定會被濾出 `eligible`，於是
// 「必排」永遠無法滿足：REQUIRED_COURSE_COVERAGE 掛著、整份請求變成 infeasible，
// 連其他沒問題的課都排不出來，而畫面上顯示的是「指定課程 ID:X 不在候選課程資料中」
// ——一句與事實相反的話（課就在資料裡，只是已經修過）。P0-4／K5 要修的就是這個。
//
// 這裡刻意**不**把它當成重修意圖照排：已修排除沒有 `overridableBy`，繞過它要一路
// 改限制結構、驗證器與修復路徑。降級成「不必排」並明講，其餘指定課程照常排入。
function partitionRequiredIds(prepared, constraints) {
  const requiredIds = new Set([
    ...toIdSet(constraints.selectedCourseIds),
    ...toIdSet([
      ...toArray(constraints.mustTakeCourseIds),
      ...toArray(constraints.mustTakeCourses),
    ]),
  ]);
  const completedCodes = new Set(getPassedCourseCodes(constraints.courseHistory));
  const alreadyTaken = prepared.courses.filter(course => (
    requiredIds.has(Number(course.id)) && completedCodes.has(course.catalogCourseCode)
  ));
  alreadyTaken.forEach(course => requiredIds.delete(Number(course.id)));
  return { requiredIds, alreadyTaken };
}

function alreadyTakenRequiredWarning(alreadyTaken) {
  if (alreadyTaken.length === 1) {
    const [course] = alreadyTaken;
    return `${course.name}（課號 ${course.catalogCourseCode}）你已經修過並通過，`
      + '已從指定課程清單移除，其餘指定課程照常排入。';
  }
  const names = [...new Set(alreadyTaken.map(course => `${course.name}（課號 ${course.catalogCourseCode}）`))];
  return `你指定的課程中有 ${alreadyTaken.length} 門已經修過並通過，已從指定課程清單移除：`
    + `${summarizeNames(names)}。其餘指定課程照常排入。`;
}

function buildPlan(prepared, constraints, variant, diagnosticOptions = {}) {
  const candidateCourses = prepared.courses;
  const tagInterestContext = diagnosticOptions.tagInterestContext ?? null;
  const tagInterestMode = diagnosticOptions.tagInterestMode ?? tagInterestContext?.mode ?? 'off';
  const activeTagScoring = buildInterestScoring(
    tagInterestContext,
    tagInterestMode === 'active' && Boolean(tagInterestContext),
    diagnosticOptions.activeInterestContexts ?? []
  );
  const shadowTagScoring = tagInterestMode === 'shadow'
    && tagInterestContext
    && tagInterestContext.profileSource !== 'unavailable'
    ? { mode: 'active', context: tagInterestContext }
    : null;
  const plan = createEmptyPlan(variant, constraints, diagnosticOptions);
  // 系外選修認列條件的排除結果對每個方案都相同，直接帶進各方案的排除清單，
  // 讓使用者在任何一個方案上都看得到「為什麼這門課不見了」。
  plan.excludedCourses.push(...prepared.exclusions);
  const failedRequired = getFailedRequiredCourses(constraints.courseHistory);
  const failedRequiredCodes = new Set(failedRequired.map(entry => entry.courseCode));
  const completedCodes = new Set(getPassedCourseCodes(constraints.courseHistory));
  const { requiredIds, alreadyTaken } = partitionRequiredIds(prepared, constraints);
  if (alreadyTaken.length > 0) plan.warnings.push(alreadyTakenRequiredWarning(alreadyTaken));

  // #13：`Courses.type = '必修'` 是「某系所某年級的必修」，不是「這位學生的必修」。
  // 未依系所與年級收斂時，全校 2094 筆必修都會被當成這位學生的必修。
  const { scope, neutralEasyScore } = prepared;

  for (const course of candidateCourses) {
    if (isWatching(course, constraints)) {
      addCourseToPlan(plan, course, constraints, '關注課程');
    }
  }

  // 他系、他學制、其他年級或其他班別的必修，這位學生一般無法修習，因此整批排除，
  // 不是降低優先度——降低優先度仍可能在選修階段被貪婪填充排進來。
  //
  // **使用者明確指定的課程豁免。** 這裡的判定是「依系所、年級、班別推論」，
  // 不是校方的選課權限；轉系、輔系、雙主修、跨班加簽都可能讓學生真的修得到。
  // 把使用者親手指定的課靜默刪掉，畫面上只會少一門課而沒有任何線索。
  // 與系外選修的處理一致：保留、排入、明講。
  const allOtherRequired = candidateCourses.filter(
    course => isOtherStudentsRequiredCourse(course, scope)
  );
  const exemptedRequired = allOtherRequired.filter(
    course => prepared.explicitIds.has(Number(course.id))
  );
  const otherRequired = allOtherRequired.filter(
    course => (
      !prepared.explicitIds.has(Number(course.id))
      && !failedRequiredCodes.has(course.catalogCourseCode)
    )
  );
  const otherRequiredIds = new Set(otherRequired.map(course => Number(course.id)));
  for (const course of otherRequired) {
    recordDiagnosticSkip(
      plan,
      course,
      'OTHER_STUDENT_REQUIRED',
      '其他系所、學制、年級或班別的必修，不屬於這位學生的可選課程'
    );
  }

  if (exemptedRequired.length > 0) {
    const names = [...new Set(exemptedRequired.map(course => `${course.name}（${course.department}）`))];
    plan.warnings.push(
      `你指定的課程中有 ${exemptedRequired.length} 門是其他班別或系所的必修：`
      + `${summarizeNames(names)}。系上不接受必修換班，能否修習需自行向系辦確認，`
      + '本方案仍依你的指定排入。'
    );
  }

  // 已修排除必須用跨學期穩定的課號，不能用每學期、每班次都會改變的 section id。
  // 兩側是相同值域，因此刻意不做 trim、大小寫轉換或課名 fallback；沒有 catalogCourseCode
  // 的課程會自然得到 Set.has(undefined) === false，不會被誤判為已修。
  for (const course of candidateCourses) {
    if (completedCodes.has(course.catalogCourseCode)) {
      plan.excludedCourses.push({
        course,
        reason: `已修過並通過（課號 ${course.catalogCourseCode}）`,
        constraintId: 'ALREADY_TAKEN_PASSED',
      });
    }
  }

  const eligible = candidateCourses.filter(course => (
    !completedCodes.has(course.catalogCourseCode)
    && !isWatching(course, constraints)
    && !otherRequiredIds.has(Number(course.id))
  ));
  const currentRequiredCourses = eligible
    .filter(course => requiredIds.has(Number(course.id)) || isRequiredForStudent(course, scope))
    .sort((a, b) => {
      const aRequired = requiredIds.has(Number(a.id)) ? 0 : 1;
      const bRequired = requiredIds.has(Number(b.id)) ? 0 : 1;
      if (aRequired !== bRequired) return aRequired - bRequired;
      return getCategoryPriority(a) - getCategoryPriority(b);
    });

  const currentRequiredIds = new Set(currentRequiredCourses.map(course => Number(course.id)));
  const currentRequiredCodes = new Set(
    currentRequiredCourses.map(course => course.catalogCourseCode).filter(Boolean)
  );
  const retakeCourses = eligible
    .filter(course => (
      failedRequiredCodes.has(course.catalogCourseCode)
      && !currentRequiredCodes.has(course.catalogCourseCode)
      && !currentRequiredIds.has(Number(course.id))
    ))
    .sort((a, b) => getCategoryPriority(a) - getCategoryPriority(b));

  const offeredRetakeCodes = new Set(
    eligible
      .filter(course => failedRequiredCodes.has(course.catalogCourseCode))
      .map(course => course.catalogCourseCode)
  );
  for (const entry of failedRequired) {
    if (!offeredRetakeCodes.has(entry.courseCode)) {
      plan.warnings.push(
        `${entry.courseCode} ${entry.courseName || '未命名課程'}本學期沒有開課，請下學期記得重修。`
      );
    }
  }

  const requiredCourseIdsInData = new Set(currentRequiredCourses.map(course => Number(course.id)));
  for (const requiredId of requiredIds) {
    if (!requiredCourseIdsInData.has(requiredId)) {
      plan.warnings.push(`指定課程 ID:${requiredId} 不在候選課程資料中`);
    }
  }

  for (const course of currentRequiredCourses) {
    // roadmap #15：實習不得單獨排入，由對應正課的分支帶動——這裡直接跳過，
    // 不會漏排：只要它的正課也在 currentRequiredCourses 裡，下面的
    // 'regular' 分支會把兩者一併處理。若正課不在必修清單裡（使用者只把
    // 實習的 id 放進 mustTakeCourseIds），本規則刻意不反向把正課升級為
    // 必排——見 docs/SCHEDULING_LOGIC.md 的「共同必修」單向設計說明。
    if (course.corequisiteRole === 'internship') continue;

    // roadmap #21：`formallyRequired` 與 `required` 是兩個獨立欄位——
    // `required` 只在課程屬於 requiredIds（使用者手動指定的必排課）時為真，
    // 語意與改動前完全相同；`formallyRequired` 只給時段偏好豁免機制讀取
    // （見 addCourseToPlan()），不影響 plan.failures 的既有回報方式。
    const required = requiredIds.has(Number(course.id));
    const formallyRequired = isRequiredForStudent(course, scope);
    const reasonLabel = formallyRequired ? '本學期必修優先' : '指定課程優先';

    if (course.corequisiteRole !== 'regular') {
      addCourseToPlan(plan, course, constraints, reasonLabel, { required, formallyRequired });
      continue;
    }

    // roadmap #15：正課帶著共同必修的實習——從 eligible 找同課號的實習
    // 候選（可能有多個班次），透過 placeCourseWithCorequisite() 逐一嘗試、
    // 整組原子排入；候選池裡完全沒有這門實習、或全部班次都排不進去時，
    // 由該函式統一寫入一次「找不到對應實習」／「全部班次皆排不進去」的
    // 訊息，不會有中途失敗殘留。
    const internshipCandidates = eligible.filter(
      c => c.catalogCourseCode === course.corequisiteCode
    );

    placeCourseWithCorequisite(
      plan, course, internshipCandidates, constraints, `${reasonLabel}（共同必修）`,
      { required, formallyRequired }
    );
  }

  // 不及格必修只由 courseHistory 自動推導，且固定排在本學期必修之後。
  //
  // Codex adversarial review 修正（2026-08-20）：重修的正課若帶共同必修
  // （corequisiteRole === 'regular'），一併透過 placeCourseWithCorequisite()
  // 嘗試排入對應實習——原本這裡直接呼叫 addCourseToPlan()，只排正課，
  // 實習又因「不得單獨排入」規則被貪婪填充排除，排出「重修正課排入了、
  // 實習卻缺席」的不合法課表，被驗證器攔下來變成整批排課失敗。實習本身
  // 不會單獨進入這個迴圈嘗試排入——一律由它對應的正課那一側帶動。
  for (const failedCourse of failedRequired) {
    if (currentRequiredCodes.has(failedCourse.courseCode)) continue;
    const sections = retakeCourses.filter(
      course => course.catalogCourseCode === failedCourse.courseCode
    );
    if (sections.length === 0) continue;

    const placed = sections.some(course => {
      if (course.corequisiteRole === 'internship') return false;
      if (course.corequisiteRole === 'regular') {
        const internshipCandidates = eligible.filter(
          c => c.catalogCourseCode === course.corequisiteCode
        );
        return placeCourseWithCorequisite(
          plan, course, internshipCandidates, constraints, '不及格必修重補修優先'
        );
      }
      return addCourseToPlan(plan, course, constraints, '不及格必修重補修優先');
    });
    if (!placed) {
      plan.warnings.push(
        `${failedCourse.courseCode} ${failedCourse.courseName}雖於本學期開課，但因衝堂或排課限制未能排入，請優先調整課表。`
      );
    }
  }

  // 正式必修、重補修與使用者明確指定的課排完後，才開始消耗本學期的自動選課配額。
  // 明確指定的選修／通識／系外課也會計入已用配額，避免系統在它們之外又補一整份。
  const placedIds = new Set([
    ...plan.schedule.map(c => Number(c.id)),
    ...plan.unscheduledCourses.map(c => Number(c.id)),
  ]);
  const autoRetakeSectionIds = new Set(retakeCourses.map(course => Number(course.id)));
  const optional = eligible.filter(course => (
    !placedIds.has(Number(course.id)) && !autoRetakeSectionIds.has(Number(course.id))
  ));

  // 貪婪填充只考慮有排定時間的課程。無時間課程不佔時段、不衝堂也不受任何限制，
  // 讓它們參與填充會被無限塞入；它們只有在被明確指定為必要課程時才會排入。
  // roadmap #15：實習（corequisiteRole === 'internship'）不得單獨進入候選
  // 競爭——它只能靠對應正課帶動排入，見下方 while 迴圈內的 'regular' 分支。
  const remaining = optional.filter(course => (
    !currentRequiredCourses.some(c => c.id === course.id)
    && hasScheduledTime(course)
    && course.corequisiteRole !== 'internship'
  ));
  const graduationAllocation = constraints.scheduleOptions?.categoryQuotas?.length ? null : createGraduationAllocationState(
    plan, constraints, scope, remaining, diagnosticOptions.externalInterestReservation
  );

  for (const course of optional) {
    if (!hasScheduledTime(course)) {
      recordDiagnosticSkip(
        plan,
        course,
        'NO_SCHEDULED_TIME_FOR_OPTIONAL',
        '課程沒有排定時間，且不是必要課程，不參與自動填充'
      );
    } else if (course.corequisiteRole === 'internship') {
      recordDiagnosticSkip(
        plan,
        course,
        'COREQUISITE_PARTNER_ONLY',
        '共同必修的實習課只能由對應正課帶動排入，不單獨參與競爭'
      );
    }
  }

  // roadmap #10 任務 1 spike：MILP 求解器需要「固定課程排完、貪婪填充開始前」
  // 的同一份候選與狀態。只在 opt-in 時擷取，掛成不可列舉屬性，不進 API 回應；
  // 靜態檢查直接用正式的 evaluateCoursePlacement()，不另寫第二套規則。
  if (diagnosticOptions.includeMipInputs) {
    const termCount = interestTermCount(constraints);
    const normalizedInterest = course => {
      if (termCount === 0) return 0;
      return interestFraction(course, constraints);
    };
    const describe = course => ({
      course,
      courseKey: getCourseKey(course),
      seriesKey: getCourseSeriesKey(course),
      graduationBucket: getGraduationBucket(course, scope),
      placement: evaluateCoursePlacement(plan, course, constraints),
      interestScore: normalizedInterest(course),
      easyScore: getEasyCourseScore(course) === null
        ? null
        : clamp01(getEasyCourseScore(course) / MAX_EASY_COURSE_SCORE),
      rated: Boolean(course.reviewEvidence),
    });
    const fixedScheduledFeatures = plan.schedule.map(course => describe(course));
    Object.defineProperty(plan, '_mipInputs', {
      configurable: true,
      enumerable: false,
      value: {
        fixedSchedule: [...plan.schedule],
        fixedUnscheduled: [...plan.unscheduledCourses],
        fixedCredits: plan.totalCredits,
        minCredits: plan.minCredits,
        maxCredits: plan.maxCredits,
        maxCoursesPerDay: plan.maxCoursesPerDay,
        categoryQuotas: constraints.scheduleOptions?.categoryQuotas,
        explicitIds: [...collectExplicitCourseIds(constraints)],
        graduationPlanning: plan.graduationPlanning ?? null,
        fixedGraduationBuckets: graduationBucketSummary(plan, scope),
        competitive: remaining.map(course => ({
          ...describe(course),
          scoreComponents: computeScoreComponents(
            course, plan.schedule, constraints, variant, requiredIds, scope, neutralEasyScore,
            activeTagScoring
          ),
          score: scoreCourse(
            course, plan.schedule, constraints, variant, requiredIds, scope, neutralEasyScore,
            activeTagScoring
          ),
        })),
        internships: eligible
          .filter(course => course.corequisiteRole === 'internship' && !placedIds.has(Number(course.id)))
          .map(describe),
        featureSummary: {
          hasInterestKeywords: termCount > 0,
          fixedCount: fixedScheduledFeatures.length,
          fixedInterestSum: fixedScheduledFeatures.reduce((sum, entry) => sum + entry.interestScore, 0),
          fixedRatedCount: fixedScheduledFeatures.filter(entry => entry.rated).length,
          fixedEasySum: fixedScheduledFeatures.reduce(
            (sum, entry) => sum + (entry.rated ? entry.easyScore : 0), 0
          ),
          // 主軸可達範圍要把固定課一起算進來（平均值含固定課）。
          fixedInterestMax: finiteBound(
            fixedScheduledFeatures.map(entry => entry.interestScore), Math.max
          ),
          fixedEasyMax: finiteBound(
            fixedScheduledFeatures.filter(entry => entry.rated).map(entry => entry.easyScore), Math.max
          ),
          fixedEasyMin: finiteBound(
            fixedScheduledFeatures.filter(entry => entry.rated).map(entry => entry.easyScore), Math.min
          ),
          fixedDays: new Set(plan.schedule.flatMap(course => [...getUsedDays(course)])).size,
        },
      },
    });
  }

  while (remaining.length > 0 && plan.totalCredits < plan.maxCredits) {
    const phase = graduationAllocation
      ? nextGraduationPhase(plan, graduationAllocation)
      : null;
    // 畢業配額排完後若仍低於最低學分，進入補足階段：配額決定「先排什麼」，
    // 最低學分仍是下限。快畢業的學生每學期目標可能只有 2～3 學分，只照配額排會低於
    // 最低修課學分，替代方案也因為幾乎沒有課可換而全部無解。
    const toppingUp = Boolean(graduationAllocation) && phase === null;
    if (toppingUp && plan.totalCredits >= plan.minCredits && !plan.fillToMaxCredits) break;
    // 距離畢業門檻的總學分已低於最低學分時，本學期只需要修到最低學分：
    // 配額仍決定先排哪一類，但一達到下限就停，不再照類別配額往上排。
    // 使用者設定了學分範圍時不在這裡停：配額排完後由下面的補足階段補到最高學分。
    if (graduationAllocation?.creditFloorOnly && plan.totalCredits >= plan.minCredits
      && !plan.fillToMaxCredits) break;

    const selectedBuckets = graduationAllocation ? graduationBucketSummary(plan, scope) : null;
    let phaseCandidates = toppingUp
      ? creditFloorTopUpCandidates(remaining, graduationAllocation, selectedBuckets, scope)
      : graduationAllocation
      ? remaining.filter(course => {
        if (getGraduationBucket(course, scope) !== phase) return false;
        if (phase !== GRADUATION_BUCKET.ELECTIVE) return true;
        const slots = course.corequisiteRole === 'regular'
          && eligible.some(item => item.catalogCourseCode === course.corequisiteCode)
          ? 2
          : 1;
        return selectedBuckets.elective.courses + slots <= 3;
      })
      : remaining;
    // 保留名額先用 s_vec 前五門清單（舊 A/B 為關鍵字）；都排不進去才退回一般系外候選。
    if (!toppingUp && phase === GRADUATION_BUCKET.EXTERNAL && graduationAllocation?.reserveExternal) {
      const preferredCodes = new Set(graduationAllocation.preferred.map(item => item.courseCode));
      const hits = phaseCandidates.filter(course => diagnosticOptions.externalInterestReservation
        ? preferredCodes.has(course.catalogCourseCode)
        : collectInterestHits(course, constraints).length > 0);
      if (hits.length > 0) phaseCandidates.splice(0, phaseCandidates.length, ...hits);
    }
    if (toppingUp && phaseCandidates.length === 0) break;
    if (graduationAllocation && phaseCandidates.length === 0) {
      graduationAllocation.unavailable.add(phase);
      plan.warnings.push(
        phase === GRADUATION_BUCKET.ELECTIVE
          ? '本學期沒有更多可排入的本系選修，選修配額未完全補足。'
          : `${phase === GRADUATION_BUCKET.GENERAL ? '通識' : '系外選修'}缺少可排入課程，已保留未補足狀態。`
      );
      continue;
    }

    if (shadowTagScoring) {
      recordShadowPoolRanking(
        diagnosticOptions.tagInterestShadowStats,
        phaseCandidates,
        candidate => scoreCourse(
          candidate, plan.schedule, constraints, variant, requiredIds, scope, neutralEasyScore
        ),
        candidate => scoreCourse(
          candidate, plan.schedule, constraints, variant, requiredIds, scope, neutralEasyScore,
          shadowTagScoring
        )
      );
    }
    // 系外保留名額已經依 s_vec 排序（08e4b3a），那個決策點不再比較。
    const reservationOrdered = !toppingUp && phase === GRADUATION_BUCKET.EXTERNAL
      && graduationAllocation?.reserveExternal;
    const interestShadows = reservationOrdered ? [] : diagnosticOptions.interestShadows ?? [];
    if (interestShadows.length > 0) {
      const actualScores = new Map(phaseCandidates.map(candidate => [candidate, scoreCourse(
        candidate, plan.schedule, constraints, variant, requiredIds, scope, neutralEasyScore,
        activeTagScoring
      )]));
      for (const shadow of interestShadows) {
        recordVectorShadowPoolRanking(
          shadow.stats,
          phaseCandidates,
          candidate => actualScores.get(candidate),
          candidate => vectorInterestShadowDelta(candidate, shadow.context, requiredIds, scope)
        );
      }
    }

    const quotas = constraints.scheduleOptions?.categoryQuotas;
    const unmetCategories = new Set(quotas?.length
      ? categoryQuotaStatus(scheduledCourses(plan), quotas)
        .filter(quota => quota.courses < quota.minCourses || quota.credits < quota.minCredits).map(quota => quota.category)
      : []);
    phaseCandidates.sort((a, b) => (
      Number(unmetCategories.has(scheduleCategory(b))) - Number(unmetCategories.has(scheduleCategory(a)))
      ||
      (!toppingUp && phase === GRADUATION_BUCKET.EXTERNAL && graduationAllocation?.reserveExternal
        ? (graduationAllocation.preferred.find(item => item.courseCode === b.catalogCourseCode)?.score ?? 0)
          - (graduationAllocation.preferred.find(item => item.courseCode === a.catalogCourseCode)?.score ?? 0)
        : 0)
      ||
      scoreCourse(b, plan.schedule, constraints, variant, requiredIds, scope, neutralEasyScore, activeTagScoring)
      - scoreCourse(a, plan.schedule, constraints, variant, requiredIds, scope, neutralEasyScore, activeTagScoring)
      || Number(a.id) - Number(b.id)
    ));

    const rankedCandidates = plan._generationDiagnostics
      ? phaseCandidates.slice(0, DIAGNOSTIC_TOP_CANDIDATES).map((candidate, index) => {
        const components = computeScoreComponents(
          candidate, plan.schedule, constraints, variant, requiredIds, scope, neutralEasyScore,
          activeTagScoring
        );
        return {
          rank: index + 1,
          course: diagnosticCourse(candidate),
          totalScore: sumScoreComponents(components),
          scoreComponents: components,
        };
      })
      : null;
    const course = phaseCandidates[0];
    const runnerUpCourses = phaseCandidates.slice(1, GREEDY_RUNNERS_UP_RECORDED + 1);
    remaining.splice(remaining.indexOf(course), 1);
    const creditsBefore = plan.totalCredits;
    const excludedBefore = plan.excludedCourses.length;

    // roadmap #26：誰輸給了它。`remaining` 剛依同一個 `plan.schedule` 狀態排好序，
    // 因此排在後面的就是這個決策點上的落選者——不必另外模擬一次競爭。
    //
    // 只取前幾名並在同一狀態下重算分數（4 次呼叫，非熱路徑）。`remaining` 為空時
    // `buildAlternatives()` 會回報 `no-competitors`，而不是給一個分不出
    // 「沒有競爭者」與「還沒算」的空陣列——實測 demo 帳號現況正是 0 個落選者。
    const score = candidate => scoreCourse(
      candidate, plan.schedule, constraints, variant, requiredIds, scope, neutralEasyScore,
      activeTagScoring
    );
    const alternatives = buildAlternatives(
      score(course),
      runnerUpCourses.map(c => ({ course: c, score: score(c) }))
    );
    const scoreComponents = computeScoreComponents(
      course, plan.schedule, constraints, variant, requiredIds, scope, neutralEasyScore,
      activeTagScoring
    );
    const explain = { alternatives, scoreComponents, scoringPolicy: plan.generationPolicy };

    if (course.corequisiteRole === 'regular') {
      // roadmap #15：貪婪填充選中一門帶共同必修的正課時，兩者一併嘗試
      // 排入，不是只排正課。找不到候選實習或整組排不進去時，皆不進入
      // plan.schedule／plan.failures（此處與必修迴圈不同，貪婪填充失敗
      // 從不影響 plan.failures，比照既有的 addCourseToPlan(..., variant.title)
      // 呼叫慣例，不傳 options.required）。
      const internshipCandidates = eligible.filter(
        c => c.catalogCourseCode === course.corequisiteCode
      );
      placeCourseWithCorequisite(
        plan, course, internshipCandidates, constraints, variant.title, explain
      );
    } else {
      addCourseToPlan(plan, course, constraints, variant.title, explain);
    }

    if (toppingUp && plan.totalCredits > creditsBefore) graduationAllocation.topUp.push(course);

    if (plan._generationDiagnostics) {
      const placedIdsAfter = new Set([
        ...plan.schedule.map(item => Number(item.id)),
        ...plan.unscheduledCourses.map(item => Number(item.id)),
      ]);
      const newlyExcluded = plan.excludedCourses
        .slice(excludedBefore)
        .filter(item => Number(item.course?.id) === Number(course.id));
      plan._generationDiagnostics.decisionSteps.push({
        step: plan._generationDiagnostics.decisionSteps.length + 1,
        creditsBefore,
        creditsAfter: plan.totalCredits,
        rankedCandidates,
        attemptedCourse: diagnosticCourse(course),
        outcome: placedIdsAfter.has(Number(course.id)) ? 'selected' : 'rejected',
        rejectionReasons: newlyExcluded.map(item => ({
          constraintId: item.constraintId ?? null,
          reason: item.reason ?? null,
        })),
      });
    }

    if (plan.totalCredits >= plan.minCredits && variant.stopWhen !== 'candidate-exhausted') {
      // 只計入還能推進學分的課程。0 學分課程恆滿足學分上限條件，
      // 會讓這個中止判斷永遠為真，迴圈跑到候選清單耗盡。
      const canAddMore = remaining.some(next => (
        (next.credits || 0) > 0 && plan.totalCredits + next.credits <= plan.maxCredits
      ));
      if (!canAddMore) {
        for (const next of remaining) {
          const exceedsCeiling = plan.totalCredits + (next.credits || 0) > plan.maxCredits;
          recordDiagnosticSkip(
            plan,
            next,
            exceedsCeiling ? 'CREDIT_CEILING' : 'NO_CREDIT_PROGRESS',
            exceedsCeiling
              ? `目前 ${plan.totalCredits} 學分，加入後會超過學分上限 ${plan.maxCredits}`
              : '已達最低學分，剩餘課程無法再增加學分，排課停止'
          );
        }
        break;
      }
    }
  }

  refreshGraduationPlanningResult(plan, graduationAllocation);

  if (graduationAllocation && remaining.length > 0) {
    for (const next of remaining) {
      recordDiagnosticSkip(
        plan,
        next,
        'GRADUATION_CATEGORY_QUOTA',
        '本學期的選修／通識／系外配額已完成，未再用其他課程填滿學分上限'
      );
    }
  }

  if (!graduationAllocation && remaining.length > 0 && plan.totalCredits >= plan.maxCredits) {
    for (const next of remaining) {
      recordDiagnosticSkip(
        plan,
        next,
        'CREDIT_CEILING',
        `目前已達學分上限 ${plan.maxCredits}，未再處理後續候選課程`
      );
    }
  }

  return finalizePlan(plan, prepared, constraints, otherRequired);
}

const REPAIR_VARIANT = {
  id: 'repair',
  title: '限制修復方案',
  description: '在 greedy 無法完成目標時，以有限回溯撤銷早期選擇並搜尋替代班次。',
};

function clonePlanForSearch(plan) {
  return {
    ...plan,
    schedule: [...plan.schedule],
    unscheduledCourses: [...plan.unscheduledCourses],
    watchedCourses: [...plan.watchedCourses],
    excludedCourses: [...plan.excludedCourses],
    failures: [...plan.failures],
    warnings: [...plan.warnings],
    placedCourseKeys: new Map(plan.placedCourseKeys),
  };
}

function cloneSearchState(state) {
  return {
    plan: clonePlanForSearch(state.plan),
    selectedRequiredGroups: new Set(state.selectedRequiredGroups),
  };
}

function snapshotPlan(plan) {
  return {
    scheduleLength: plan.schedule.length,
    unscheduledLength: plan.unscheduledCourses.length,
    excludedLength: plan.excludedCourses.length,
    failuresLength: plan.failures.length,
    warningsLength: plan.warnings.length,
    totalCredits: plan.totalCredits,
    graduationCredits: plan.graduationCredits,
    nonGraduationCredits: plan.nonGraduationCredits,
    placedCourseKeys: new Map(plan.placedCourseKeys),
  };
}

function rollbackDecision(plan, snapshot) {
  plan.schedule.length = snapshot.scheduleLength;
  plan.unscheduledCourses.length = snapshot.unscheduledLength;
  plan.excludedCourses.length = snapshot.excludedLength;
  plan.failures.length = snapshot.failuresLength;
  plan.warnings.length = snapshot.warningsLength;
  plan.totalCredits = snapshot.totalCredits;
  plan.graduationCredits = snapshot.graduationCredits;
  plan.nonGraduationCredits = snapshot.nonGraduationCredits;
  plan.placedCourseKeys = snapshot.placedCourseKeys;
}

function buildRepairCandidateContext(prepared, constraints) {
  // 已修過的指定課程在這裡也要先拿掉，否則修復路徑仍會為了一門排不進去的課
  // 反覆搜尋，最後回報 REQUIRED_COURSE_COVERAGE。警告只在 buildPlan 發一次。
  const { requiredIds } = partitionRequiredIds(prepared, constraints);
  const failedRequiredCodes = new Set(
    getFailedRequiredCourses(constraints.courseHistory).map(entry => entry.courseCode)
  );
  const completedCodes = new Set(getPassedCourseCodes(constraints.courseHistory));
  const allOtherRequired = prepared.courses.filter(
    course => isOtherStudentsRequiredCourse(course, prepared.scope)
  );
  const otherRequired = allOtherRequired.filter(course => (
    !prepared.explicitIds.has(Number(course.id))
    && !failedRequiredCodes.has(course.catalogCourseCode)
  ));
  const otherRequiredIds = new Set(otherRequired.map(course => Number(course.id)));
  const eligible = prepared.courses.filter(course => (
    !completedCodes.has(course.catalogCourseCode)
    && !isWatching(course, constraints)
    && !otherRequiredIds.has(Number(course.id))
  ));
  const eligibleIds = new Set(eligible.map(course => Number(course.id)));
  const candidateIds = new Set(prepared.courses.map(course => Number(course.id)));
  const missingRequiredIds = [...requiredIds].filter(id => !candidateIds.has(id));

  return {
    eligible,
    requiredIds,
    failedRequiredCodes,
    completedCodes,
    otherRequired,
    missingRequiredIds,
    eligibleIds,
  };
}

function optionStableKey(option) {
  return option.courses
    .map(course => `${getCourseKey(course)}:${course.id}`)
    .sort()
    .join('|');
}

function buildDecisionGroups(prepared, constraints, variant, seed, runtimeOptions = {}) {
  const context = buildRepairCandidateContext(prepared, constraints);
  const { eligible, requiredIds, failedRequiredCodes } = context;
  const tagInterestScoring = buildInterestScoring(
    runtimeOptions.tagInterestContext,
    runtimeOptions.tagInterestContext?.mode === 'active',
    activeInterestContextsOf(runtimeOptions)
  );
  const internshipsByCode = new Map();
  for (const course of eligible) {
    if (course.corequisiteRole !== 'internship') continue;
    const list = internshipsByCode.get(course.catalogCourseCode) || [];
    list.push(course);
    internshipsByCode.set(course.catalogCourseCode, list);
  }

  const groupedRegulars = new Map();
  for (const course of eligible) {
    if (course.corequisiteRole === 'internship') continue;
    const key = getCourseKey(course);
    const list = groupedRegulars.get(key) || [];
    list.push(course);
    groupedRegulars.set(key, list);
  }

  const groups = [];
  for (const [key, sections] of groupedRegulars) {
    const explicitSections = sections.filter(course => requiredIds.has(Number(course.id)));
    const regularChoices = explicitSections.length > 0 ? explicitSections : sections;
    const formallyRequired = sections.some(course => isRequiredForStudent(course, prepared.scope));
    const failedRequired = sections.some(course => failedRequiredCodes.has(course.catalogCourseCode));
    const sampleRegular = sections.find(course => course.corequisiteRole === 'regular');
    let options;
    let partnerExplicit = false;

    if (sampleRegular) {
      const allInternships = internshipsByCode.get(sampleRegular.corequisiteCode) || [];
      const explicitInternships = allInternships.filter(course => requiredIds.has(Number(course.id)));
      partnerExplicit = explicitInternships.length > 0;
      const internshipChoices = partnerExplicit ? explicitInternships : allInternships;
      options = [];
      for (const regular of regularChoices) {
        for (const internship of internshipChoices) {
          options.push({ courses: [regular, internship] });
        }
      }
    } else {
      options = regularChoices.map(course => ({ courses: [course] }));
    }

    const required = explicitSections.length > 0 || partnerExplicit || formallyRequired;
    const requiredCourseIds = new Set(
      options.flatMap(option => option.courses)
        .filter(course => requiredIds.has(Number(course.id)))
        .map(course => Number(course.id))
    );
    const group = {
      id: key,
      required,
      formallyRequired,
      failedRequired,
      requiredCourseIds,
      courses: sections,
      options,
    };

    const optionTagScoring = group.required || group.failedRequired ? null : tagInterestScoring;
    for (const option of group.options) {
      option.score = option.courses.reduce((sum, course) => (
        sum + scoreCourse(
          course, [], constraints, variant, requiredIds, prepared.scope, prepared.neutralEasyScore,
          optionTagScoring
        )
      ), 0);
      option.stableKey = optionStableKey(option);
    }
    group.options.sort((left, right) => (
      right.score - left.score
      || seededStableHash(left.stableKey, seed) - seededStableHash(right.stableKey, seed)
      || left.stableKey.localeCompare(right.stableKey)
    ));
    group.bestScore = group.options[0]?.score ?? Number.NEGATIVE_INFINITY;
    groups.push(group);
  }

  groups.sort((left, right) => {
    if (left.required !== right.required) return left.required ? -1 : 1;
    if (left.failedRequired !== right.failedRequired) return left.failedRequired ? -1 : 1;
    return right.bestScore - left.bestScore
      || seededStableHash(left.id, seed) - seededStableHash(right.id, seed)
      || left.id.localeCompare(right.id);
  });

  return {
    groups,
    requiredGroupIds: new Set(groups.filter(group => group.required).map(group => group.id)),
    context,
  };
}

function placementEvidence(items) {
  return items.map(item => ({
    course: item.course,
    pairedCourse: item.pairedCourse,
    reason: item.reason,
    constraintId: item.constraintId,
  }));
}

function applyDecision(state, option, group, constraints) {
  const snapshot = snapshotPlan(state.plan);
  const startExcluded = state.plan.excludedCourses.length;
  const reason = group.failedRequired
    ? '不及格必修重補修優先（限制修復）'
    : (group.required ? '必要課程限制修復' : '限制修復方案');

  for (const course of option.courses) {
    const placed = addCourseToPlan(state.plan, course, constraints, reason, {
      required: false,
      formallyRequired: group.formallyRequired,
    });
    if (!placed) {
      const evidence = placementEvidence(state.plan.excludedCourses.slice(startExcluded));
      rollbackDecision(state.plan, snapshot);
      return { ok: false, evidence };
    }
  }

  if (group.required) state.selectedRequiredGroups.add(group.id);
  return { ok: true, state };
}

function selectedIdsFromPlan(plan) {
  return new Set(
    [...plan.schedule, ...plan.unscheduledCourses].map(course => Number(course.id))
  );
}

function compareSolverObjectives(left, right, constraints, preferenceProfile, requiredGroupCount) {
  const leftRequired = left.selectedRequiredGroups.size / Math.max(1, requiredGroupCount);
  const rightRequired = right.selectedRequiredGroups.size / Math.max(1, requiredGroupCount);
  if (leftRequired !== rightRequired) return leftRequired - rightRequired;

  const leftMeetsMin = left.plan.totalCredits >= left.plan.minCredits ? 1 : 0;
  const rightMeetsMin = right.plan.totalCredits >= right.plan.minCredits ? 1 : 0;
  if (leftMeetsMin !== rightMeetsMin) return leftMeetsMin - rightMeetsMin;
  const quotas = constraints.scheduleOptions?.categoryQuotas;
  if (quotas?.length) {
    const leftUnmet = categoryQuotaViolations(scheduledCourses(left.plan), quotas).length;
    const rightUnmet = categoryQuotaViolations(scheduledCourses(right.plan), quotas).length;
    if (leftUnmet !== rightUnmet) return rightUnmet - leftUnmet;
  }

  const leftPreference = evaluatePreference(left.plan, constraints, preferenceProfile).score;
  const rightPreference = evaluatePreference(right.plan, constraints, preferenceProfile).score;
  if (Math.abs(leftPreference - rightPreference) > PREFERENCE_SCORE_EPSILON) {
    return leftPreference - rightPreference;
  }
  if (left.plan.totalCredits !== right.plan.totalCredits) {
    return left.plan.totalCredits - right.plan.totalCredits;
  }
  return left.plan.schedule.length - right.plan.schedule.length;
}

function buildUnmetRequirements({
  plan, prepared, requiredIds, requiredGroupIds, selectedRequiredGroups, missingRequiredIds,
}) {
  const unmet = [];
  const selectedIds = selectedIdsFromPlan(plan);
  const missingExplicit = [...requiredIds].filter(id => !selectedIds.has(id));
  const incompleteGroups = [...requiredGroupIds].filter(id => !selectedRequiredGroups.has(id));

  if (missingExplicit.length > 0 || incompleteGroups.length > 0) {
    const ids = [...new Set([...missingExplicit, ...missingRequiredIds])];
    const names = prepared.courses
      .filter(course => ids.includes(Number(course.id)))
      .map(course => course.name);
    unmet.push({
      type: 'required-course',
      courseIds: ids,
      constraintIds: ['REQUIRED_COURSE_COVERAGE'],
      reason: names.length > 0
        ? `尚未排入必要課程：${[...new Set(names)].join('、')}`
        : `尚有 ${Math.max(ids.length, incompleteGroups.length)} 項必要課程決策未完成`,
      adjustable: true,
    });
  }

  if (plan.totalCredits < plan.minCredits) {
    unmet.push({
      type: 'credit-floor',
      courseIds: [],
      constraintIds: ['CREDIT_FLOOR'],
      reason: `目前 ${plan.totalCredits} 學分，低於最低目標 ${plan.minCredits} 學分`,
      adjustable: true,
    });
  }

  const unknown = prepared.exclusions.filter(item => item.constraintId === 'ELIGIBILITY_UNKNOWN');
  if (unknown.length > 0) {
    unmet.push({
      type: 'unknown-eligibility',
      courseIds: unknown.map(item => Number(item.course.id)),
      constraintIds: ['ELIGIBILITY_UNKNOWN'],
      reason: `另有 ${unknown.length} 門資格待確認課程未納入自動排課`,
      adjustable: false,
    });
  }

  return unmet;
}

function buildClarification(status, unmetRequirements, conflictSet) {
  if (status === 'solved' && unmetRequirements.length === 0) {
    return {
      required: false,
      reason: null,
      questions: [],
      adjustableConstraintIds: [],
      relatedCourseIds: [],
    };
  }

  const questions = [];
  const relatedCourseIds = new Set();

  for (const unmet of unmetRequirements) {
    unmet.courseIds.forEach(id => relatedCourseIds.add(id));
    if (unmet.type === 'required-course') {
      questions.push({
        id: 'confirm-required-courses',
        type: 'course-priority',
        prompt: '請確認哪些具體課程或班次一定要排入；若必要課程互相衝突，請指出優先保留哪一門。',
        courseIds: unmet.courseIds,
        constraintIds: unmet.constraintIds,
      });
    } else if (unmet.type === 'schedule-option') {
      questions.push({
        id: 'confirm-schedule-option', type: 'course-priority',
        prompt: `${unmet.reason}。這個條件可以調整嗎？`,
        courseIds: unmet.courseIds, constraintIds: unmet.constraintIds,
      });
    } else if (unmet.type === 'credit-floor') {
      questions.push({
        id: 'confirm-credit-target',
        type: 'credit-target',
        prompt: '你最低希望修幾學分？目前的最低學分目標是否可以調整？',
        courseIds: [],
        constraintIds: unmet.constraintIds,
      });
    } else if (unmet.type === 'unknown-eligibility') {
      questions.push({
        id: 'confirm-course-eligibility',
        type: 'missing-data',
        prompt: '部分候選課程的修課資格待確認；你是否能提供已向開課單位確認可修的具體課程？',
        courseIds: unmet.courseIds,
        constraintIds: unmet.constraintIds,
      });
    }
  }

  const adjustableConstraintIds = [...new Set(
    conflictSet
      .map(item => item.constraintId)
      .filter(id => CONSTRAINTS[id]?.relaxable === true || CONSTRAINTS[id]?.category === 'soft')
  )];
  if (adjustableConstraintIds.length > 0) {
    questions.push({
      id: 'confirm-adjustable-preferences',
      type: 'constraint-preference',
      prompt: '早課、午休或晚課等偏好中，哪些可以調整？不可放寬的衝堂與封鎖時段仍會保留。',
      courseIds: [],
      constraintIds: adjustableConstraintIds,
    });
  }

  if (questions.length === 0) {
    questions.push({
      id: 'describe-target-schedule',
      type: 'schedule-goal',
      prompt: '請告訴我你一定要修的課程、期望學分，以及不能上課的日期與節次，我會依這些條件重新排課。',
      courseIds: [],
      constraintIds: [],
    });
  }

  return {
    required: status !== 'solved' || unmetRequirements.length > 0,
    reason: status === 'solved' ? 'unmet-preference' : status,
    questions,
    adjustableConstraintIds,
    relatedCourseIds: [...relatedCourseIds],
  };
}

function buildRepairConflictSet(searchEvidence, baselinePlans) {
  const evidencePlan = { excludedCourses: searchEvidence };
  return buildConflictSet([evidencePlan, ...baselinePlans]);
}

function shouldAttemptRepair(primary, primaryCheck, runtimeOptions) {
  if (runtimeOptions.solverMode === 'greedy') return false;
  if (!primary || !primary.success || !primaryCheck?.valid) return true;
  return primary.totalCredits < primary.minCredits;
}

function runRepair(prepared, constraints, preferenceProfile, baselinePlans, runtimeOptions = {}) {
  const requestedTimeout = Number(runtimeOptions.timeoutMs);
  const timeoutMs = Number.isInteger(requestedTimeout) && requestedTimeout > 0
    ? requestedTimeout
    : DEFAULT_SOLVER_TIMEOUT_MS;
  const maxNodes = runtimeOptions.maxNodes ?? DEFAULT_SOLVER_MAX_NODES;
  const seed = runtimeOptions.seed ?? DEFAULT_SOLVER_SEED;
  const clock = typeof runtimeOptions.now === 'function'
    ? runtimeOptions.now
    : () => performance.now();
  const repairStartedAt = clock();
  const repairStrategy = { ...REPAIR_VARIANT, scoringPolicy: resolveScoringPolicy(constraints) };
  const { groups, requiredGroupIds, context } = buildDecisionGroups(
    prepared, constraints, repairStrategy, seed, runtimeOptions
  );
  const initialPlan = createEmptyPlan(repairStrategy, constraints);
  initialPlan.excludedCourses.push(...prepared.exclusions);

  for (const course of prepared.courses) {
    if (isWatching(course, constraints)) {
      addCourseToPlan(initialPlan, course, constraints, '關注課程');
    }
    if (context.completedCodes.has(course.catalogCourseCode)) {
      initialPlan.excludedCourses.push({
        course,
        reason: `已修過並通過（課號 ${course.catalogCourseCode}）`,
        constraintId: 'ALREADY_TAKEN_PASSED',
      });
    }
  }

  const requiredGroupCount = requiredGroupIds.size;
  const explicitRequired = context.requiredIds;
  const allExplicitPresent = plan => {
    const selected = selectedIdsFromPlan(plan);
    return [...explicitRequired].every(id => selected.has(id));
  };
  const hasCourses = plan => (
    plan.schedule.length > 0 || plan.unscheduledCourses.length > 0 || plan.watchedCourses.length > 0
  );
  const hardComplete = (state, index) => (
    index >= requiredGroupCount
    && state.selectedRequiredGroups.size === requiredGroupCount
    && allExplicitPresent(state.plan)
    && hasCourses(state.plan)
  );
  const initialState = { plan: initialPlan, selectedRequiredGroups: new Set() };
  const setupElapsed = Math.max(0, clock() - repairStartedAt);
  let search;
  if (setupElapsed >= timeoutMs) {
    search = {
      status: 'timeout',
      solution: null,
      draft: cloneSearchState(initialState),
      evidence: [],
      nodesVisited: 0,
      prunedNodes: 0,
      timeoutMs,
      elapsedMs: setupElapsed,
      seed,
      goalFound: false,
      searchComplete: false,
      optimizationComplete: false,
    };
  } else {
    search = solveWithBoundedBacktracking({
      groups,
      initialState,
      cloneState: cloneSearchState,
      applyOption: (state, option, group) => applyDecision(state, option, group, constraints),
      compareStates: (left, right) => compareSolverObjectives(
        left, right, constraints, preferenceProfile, requiredGroupCount
      ),
      isHardComplete: hardComplete,
      isGoal: (state, index) => hardComplete(state, index)
        && state.plan.totalCredits >= state.plan.minCredits,
      timeoutMs: Math.max(1, Math.floor(timeoutMs - setupElapsed)),
      maxNodes,
      seed,
      now: clock,
    });
    search.timeoutMs = timeoutMs;
    search.elapsedMs = Math.max(0, clock() - repairStartedAt);
  }

  let repairPlan = null;
  let finalViolations = [];
  if (search.solution) {
    const candidate = finalizePlan(
      clonePlanForSearch(search.solution.plan), prepared, constraints, context.otherRequired
    );
    const check = validateScheduleAgainstConstraints(
      [...candidate.schedule, ...candidate.unscheduledCourses],
      constraints,
      { excludedCourses: candidate.excludedCourses }
    );
    if (check.valid) {
      candidate.preferenceScore = evaluatePreference(candidate, constraints, preferenceProfile).score;
      candidate.preferenceBreakdown = evaluatePreference(candidate, constraints, preferenceProfile).breakdown;
      candidate.reviewCoverage = buildReviewCoverage(candidate);
      // roadmap #27：修復方案也會進 `plans`，比較表對它一視同仁，指標不能缺。
      candidate.planMetrics = computePlanMetrics(candidate);
      repairPlan = candidate;
    } else {
      finalViolations = check.violations;
    }
  }

  const draftState = search.draft || { plan: initialPlan, selectedRequiredGroups: new Set() };
  const draftPlan = draftState.plan;
  let status = search.status;
  if (context.missingRequiredIds.length > 0) status = 'data-insufficient';
  if (repairPlan && status === 'infeasible') status = 'solved';
  const conflictSet = [
    ...buildRepairConflictSet(search.evidence, baselinePlans),
    ...finalViolations,
  ];
  const unmetRequirements = buildUnmetRequirements({
    plan: repairPlan || draftPlan,
    prepared,
    requiredIds: context.requiredIds,
    requiredGroupIds,
    selectedRequiredGroups: repairPlan
      ? new Set(requiredGroupIds)
      : draftState.selectedRequiredGroups,
    missingRequiredIds: context.missingRequiredIds,
  });

  return {
    plan: repairPlan,
    draftSchedule: repairPlan ? [] : [...draftPlan.schedule],
    draftUnscheduledCourses: repairPlan ? [] : [...draftPlan.unscheduledCourses],
    conflictSet,
    unmetRequirements,
    clarification: buildClarification(status, unmetRequirements, conflictSet),
    solver: {
      status,
      repairAttempted: true,
      resultSource: repairPlan ? 'repair' : 'none',
      fallbackUsed: status === 'timeout' && Boolean(repairPlan),
      timeoutMs: search.timeoutMs,
      elapsedMs: search.elapsedMs,
      nodesVisited: search.nodesVisited,
      prunedNodes: search.prunedNodes,
      seed: search.seed,
      improved: Boolean(repairPlan),
      optimizationComplete: search.optimizationComplete,
    },
  };
}

// 「7 門課涼度 85%」與「7 門裡 1 門有評價、那門 85%」是完全不同的兩件事，
// 只給一個百分比會讓使用者把後者當成前者。
function buildReviewCoverage(plan) {
  const total = plan.schedule.length;
  const rated = plan.schedule.filter(course => Boolean(course.reviewEvidence)).length;
  return { rated, total, ratio: total === 0 ? 0 : rated / total };
}

// roadmap #10：方案塌縮的誠實說明。
//
// 去重後少於實際策略數時，指出哪些取向沒能排出不同的課表，
// 並附上「可競爭課程數」——因為最常見的原因根本不是排序邏輯，而是**可修的課太少**
// （demo 帳號實測 227 門候選裡 211 門因 #13C 適用對象規則未確認而保守排除，
// 真正能競爭的只有 16 門）。少了這句，使用者會以為系統只想得出這幾種方案。
// roadmap #27：塌縮資訊的**結構化**版本。
//
// 這件事原本只以中文句子存在（見下方 `describePlanCollapse()`），而句子是混在
// `warnings` 陣列裡的一則。前端要照驗收標準「誠實顯示實際方案數與重複原因」，
// 就只能去 parse 中文字串——那是必然會壞的作法。改成先算出結構，句子再從結構
// 產生：兩個出口，一份資料。
// 興趣導向方案「達不到主軸改善門檻」而綜合方案本身已經有興趣命中：其他條件（換課、品質、學分）
// 都滿足的課表裡，沒有比綜合方案興趣程度高出門檻的，綜合方案就是最符合興趣的組合。說明要讓使用者
// 知道興趣有被考慮（2026-11-23 使用者要求；4 個帳號關掉 S_tag／s_vec 後興趣導向方案就回來，
// 見 docs/CHANGE_REPORTS/2026-11-23-remove-legacy-interest-fields.md）。綜合方案沒有任何興趣命中時
// 不用這句——那不是「已經最好」，是沒排進任何感興趣的課。
export function collapseDetailFor(item, baseInterestCoverage = 0) {
  if (item?.detail) return item.detail;
  if (item?.archetype === 'interest' && item.reason === 'axis-threshold-infeasible' && baseInterestCoverage > 0) {
    return 'base-already-best-interest';
  }
  return null;
}

function buildPlanDiversity(allPlans, dedupedPlans, prepared, milpGeneration = null, { baseInterestCoverage = 0 } = {}) {
  const survivingIds = new Set(dedupedPlans.map(plan => plan.id));
  if (milpGeneration) {
    const labels = {
      easy: { id: 'personalized_easy', title: '輕鬆導向方案' },
      challenge: { id: 'personalized_challenge', title: '挑戰導向方案' },
      interest: { id: 'personalized_interest', title: '興趣導向方案' },
      compact: { id: 'personalized_compact', title: '集中排課方案' },
    };
    const collapsed = (milpGeneration.collapseReasons || []).map(item => {
      const definition = labels[item.archetype];
      const detail = collapseDetailFor(item, baseInterestCoverage);
      return {
        variantId: definition?.id ?? item.archetype,
        title: definition?.title ?? item.archetype,
        reason: item.reason,
        ...(detail ? { detail } : {}),
        // 只有「與已選方案太像」才帶這個 key。這裡就把 archetype 解析成方案 id 與顯示名稱，
        // 前端不必自己維護一份對照。
        ...(Array.isArray(item.conflictsWith) && item.conflictsWith.length > 0 ? {
          conflictsWith: item.conflictsWith.map(archetype => {
            if (archetype === SUBSET_BASE_ID) {
              return {
                variantId: milpGeneration.baseVariant?.id ?? 'personalized',
                title: milpGeneration.baseVariant?.title ?? '綜合平衡方案',
              };
            }
            return {
              variantId: labels[archetype]?.id ?? archetype,
              title: labels[archetype]?.title ?? archetype,
            };
          }),
        } : {}),
      };
    });
    return {
      requestedVariants: 4,
      distinctPlans: dedupedPlans.length,
      reason: collapsed.length > 0 ? 'milp-candidate-unavailable' : null,
      collapsed,
      competablePoolSize: milpGeneration.baseSelection
        ? (milpGeneration.universeSize ?? prepared?.courses?.length ?? 0)
        : (prepared?.courses?.length ?? 0),
      solver: {
        method: milpGeneration.method ?? 'dinkelbach-milp',
        status: milpGeneration.status,
        elapsedMs: milpGeneration.elapsedMs ?? 0,
        // `method` 是候選的**產生**方法；從候選中**挑選**的方法另外記在這裡，兩者不混用。
        ...(milpGeneration.subsetSelection ? { subsetSelection: milpGeneration.subsetSelection } : {}),
        axes: milpGeneration.axes?.map(axis => ({
          archetype: axis.archetype, status: axis.status, reason: axis.reason,
          ...(axis.detail ? { detail: axis.detail } : {}),
          ...(axis.diagnosis ? { diagnosis: axis.diagnosis } : {}),
          candidateCount: axis.candidates?.length ?? 0,
          candidates: axis.candidates?.map(candidate => ({
            ratio: candidate.ratio,
            qualityRetention: candidate.qualityRetention,
            distanceFromBase: candidate.distanceFromBase,
            convergence: candidate.convergence,
            category: candidate.category,
          })) ?? [],
        })) ?? [],
      },
    };
  }
  return {
    requestedVariants: allPlans.length,
    distinctPlans: dedupedPlans.length,
    reason: allPlans.length > dedupedPlans.length ? 'same-course-combination' : null,
    collapsed: allPlans
      .filter(plan => !survivingIds.has(plan.id))
      .map(plan => ({ variantId: plan.id, title: plan.title })),
    competablePoolSize: prepared?.courses?.length ?? 0,
  };
}

function scheduleIdentityKey(plan) {
  return plan.schedule.map(course => course.id).sort((a, b) => a - b).join(',');
}

function diagnosticSelectedCourse(course) {
  return {
    ...diagnosticCourse(course),
    scheduleState: course?.scheduleState ?? null,
    selectedBecause: course?.recommendationReason?.selectedBecause ?? null,
    placementReason: course?.recommendationReason?.placementReason ?? course?.reason ?? null,
  };
}

function buildUnselectedCourseDiagnostics(plan, prepared, candidateCourses) {
  const selectedIds = new Set([
    ...plan.schedule.map(course => Number(course.id)),
    ...plan.unscheduledCourses.map(course => Number(course.id)),
    ...plan.watchedCourses.map(course => Number(course.id)),
  ]);
  const selectedByCourseKey = new Map(
    [...plan.schedule, ...plan.unscheduledCourses]
      .map(course => [getCourseKey(course), course])
  );
  const annotatedById = new Map();
  for (const course of prepared.courses) annotatedById.set(Number(course.id), course);
  for (const item of prepared.exclusions) {
    if (item?.course) annotatedById.set(Number(item.course.id), item.course);
  }

  const exclusionReasons = new Map();
  for (const item of plan.excludedCourses || []) {
    const sectionId = Number(item.course?.id);
    if (!Number.isFinite(sectionId)) continue;
    const reasons = exclusionReasons.get(sectionId) || [];
    reasons.push({
      constraintId: item.constraintId ?? null,
      reason: item.reason ?? null,
      conflictingCourse: item.pairedCourse ? diagnosticCourse(item.pairedCourse) : null,
    });
    exclusionReasons.set(sectionId, reasons);
  }

  const uniqueCandidates = new Map();
  for (const raw of candidateCourses) {
    const sectionId = Number(raw?.id ?? raw?.sectionId);
    if (!Number.isFinite(sectionId) || uniqueCandidates.has(sectionId)) continue;
    uniqueCandidates.set(sectionId, annotatedById.get(sectionId) || raw);
  }

  const diagnostics = plan._generationDiagnostics;
  return [...uniqueCandidates.values()]
    .filter(course => !selectedIds.has(Number(course.id)))
    .map(course => {
      const sectionId = Number(course.id);
      const excluded = exclusionReasons.get(sectionId);
      if (excluded?.length) {
        return {
          course: diagnosticCourse(course),
          stage: 'excluded',
          reasons: excluded,
        };
      }

      const skipped = diagnostics?.skippedReasons.get(sectionId);
      if (skipped) {
        return {
          course: diagnosticCourse(course),
          stage: 'not-competed',
          reasons: [{ ...skipped, conflictingCourse: null }],
        };
      }

      const selectedSection = selectedByCourseKey.get(getCourseKey(course));
      if (selectedSection) {
        return {
          course: diagnosticCourse(course),
          stage: 'alternative-section',
          reasons: [{
            constraintId: 'ALTERNATIVE_SECTION_NOT_SELECTED',
            reason: `同一門課已選擇其他班次（section ${selectedSection.id}）`,
            conflictingCourse: diagnosticCourse(selectedSection),
          }],
        };
      }

      return {
        course: diagnosticCourse(course),
        stage: 'ranking',
        reasons: [{
          constraintId: 'RANKING_NOT_REACHED',
          reason: plan.totalCredits >= plan.maxCredits
            ? `方案已達學分上限 ${plan.maxCredits}，此候選未輪到處理`
            : `方案依 ${plan.stopWhen} 停止條件結束前，此候選未進入可排入結果`,
          conflictingCourse: null,
        }],
      };
    });
}

function buildGenerationDiagnostics(allPlans, prepared, candidateCourses) {
  const firstVariantBySchedule = new Map();
  return {
    topCandidateLimit: DIAGNOSTIC_TOP_CANDIDATES,
    candidatePoolSize: candidateCourses.length,
    variants: allPlans.map(plan => {
      const key = scheduleIdentityKey(plan);
      const duplicateOfVariantId = firstVariantBySchedule.get(key) ?? null;
      if (!duplicateOfVariantId) firstVariantBySchedule.set(key, plan.id);
      const scheduled = plan.schedule.map(diagnosticSelectedCourse);
      const unscheduled = plan.unscheduledCourses.map(diagnosticSelectedCourse);
      return {
        variantId: plan.id,
        title: plan.title,
        duplicateOfVariantId,
        totalCredits: plan.totalCredits,
        generationPolicy: plan.generationPolicy,
        stopWhen: plan.stopWhen,
        courseSet: {
          scheduled,
          unscheduled,
          all: [...scheduled, ...unscheduled],
        },
        watchedCourses: plan.watchedCourses.map(diagnosticSelectedCourse),
        decisionSteps: plan._generationDiagnostics?.decisionSteps ?? [],
        unselectedCourses: buildUnselectedCourseDiagnostics(
          plan, prepared, candidateCourses
        ),
      };
    }),
  };
}

// 塌縮原因的中文說法。warnings 是直接給使用者看的句子，不該把 `no-signal` 這種代碼印出去。
// 這份文案與 client/src/components/Schedule/PlanSwitcher.jsx 的 reasonText／detailText 對齊；
// 前後端不共用程式碼，所以各有一份——改其中一邊時兩邊都要改。
const COLLAPSE_REASON_TEXT = {
  'no-signal': '候選課缺少可區分的資料',
  'insufficient-difference': '無法在品質下限內換進、換出至少兩門課',
  'credit-parity-infeasible': '無法維持綜合方案的學分',
  'axis-threshold-infeasible': '無法達到主軸改善門檻',
  'hierarchy-parity-infeasible': '無法維持與綜合方案相同的本系／跨年級／系外課程結構',
  'graduation-category-infeasible': '無法維持綜合方案的選修／通識／系外門數',
  'rating-coverage-infeasible': '有評價的課不足，無法在維持評價涵蓋下提高主軸表現',
  'quality-floor': '換課後品質會低於綜合方案的 87%',
  'combined-constraints': '學分、品質、換課與主軸門檻無法同時滿足',
  'solver-time-limit': '單次求解時間不足',
  'solver-budget-exceeded': '求解時間已達本次上限',
  'solver-unavailable': '求解器目前無法使用',
  'same-course-combination': '排出來的課程組合與其他方案相同',
  'candidate-check-failed': '產生的候選未通過課表規則檢查',
  'selection-error': '方案挑選步驟發生錯誤',
  infeasible: '限制組合下沒有可行解',
};

// no-signal 太籠統時改用 detail 的說法——「已經做不到更好」和「資料分不出差別」是兩件事。
const COLLAPSE_DETAIL_TEXT = {
  'threshold-unreachable': '綜合方案已達目前課程資料可改善的界線，無法再產生有意義的主軸改善',
  'base-already-best-interest': '綜合方案已經是最符合你興趣的組合，再排一份只會是重複的課表',
};

// 這條主軸其實排得出合法方案，只是與已選的方案太像。文案要帶對方的名稱，所以是函式不是字串。
function describeTooSimilar(item) {
  const names = (item.conflictsWith || []).map(other => `「${other.title}」`).join('');
  return `與${names || '其他方案'}換課不到兩門，幾乎相同${names ? '；已保留整組差異較大的組合' : ''}`;
}

function describePlanCollapse(diversity) {
  if (!diversity || diversity.collapsed.length === 0) return null;
  const details = diversity.collapsed.map(item => {
    if (item.detail === 'too-similar-to-selected') return `${item.title}：${describeTooSimilar(item)}`;
    const text = COLLAPSE_DETAIL_TEXT[item.detail]
      || COLLAPSE_REASON_TEXT[item.reason]
      || COLLAPSE_REASON_TEXT['same-course-combination'];
    return `${item.title}：${text}`;
  }).join('；');
  return `${details}，因此未能保留為獨立方案。`
    + `目前提供 ${diversity.distinctPlans} 種方案。可競爭的課程共 ${diversity.competablePoolSize} 門；`
    + '系統已保留實際原因，沒有把標題或排序差異當成新方案。';
}

function uniquePlans(plans) {
  const seen = new Set();
  return plans.filter(plan => {
    const key = scheduleIdentityKey(plan);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function comparePlans(a, b) {
  if (a.success !== b.success) return a.success ? -1 : 1;
  const aMeetsMin = a.totalCredits >= a.minCredits ? 1 : 0;
  const bMeetsMin = b.totalCredits >= b.minCredits ? 1 : 0;
  if (aMeetsMin !== bMeetsMin) return bMeetsMin - aMeetsMin;
  const aSoftScore = Number.isFinite(a.combinedPlanScore)
    ? a.combinedPlanScore
    : a.preferenceScore;
  const bSoftScore = Number.isFinite(b.combinedPlanScore)
    ? b.combinedPlanScore
    : b.preferenceScore;
  if (Math.abs(aSoftScore - bSoftScore) > PREFERENCE_SCORE_EPSILON) {
    return bSoftScore - aSoftScore;
  }
  return b.totalCredits - a.totalCredits;
}

// 主軸可達範圍的容差：門檻與極值只差浮點誤差時視為可達。
const AXIS_BOUND_EPSILON = 1e-9;

// 取有限值的極值；沒有任何可用值（沒有固定課、沒有評價）時回傳 null。
function finiteBound(values, pick) {
  const finite = values.filter(Number.isFinite);
  return finite.length > 0 ? finite.reduce((best, value) => pick(best, value)) : null;
}

// 依序檢查訊號條件，回傳第一個不成立的原因；全部成立回傳 null。
function firstBlocker(checks) {
  const blocked = checks.find(([ok]) => !ok);
  return blocked ? blocked[1] : null;
}


function distinctNumericValues(values) {
  return new Set(values.filter(Number.isFinite).map(value => Number(value.toFixed(6)))).size;
}

// 匯出供單元測試驗證訊號判定；排課流程只在 generateMilpPlans() 內呼叫。
export function buildMilpAxes(inputs, basePlan, easyIntent, minGain = 0.02) {
  const summary = inputs.featureSummary || {};
  const archetypes = buildDiverseArchetypes(easyIntent.label);
  const interestValues = inputs.competitive.map(entry => entry.interestScore);
  const ratedEntries = inputs.competitive.filter(entry => entry.rated);
  const ratedValues = ratedEntries.map(entry => entry.easyScore);
  // 2026-09-20 使用者決定：評價數下限取 S₀ 的一半（至少 2 門）。要求替代方案的
  // 評價覆蓋率不低於 S₀ 會讓整條主軸直接無解，那不是資料沒有訊號。
  const minRated = Math.max(2, Math.ceil((basePlan.reviewCoverage?.rated || 0) / 2));
  // 主軸限制是「整份方案（固定課＋競爭課）的平均值 ≥／≤ 門檻」。平均值不可能高於
  // 池中的最大值、也不可能低於最小值，所以固定課的分數必須一起納入上下限，否則
  // 只看競爭課會把「其實做得到」誤判成 no-signal。門檻落在可達範圍外＝資料上不可能
  // 改善，回報 no-signal；有改善空間卻求不出解，才由求解後的診斷分類為
  // axis-threshold-infeasible／combined-constraints。
  const interestBound = finiteBound([...interestValues, summary.fixedInterestMax], Math.max);
  const easyUpperBound = finiteBound([...ratedValues, summary.fixedEasyMax], Math.max);
  const easyLowerBound = finiteBound([...ratedValues, summary.fixedEasyMin], Math.min);

  return archetypes.map(definition => {
    if (definition.archetype === 'interest') {
      const baseline = basePlan.preferenceBreakdown?.interest ?? 0;
      const threshold = Math.min(1, baseline + minGain);
      const blocked = firstBlocker([
        [Boolean(summary.hasInterestKeywords), 'no-interest-keywords'],
        [distinctNumericValues(interestValues) > 1, 'flat-scores'],
        [interestBound !== null && interestBound >= threshold - AXIS_BOUND_EPSILON, 'threshold-unreachable'],
      ]);
      return {
        ...definition, type: 'interest', signal: blocked === null,
        reason: blocked === null ? null : 'no-signal',
        detail: blocked,
        threshold,
        reachableBound: interestBound,
        fixedCount: summary.fixedCount || 0,
        fixedScoreSum: summary.fixedInterestSum || 0,
      };
    }
    if (definition.archetype === 'easy' || definition.archetype === 'challenge') {
      const baseline = basePlan.preferenceBreakdown?.easy;
      const challenge = definition.archetype === 'challenge';
      const hasBaseline = Number.isFinite(baseline);
      const threshold = hasBaseline
        ? (challenge ? Math.max(0, baseline - minGain) : Math.min(1, baseline + minGain))
        : null;
      const bound = challenge ? easyLowerBound : easyUpperBound;
      const reachable = hasBaseline && bound !== null && (challenge
        ? bound <= threshold + AXIS_BOUND_EPSILON
        : bound >= threshold - AXIS_BOUND_EPSILON);
      const blocked = firstBlocker([
        [hasBaseline, 'no-easiness-baseline'],
        [ratedEntries.length + (summary.fixedRatedCount || 0) >= minRated, 'insufficient-rating'],
        [distinctNumericValues(ratedValues) > 1, 'flat-scores'],
        [reachable, 'threshold-unreachable'],
      ]);
      return {
        ...definition, type: challenge ? 'challenge' : 'easy', signal: blocked === null,
        reason: blocked === null ? null : 'no-signal',
        detail: blocked,
        threshold,
        reachableBound: bound,
        minRated,
        fixedRatedCount: summary.fixedRatedCount || 0,
        fixedEasySum: summary.fixedEasySum || 0,
      };
    }
    const baseDays = basePlan.planMetrics?.usedDays ?? 0;
    const blocked = firstBlocker([
      [baseDays > 1, 'single-day'],
      [baseDays - 1 >= (summary.fixedDays || 0), 'fixed-days-blocked'],
    ]);
    return {
      ...definition, type: 'compact', signal: blocked === null,
      reason: blocked === null ? null : 'no-signal', detail: blocked,
      maxDays: Math.max(0, baseDays - 1),
    };
  });
}

function cloneMilpCourse(entry, variant, constraints) {
  const course = entry.course;
  const credits = Number(course.credits) || 0;
  const nonGraduationCategory = getNonGraduationCategory(course);
  const reason = `由「${variant.title}」的整體最佳化模型排入`;
  return {
    ...course,
    scheduleState: 'selected',
    reason,
    countsTowardGraduation: nonGraduationCategory === null,
    nonGraduationCategory,
    recommendationReason: buildRecommendationReason({
      course: { ...course, countsTowardGraduation: nonGraduationCategory === null, nonGraduationCategory },
      placementReason: reason,
      scoreComponents: entry.scoreComponents ?? null,
      scoringPolicy: variant.scoringPolicy,
      contentHits: collectContentPreferenceHits(course, constraints),
      interestHits: collectKeywordHits(course, constraints),
      selectedTagHits: collectSelectedTagHits(course, constraints),
      alternatives: { status: COMPETITION_STATUS.NOT_APPLICABLE_MILP, candidates: [] },
    }),
    _creditsForSummary: credits,
  };
}

function materializeMilpPlan(candidate, definition, inputs, constraints, prepared, preferenceProfile) {
  const scoringPolicy = resolveScoringPolicy(constraints);
  const plan = createEmptyPlan({
    id: definition.id,
    title: definition.title,
    description: definition.description,
    scoringPolicy: {
      ...scoringPolicy,
      archetype: definition.archetype,
      solver: {
        method: 'dinkelbach-milp',
        category: candidate.category,
        rawStatus: candidate.rawStatus,
        approximate: candidate.approximate,
      },
    },
    stopWhen: 'milp-optimized',
  }, constraints);

  plan.schedule = (inputs.fixedSchedule || []).map(course => ({ ...course }));
  plan.unscheduledCourses = (inputs.fixedUnscheduled || []).map(course => ({ ...course }));
  plan.watchedCourses = (inputs.basePlan.watchedCourses || []).map(course => ({ ...course }));
  plan.excludedCourses = [...prepared.exclusions];
  const chosen = candidate.selectedSections.map(entry => cloneMilpCourse(entry, definition, constraints));
  plan.schedule.push(...chosen.filter(course => getTimeBlocks(course).length > 0));
  plan.unscheduledCourses.push(...chosen.filter(course => getTimeBlocks(course).length === 0));
  plan.schedule.sort((left, right) => (
    Number(left.dayOfWeek) - Number(right.dayOfWeek)
    || Number(left.startPeriod) - Number(right.startPeriod)
    || Number(left.id) - Number(right.id)
  ));
  const selected = [...plan.schedule, ...plan.unscheduledCourses];
  plan.totalCredits = selected.reduce((sum, course) => sum + (Number(course.credits) || 0), 0);
  plan.graduationCredits = selected.reduce(
    (sum, course) => sum + (countsTowardGraduation(course) ? (Number(course.credits) || 0) : 0), 0
  );
  plan.nonGraduationCredits = plan.totalCredits - plan.graduationCredits;
  if (inputs.graduationPlanning?.enabled) {
    plan.graduationPlanning = {
      ...inputs.graduationPlanning,
      selected: graduationBucketSummary(plan, prepared.scope),
    };
  }
  plan.courseCount = selected.length;
  plan.success = true;
  plan.watchOnly = false;
  plan.warnings = candidate.approximate
    ? [`方案「${definition.title}」為近似解：${candidate.convergence.reason}`]
    : [];
  plan.warnings.push(...outsideElectiveWarnings(plan));
  delete plan.placedCourseKeys;

  const { score, breakdown } = evaluatePreference(plan, constraints, preferenceProfile);
  plan.preferenceScore = score;
  plan.preferenceBreakdown = breakdown;
  plan.reviewCoverage = buildReviewCoverage(plan);
  plan.planMetrics = computePlanMetrics(plan);
  const baseCodes = new Map((inputs.competitive || []).map(entry => [entry.courseKey, entry.course]));
  plan.comparisonToBaseline = {
    removed: candidate.distanceFromBase.removed.map(key => diagnosticCourse(baseCodes.get(key))),
    added: candidate.distanceFromBase.added.map(key => diagnosticCourse(baseCodes.get(key))),
    hammingDistance: candidate.distanceFromBase.hammingDistance,
    replacementDistance: candidate.distanceFromBase.replacementDistance,
    utility: candidate.utility,
    baselineUtility: candidate.baselineUtility,
    qualityRetention: candidate.qualityRetention,
    axisValue: breakdown[definition.archetype === 'challenge' ? 'easy' : definition.archetype] ?? null,
    usedDays: plan.planMetrics.usedDays,
    bindingConstraints: candidate.bindingConstraints,
  };
  plan.milpSolver = {
    method: 'dinkelbach-milp', category: candidate.category, rawStatus: candidate.rawStatus,
    approximate: candidate.approximate, convergence: candidate.convergence, trace: candidate.trace,
  };
  return plan;
}

// 穩定的候選識別值：課號集合＋班次 ID 集合。同課號集合、不同班次的候選也分得出來，
// 而且不依賴候選在陣列中的位置。
function milpCandidateId(candidate) {
  const keys = [...candidate.selectedKeys].map(String).sort();
  const sections = (candidate.selectedSections || [])
    .map(entry => Number(entry.course?.id)).sort((left, right) => left - right);
  return `${keys.join(',')}|${sections.join(',')}`;
}

function generateMilpPlans(basePlan, inputs, constraints, prepared, preferenceProfile, easyIntent, runtimeOptions) {
  const definitions = buildDiverseArchetypes(easyIntent.label);
  if (runtimeOptions.planSet === 'primary-only') {
    return { plans: [], axes: [], status: 'primary-only' };
  }
  const runtime = runtimeOptions.highsRuntime ?? configuredHighsRuntime;
  if (!runtime) return {
    plans: [], axes: [], status: 'solver-unavailable',
    collapseReasons: definitions.map(axis => ({
      archetype: axis.archetype, reason: 'solver-unavailable',
    })),
  };
  const axes = buildMilpAxes(inputs, basePlan, easyIntent, runtimeOptions.axisMinGain ?? 0.02);
  const solved = generateDiverseCandidates(inputs, {
    axes,
    options: runtimeOptions.diverseSolverOptions,
    solve: (model, options) => solveLpTextSync(runtime, model.lpText, model.columnNames, options),
  });
  // 測試接縫：讓測試在「求解之後、檢查與挑選之前」改寫候選，用來重現求解器不容易
  // 剛好產生的情況（兩條主軸太像、候選不通過檢查）。正式路徑不傳這個選項。
  const generated = typeof runtimeOptions.diverseCandidatesHook === 'function'
    ? (runtimeOptions.diverseCandidatesHook(solved) ?? solved)
    : solved;

  // 任務 2：先逐候選做單一方案檢查（與挑選順序無關），再把通過的候選一次交給選擇器。
  // 舊做法依主軸順序累積選取，兩條主軸的候選太像時永遠捨棄排在後面的那條。
  const checkedByArchetype = new Map();
  const rejectedCandidates = [];
  for (const axisResult of generated.axes) {
    if (axisResult.status === 'no-signal') continue;
    const definition = axes.find(axis => axis.archetype === axisResult.archetype);
    const valid = new Map();
    for (const candidate of axisResult.candidates) {
      const candidateId = milpCandidateId(candidate);
      if (valid.has(candidateId)) continue;
      const plan = materializeMilpPlan(
        candidate, definition, inputs, constraints, prepared, preferenceProfile
      );
      const courses = [...plan.schedule, ...plan.unscheduledCourses];
      const validator = validateScheduleAgainstConstraints(courses, constraints, {
        excludedCourses: plan.excludedCourses,
      });
      const modelCheck = checkMilpPlan(courses, inputs, {
        creditTarget: basePlan.totalCredits,
        hierarchyTargets: generated.hierarchyTargets,
      });
      plan.milpChecks = { validator, model: modelCheck };
      if (!validator.valid) {
        rejectedCandidates.push({ archetype: axisResult.archetype, stage: 'validator' });
      } else if (!modelCheck.valid) {
        rejectedCandidates.push({ archetype: axisResult.archetype, stage: 'model-check' });
      } else {
        valid.set(candidateId, {
          candidateId, selectedKeys: candidate.selectedKeys, ratio: candidate.ratio, plan,
        });
      }
    }
    checkedByArchetype.set(axisResult.archetype, valid);
  }

  // D_bin 的分母是不重複的競爭課號數：`inputs.competitive` 按班次列，同課號多班次在 MILP
  // 裡是同一個 z_k，用 `.length` 會讓多開班的課把 D_bin 稀釋。
  const b = new Set((inputs.competitive || []).map(entry => entry.courseKey)).size;
  const selectionStartedAt = performance.now();
  let selection;
  let selectionError = null;
  try {
    selection = selectDiverseSubset({
      baseSelection: generated.baseSelection || new Set(),
      axes: [...checkedByArchetype.entries()].map(([archetype, valid]) => ({
        archetype, candidates: [...valid.values()],
      })),
      b,
    });
  } catch (error) {
    // 選擇器的契約被違反時退回只有 S₀，不讓整個排課請求失敗；原因留在診斷裡。
    selectionError = error.message;
    selection = {
      chosen: [], dropped: [], objective: { planCount: 1, dBin: null, pairwiseHammingSum: 0 },
      b, evaluated: 0, feasible: 0, method: SUBSET_SELECTION_METHOD,
    };
  }
  const selectedPlans = selection.chosen.map(item => (
    checkedByArchetype.get(item.archetype).get(item.candidateId).plan
  ));
  const chosenArchetypes = new Set(selection.chosen.map(item => item.archetype));
  const droppedByArchetype = new Map(selection.dropped.map(item => [item.archetype, item]));

  const collapseReasons = [];
  for (const axisResult of generated.axes) {
    const { archetype } = axisResult;
    if (chosenArchetypes.has(archetype)) continue;
    if (axisResult.status === 'no-signal') {
      collapseReasons.push({ archetype, reason: 'no-signal', detail: axisResult.detail ?? null });
      continue;
    }
    if (axisResult.candidates.length === 0) {
      collapseReasons.push({
        archetype, reason: axisResult.reason || axisResult.status || 'insufficient-difference',
      });
      continue;
    }
    const dropped = droppedByArchetype.get(archetype);
    if (dropped) {
      // 這條主軸有合法方案，只是與已選組合太像——不是「求解不出換兩門課的方案」。
      collapseReasons.push({
        archetype, reason: 'insufficient-difference',
        detail: 'too-similar-to-selected', conflictsWith: dropped.conflictsWith,
      });
      continue;
    }
    if (selectionError) {
      collapseReasons.push({ archetype, reason: 'selection-error' });
      continue;
    }
    // 求解器給了候選，但沒有一個通過單一方案檢查。不能說成「與其他方案太像」。
    const stages = new Set(rejectedCandidates
      .filter(item => item.archetype === archetype).map(item => item.stage));
    collapseReasons.push({
      archetype, reason: 'candidate-check-failed',
      detail: stages.size > 1 ? 'mixed'
        : stages.has('validator') ? 'validator-rejected' : 'model-check-rejected',
    });
  }
  return {
    ...generated,
    plans: selectedPlans,
    collapseReasons,
    baseVariant: { id: basePlan.id, title: basePlan.title },
    subsetSelection: {
      method: selection.method,
      objective: selection.objective,
      b: selection.b,
      evaluated: selection.evaluated,
      feasible: selection.feasible,
      elapsedMs: Number((performance.now() - selectionStartedAt).toFixed(3)),
      rejectedCandidates,
      ...(selectionError ? { error: selectionError } : {}),
    },
  };
}

// roadmap #21：無解時的結構化 conflict set，取代「只回傳第一個錯誤字串」。
// 走訪所有方案的 excludedCourses，依 constraintId + 相關課程 id 去重，
// 附加於既有的 message／warnings 之外，**不取代它們**——舊呼叫端只讀
// message／warnings 仍能得到跟改動前一樣的內容。沒有 constraintId 的排除項
// （少數尚未標記的邊界情況）不強行歸類，直接略過。
function buildConflictSet(plans) {
  const seen = new Set();
  const conflictSet = [];

  for (const plan of plans) {
    for (const item of plan.excludedCourses) {
      const constraintId = item.constraintId;
      if (!constraintId || !item.course) continue;
      const key = `${constraintId}:${item.course.id}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const def = CONSTRAINTS[constraintId];
      // roadmap #15：共同必修排除項帶 pairedCourse 時，一併列出兩門課；
      // 既有排除項從不設定這個欄位，維持原本的單一課程陣列，向下相容。
      const courses = item.pairedCourse
        ? [{ id: item.course.id, name: item.course.name }, { id: item.pairedCourse.id, name: item.pairedCourse.name }]
        : [{ id: item.course.id, name: item.course.name }];
      conflictSet.push({
        constraintId,
        severity: 'hard',
        relaxable: def?.relaxable ?? null,
        source: def?.source ?? null,
        courses,
        reason: item.reason,
      });
    }
  }

  return conflictSet;
}

// roadmap #21：opt-in 放寬階梯。**獨立於**必修對時段偏好的無條件豁免
// （見 hardConstraintReason() 的 skipTimePreferences）——那個豁免永遠生效、
// 不需要任何旗標；這裡處理的是「方案的選修側因為時段偏好排掉太多候選、
// 導致湊不到學分下限或選修排不出來」，只在使用者明確開啟
// `constraints.allowRelaxation` 時才會動作，而且一定會透過 relaxedConstraints
// 與 warnings 揭露，不做靜默改動——比照 ADR-006／009／010「絕不悄悄假設」
// 的一貫原則。
//
// 放寬順序讀取使用者提供的 `constraints.timePreferencePriority`（constraintId
// 陣列），未提供時退回 schema 的 DEFAULT_TIME_PREFERENCE_PRIORITY。只有
// `relaxable:true` 且有對應 `flag` 的條目會真的被放寬——`BLOCKED_PERIODS`
// 沒有 `relaxable:true`，就算被塞進 timePreferencePriority 也只會被忽略，
// 結構上不可能被放寬，不是靠執行期判斷擋掉。
function tryRelaxationLadder(prepared, constraints, variant, runtimeOptions = {}) {
  const order = Array.isArray(constraints.timePreferencePriority)
    && constraints.timePreferencePriority.length > 0
    ? constraints.timePreferencePriority
    : DEFAULT_TIME_PREFERENCE_PRIORITY;

  let relaxedFlags = constraints;
  const relaxedConstraints = [];

  // Roadmap #24：使用者這次語氣強硬指名不可放寬的偏好，即使 allowRelaxation
  // 為 true 也跳過。`constraintSchema.js` 的預設分類完全不動——那是「這個限制
  // 本質上可不可以放寬」，這裡處理的是「這一次使用者允不允許」。
  const nonNegotiable = new Set(constraints.nonNegotiablePreferenceIds || []);

  for (const constraintId of order) {
    const def = CONSTRAINTS[constraintId];
    if (!def || !def.relaxable || !def.flag) continue;
    if (nonNegotiable.has(constraintId)) continue;

    // 既有時段偏好是布林；avoidInstructors 是清單。放寬時必須保留型別，
    // 否則下游的 pickList / schema 契約會收到 false。
    const relaxedValue = Array.isArray(relaxedFlags[def.flag]) ? [] : false;
    relaxedFlags = { ...relaxedFlags, [def.flag]: relaxedValue };
    relaxedConstraints.push({
      constraintId,
      reason: `已放寬「${def.label}」限制以產生可行課表`,
      order: relaxedConstraints.length + 1,
    });

    const plan = buildPlan(prepared, relaxedFlags, variant, {
      tagInterestContext: runtimeOptions.tagInterestContext,
      tagInterestMode: runtimeOptions.tagInterestContext?.mode,
      activeInterestContexts: activeInterestContextsOf(runtimeOptions),
      externalInterestReservation: runtimeOptions.externalInterestReservation,
    });
    if (plan.success) {
      return { plan, relaxedFlags, relaxedConstraints };
    }
  }

  return null;
}


// 把避開規則的執行結果整理成前端要的形狀。
//
// **每一筆一定要帶 `status`**：必修衝突時課程其實還在課表裡，若照樣列成「已避開」，
// 畫面會說「本次重排會避開 X」而 X 就在旁邊的課表上——那是系統自己說謊。
function reportSessionAvoidances(rules = []) {
  return rules.map(rule => {
    let message = null;
    if (rule.status === 'protected-conflict') {
      const detail = rule.protectedCourses.map(item => `「${item.name}」${item.reason}`).join('、');
      message = `未套用：${detail}，仍保留在課表中。請決定要保留必修，還是取消這項避開條件。`;
    } else if (rule.status === 'not-found') {
      message = '未套用：這次的候選課程裡找不到對應的課。';
    }
    return {
      sectionId: rule.sectionId,
      reason: rule.reason,
      scope: rule.scope,
      pendingReason: rule.pendingReason,
      status: rule.status,
      message,
    };
  });
}

export function generateSchedule(candidateCourses, rawConstraints = {}, runtimeOptions = {}) {
  // 封鎖時段在此統一正規化，而不是要求每個呼叫端各自處理。
  // 使用者偏好可能存成時間字串（例如 ["08:00"]），未轉換時 bp.day 為 undefined，
  // 比對會靜默跳過而讓設定完全失效——這正是 D2 的缺陷。
  // 由呼叫端負責轉換等於每新增一條呼叫路徑就多一次踩坑的機會。
  const constraints = {
    ...rawConstraints,
    blockedPeriods: normalizeBlockedPeriods(rawConstraints.blockedPeriods),
  };

  // 接線是否正常的訊號，與是否成功排出課表無關，因此在所有回傳路徑都帶上。
  const reviewDataLoaded = Array.isArray(constraints.courseReviews) && constraints.courseReviews.length > 0;
  const tagInterestContext = runtimeOptions.tagInterestContext ?? null;
  const tagInterestMode = tagInterestContext?.mode ?? 'off';
  const tagInterestPlanAlpha = runtimeOptions.tagInterestPlanAlpha
    ?? DEFAULT_TAG_INTEREST_PLAN_ALPHA;
  const tagInterestShadowStats = createTagInterestShadowStats(tagInterestContext);
  // 階段 6、7：s_vec 與 s_cf 的 shadow 各自記錄，不互相影響、也不影響實際排序。
  const interestShadows = [
    ['vectorInterestShadowStats', runtimeOptions.vectorInterestContext],
    ['cfInterestShadowStats', runtimeOptions.cfInterestContext],
  ].map(([name, context]) => ({
    name, context, stats: createVectorInterestShadowStats(context ?? null, tagInterestContext),
  })).filter(shadow => shadow.stats);
  const activeInterestContexts = activeInterestContextsOf(runtimeOptions);
  const applyPlanInterest = (plan, context, planConstraints, scope, alphaPlan) => applyPlanActiveInterest(
    applyPlanTagInterest(plan, context, planConstraints, scope, alphaPlan), activeInterestContexts, planConstraints, scope
  );
  const attachInterestShadows = result => interestShadows.reduce(
    (current, shadow) => attachVectorInterestShadowStats(current, shadow.stats, shadow.name), result
  );

  if (!Array.isArray(candidateCourses) || candidateCourses.length === 0) {
    const unmetRequirements = [{
      type: 'required-course',
      courseIds: [],
      constraintIds: [],
      reason: '沒有可用的候選課程資料',
      adjustable: true,
    }];
    return {
      success: false,
      schedule: [],
      plans: [],
      totalCredits: 0,
      graduationCredits: 0,
      nonGraduationCredits: 0,
      courseCount: 0,
      excludedCourses: [],
      // 連候選課程都沒有，避開規則根本沒有機會執行，因此不回報任何結果——
      // 回 `not-found` 會讓使用者以為是他移除的課消失了，其實是資料源掛了。
      appliedSessionAvoidances: [],
      watchedCourses: [],
      unscheduledCourses: [],
      draftSchedule: [],
      draftUnscheduledCourses: [],
      isDraft: false,
      unmetRequirements,
      clarification: buildClarification('data-insufficient', unmetRequirements, []),
      solver: {
        status: 'data-insufficient',
        repairAttempted: false,
        resultSource: 'none',
        fallbackUsed: false,
        timeoutMs: runtimeOptions.timeoutMs ?? DEFAULT_SOLVER_TIMEOUT_MS,
        elapsedMs: 0,
        nodesVisited: 0,
        prunedNodes: 0,
        seed: runtimeOptions.seed ?? DEFAULT_SOLVER_SEED,
        baseline: null,
        improved: false,
        optimizationComplete: true,
      },
      warnings: ['沒有可用的候選課程'],
      reviewDataLoaded,
      message: '找不到符合條件的候選課程，請調整搜尋條件或偏好設定。',
    };
  }

  const preferenceProfile = buildPreferenceProfile(constraints);
  // roadmap #5B：權重可能為負（挑戰難課），`> 0` 會把「明確表態要挑戰難課」
  // 誤判成「沒表達偏好」——判定改用絕對值，正負都算「有表達」。
  const hasExpressedPreference = scheduleOptionRankingCount(constraints.scheduleOptions) > 0 || Object.values(preferenceProfile)
    .some(weight => Number.isFinite(weight) && Math.abs(weight) > 0);

  // roadmap #5B：附加式的可觀察欄位，讓「學到的權重是否真的套用」不必解讀
  // `preferenceProfile` 的數值就能直接讀出來——供瀏覽器驗收與測試使用。
  const easyIntent = resolveEasyDirection(constraints);
  const preferenceProfileSource = {
    learnedApplied: Boolean(constraints.learnedPreference?.applied),
    reason: constraints.learnedPreference?.reason ?? 'absent',
    modelVersion: constraints.learnedPreference?.modelVersion ?? null,
    computedAt: constraints.learnedPreference?.computedAt ?? null,
    boosts: constraints.learnedPreference?.boosts ?? null,
    easyDirection: easyIntent.label,
  };

  // 評價索引與母體先驗對五個方案完全相同，在此做一次。母體先驗刻意由
  // **傳進來的全部評價**計算，不是候選池——否則同一門課在不同搜尋條件下
  // 會得到不同的收縮後涼度，那就是漂移。
  const reviewIndex = buildReviewIndex(constraints.courseReviews);
  const reviewPrior = buildReviewPrior(reviewIndex);

  // 類別解析（核心選修／系外選修／修課路徑）與系外選修認列條件對所有方案相同，
  // 在此做一次後共用。
  const prepared = prepareCandidates(
    candidateCourses,
    buildStudentScope(constraints),
    collectExplicitCourseIds(constraints),
    { index: reviewIndex, prior: reviewPrior },
    constraints
  );
  const excludedCourseIds = new Set(prepared.exclusions
    .filter(item => item.constraintId === 'USER_EXCLUDED_COURSE')
    .map(item => Number(item.course.id)));
  if (excludedCourseIds.size > 0) {
    for (const field of ['selectedCourseIds', 'mustTakeCourseIds', 'mustTakeCourses']) {
      constraints[field] = toArray(constraints[field]).filter(id => !excludedCourseIds.has(Number(id)));
    }
  }

  const scoringPolicy = resolveScoringPolicy(constraints);
  const strategies = buildPlanStrategies(scoringPolicy);
  const includePlanDiagnostics = runtimeOptions.includePlanDiagnostics === true;
  const needMipInputs = runtimeOptions.includeMipInputs === true
    || runtimeOptions.planSet !== 'primary-only';
  let allVariantPlans = strategies
    .map(variant => {
      const plan = buildPlan(prepared, constraints, variant, {
        includeDiagnostics: includePlanDiagnostics,
        includeMipInputs: needMipInputs,
        tagInterestContext,
        tagInterestMode,
        tagInterestShadowStats,
        interestShadows,
        activeInterestContexts,
        externalInterestReservation: runtimeOptions.externalInterestReservation,
      });
      const { score, breakdown } = evaluatePreference(plan, constraints, preferenceProfile);
      plan.preferenceScore = score;
      plan.preferenceBreakdown = breakdown;
      plan.reviewCoverage = buildReviewCoverage(plan);
      // roadmap #27：比較用的指標必須在這裡算完，前端只負責呈現。
      plan.planMetrics = computePlanMetrics(plan);
      return applyPlanInterest(
        plan, tagInterestContext, constraints, prepared.scope, tagInterestPlanAlpha
      );
    })
    .sort(comparePlans);

  let plans = uniquePlans(allVariantPlans);
  const basePlan = allVariantPlans.find(plan => plan.id === strategies[0].id) ?? plans[0];
  const mipInputs = basePlan?._mipInputs ? { ...basePlan._mipInputs, basePlan } : null;
  const milpGeneration = mipInputs
    ? generateMilpPlans(
      basePlan, mipInputs, constraints, prepared, preferenceProfile, easyIntent, runtimeOptions
    )
    : { plans: [], axes: [], status: 'data-insufficient', collapseReasons: [] };
  if (milpGeneration.plans?.length > 0) {
    milpGeneration.plans.forEach(plan => applyPlanInterest(
      plan, tagInterestContext, constraints, prepared.scope, tagInterestPlanAlpha
    ));
    allVariantPlans = [...allVariantPlans, ...milpGeneration.plans];
    plans = uniquePlans(allVariantPlans).sort(comparePlans);
  }
  // roadmap #10：方案數少於 variant 數時要說出**為什麼**，不能讓使用者以為
  // 系統只想得出這幾種。原因有兩類且處置完全不同：候選池太小（等 #13C 的
  // 適用對象規則）與某個 variant 沒有可用訊號（資料缺口）。
  // roadmap #27：同一份資料另外以 `planDiversity` 結構化回傳給前端。
  const planDiversity = buildPlanDiversity(
    allVariantPlans,
    plans,
    prepared,
    runtimeOptions.planSet === 'primary-only' ? null : milpGeneration,
    { baseInterestCoverage: basePlan ? getInterestCoverage(basePlan, constraints) : 0 }
  );
  const generationDiagnostics = includePlanDiagnostics
    ? buildGenerationDiagnostics(allVariantPlans, prepared, candidateCourses)
    : null;
  const collapsedVariantWarning = describePlanCollapse(planDiversity);

  const satisfiesCustomTargets = plan => plan?.success && validateScheduleAgainstConstraints(
    scheduledCourses(plan), constraints, { excludedCourses: plan.excludedCourses }
  ).valid;
  const hasCustomTargets = Boolean(constraints.scheduleOptions?.categoryQuotas?.length)
    || Number.isInteger(constraints.scheduleOptions?.minCredits);
  const baselinePrimary = hasCustomTargets ? (plans.find(satisfiesCustomTargets) ?? basePlan) : basePlan;
  const baselineCheck = baselinePrimary?.success
    ? validateScheduleAgainstConstraints(
      [...baselinePrimary.schedule, ...baselinePrimary.unscheduledCourses],
      constraints,
      { excludedCourses: baselinePrimary.excludedCourses }
    )
    : { valid: false, violations: [] };
  const baseline = baselinePrimary ? {
    success: baselinePrimary.success && baselineCheck.valid,
    meetsMinCredits: baselinePrimary.totalCredits >= baselinePrimary.minCredits,
    totalCredits: baselinePrimary.totalCredits,
    preferenceScore: baselinePrimary.preferenceScore,
  } : null;

  let repair = null;
  // 畢業配額啟用時，學分不足代表該類別沒有可排候選；不能再讓通用 repair 用額外
  // 本系選修把最低學分補滿，否則會直接推翻本次功能的核心限制。硬限制失敗仍可 repair。
  const quotaLimitedButValid = Boolean(
    constraints.graduationPlanning?.enabled
    && baselinePrimary?.success
    && baselineCheck.valid
  );
  if (!quotaLimitedButValid && shouldAttemptRepair(baselinePrimary, baselineCheck, runtimeOptions)) {
    repair = runRepair(prepared, constraints, preferenceProfile, plans, runtimeOptions);
    repair.solver.baseline = baseline;
    if (repair.plan) {
      applyPlanInterest(
        repair.plan, tagInterestContext, constraints, prepared.scope, tagInterestPlanAlpha
      );
      plans = uniquePlans([repair.plan, ...plans]).sort(comparePlans);
    } else if (baselinePrimary?.success && baselineCheck.valid) {
      repair.solver.resultSource = 'greedy';
      repair.solver.fallbackUsed = true;
      repair.draftSchedule = [];
      repair.draftUnscheduledCourses = [];
      repair.unmetRequirements = baselinePrimary.totalCredits < baselinePrimary.minCredits ? [{
        type: 'credit-floor',
        courseIds: [],
        constraintIds: ['CREDIT_FLOOR'],
        reason: `目前 ${baselinePrimary.totalCredits} 學分，低於最低目標 ${baselinePrimary.minCredits} 學分`,
        adjustable: true,
      }] : [];
      repair.clarification = buildClarification(
        repair.solver.status, repair.unmetRequirements, repair.conflictSet
      );
    }
  }

  updatePlanTagInterestShadowStats(
    plans, tagInterestContext, constraints, prepared.scope,
    tagInterestPlanAlpha, tagInterestShadowStats
  );
  for (const shadow of interestShadows) {
    updatePlanVectorInterestShadowStats(plans, shadow.context, constraints, prepared.scope, shadow.stats);
  }
  if (hasCustomTargets) {
    const eligiblePlans = plans.filter(satisfiesCustomTargets);
    if (eligiblePlans.length) plans = eligiblePlans;
  }
  let primary = plans[0];
  const solver = repair?.solver || {
    status: primary?.success && baselineCheck.valid ? 'solved' : 'infeasible',
    repairAttempted: false,
    resultSource: primary?.success && baselineCheck.valid ? 'greedy' : 'none',
    fallbackUsed: false,
    timeoutMs: runtimeOptions.timeoutMs ?? DEFAULT_SOLVER_TIMEOUT_MS,
    elapsedMs: 0,
    nodesVisited: 0,
    prunedNodes: 0,
    seed: runtimeOptions.seed ?? DEFAULT_SOLVER_SEED,
    baseline,
    improved: false,
    optimizationComplete: true,
  };

  if (repair?.plan) {
    solver.resultSource = primary?.id === REPAIR_VARIANT.id ? 'repair' : 'greedy';
    solver.improved = primary?.id === REPAIR_VARIANT.id;
  }
  const draftSchedule = repair?.draftSchedule || [];
  const draftUnscheduledCourses = repair?.draftUnscheduledCourses || [];
  const optionRequirements = repair?.plan ? [] : (baselineCheck.violations ?? [])
    .filter(({ constraintId }) => ['CATEGORY_QUOTA', 'CREDIT_TARGET', 'SCHEDULE_OPTION'].includes(constraintId))
    .map(({ constraintId, reason, courses }) => ({
      type: 'schedule-option', courseIds: courses.map(course => course.id),
      constraintIds: [constraintId], reason, adjustable: true,
    }));
  const unmetRequirements = [...(repair?.unmetRequirements ?? []), ...prepared.avoidedRequirements, ...optionRequirements];
  const clarification = prepared.avoidedRequirements.length === 0 && repair?.clarification
    ? repair.clarification
    : buildClarification(solver.status, unmetRequirements, repair?.conflictSet || []);

  if (!primary || !primary.success || (repair && !repair.plan && !baselineCheck.valid)) {
    // roadmap #21：opt-in 放寬階梯，預設不啟用（constraints.allowRelaxation
    // 未設定或為 false 時，以下整段不會執行，行為與改動前完全相同）。
    if (constraints.allowRelaxation) {
      const requiredFirstVariant = strategies[0];
      const relaxed = tryRelaxationLadder(prepared, constraints, requiredFirstVariant, runtimeOptions);

      if (relaxed && validateScheduleAgainstConstraints(scheduledCourses(relaxed.plan), relaxed.relaxedFlags, {
        excludedCourses: relaxed.plan.excludedCourses,
      }).valid) {
        const { score, breakdown } = evaluatePreference(
          relaxed.plan, relaxed.relaxedFlags, buildPreferenceProfile(relaxed.relaxedFlags)
        );
        relaxed.plan.preferenceScore = score;
        relaxed.plan.preferenceBreakdown = breakdown;
        relaxed.plan.reviewCoverage = buildReviewCoverage(relaxed.plan);
        // roadmap #27：放寬後的方案同樣會進 `plans`，指標不能缺。
        relaxed.plan.planMetrics = computePlanMetrics(relaxed.plan);
        applyPlanInterest(
          relaxed.plan, tagInterestContext, constraints, prepared.scope, tagInterestPlanAlpha
        );

        const relaxedWarnings = [...new Set([
          ...relaxed.plan.warnings,
          ...relaxed.relaxedConstraints.map(r => r.reason),
        ])];

        const relaxedPlans = uniquePlans([relaxed.plan, ...plans]);
        if (
          tagInterestContext?.mode === 'active'
          && tagInterestContext.profileSource !== 'unavailable'
        ) {
          relaxedPlans.forEach(plan => applyPlanInterest(
            plan, tagInterestContext, constraints, prepared.scope, tagInterestPlanAlpha
          ));
          relaxedPlans.sort(comparePlans);
        }
        updatePlanTagInterestShadowStats(
          relaxedPlans, tagInterestContext, constraints, prepared.scope,
          tagInterestPlanAlpha, tagInterestShadowStats
        );
        const relaxedResult = {
          success: true,
          watchOnly: relaxed.plan.watchOnly,
          schedule: relaxed.plan.schedule,
          plans: relaxedPlans,
          recommendedPlanId: relaxed.plan.id,
          displayOrder: relaxedPlans.map(plan => plan.id),
          totalCredits: relaxed.plan.totalCredits,
          graduationCredits: relaxed.plan.graduationCredits,
          nonGraduationCredits: relaxed.plan.nonGraduationCredits,
          courseCount: relaxed.plan.courseCount,
          excludedCourses: relaxed.plan.excludedCourses,
          watchedCourses: relaxed.plan.watchedCourses,
          unscheduledCourses: relaxed.plan.unscheduledCourses,
          warnings: relaxedWarnings,
          relaxedConstraints: relaxed.relaxedConstraints,
          draftSchedule: [],
          draftUnscheduledCourses: [],
          isDraft: false,
          unmetRequirements: prepared.avoidedRequirements,
          clarification: buildClarification('solved', [], []),
          solver: {
            ...solver,
            status: 'solved',
            resultSource: 'greedy',
            fallbackUsed: solver.repairAttempted,
          },
          preferenceProfile,
          preferenceProfileSource,
          hasExpressedPreference,
          reviewDataLoaded,
          ...(generationDiagnostics ? { generationDiagnostics } : {}),
          message: `已放寬部分時段偏好以產生可行課表：${relaxed.plan.schedule.length} 門課，`
            + `共 ${relaxed.plan.totalCredits} 學分。`,
        };
        return attachInterestShadows(attachTagInterestShadowStats(relaxedResult, tagInterestShadowStats));
      }
    }

    const warnings = plans.flatMap(plan => [...plan.failures, ...plan.warnings]);
    return {
      success: false,
      schedule: [],
      plans,
      planDiversity,
      totalCredits: 0,
      graduationCredits: 0,
      nonGraduationCredits: 0,
      courseCount: 0,
      excludedCourses: primary?.excludedCourses || [],
      appliedSessionAvoidances: reportSessionAvoidances(prepared.sessionAvoidanceRules),
      // 失敗時仍要帶回關注課程，否則使用者標記的關注會從畫面上消失。
      watchedCourses: primary?.watchedCourses || [],
      unscheduledCourses: primary?.unscheduledCourses || [],
      draftSchedule,
      draftUnscheduledCourses,
      isDraft: draftSchedule.length > 0 || draftUnscheduledCourses.length > 0,
      unmetRequirements,
      clarification,
      solver,
      warnings,
      // roadmap #21：結構化 conflict set，附加於 message／warnings 之外，
      // 不取代它們——舊呼叫端只讀 message／warnings 仍得到跟改動前一樣的內容。
      conflictSet: repair?.conflictSet || buildConflictSet(plans),
      reviewDataLoaded,
      ...(generationDiagnostics ? { generationDiagnostics } : {}),
      message: warnings[0] || '無法產生符合限制的課表。',
    };
  }

  // roadmap #21：內部自我檢查，落實驗收標準「所有成功方案經 validator 驗證
  // hard constraint violation 為 0」——不是口頭宣稱，是每次成功回應前實際
  // 執行一次獨立於方案產生器的檢查。理論上不該觸發（上游已經排除過），
  // 若真的觸發，寧可誠實回報失敗，也不要悄悄送出一份實際上不合法的課表。
  //
  // 必須連同 unscheduledCourses 一起檢查：尚未排定時間的必要課程（例如
  // 論文、班級活動）依設計會排入 `unscheduledCourses` 而非 `schedule`
  // （見 `addCourseToPlan()` 的說明），只查 `schedule` 會讓
  // REQUIRED_COURSE_COVERAGE 對這類課程誤判為缺漏。
  const selfCheck = validateScheduleAgainstConstraints(
    [...primary.schedule, ...primary.unscheduledCourses],
    constraints,
    { excludedCourses: primary.excludedCourses }
  );
  if (!selfCheck.valid) {
    return {
      success: false,
      schedule: [],
      plans,
      planDiversity,
      totalCredits: 0,
      graduationCredits: 0,
      nonGraduationCredits: 0,
      courseCount: 0,
      excludedCourses: primary.excludedCourses,
      appliedSessionAvoidances: reportSessionAvoidances(prepared.sessionAvoidanceRules),
      watchedCourses: primary.watchedCourses,
      unscheduledCourses: primary.unscheduledCourses,
      draftSchedule: primary.schedule,
      draftUnscheduledCourses: primary.unscheduledCourses,
      isDraft: true,
      unmetRequirements: unmetRequirements.length > 0 ? unmetRequirements : [{
        type: 'required-course',
        courseIds: [],
        constraintIds: selfCheck.violations.map(v => v.constraintId),
        reason: '主推方案未通過完整硬性限制驗證',
        adjustable: false,
      }],
      clarification: buildClarification(
        'infeasible',
        unmetRequirements,
        selfCheck.violations
      ),
      solver: { ...solver, status: 'infeasible', resultSource: 'none' },
      warnings: [
        '內部一致性檢查失敗：主推方案未通過完整硬性限制驗證，已中止並回報，而非送出不合法的課表。',
        ...selfCheck.violations.map(v => v.reason),
      ],
      conflictSet: selfCheck.violations,
      reviewDataLoaded,
      ...(generationDiagnostics ? { generationDiagnostics } : {}),
      message: '內部一致性檢查失敗，請回報此問題。',
    };
  }

  const allWarnings = [...new Set(plans.flatMap(plan => plan.warnings))];
  if (collapsedVariantWarning) allWarnings.push(collapsedVariantWarning);
  if (milpGeneration.status === 'solver-unavailable') {
    allWarnings.push('多方案求解器尚未就緒，本次只提供綜合方案。');
  }
  if (!hasExpressedPreference) {
    allWarnings.push('未設定興趣關鍵字、集中排課或涼課／挑戰難課偏好，主推方案改以總學分決定，個人化程度有限。');
  }

  // roadmap #5B：兩個難度標籤同時勾選時，`preferenceProfile.easy` 已在
  // `buildPreferenceProfile()` 被歸零（未表態），但那件事本身值得讓使用者
  // 知道——沉默地忽略其中一個標籤，跟沉默地丟掉使用者存過的資料是同一類問題。
  if (easyIntent.label === EASY_DIRECTION.CONTRADICTORY) {
    allWarnings.push(
      '你同時勾選了「涼課優先」與「挑戰難課」，兩者方向相反，'
      + '本次排課的涼課／挑戰難課偏好視為未表態；請在偏好設定裡只保留其中一項。'
    );
  }

  // 評價相關的誠實性警告。第一條不受偏好限制——沒有取得評價資料是接線壞掉的
  // 訊號，必須大聲；專案已被「兩邊恆空、已修排除數月未生效」教訓過
  // （見 `constraintService.js` 的 courseHistory 註解），同樣的靜默失效不能再發生。
  //
  // roadmap #5B：`easy === 1` 改成 `!== 0`——權重現在可能是負值（挑戰難課）
  // 或帶學到的強度（絕對值可達 2），文案依方向切換涼度／難度用詞。
  // 「難易度」而非「難度」——`outsideElective.js` 的系外選修年級落差警告
  // 也用「難度」這個詞，兩者概念完全無關，但 `generateSchedule()` 把全部
  // warnings 混在同一個陣列裡，用字重疊會讓依關鍵字過濾／彙整的呼叫端
  // 誤把兩種警告算成同一類。
  const easyMetric = easyIntent.direction < 0 ? '難易度' : '涼度';
  const easyLabel = easyIntent.direction < 0 ? '挑戰難課偏好' : '涼課偏好';
  if (!reviewDataLoaded) {
    allWarnings.push(
      '本次排課沒有取得任何課程評價資料，涼度無法評分；所有課程一律以中性涼度計算。'
    );
  } else if (preferenceProfile.easy !== 0 && primary.reviewCoverage.rated === 0) {
    allWarnings.push(
      `你設定了${easyLabel}，但方案「${primary.title}」排入的 ${primary.reviewCoverage.total} 門課`
      + `全部沒有課程評價，${easyMetric}無法評分，主推方案改由其他偏好與總學分決定。`
    );
  } else if (
    preferenceProfile.easy !== 0
    && primary.reviewCoverage.total > 0
    && primary.reviewCoverage.ratio < LOW_REVIEW_COVERAGE_RATIO
  ) {
    allWarnings.push(
      `方案「${primary.title}」的${easyMetric}僅由 ${primary.reviewCoverage.rated}／`
      + `${primary.reviewCoverage.total} 門有評價的課推得，其餘課程沒有評價、未計入${easyMetric}。`
    );
  }

  const selectionReason = primary.planTagScore !== null
    && Number.isFinite(primary.combinedPlanScore)
    ? `偏好與標籤興趣合併分 ${Math.round(primary.combinedPlanScore * 100)}%`
    : hasExpressedPreference
      ? `偏好符合度 ${Math.round(primary.preferenceScore * 100)}%`
      : '未表達偏好，改依總學分挑選';

  // 學分含尚未排定時間的課程，因此門數必須一併說明，否則「N 門課共 M 學分」
  // 會出現門數只算課表格、學分卻含表格外課程的矛盾。
  const unscheduledNote = primary.unscheduledCourses.length > 0
    ? `（另有 ${primary.unscheduledCourses.length} 門時間未定）`
    : '';
  // 學期學分含軍訓、體育、班級活動，畢業學分不含。兩者不同時一併寫出，
  // 否則學生會把學期學分當成畢業進度。
  const creditNote = primary.nonGraduationCredits > 0
    ? `共 ${primary.totalCredits} 學分（計入畢業 ${primary.graduationCredits} 學分）。`
    : `共 ${primary.totalCredits} 學分。`;
  const message = primary.watchOnly
    ? `目前沒有可排入的正式加選課程，僅顯示 ${primary.watchedCourses.length} 門關注課程供你比較時段。`
    : `已產生 ${plans.length} 個課表方案，預設採用「${primary.title}」（${selectionReason}）：${primary.schedule.length} 門課${unscheduledNote}，${creditNote}`;

  const result = {
    success: true,
    watchOnly: primary.watchOnly,
    schedule: primary.schedule,
    plans,
    recommendedPlanId: primary.id,
    displayOrder: plans.map(plan => plan.id),
    planDiversity,
    totalCredits: primary.totalCredits,
    graduationCredits: primary.graduationCredits,
    graduationPlanning: primary.graduationPlanning ?? null,
    nonGraduationCredits: primary.nonGraduationCredits,
    courseCount: primary.courseCount,
    excludedCourses: primary.excludedCourses,
    appliedSessionAvoidances: reportSessionAvoidances(prepared.sessionAvoidanceRules),
    watchedCourses: primary.watchedCourses,
    unscheduledCourses: primary.unscheduledCourses,
    draftSchedule: [],
    draftUnscheduledCourses: [],
    isDraft: false,
    unmetRequirements,
    clarification,
    solver,
    warnings: allWarnings,
    preferenceProfile,
    preferenceProfileSource,
    hasExpressedPreference,
    reviewDataLoaded,
    ...(generationDiagnostics ? { generationDiagnostics } : {}),
    message,
  };
  // roadmap #10 任務 1 spike：只有 opt-in 時掛上基準策略（strategies[0]）的 MILP 輸入，
  // 不可列舉，JSON 序列化與 API 回應都看不到。
  if (runtimeOptions.includeMipInputs === true) {
    Object.defineProperty(result, 'mipInputs', {
      configurable: true,
      enumerable: false,
      value: basePlan?._mipInputs ? { ...basePlan._mipInputs, basePlan } : null,
    });
  }
  return attachInterestShadows(attachTagInterestShadowStats(result, tagInterestShadowStats));
}

export function validateSchedule(courses = []) {
  const selectedCourses = courses.filter(course => {
    const status = course.scheduleState || course.status || course.state || 'selected';
    return status !== 'watching' && status !== '關注';
  });

  const conflicts = [];
  for (let i = 0; i < selectedCourses.length; i += 1) {
    for (let j = i + 1; j < selectedCourses.length; j += 1) {
      if (timeConflict(selectedCourses[i], selectedCourses[j])) {
        conflicts.push({ course1: selectedCourses[i], course2: selectedCourses[j] });
      }
    }
  }

  // 同一門課的兩個班次即使時段不衝突，也不是合法的課表。
  const duplicates = [];
  const seenByKey = new Map();
  for (const course of selectedCourses) {
    const key = getCourseKey(course);
    const first = seenByKey.get(key);
    if (first) {
      duplicates.push({ course1: first, course2: course });
      continue;
    }
    seenByKey.set(key, course);
  }

  const totalCredits = selectedCourses.reduce((sum, course) => sum + (course.credits || 0), 0);
  // 軍訓、體育、班級活動要排進課表但不計入畢業學分，因此驗證結果同時回報兩個數字。
  const graduationCredits = selectedCourses.reduce(
    (sum, course) => (countsTowardGraduation(course) ? sum + (course.credits || 0) : sum),
    0
  );

  return {
    valid: conflicts.length === 0 && duplicates.length === 0,
    conflicts,
    duplicates,
    totalCredits,
    graduationCredits,
    nonGraduationCredits: totalCredits - graduationCredits,
  };
}

export { timeConflict as checkConflict };

// roadmap #21：供 `scheduleValidator.js`（與方案產生器分離的獨立 validator）
// 重用，避免重複實作同一套衝堂／重複班次／時段類判定邏輯。
export {
  timeConflict,
  getCourseKey,
  getTimeBlocks,
  hardConstraintReason,
  constraintIdForHardReason,
  collectExplicitCourseIds,
  DEFAULT_MAX_CREDITS,
  OVERLOAD_MAX_CREDITS,
  // roadmap #15：供 scheduleValidator.js 的共同必修完整性複查重用。
  deriveBaseCourseCode,
  // roadmap #24：排課前的 preflight 產生同樣形狀的 clarification，
  // `requirementPreflight.test.js` 匯入這個函式比對兩者欄位是否一致，
  // 避免兩個澄清產生器日後各自漂移。
  buildClarification,
  // roadmap #35：`scheduleValidator.js` 的每日上限複查要用同一套「多時段課程
  // 算進它佔用的每一天」邏輯，不能自己重寫一份跟 `evaluateCoursePlacement()`
  // 微妙不一致的版本。
  getUsedDays,
};

export default { generateSchedule, checkConflict: timeConflict, validateSchedule };

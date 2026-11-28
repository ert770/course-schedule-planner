// 排課的**唯一**進入點。
//
// **為什麼要有這一層**：先前 REST 與 Chat 各自組一次排課流程——
//
//   REST  routes/schedule.js       → getUserPreferences → buildScheduleConstraints
//                                   → searchCoursesForSchedule → generateSchedule
//   Chat  agentService.js:120-126  → buildScheduleConstraints(args, prefs)
//                                   → searchCoursesForSchedule → generateSchedule
//
// 兩份看似相同，但只要其中一條加了前置條件（身分解析、學期過濾、候選池規則），
// 另一條就會靜默落後，而且沒有任何測試會失敗——使用者只會發現「用聊天排出來的課表
// 跟按按鈕排出來的不一樣」，卻找不出原因。
//
// **Chat 只是讓使用者用自然語言表達需求與條件的介面，不該是另一套排課實作。**
// 它與 REST 的唯一差別是 input 從哪裡來：HTTP body 還是模型參數。

import crypto from 'node:crypto';
import { generateSchedule } from '../skills/scheduler.js';
import { searchCoursesForSchedule } from '../skills/courseQuery.js';
import { getUserPreferences, readScheduleAvoidances } from './memoryService.js';
import { buildScheduleConstraints } from './constraintService.js';
import { readTemporaryPreference, consumeTemporaryPreference } from './chatPreferenceService.js';
import { buildStudentScope } from '../skills/courseScope.js';
import { getAll } from '../db/database.js';
import { getFailedRequiredCourseCodes } from '../data/courseHistory.js';
import { deriveAvoidanceScope, derivePendingReason } from '../data/planningContextSchema.js';
import { ACTIVE_TERM } from '../data/activeTerm.js';
import { buildGraduationPlanning } from '../data/graduationPlanning.js';
import {
  PLAN_FEATURE_VERSION,
  INTERACTION_EVENT_TYPES,
  INTERACTION_SOURCES,
} from '../data/interactionEventSchema.js';
import { getInteractionEventsForExport, hasPersonalizationConsent, recordInteractionEvents } from './interactionEventService.js';
import { getSchedulingPreferenceWeights } from './preferenceLearningService.js';
import { getTagInterestProfile } from './tagInterestService.js';
import { RECOMMENDATION_REASON_VERSION } from '../skills/recommendationReason.js';
import { buildCounterfactuals } from '../skills/planComparison.js';
import {
  buildTagInterestContext,
  resolveTagInterestRankingMode,
} from '../skills/tagInterestRanking.js';
import { logger } from '../utils/logger.js';
import { loadCandidateVectorScores, loadExternalInterestReservation } from './externalInterestReservationService.js';
import { getCachedCourseCatalog } from './courseCatalogCache.js';
import { resolveCfInterestMode, resolveInterestAlphas, resolveVectorInterestMode } from '../skills/interestAlphas.js';
import { buildVectorInterestContext } from '../skills/vectorInterestShadow.js';
import { CF_MODEL_VERSION, buildUserCourseSignals, scoreCoursesWithCf } from '../skills/itemItemCf.js';
import { loadLatestCourseNeighbors, loadSimulatedCourseNeighbors } from './courseNeighborService.js';
import { isPersonaAccount } from '../data/simulatedAccounts.js';
import { PRIVACY_RETENTION } from '../data/privacyPolicy.js';

// Roadmap #2：讓「這一次推薦」可以被指認。
//
// 排課回應原本沒有任何請求識別碼，`plan.id` 又只是 variant 名稱
// （`required_first` 等），因此五個方案在**不同次**排課之間完全無法區分——
// 曝光事件記下 `required_first` 也說不出那是哪一次推薦的 `required_first`。
//
// 識別碼屬於請求層，不屬於排課演算法，所以加在這裡而不是 `skills/scheduler.js`。
// `planId` 用 `${requestId}:${variantId}` 組合而非另一個 UUID，是為了從 planId
// 本身就能反推是哪一次請求的哪一個 variant，不必再做一次 join。
//
// 這是向後相容的欄位新增，既有欄位語意不變。
export function annotateScheduleIdentifiers(result, requestId) {
  if (!result || typeof result !== 'object') return result;
  result.requestId = requestId;
  if (Array.isArray(result.plans)) {
    for (const plan of result.plans) {
      plan.variantId = plan.id;
      plan.planId = `${requestId}:${plan.id}`;
    }
    const recommendedVariantId = result.recommendedPlanId ?? result.plans[0]?.id ?? null;
    const recommended = result.plans.find(plan => plan.id === recommendedVariantId) ?? result.plans[0];
    result.recommendedPlanId = recommended?.planId ?? null;
    result.displayOrder = result.plans.map(plan => plan.planId);
  }
  return result;
}

// #29 的 course ref shape。與 `client/src/services/interactionLog.js` 的
// `courseRef()` 刻意保持同樣的邏輯——缺任一項就回 null，不補空值上去。
function courseRef(course) {
  const sectionId = Number(course?.sectionId ?? course?.id);
  const catalogCourseCode = course?.catalogCourseCode;
  if (!Number.isInteger(sectionId) || sectionId <= 0) return null;
  if (typeof catalogCourseCode !== 'string' || !catalogCourseCode.trim()) return null;
  return { catalogCourseCode, sectionId };
}

// 對抗式審查發現：`recommendation_exposed` 原本由前端在收到排課回應後自己
// 回報，等於「系統顯示了什麼」這件事由使用者的瀏覽器自己說了算——任何登入
// 帳號都能捏一組假的曝光紀錄，再讓後續的 accepted／withdrawn 對上它。
//
// 現在改成**伺服器在算出結果的當下自己寫入**，用的是伺服器自己剛剛算出來的
// `schedule`／`excludedCourses`，不是事後由 client 回報、伺服器只能照單全收
// 的資料。`interactionEventService.recordInteractionEvents()` 只有帶
// `allowExposureWrite:true` 才接受這個事件類型，一般呼叫端（含
// `/api/interactions`）一律拒絕，因此這是唯一合法的寫入點。
// exported 供 scheduleService.test.js 直接測試——純資料整形，不碰 DB，
// 跟 loadCourseReviewsSafely／buildNoCandidatesResult 同樣的理由。
export function buildExposureDraft(result, requestId, { surface, trigger } = {}) {
  // roadmap #27：使用者現在能切換到 `plans[0]` 以外的方案，所以「這次曝光
  // 顯示過哪些課」不能只看主推方案的 `result.schedule`——那是 plans[0] 的
  // 副本。用全部方案的課程聯集，否則使用者切到別的方案後接受推薦、或退掉
  // 只存在於那個方案的課，會被 `assertProvenance()` 誤判成偽造證據
  // （這正是實測時發現的真實情況：切到「涼課與高分優先」按下「符合」，
  // 因為 planId 對不上曝光紀錄裡只存的主推 planId 而被拒絕寫入）。
  const plans = Array.isArray(result.plans) ? result.plans : [];
  const displayedSetMap = new Map();
  for (const plan of plans) {
    for (const course of (plan.schedule || [])) {
      const ref = courseRef(course);
      if (ref) displayedSetMap.set(ref.sectionId, ref);
    }
  }
  const displayedSet = [...displayedSetMap.values()];

  const excluded = (result.excludedCourses || []).map(item => courseRef(item?.course)).filter(Boolean);
  const seen = new Set(displayedSetMap.keys());
  const candidateSet = [...displayedSet];
  for (const ref of excluded) {
    if (seen.has(ref.sectionId)) continue;
    seen.add(ref.sectionId);
    candidateSet.push(ref);
  }
  // 沒有任何候選課可談，寫一筆空曝光沒有意義。
  if (candidateSet.length === 0) return null;

  const primary = plans.find(plan => plan.planId === result.recommendedPlanId) ?? plans[0] ?? null;
  const displayedPlanIds = plans.map(plan => plan.planId).filter(Boolean);
  // roadmap #10 任務 3A：Choice Perceptron 的特徵向量 φ。公式需要「其餘方案的平均」，
  // 所以**要嘛覆蓋全部展示方案、要嘛整組不寫**——只覆蓋一部分的 query set 不是同一個
  // query set，schema 也會直接拒絕。任一方案缺特徵時就退回舊形狀（事件仍合法，只是
  // 不能用於學習），不要為了湊齊而補 0：那會把「查不到涼度」謊報成「完全不涼」。
  const planFeatures = plans.map(plan => {
    const breakdown = plan.preferenceBreakdown;
    if (!plan.planId || !plan.variantId || !breakdown) return null;
    const { interest, compact, easy } = breakdown;
    if (!Number.isFinite(interest) || !Number.isFinite(compact)) return null;
    if (easy !== null && easy !== undefined && !Number.isFinite(easy)) return null;
    return {
      planId: plan.planId,
      variantId: plan.variantId,
      interest,
      compact,
      // number|null；null = 該方案排入的課全無評價證據，是合法值，不是缺漏。
      easy: easy ?? null,
    };
  });
  const featuresComplete = displayedPlanIds.length > 0
    && planFeatures.length === displayedPlanIds.length
    && planFeatures.every(Boolean);
  return {
    eventType: INTERACTION_EVENT_TYPES.RECOMMENDATION_EXPOSED,
    requestId,
    actionId: crypto.randomUUID(),
    term: { academicYear: ACTIVE_TERM.academicYear, semester: ACTIVE_TERM.semester },
    // `plan`／`position` 仍記主推方案——這是預設顯示、Agent 回覆引用的那一個。
    // 使用者實際能接受的完整清單在 `exposureContext.displayedPlanIds`。
    plan: primary?.planId ? { planId: primary.planId, variantId: primary.variantId } : null,
    position: { planRank: primary?.planId ? 1 : null, courseRank: null },
    exposureContext: {
      surface, trigger, candidateSet, displayedSet, displayedPlanIds,
      planPolicies: plans.filter(plan => plan.generationPolicy).map(plan => ({
        planId: plan.planId, variantId: plan.variantId,
        ...plan.generationPolicy, stopWhen: plan.stopWhen,
      })),
      ...(featuresComplete
        ? { planFeatureVersion: PLAN_FEATURE_VERSION, planFeatures }
        : {}),
    },
    source: INTERACTION_SOURCES.SYSTEM_RECOMMENDATION,
    // roadmap #26：這個欄位從 #2／#29 建好之後就一直是 `null`，註記寫著「等 #26」。
    // 現在有真的理由結構了，記下它的版本——日後理由的欄位語意改變時，
    // 才分得出「這筆曝光當時的理由是用哪一版算的」。
    versionSnapshot: { recommendationReasonVersion: RECOMMENDATION_REASON_VERSION },
  };
}

// 這是排課請求同步流程裡唯一的資料庫寫入，且是**新加的**——先前
// `/api/schedule/generate` 完全沒有互動記錄相關的 side effect。因此刻意
// fail-open（比照下面 `loadCourseReviewsSafely()` 的同一個原則）：consent
// 未同意、資料庫暫時不可用或任何寫入失敗，都只記警告、不讓排課請求本身失敗
// ——使用者要的是課表，不是曝光紀錄有沒有寫成功。
async function recordExposureSafely(identity, result, requestId, surfaceOptions) {
  if (!result?.success) return;
  const draft = buildExposureDraft(result, requestId, surfaceOptions);
  if (!draft) return;
  try {
    await recordInteractionEvents(identity, [draft], { allowExposureWrite: true });
  } catch (err) {
    logger.warn(`推薦曝光事件寫入失敗，不影響排課結果：${err.message}`, { label: 'Interaction' });
  }
}

export function buildNoCandidatesResult(reviewDataLoaded) {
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
    // 連候選課程都沒有，避開規則沒有機會執行（理由同 `scheduler.js` 的對應路徑）。
    appliedSessionAvoidances: [],
    watchedCourses: [],
    unscheduledCourses: [],
    draftSchedule: [],
    draftUnscheduledCourses: [],
    isDraft: false,
    unmetRequirements,
    clarification: {
      required: true,
      reason: 'data-insufficient',
      questions: [{
        id: 'describe-target-schedule',
        type: 'schedule-goal',
        prompt: '請告訴我你一定要修的課程、期望學分，以及不能上課的日期與節次，我會依這些條件重新排課。',
        courseIds: [],
        constraintIds: [],
      }],
      adjustableConstraintIds: [],
      relatedCourseIds: [],
    },
    solver: {
      status: 'data-insufficient',
      repairAttempted: false,
      resultSource: 'none',
      fallbackUsed: false,
      timeoutMs: 2000,
      elapsedMs: 0,
      nodesVisited: 0,
      prunedNodes: 0,
      seed: 0,
      baseline: null,
      improved: false,
      optimizationComplete: true,
    },
    warnings: ['沒有可用的候選課程'],
    message: '找不到符合條件的課程，請調整篩選條件。',
    // #4 的回應契約要求成功與失敗路徑都帶 reviewDataLoaded；這條早退路徑
    // 先前遺漏了這個欄位，讓呼叫端無法分辨「false」與「欄位不存在」。
    reviewDataLoaded,
  };
}

// 評價是加分用的 enrichment，不是排課的必要條件。scheduler.js 明確支援
// `courseReviews` 缺席（`reviewDataLoaded: false` + 中性分計分），因此這裡
// 刻意不讓評價查詢失敗變成排課請求整體失敗——資料庫暫時性錯誤、schema
// 不同步或查詢逾時都不該讓使用者連課表都排不出來。
//
// `loadReviews` 可注入，測試不必連真實資料庫就能驗證 fail-open 行為。
export async function loadCourseReviewsSafely(loadReviews) {
  try {
    return await loadReviews();
  } catch (err) {
    logger.warn(`評價資料查詢失敗，本次排課改以無評價資料繼續：${err.message}`, { label: 'Schedule' });
    return [];
  }
}

// roadmap #5B：學到的偏好權重是加分項，不是排課的必要條件——跟上面
// `loadCourseReviewsSafely()` 同一個原則。未同意、沒算過、資料庫暫時不可用
// 或任何例外，一律退回今天的顯式 0/1 行為，絕不讓使用者因為個人化管線壞掉
// 而排不出課表。
//
// `loadWeights` 可注入，測試不必連真實資料庫就能驗證 fail-open 行為。
export async function loadLearnedPreferenceSafely(loadWeights) {
  try {
    return await loadWeights();
  } catch (err) {
    logger.warn(`學到的偏好權重讀取失敗，本次排課改用顯式設定：${err.message}`, { label: 'Schedule' });
    return {
      applied: false, reason: 'unavailable', boosts: null, modelVersion: null, computedAt: null, sufficiency: null,
    };
  }
}

/** Load a consent-aware tag profile for shadow or active scoring; failures fail open. */
export async function loadTagInterestContextSafely(
  identity,
  candidates,
  { mode = 'off', prefs, loadProfile = getTagInterestProfile } = {}
) {
  const resolvedMode = resolveTagInterestRankingMode(mode);
  if (resolvedMode === 'off') return null;

  let result;
  try {
    result = await loadProfile(identity, { prefs });
  } catch (err) {
    logger.warn(`標籤興趣檔案讀取失敗，本次標籤排序不提供標籤分數：${err.message}`, { label: 'Schedule' });
    return buildTagInterestContext({
      mode: resolvedMode,
      profileSource: 'unavailable',
      profile: null,
      candidates,
    });
  }

  const profileSource = result?.consented === true && result?.source === 'learned'
    ? 'consented-learned'
    : result?.consented === false && result?.source === 'no-consent'
      ? 'explicit-prior'
      : 'unavailable';

  return buildTagInterestContext({
    mode: resolvedMode,
    profileSource,
    profile: result?.profile ?? null,
    candidates,
  });
}

/** Keep the scheduler call shape unchanged when off; non-off context is request-scoped. */
export function generateScheduleWithTagInterestContext(
  candidates,
  constraints,
  tagInterestContext,
  scheduler = generateSchedule,
  externalInterestReservation = null,
  vectorInterestContext = null,
  cfInterestContext = null
) {
  const runtimeOptions = {};
  if (externalInterestReservation) {
    runtimeOptions.tagInterestContext = tagInterestContext;
    runtimeOptions.externalInterestReservation = externalInterestReservation;
  } else if (tagInterestContext && tagInterestContext.mode !== 'off') {
    runtimeOptions.tagInterestContext = tagInterestContext;
  }
  if (vectorInterestContext && vectorInterestContext.mode !== 'off') {
    runtimeOptions.vectorInterestContext = vectorInterestContext;
  }
  if (cfInterestContext && cfInterestContext.mode !== 'off') {
    runtimeOptions.cfInterestContext = cfInterestContext;
  }
  return Object.keys(runtimeOptions).length === 0
    ? scheduler(candidates, constraints)
    : scheduler(candidates, constraints, runtimeOptions);
}

// 候選池與限制的組裝。
//
// roadmap #27 的 counterfactual 需要用**完全相同的候選池與限制**重跑排課，
// 只換掉一個偏好旗標。若它自己複製一份這段流程，就正好犯下這個檔案開頭警告的
// 錯誤——兩條路徑看似相同，其中一條加了前置條件另一條靜默落後，而
// counterfactual 的答案會因此變成「取消偏好會換掉這些課」的假因果。
// 抽成共用函式，兩邊只能有同一份。

// 本次規劃的避開清單：把 `sectionId` 解析成排課引擎需要的課號與教師。
//
// **一律由伺服器解析，不收呼叫端送的課名／課號／教師。** 這些值會決定排課限制，
// 在 Chat 路徑還會進 system prompt；讓 client 自己填，等於讓它決定「避開的到底是
// 哪門課」，也能把任意文字塞進 prompt。查 `Courses` 是唯一能保證對上的做法。
//
// 查課號**不限於這次的候選池**：候選池會先被學期、資格、搜尋條件過濾，
// 被移除的那個班次可能根本不在裡面。若只查候選池，`content`（不感興趣）這種
// 「要排除整個課號」的避開就會因為查不到課號而悄悄退化成只排除單一班次。
// `loadCourses` 可注入，比照 `loadCourseReviewsSafely(loader)`：`generateForUser()`
// 本身是重度 I/O 的整合函式，把這一段抽成可獨立測試的形狀，不必連真實資料庫
// 就能釘住三種避開範圍與查不到課程時的降級行為。
export async function resolveSessionAvoidances(rawAvoidances, loadCourses = () => getAll('courses')) {
  const entries = Array.isArray(rawAvoidances) ? rawAvoidances : [];
  if (entries.length === 0) return [];

  let byId = new Map();
  try {
    const allCourses = await loadCourses();
    byId = new Map(allCourses.map(course => [String(course.id), course]));
  } catch (err) {
    // 查不到課程資料時**不要**把避開條件整包丟掉：只排除班次仍然做得到，
    // 那是使用者按下移除後最低限度應該發生的事。
    logger.warn(`避開清單無法解析課程資料，本次只依班次排除：${err.message}`, { label: 'Schedule' });
  }

  const resolved = [];
  const seen = new Set();
  for (const entry of entries) {
    const sectionId = Number(entry?.sectionId);
    if (!Number.isInteger(sectionId) || sectionId <= 0 || seen.has(sectionId)) continue;
    seen.add(sectionId);

    const reason = entry?.reason ?? null;
    const course = byId.get(String(sectionId)) ?? null;
    resolved.push({
      sectionId,
      reason,
      // `scope` 由 `reason` 推導，不讀呼叫端送的值（見 planningContextSchema.js）。
      scope: deriveAvoidanceScope(reason),
      // 「使用者明確表示不想說明」由呼叫端（Agent 路徑）傳 false 進來；
      // 其餘情況照 `reason` 推導。
      pendingReason: entry?.pendingReason === false ? false : derivePendingReason(reason),
      catalogCourseCode: course?.catalogCourseCode ?? null,
      instructor: course?.instructor ?? course?.teacher ?? null,
      courseName: course?.name ?? null,
    });
  }
  return resolved;
}

export async function prepareGenerationInputs(identity, input = {}, options = {}) {
  const { courseIds = [], filters = {}, constraints = {} } = input;

  const prefs = options.prefs ?? await getUserPreferences(identity);

  // Course_Reviews 全表 181 列，一次撈完比逐課查詢便宜；經 `getMysqlReviews()`
  // 的 TTL 快取（`database.js`），到期前不會重複下全表查詢。
  const courseReviews = await loadCourseReviewsSafely(() => getAll('reviews'));
  const reviewDataLoaded = Array.isArray(courseReviews) && courseReviews.length > 0;

  // roadmap #5B／P0-3：`options.prefs` 已經在手上，傳給 `getSchedulingPreferenceWeights()`
  // 避免它再查一次 Profile——與 `#30` 的 `recomputeLearnedWeights()` 同一個
  // `options.prefs` 注入模式。這裡讀的權重**過期才重算**（見該函式的說明），
  // 多數請求只有一次讀取，只有真的過期時才會多付一次全量事件掃描加一次寫入。
  const learnedPreference = await loadLearnedPreferenceSafely(
    () => getSchedulingPreferenceWeights(identity, { prefs })
  );

  const sessionAvoidances = await resolveSessionAvoidances(constraints.sessionAvoidances);
  const graduationPlanning = buildGraduationPlanning(prefs, ACTIVE_TERM);

  const mergedConstraints = buildScheduleConstraints(
    {
      ...constraints,
      sessionAvoidances,
      // `courseIds` 是使用者手動勾選的課。它決定候選池，但不會進入
      // `selectedCourseIds`，因此必須另外告訴排課引擎「這些是使用者指定的」，
      // 否則不符合系外選修認列條件的課會被當成系統自撿的候選而靜默剔除。
      explicitCourseIds: [...(constraints.explicitCourseIds || []), ...courseIds],
    },
    prefs,
    { courseReviews, learnedPreference, graduationPlanning, scheduleAvoidances: readScheduleAvoidances(prefs.preferencesJson) }
  );

  // 只要排課限制的呼叫端（課程格「備選」）：不查候選池、不算系外保留名額。
  // 候選池查詢會走沒有快取的 getAll('courses')（1.4～5 秒），備選用不到（2026-11-28）。
  if (options.constraintsOnly) {
    return { candidates: [], mergedConstraints, reviewDataLoaded, externalInterestReservation: null };
  }

  const studentScope = buildStudentScope(mergedConstraints);

  const failedRequiredCodes = new Set(getFailedRequiredCourseCodes(prefs.courseHistory));
  let candidates;
  if (courseIds.length > 0) {
    const courseIdSet = new Set(courseIds.map(String));
    const allCourses = await getAll('courses');
    candidates = allCourses.filter(course => (
      courseIdSet.has(String(course.id))
      || failedRequiredCodes.has(course.catalogCourseCode)
    ));
  } else {
    candidates = await searchCoursesForSchedule(filters, studentScope);
    if (failedRequiredCodes.size > 0) {
      const seen = new Set(candidates.map(course => String(course.id)));
      const allCourses = await getAll('courses');
      for (const course of allCourses) {
        if (failedRequiredCodes.has(course.catalogCourseCode) && !seen.has(String(course.id))) {
          candidates.push(course);
          seen.add(String(course.id));
        }
      }
    }
  }

  // 使用者自己加入課表的班次（前端以 selectedCourseIds 送來）必須在候選池裡，排課引擎才能保留它們；
  // 系外選修、通識等可能不在依學生範圍查出的候選中（2026-10-15 Persona UX 測試發現）。
  const pinnedIds = [...mergedConstraints.selectedCourseIds, ...mergedConstraints.mustTakeCourseIds].map(String);
  if (pinnedIds.length > 0) {
    const present = new Set(candidates.map(course => String(course.id)));
    const missing = pinnedIds.filter(id => !present.has(id));
    if (missing.length > 0) {
      const missingSet = new Set(missing);
      const catalog = await (options.loadCourses ?? getCachedCourseCatalog)();
      candidates = [...candidates, ...catalog.filter(course => missingSet.has(String(course.id)))];
    }
  }

  const externalInterestReservation = candidates.length > 0 && graduationPlanning?.enabled
    && Number(graduationPlanning.gaps?.external) > 0
    ? await loadExternalInterestReservation(identity, prefs, candidates, {
      mode: options.externalInterestReservationMode ?? process.env.EXTERNAL_INTEREST_RESERVATION_MODE,
    }) : null;
  return { candidates, mergedConstraints, reviewDataLoaded, externalInterestReservation };
}

/**
 * 階段 6：s_vec shadow 用的 context。系外保留名額已經算過同一批候選的 s_vec 時直接沿用。
 * 計算失敗只讓 shadow 記為不可用，不影響排課。
 */
export async function loadVectorInterestContext(identity, prefs, candidates, {
  mode,
  externalInterestReservation = null,
  loadScores = loadCandidateVectorScores,
} = {}) {
  if (mode === 'off' || candidates.length === 0) return null;
  const reused = ['s_vec', 'no-consent', 'no-positive-signal'].includes(externalInterestReservation?.source)
    ? externalInterestReservation
    : null;
  const scored = reused ?? await loadScores(identity, prefs, candidates);
  return buildVectorInterestContext({
    mode,
    source: scored?.source ?? 'unavailable',
    modelVersion: scored?.modelVersion ?? null,
    alpha: resolveInterestAlphas().vec,
    candidates,
    scores: scored?.scores ?? null,
  });
}

/**
 * 階段 7：協同過濾 s_cf 的 shadow context。
 * 「接收」只需要本人的 personalization_learning：用本人的課程訊號查已彙總的共現表，
 * 不讀其他人的資料。共現表不存在、還沒建、或本人沒有訊號時記為不可用，不影響排課。
 */
export async function loadCfInterestContext(identity, prefs, candidates, {
  mode,
  loadNeighbors = null,
  loadSimulatedNeighbors = loadSimulatedCourseNeighbors,
  loadEvents = null,
  now = new Date(),
} = {}) {
  if (mode === 'off' || candidates.length === 0) return null;
  // 階段 8 模擬演練：Persona 讀只由 Persona 組成的模擬共現表，且要達演練門檻才加分；
  // 真人一律讀正式表（正式表未達門檻仍 active 是 2026-10-15 的使用者決定）。
  const simulated = !loadNeighbors && isPersonaAccount({ id: identity?.numericId });
  let source = 'unavailable';
  let scores = null;
  let gateMet = null;
  try {
    const consented = loadEvents ? true : await hasPersonalizationConsent(identity);
    if (!consented) {
      source = 'no-consent';
    } else {
      const table = simulated ? await loadSimulatedNeighbors() : await (loadNeighbors ?? loadLatestCourseNeighbors)();
      gateMet = table.gateMet ?? null;
      if (!table.available) {
        source = table.reason ?? 'unavailable';
      } else if (simulated && !table.gateMet) {
        source = 'rehearsal_gate_not_met';
      } else if (table.neighbors.size === 0) {
        source = 'empty_table';
      } else {
        const retentionMs = PRIVACY_RETENTION.interactionEventDays * 86400000;
        const events = (await (loadEvents ?? getInteractionEventsForExport)(identity)).filter(event => {
          const time = Date.parse(event.timestamp ?? '');
          return Number.isFinite(time) && now.getTime() - time <= retentionMs;
        });
        const signals = buildUserCourseSignals({
          courseHistory: prefs?.courseHistory ?? [], events, now: now.toISOString(), activeTerm: ACTIVE_TERM,
        });
        if (signals.size === 0) {
          source = 'no-user-signal';
        } else {
          scores = scoreCoursesWithCf(signals, table.neighbors, candidates.map(course => course.catalogCourseCode));
          source = 'cf';
        }
      }
    }
  } catch (error) {
    logger.warn(`協同過濾 shadow 無法計算：${error.message}`, { label: 'Schedule' });
  }
  return {
    ...buildVectorInterestContext({
      mode,
      source,
      modelVersion: CF_MODEL_VERSION,
      alpha: resolveInterestAlphas().cf,
      candidates,
      scores,
      scoredSource: 'cf',
      noScoreReason: 'no_neighbor_overlap',
    }),
    gateMet,
    simulated,
  };
}

/**
 * Roadmap #27：counterfactual——「取消某項偏好，課表會怎麼變」。
 *
 * **刻意不併進 `/generate`**：一次 counterfactual 是一次完整重排，實測候選池
 * 放大後（#13C 解掉之後的真實情況）一次排課 289ms、逐項重跑 13 項偏好會是
 * 數秒等級。多數使用者不會展開這個面板，讓每次排課都付這個代價不合理。
 *
 * 這條路徑**不寫任何互動事件**——使用者只是在問假設性問題，沒有推薦被曝光，
 * 把它記成曝光會汙染 #2 的訓練資料。
 */
export async function counterfactualForUser(identity, input = {}, options = {}) {
  const { candidates, mergedConstraints, reviewDataLoaded, externalInterestReservation } =
    await prepareGenerationInputs(identity, input, options);

  if (candidates.length === 0) {
    return { baseline: null, competablePoolSize: 0, counterfactuals: [], reviewDataLoaded };
  }

  return {
    ...buildCounterfactuals(candidates, mergedConstraints, {
      runtimeOptions: { externalInterestReservation },
    }),
    reviewDataLoaded,
  };
}

// 階段 6、7：s_vec／s_cf shadow 的彙總只寫進日誌，不回傳給前端、不改變排序。
function logInterestShadow(label, stats) {
  if (!stats) return;
  const percent = value => (value === null ? '無' : `${Math.round(value * 100)}%`);
  const gate = stats.gateMet === null || stats.gateMet === undefined
    ? ''
    : `，${stats.simulated ? '模擬共現表（Persona）、演練門檻' : '啟用門檻'}${stats.gateMet ? '已達到' : '未達到'}`;
  logger.info(
    `${label} shadow 彙總（α ${stats.alphaVec}，來源 ${stats.source}${gate}）：`
      + `候選正向 ${stats.candidates.positive}、中性 ${stats.candidates.neutral}、`
      + `負向 ${stats.candidates.negative}、無分數 ${stats.candidates.noScore}；`
      + `與 s_tag 相關係數 ${stats.correlation.pearson === null ? '無法計算' : stats.correlation.pearson.toFixed(2)}`
      + `（${stats.correlation.pairs} 門）；`
      + `比較 ${stats.poolComparisons} 個決策點，${stats.changedPoolComparisons} 個順序不同、`
      + `${stats.changedTopChoices} 個第一名不同；`
      + `方案 ${stats.plans.compared} 個、有分數 ${stats.plans.withEvidence} 個、平均涵蓋 ${percent(stats.plans.meanCoverage)}，`
      + `${stats.plans.changedPositions} 個名次改變、推薦方案${stats.plans.recommendedChanged ? '會改變' : '不變'}。`,
    { label: 'Schedule' }
  );
}

/**
 * 為指定使用者產生課表。
 *
 * @param identity `resolveIdentity()` 的結果，不是原始 userId。
 * @param input    `{ courseIds, filters, constraints, surface, trigger }`；
 *                 除 `surface`／`trigger` 外皆可省略。REST 從 body 取得，
 *                 Chat 從模型的 tool 參數取得；`surface`／`trigger` 只用來
 *                 標記這次推薦曝光是在哪個畫面、被什麼動作觸發，不參與
 *                 候選池或排課邏輯——省略時單純不記錄這次曝光，不用猜的。
 * @param options  `{ prefs }` 已載入的 profile，避免同一次對話重複查詢。
 */
export async function generateForUser(identity, input = {}, options = {}) {
  const { courseIds = [], filters = {}, constraints = {}, surface, trigger } = input;
  const requestId = options.requestId || crypto.randomUUID();

  const prefs = options.prefs ?? await getUserPreferences(identity);
  const temporary = options.useTemporaryPreference ? readTemporaryPreference(identity, prefs) : null;

  const { candidates, mergedConstraints, reviewDataLoaded, externalInterestReservation } = await prepareGenerationInputs(
    identity,
    { courseIds, filters, constraints: { ...constraints, ...temporary?.constraints } },
    { ...options, prefs }
  );

  if (candidates.length === 0) {
    return annotateScheduleIdentifiers(buildNoCandidatesResult(reviewDataLoaded), requestId);
  }

  // `off` 完全略過 profile；`shadow` 計算但不套用排序，`active` 才改變可選課候選分數。
  const tagInterestMode = resolveTagInterestRankingMode(
    options.tagInterestMode ?? process.env.TAG_INTEREST_RANKING_MODE
  );
  const vectorInterestMode = resolveVectorInterestMode(
    options.vectorInterestMode ?? process.env.VECTOR_INTEREST_MODE
  );
  const cfInterestMode = resolveCfInterestMode(options.cfInterestMode ?? process.env.CF_INTEREST_MODE);
  // 三者都要讀互動事件，並行讀取，shadow 不讓排課多等一輪。
  const [tagInterestContext, vectorInterestContext, cfInterestContext] = await Promise.all([
    loadTagInterestContextSafely(identity, candidates, { mode: tagInterestMode, prefs }),
    loadVectorInterestContext(identity, prefs, candidates, {
      mode: vectorInterestMode,
      externalInterestReservation,
      loadScores: options.loadCandidateVectorScores,
    }),
    loadCfInterestContext(identity, prefs, candidates, {
      mode: cfInterestMode,
      ...(options.loadCourseNeighbors ? { loadNeighbors: options.loadCourseNeighbors } : {}),
    }),
  ]);
  const scheduled = generateScheduleWithTagInterestContext(
    candidates, mergedConstraints, tagInterestContext, generateSchedule, externalInterestReservation,
    vectorInterestContext, cfInterestContext
  );
  if (tagInterestContext?.mode === 'shadow' && scheduled?.tagInterestShadowStats) {
    const stats = scheduled.tagInterestShadowStats;
    logger.info(
      '標籤興趣 shadow 彙總：'
        + `候選分布正向 ${stats.candidates.positive}、中性 ${stats.candidates.neutral}、`
        + `負向 ${stats.candidates.negative}、無合格標籤 ${stats.candidates.noEligibleTags}、`
        + `不可用 ${stats.candidates.unavailable}；`
        + `比較 ${stats.poolComparisons} 個候選排序狀態，${stats.changedPoolComparisons} 個順序不同；`
        + `方案分布正向 ${stats.plans?.positive ?? 0}、中性 ${stats.plans?.neutral ?? 0}、`
        + `負向 ${stats.plans?.negative ?? 0}、無標籤證據 ${stats.plans?.noEvidence ?? 0}；`
        + `比較 ${stats.plans?.compared ?? 0} 個方案，${stats.plans?.changedPositions ?? 0} 個名次改變。`,
      { label: 'Schedule' }
    );
  }
  logInterestShadow('s_vec', scheduled?.vectorInterestShadowStats);
  logInterestShadow('s_cf', scheduled?.cfInterestShadowStats);
  if (cfInterestContext?.mode === 'active') {
    // 構想 4.6 的門檻尚未達到時仍 active（使用者決定），日誌記錄來源與門檻狀態以便追蹤。
    const table = cfInterestContext.simulated ? '模擬共現表（Persona）、演練門檻' : '正式共現表、啟用門檻';
    logger.info(`s_cf active：來源 ${cfInterestContext.source}，${table}${cfInterestContext.gateMet ? '已達到' : '未達到'}`,
      { label: 'Schedule' });
  }
  const result = annotateScheduleIdentifiers(scheduled, requestId);
  await recordExposureSafely(identity, result, requestId, { surface, trigger });
  if (result.success) consumeTemporaryPreference(identity, temporary);
  return result;
}

export default {
  generateForUser,
  counterfactualForUser,
  loadCourseReviewsSafely,
  loadTagInterestContextSafely,
  generateScheduleWithTagInterestContext,
  resolveSessionAvoidances,
  buildNoCandidatesResult,
  annotateScheduleIdentifiers,
};

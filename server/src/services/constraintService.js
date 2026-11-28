// 排課限制條件合併：REST 與 AI Agent 兩條路徑共用同一份邏輯，
// 避免兩處各自漂移導致參數只在其中一條路徑生效。

import { PERIODS_PER_DAY, normalizeBlockedPeriods } from '../utils/periods.js';
import { readInterestPreferences } from '../data/interestPreferences.js';
import { resolveInterestSelections } from '../data/interestSelections.js';
import { normalizeScheduleOptions, readScheduleOptions } from '../data/scheduleOptions.js';

const MONDAY = 1;

const hasItems = value => Array.isArray(value) && value.length > 0;

// 課程主題問答勾選的標籤（ADR-031）：`[{ id, name }]`，依 ID 去重。只選方向、沒勾標籤時是空陣列
// （方向不計分）。呼叫端直接給 `input.interestTagIds`（測試用）時以它為準。
//
// 這次請求自己帶了興趣關鍵字（AI 聊天「這次想排資安」）時回空陣列：興趣軸只看這次的關鍵字，
// 與「這次的 interests 蓋掉已存的 interests」同一條規則（ADR-031 修法 A，2026-11-23）。
// 只影響這一次的興趣軸；S_tag、s_vec 仍讀已存的勾選，也不寫入任何資料。
// 實測（2026-11-23，與同一時間點的舊版比）：有勾選的帳號 42 個聊天關鍵字情境，課表與舊版完全相同。
function pickInterestTagIds(requestValue, prefs, input) {
  if (Array.isArray(requestValue)) {
    return requestValue.filter(item => item && typeof item.id === 'string')
      .map(item => ({ id: item.id, name: String(item.name ?? item.id) }));
  }
  if (hasItems(input.interests) || hasItems(input.preferredKeywords)) return [];
  return resolveInterestSelections(readInterestPreferences(prefs).interestSelections).tags
    .map(({ tag }) => ({ id: tag.id, name: tag.name }));
}

// 陣列型偏好：空陣列不帶任何資訊，視同「未指定」並退回已儲存偏好。
// 若用 `||`，空陣列在 JS 是 truthy，會把使用者存好的偏好整個蓋掉。
function pickList(requestValue, savedValue) {
  if (Array.isArray(requestValue) && requestValue.length > 0) return requestValue;
  if (Array.isArray(savedValue) && savedValue.length > 0) return savedValue;
  return [];
}

// 純 request 狀態（本次操作的當下選課狀態），不從已儲存偏好回填。
function pickRequestList(requestValue) {
  return Array.isArray(requestValue) && requestValue.length > 0 ? requestValue : [];
}

function pickFlag(requestValue, savedValue, fallback = false) {
  return requestValue ?? savedValue ?? fallback;
}

function pickNumber(requestValue, savedValue, fallback) {
  return requestValue || savedValue || fallback;
}

function buildBlockedPeriods(input, prefs) {
  // request 與已儲存偏好都可能帶時間字串（例如 "08:00"），一律先正規化成
  // 排課引擎認得的 { day, period }，否則比對時 bp.day 為 undefined 會靜默失效。
  const blockedPeriods = normalizeBlockedPeriods(
    input.overrideBlockedPeriods === true
      ? input.blockedPeriods
      : pickList(input.blockedPeriods, prefs.blockedPeriods)
  );

  if (pickFlag(input.mondayFree, prefs.mondayFree)) {
    for (let period = 1; period <= PERIODS_PER_DAY; period += 1) {
      if (!blockedPeriods.some(item => item.day === MONDAY && item.period === period)) {
        blockedPeriods.push({ day: MONDAY, period });
      }
    }
  }

  return blockedPeriods;
}

export function buildScheduleConstraints(input = {}, prefs = {}, context = {}) {
  const scheduleOptions = { ...readScheduleOptions(prefs), ...normalizeScheduleOptions(input.scheduleOptions) };
  const requestedMax = input.maxCredits ?? scheduleOptions.maxCredits ?? prefs.targetCreditsMax;
  const requestedMin = scheduleOptions.minCredits == null
    ? prefs.targetCreditsMin
    : Math.max(scheduleOptions.minCredits, prefs.targetCreditsMin ?? 0);
  const overload = pickFlag(input.allowCreditOverload, scheduleOptions.allowCreditOverload ?? prefs.allowCreditOverload);
  return {
    ...(Object.keys(scheduleOptions).length ? { scheduleOptions } : {}),
    // #13：必修範圍必須依學生的系所與年級收斂，否則全校 2094 筆必修都會被
    // 當成這位學生的必修。這兩個值先前沒有帶進排課限制，排課引擎無從判定。
    department: input.department || prefs.department || null,
    gradeLevel: pickNumber(input.gradeLevel, prefs.gradeLevel, null),
    degree: input.degree || prefs.degree || undefined,
    // 必修不得換班（資工系明文），因此必修範圍要再收斂到班別。
    // 見 `docs/COURSE_SELECTION_RULES.md` 第八節。
    className: input.className || prefs.className || null,

    // 校規：上限 25、下限 12（四年級 9），超修申請後 30。
    // 見 `docs/COURSE_SELECTION_RULES.md`；未指定時交由排課引擎依年級與超修選擇決定。
    maxCredits: requestedMax == null ? undefined : Math.min(requestedMax, overload ? 30 : 25),
    minCredits: input.minCredits ?? requestedMin ?? undefined,
    allowCreditOverload: overload,
    // 使用者在設定頁、首頁或對話中設定過學分上限：排課以最高學分為目標（見 scheduler 的 fillToMaxCredits）。
    fillToMaxCredits: input.fillToMaxCredits ?? Number.isInteger(scheduleOptions.maxCredits),
    // 每日課程數上限沒有校方依據，不再預設 4 門。
    maxCoursesPerDay: input.maxCoursesPerDay ?? scheduleOptions.maxCoursesPerDay ?? undefined,
    blockedPeriods: buildBlockedPeriods(input, prefs),

    noMorningClasses: pickFlag(input.noMorningClasses, prefs.noMorningClasses),
    noEveningClasses: pickFlag(input.noEveningClasses, scheduleOptions.noEveningClasses ?? prefs.noEveningClasses),
    lunchBreakFree: pickFlag(input.lunchBreakFree, prefs.lunchBreakFree),

    noMidterm: pickFlag(input.noMidterm, prefs.noMidterm),
    noGroupReport: pickFlag(input.noGroupReport, prefs.noGroupReport),
    noRollCall: pickFlag(input.noRollCall, prefs.noRollCall),
    discussion: pickFlag(input.discussion, prefs.preferDiscussion),
    learnMore: pickFlag(input.learnMore, prefs.learnMore),
    weightDaily: pickFlag(input.weightDaily, prefs.weightDaily),
    hideConflict: pickFlag(input.hideConflict, prefs.hideConflict),
    practicalExam: pickFlag(input.practicalExam, prefs.practicalExam),
    finalReport: pickFlag(input.finalReport, prefs.finalReport),
    englishTaught: pickFlag(input.englishTaught, prefs.englishTaught),

    mustTakeCourseIds: [...new Set([
      ...pickList(input.mustTakeCourseIds, prefs.mustTakeCourses), ...(scheduleOptions.requiredSectionIds ?? []),
    ])],
    avoidInstructors: hasItems(input.avoidInstructors)
      ? input.avoidInstructors
      : scheduleOptions.avoidInstructors ?? pickList(undefined, prefs.avoidInstructors),
    // 修課歷史直通，**不做 request／偏好合併**。
    //
    // `pickList()` 的用途是「request 可以覆蓋已儲存偏好」，但修課歷史沒有任何
    // 呼叫端會在 request 裡送：`POST /api/schedule/generate` 不送，AI Agent 的
    // `run_csp_scheduler` 工具參數也不含它（見 `promptService.js`）。寫成雙來源
    // 合併只會暗示一個不存在的覆蓋能力，還讓模型有機會塞造假的修課紀錄。
    //
    // 先前這裡是 `completedCourseIds: pickList(input.completedCourseIds, prefs.completedCourseIds)`，
    // 兩邊恆為 `undefined` 與 `[]`，結果永遠是空陣列——這正是已修排除從未生效的原因之一。
    // 已修課號改由 `skills/scheduler.js` 呼叫 `data/courseHistory.js` 當場推導。
    courseHistory: prefs.courseHistory ?? [],

    // 課程評價直通，**不做 request／偏好合併**——與 courseHistory 同理：沒有
    // 呼叫端會在 request 送評價（`promptService.js` 的 tool 契約也不含它）；
    // 寫成雙來源合併只會暗示一個不存在的覆蓋能力，還讓 Agent 有機會塞造假評分。
    // 由 `scheduleService.js` 從 `getAll('reviews')` 取得後放進 `context`。
    courseReviews: context.courseReviews ?? [],

    // roadmap #5B：學到的偏好權重直通，**不做 request／偏好合併**——與
    // courseReviews／courseHistory 完全同理：沒有呼叫端會在 request 送它，
    // 寫成雙來源合併只會讓 Agent 有機會塞一份造假的個人化權重進來。
    // 由 `scheduleService.js` 呼叫 `getSchedulingPreferenceWeights()` 取得後
    // 放進 `context`；`null` 代表沒有可用的學習結果，排課退回顯式 0/1 行為。
    learnedPreference: context.learnedPreference ?? null,

    // 畢業缺口與每學期配額只由後端依正式規則、歷史修課與 profile 計算。
    // 不接受 request 覆寫，否則 REST 或 Agent 都能偽造一份較寬鬆的類別配額。
    graduationPlanning: context.graduationPlanning ?? null,

    // 本次規劃的避開清單（移除課程後立即生效），**純 request、不從 prefs 回填**。
    //
    // 形狀是 `[{ sectionId, reason, scope, catalogCourseCode, instructor, courseName }]`，
    // 由 `scheduleService.resolveSessionAvoidances()` 從 `Courses` 解析後放進來——
    // 呼叫端只送得出 `sectionId` 與 `reason`，課號與教師一律由伺服器重查。
    //
    // **為什麼不併進上面的 `avoidInstructors`**：那是**持久化**的 profile 欄位
    // （`database.js` 的 `avoid_instructors`），而 `pickList()` 的語意是「request
    // 非空就覆蓋已儲存偏好」——把本次避開的教師塞進去，會把使用者存好的避開教師
    // 清單整包蓋掉。立場與 `nonNegotiablePreferenceIds` 相同：「這次不想要」不該
    // 靜默沉澱成永久設定，要永久固定應該走 update_preferences。
    sessionAvoidances: pickRequestList(input.sessionAvoidances),
    scheduleAvoidances: context.scheduleAvoidances ?? [],

    selectedCourseIds: pickRequestList(input.selectedCourseIds),
    watchingCourseIds: pickRequestList(input.watchingCourseIds),
    // 使用者在課程瀏覽器手動勾選的課（`POST /api/schedule/generate` 的 `courseIds`）。
    // 這些課不得因系外選修認列條件被靜默剔除——那條規則講的是能不能計入畢業學分，
    // 不是能不能修。屬本次操作的當下狀態，不從已儲存偏好回填。
    explicitCourseIds: pickRequestList(input.explicitCourseIds),
    courseStates: input.courseStates || {},

    preferCompact: pickFlag(input.preferCompact, prefs.preferCompact),
    preferEasyCourses: pickFlag(
      input.preferEasyCourses ?? input.preferEasy,
      prefs.preferEasyCourses ?? prefs.preferEasy
    ),
    // roadmap #5B：難度**方向**的另一半，與 `preferEasyCourses` 同層級的顯式旗標。
    // 兩者同時為 true 是使用者自己的條件互相矛盾，由 `scheduler.js` 的
    // `resolveEasyDirection()` 統一視為未表態並發出警告——這裡不做取捨，
    // 因為合併層無從判斷哪一個才是使用者真正的意思。
    preferChallengingCourses: pickFlag(
      input.preferChallengingCourses,
      prefs.preferChallengingCourses
    ),
    preferredTrack: Object.hasOwn(input, 'preferredTrack') ? input.preferredTrack : prefs.preferredTrack || null,
    // 興趣關鍵字只來自這次請求（AI 聊天單次排課「這次想排資安」）。
    // 已存的文字興趣欄位已移除（ADR-032，2026-11-23），長期興趣改由下方的 interestTagIds 表達。
    preferredKeywords: pickRequestList(input.preferredKeywords),
    // **不從 `preferenceTags` 回填**（roadmap #10）。
    //
    // 這裡原本是 `prefs.interests ?? prefs.preferenceTags`，而 `prefs.interests`
    // 這個欄位並不存在，因此永遠退回偏好標籤——`#不排早八`、`#全英授課`、
    // `#盡量集中排課` 這些**排課偏好**被當成**興趣主題**，拿去比對課程名稱、
    // 課程介紹與 ragTag（見 scheduler.js 的 getInterestScore()）。那是兩件不同
    // 的事：前者講「什麼時候上課、用什麼形式上課」，後者講「想學什麼主題」。
    // 實測 demo 帳號 16 門可修課 0 門命中，「興趣」這個維度從來沒有真正生效過。
    //
    // 移除 fallback 後沒有興趣關鍵字時 `interests` 為空陣列，
    // `hasExpressedPreference` 會據實回報，而不是靠比不中的標籤假裝有偏好。
    interests: pickRequestList(input.interests),
    // 課程主題問答勾選的標籤，與上面的關鍵字一起構成排課的「興趣」軸（ADR-031）。
    // 關鍵字仍保留：AI 聊天的單次排課（「這次想排資安」）靠它。
    interestTagIds: pickInterestTagIds(input.interestTagIds, prefs, input),

    digitalCreditsNeeded: pickFlag(input.digitalCreditsNeeded, prefs.digitalCreditsNeeded),

    // roadmap #21：opt-in 放寬階梯的開關，預設 false——沒有任何呼叫端會
    // 設定這個旗標，因此改動前後行為完全相同。`pickFlag` 的 `??` 語意讓
    // `false` 也是有效的明確覆蓋值，跟其餘布林旗標一致。
    allowRelaxation: pickFlag(input.allowRelaxation, prefs.allowRelaxation),
    // 放寬階梯的順序，使用者可自訂（constraintId 陣列，例如
    // `['LUNCH_BREAK_FREE', 'NO_MORNING_CLASSES', 'NO_EVENING_CLASSES']`）；
    // 未提供時 `scheduler.js` 會退回 `constraintSchema.js` 的預設順序。
    timePreferencePriority: pickList(input.timePreferencePriority, scheduleOptions.timePreferencePriority ?? prefs.timePreferencePriority),
    // Roadmap #24：這次請求中絕對不可被自動放寬的偏好。
    //
    // **純 request、不從 prefs 回填**——「這次絕對不行」是當下這句話的語氣，
    // 不該靜默沉澱成永久設定；使用者要永久固定應該走 update_preferences。
    nonNegotiablePreferenceIds: Array.isArray(input.nonNegotiablePreferenceIds)
      ? input.nonNegotiablePreferenceIds
      : [],
  };
}

export default { buildScheduleConstraints };

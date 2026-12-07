import { isApplicationInternship } from '../data/internshipCourse.js';
import { Router } from 'express';
import { getAll } from '../db/database.js';
import {
  buildGraduationPlanning,
  suggestSemesterCredits,
  resolveRequiredCredits,
} from '../data/graduationPlanning.js';
import { normalizeDepartment } from '../utils/text.js';
import { parseClassName, buildStudentScope } from '../skills/courseScope.js';
import {
  annotateCourseCategory,
  CATEGORY_OUTSIDE_ELECTIVE,
  CATEGORY_GENERAL_EDUCATION,
} from '../skills/courseCategory.js';
import { filterCategorizedCourses } from '../skills/courseQuery.js';
import { evaluateGeneralEducationProgress } from '../data/generalEducationRecognition.js';
import { countsTowardGraduation } from '../data/generalEducation.js';
import { getUserPreferences } from '../services/memoryService.js';
import { requireIdentity } from '../middleware/requireIdentity.js';
import { requireServiceConsent } from '../middleware/requireConsent.js';
import {
  getPassedCourseCodes,
  getEarnedCreditsAttribution,
} from '../data/courseHistory.js';
import { classifyCsCourse, CATEGORY_CORE_ELECTIVE } from '../data/csCurriculum.js';

export { resolveRequiredCredits };

// 資工系「本系選修」拆成核心選修與一般選修（114 學年度必選修科目表：核心 12、選修 16）。
// 核心選修超過 12 學分的部分計入一般選修（2026-12-03 使用者決定）；不在核心清單上的本系選修都算一般。
// 只有資工系有科目表分類，其他系所回傳 null，畫面不顯示拆分。
export const CS_CORE_ELECTIVE_CREDITS = 12;
export const GRADUATION_RECOMMENDATION_LIMIT = 20;
export function buildElectiveBreakdown({ department, electiveCourses = [], electiveRequired = null } = {}) {
  if (department !== '資訊工程學系' || !Number.isFinite(electiveRequired)) return null;
  let coreEarned = 0;
  let total = 0;
  for (const course of electiveCourses) {
    const credits = Number(course.credits) || 0;
    total += credits;
    const classified = classifyCsCourse({ catalogCourseCode: course.courseCode, name: course.courseName });
    if (classified?.category === CATEGORY_CORE_ELECTIVE) coreEarned += credits;
  }
  const coreRequired = CS_CORE_ELECTIVE_CREDITS;
  const generalRequired = Math.max(0, electiveRequired - coreRequired);
  const coreCounted = Math.min(coreEarned, coreRequired);
  const generalEarned = total - coreCounted;
  return {
    core: { required: coreRequired, earned: coreEarned, gap: Math.max(0, coreRequired - coreEarned) },
    general: { required: generalRequired, earned: generalEarned, gap: Math.max(0, generalRequired - generalEarned) },
    source: '114 學年度資訊工程學系必選修科目表',
  };
}

const router = Router();

// 先前這裡寫死 必修60／選修40／通識20／系外8（合計 128），沒有任何出處，
// 且與官方必選修科目表不符——以資訊工程學系為例，實際是
// 本系必修 63／本系選修 28／外系選修 9／通識基礎 16／通識選修 12。
// 各系畢業總學分也不一致（128／130／131／134／156）。
// 見 `docs/COURSE_SELECTION_RULES.md` 與 `server/src/data/graduationRequirements.js`。
// 畢業學分規定**只信官方對照表**（`graduationRequirements.js`）。
//
// 先前這裡查不到系所時會退回 `user.requiredCredits`——那個欄位早在 2026-08-04
// 就已經從 `users.json` 刪除（原本存的是必修60／選修40／通識20／系外8這批
// 沒有出處的捏造數字，而且優先度比官方值還高，蓋掉官方值毫無跡象，這批數字
// 才能存活到那時候）。欄位刪了但退回它的程式碼還留著，變成一段打不到、
// 也沒有意義的防禦。查不到就是查不到，明確回報，不再猜。
// 課程類別 → 畢業學分缺口分類。
//
// `annotateCourseCategory()` 回傳的是**修課視角**的類別（核心選修／一般選修分開，
// 因為排課優先度不同）；畢業學分只認「本系選修」一格，兩者在此收斂。
const CATEGORY_TO_GAP = new Map([
  ['必修', 'required'],
  ['核心選修', 'elective'],
  ['一般選修', 'elective'],
  // 未被資工必選修科目表細分的選修：`classifyCsCourse()` 依**課名**比對，比對不到
  // 就退回 MySQL 原始的 `選修`。實測資訊工程學系 119 門候選中有 11 門是這種
  // （高等資訊安全、影像處理、資訊保密與安全…），它們確實是本系開的選修課，
  // 漏掉這一行會讓它們永遠不被推薦。細不細分是課程地圖的涵蓋度問題，
  // 不是「這門課算不算本系選修」的問題。
  ['選修', 'elective'],
  ['系外選修', 'external'],
  ['通識', 'general'],
]);

const GAP_LABELS = {
  required: '本系必修',
  elective: '本系選修',
  general: '通識',
  external: '外系選修',
  unspecified: '自由選修',
};

// 補學分推薦的候選池。
//
// **先前只撈本系開的課**（`parseClassName(course.department).department === department`），
// 所以 `general` 與 `external` 兩個缺口實務上永遠推不出東西——使用者缺 4 學分通識，
// 系統卻只能推本系選修。
//
// 三種範圍**全部重用 `courseQuery.js` 的 `filterCategorizedCourses()`**，不在這裡另寫
// 一套班級規則：它已經處理好 active term 過濾、系外選修的學制相符檢查，以及通識
// 「不屬於任何班級但全校適用」這個特例。搜尋、排課、Agent 三條路徑都走它，
// 畢業推薦再自己寫一套只會第四次漂移。
async function collectRecommendationCandidates(department, scope) {
  const all = await getAll('courses');

  // 本人班級的課（必修／核心選修／一般選修）＋ 通識。
  const ownAndGeneral = filterCategorizedCourses(all, {}, scope, { includeGeneralEducation: true });
  // 系外選修要指定 category 才拿得到——它不在本人班級範圍內。
  const outside = filterCategorizedCourses(all, { category: CATEGORY_OUTSIDE_ELECTIVE }, scope);

  // `filterCategorizedCourses` 會過濾掉非本學期的課，但本系課程仍沿用原本的
  // 班級名稱比對，避免因為 scope 解析不到而讓既有的本系推薦整個消失。
  const ownByClassName = all.filter(course =>
    parseClassName(course.department).department === department
  );

  const seen = new Set();
  return [...ownAndGeneral, ...outside, ...ownByClassName].filter(course => {
    const key = course.id ?? course.catalogCourseCode;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// 補學分推薦：只推**真的補得上某個缺口**的課。
//
// 先前這裡是 `departmentCourses[0]`——沒有排序、沒有排除不計入畢業學分的課，
// 也沒有比對缺口。實測結果是資訊工程學系 119 門候選裡第一門就是 0 學分的
// `班級活動`（`GEID0010`），它補不了任何缺口，前端還會把它標成「通識推薦」，
// 而它的真實分類是必修。roadmap #23 的驗收標準「推薦補學分課程前，先驗證課程
// 能補足指定 gap」因此明確未通過。
//
// 抽成純函式（比照同檔的 `resolveRequiredCredits()`）：專案沒有 supertest，
// 這樣才測得到，不必啟動整個 Express app。
export function buildCreditRecommendations({
  courses = [],
  scope = null,
  gaps = null,
  passedCourseCodes = new Set(),
  rule = null,
  limit = 3,
} = {}) {
  // 缺口算不出來（系所查不到或沒有修課歷史）時不推薦——沒有缺口就無從驗證
  // 「這門課補得上」，硬推等於回到舊行為。
  if (!gaps) return [];

  const candidates = [];

  for (const course of courses) {
    // 已修過並通過的課不再推薦。
    if (passedCourseCodes.has(course.catalogCourseCode)) continue;
    // 不計入畢業學分的課（班級活動／體育／國防科技）補不了任何缺口。
    // 沿用既有判定，不自己另寫 0 學分規則——`LAND2012P` 那類 1 學分實習
    // 已經證明學分數不是可靠判準。
    if (!countsTowardGraduation(course)) continue;
    // 校外、企業實習須另外申請，不當成補學分建議。
    if (isApplicationInternship(course)) continue;

    const annotated = annotateCourseCategory(course, scope);
    if (annotated.eligibility === 'ineligible') continue;

    const gapKey = CATEGORY_TO_GAP.get(annotated.category);
    if (!gapKey) continue;

    // 資格未確認的課（#13B 的 B～F 類）原則上不主動推薦：不能一邊說「資格待確認」
    // 一邊叫使用者去修。
    //
    // **通識是唯一的例外**，而且理由是官方明載的：`docs/COURSE_SELECTION_RULES.md`
    // 寫「這四個領域名稱……它們不是班級，適用全校學生」。GE 之所以是 `unknown`，
    // 是因為 #13B 對整個 B 類一視同仁地保守處理，並沒有針對這條官方事實細分。
    //
    // 不改 `resolveCourseEligibility()`——那是 #13B／#13C 的範圍。這裡只在
    // **推薦**這個情境放行，並且把「資格待確認」照實標出來讓使用者看見：
    // 推薦是「你還缺 4 學分通識，這幾門可以補」，不是宣稱他一定選得上。
    // 不放行的話，缺通識的使用者永遠看不到任何通識建議——那正是本次要修的問題。
    const needsEligibilityConfirmation = annotated.eligibility === 'unknown';
    if (needsEligibilityConfirmation && annotated.category !== CATEGORY_GENERAL_EDUCATION) continue;
    // #13C／#13D（2026-09-18）之後，學院綜合班、學分學程等 B～F 班級可能判定為
    // eligible，但那只回答「能不能修」，不回答「算哪一類畢業學分」。它們的類別
    // 多半是 MySQL 原始的 `選修`，而上面的 CATEGORY_TO_GAP 會把 `選修` 對到
    // **本系選修**——那是為本系未細分的選修設計的，套到學院綜合班或學程課程上
    // 就是錯誤的學分歸屬。沒有歸屬規則前，B～F 只推通識。
    const isNonDepartmentClass = Boolean(annotated.classGroup) && annotated.classGroup !== 'A';
    if (isNonDepartmentClass && annotated.category !== CATEGORY_GENERAL_EDUCATION) continue;

    const gapBefore = Number(gaps[gapKey] || 0);
    if (gapBefore <= 0) continue;

    const credits = Number(course.credits) || 0;
    if (credits <= 0) continue;

    candidates.push({ course: annotated, gapKey, gapBefore, credits, needsEligibilityConfirmation });
  }

  // 明確的排序規則，不再依賴陣列原始順序：缺口大的分類優先 → 學分高者優先 →
  // 課號穩定排序（同分時每次結果一致，測試才釘得住）。
  candidates.sort((left, right) =>
    right.gapBefore - left.gapBefore
    || right.credits - left.credits
    || String(left.course.catalogCourseCode).localeCompare(String(right.course.catalogCourseCode))
  );

  // 一門課開多個班次時只推薦一次。
  //
  // 候選來自 `Course_Sections`，同一個 `catalogCourseCode` 可能有好幾個班次
  // （實測「系統分析與設計」在資訊工程學系底下就有兩個），對「你還缺 6 學分
  // 本系選修」這件事而言它們是同一個答案，列兩次只是佔掉推薦名額。
  // 判定用 `catalogCourseCode`，與本 route 既有的已修排除同一個鍵。
  const seen = new Set();
  const unique = candidates.filter(({ course }) => {
    const key = String(course.catalogCourseCode || '').trim() || `id:${course.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  // **每個有缺口的分類至少先推一門，再用剩下的名額補**。
  //
  // 單純照上面的排序取前 3 名會讓最大的缺口吃掉全部名額：實測 demo 帳號
  // 本系選修缺 6、通識缺 4，三個名額全被本系選修佔滿，使用者永遠看不到
  // 通識該修什麼——那正是「補學分建議」最該回答的問題。
  // 分類之間仍照缺口大小排序，所以最大的缺口還是排第一個。
  const byGap = new Map();
  for (const item of unique) {
    if (!byGap.has(item.gapKey)) byGap.set(item.gapKey, []);
    byGap.get(item.gapKey).push(item);
  }

  const selected = [];
  // `unique` 已排序，因此各分類的內部順序、以及分類第一次出現的順序都已是缺口大→小。
  while (selected.length < limit) {
    let added = false;
    for (const queue of byGap.values()) {
      if (selected.length >= limit) break;
      if (queue.length === 0) continue;
      selected.push(queue.shift());
      added = true;
    }
    if (!added) break;
  }

  return selected.map(({ course, gapKey, gapBefore, credits, needsEligibilityConfirmation }) => ({
    type: 'suggestion',
    title: `補足${GAP_LABELS[gapKey]}`,
    message: `${course.name}（${credits} 學分）可計入${GAP_LABELS[gapKey]}，`
      + `目前尚缺 ${gapBefore} 學分。`
      // 資格待確認的課要在文字裡講出來，不能只放進一個前端可能忽略的旗標。
      + (needsEligibilityConfirmation ? '此類課程的正式適用對象尚待系辦確認，選課前請再確認資格。' : ''),
    course,
    needsEligibilityConfirmation,
    // 讓前端不必再猜這是哪一類推薦——先前它把所有非 warning 的推薦
    // 一律寫死顯示「通識推薦」。
    fillsGap: gapKey,
    gapLabel: GAP_LABELS[gapKey],
    gapBefore,
    credits,
    ruleVersion: rule?.ruleVersion ?? null,
    ruleSource: rule?.ruleSource ?? null,
  }));
}

async function handleGraduation(req, res) {
  try {
    const identity = req.identity;

    const users = await getAll('users');
    const user = users.find(item => String(item.studentId) === String(identity.canonicalId)) || {};

    // 系所以**排課使用的同一份 profile** 為準。
    //
    // 先前這裡讀的是 `users.json` 的 `user.department`，但排課讀的是
    // `User_Profiles`。同一位使用者的系所存在兩處，兩邊可以各自漂移——
    // 畢業進度與課表會依不同的系所計算而毫無跡象（稽核報告 F16）。
    // `getUserPreferences()` 是排課用的同一支，因此兩邊必然一致。
    const profile = await getUserPreferences(identity);

    // 畢業學分依系所而定，沒有全校通用的預設值。查不到對照時明確回報，
    // 不得用臆測的數字讓畫面看起來正常。
    const department = normalizeDepartment(profile?.department ?? user.department);

    // 依 `program + degree + admissionYear` 解析適用的規則版本（Roadmap #23）。
    // 入學年度未知，或該學年度的科目表尚未取得時，`appliedFallbackVersion` 為 true，
    // 並附上說明——不假裝套用的就是該學生入學年度的規則。
    const graduationPlanning = buildGraduationPlanning({ ...profile, department });
    const rule = graduationPlanning.rule;
    const requirement = rule.requirement;
    const warnings = [];

    const {
      required, totalRequired, earned, totalEarned, gaps, courseHistoryAvailable,
    } = graduationPlanning;
    const { warning: requirementWarning } = resolveRequiredCredits(requirement);
    if (requirementWarning) {
      warnings.push(requirementWarning);
    } else if (requirement.needsVerification) {
      // 對照表裡有這個系所，但抽取結果被標記為可疑、尚待人工複核——
      // 跟「查不到系所」是不同的情境，資料本身還是來自官方對照表，只是加註提醒。
      warnings.push(`「${department}」的畢業學分資料尚待人工複核，缺口僅供參考。`);
    }

    // 規則版本退回預設時要說出來。這是 #23 的核心誠實要求：目前只有 114 學年度
    // 一版真實資料，套用在 112／113 入學生身上時使用者必須看得到這件事。
    if (rule.appliedFallbackVersion && rule.fallbackReason) {
      warnings.push(rule.fallbackReason);
    }

    const courseHistoryMessage = courseHistoryAvailable
      ? null
      : '缺少歷史修課資料，請至 MyFCU 擷取歷史修課資料並匯入。';
    // 已修學分由 `courseHistory` 當場算，不再讀獨立存的 `earnedCredits`／
    // `completedCredits`（2026-08-11 已從 `users.json` 移除）。
    // 兩支函式與排課共用同一份 `data/courseHistory.js`，因此畢業進度與
    // 排課的已修判定必然一致。
    // `required` 查不到系所時是 `null`（見 resolveRequiredCredits）；
    // 只看 courseHistoryAvailable 的話，「有修課歷史但系所查不到」會讓
    // Object.entries(null) 直接丟例外，把整支 route 打成 500。
    // 已修排除改用跨學期穩定的課號，與排課引擎同一套判定。
    //
    // 先前這裡是 `new Set(user.completedCourseIds)` 比對 `course.id`：
    // `completedCourseIds` 恆為空陣列（歷史修課存的是課號，不是當學期 section id），
    // 所以這個排除從來沒有生效過，「建議補足系上課程」可能推薦一門已經修過
    // 並及格的課。`course.id` 也不是課程識別碼，而是「班級 + 課程」的組合。
    const passedCourseCodes = new Set(getPassedCourseCodes(profile.courseHistory));

    // 「這些學分是哪些課湊出來的」。與 `getEarnedCredits()` 共用同一組篩選，
    // 各分類總和恆等於上面的 `earned`（由 G10 測試釘住）。
    const attribution = courseHistoryAvailable
      ? getEarnedCreditsAttribution(profile.courseHistory, rule)
      : null;

    const scope = buildStudentScope(profile);

    // 通識畢業認列：把 `general` 這一桶拆成基礎必修與選修（Roadmap #23）。
    //
    // **直接吃 attribution 的結果**，不自己再篩一次「已通過、最新一次、屬於哪一類」
    // ——那組篩選是 `courseHistory.js` 的職責，兩邊各寫一套必然漂移。
    const generalEducation = attribution
      ? evaluateGeneralEducationProgress({
        generalEntries: attribution.general.courses,
        admissionYear: rule.admissionYear,
        requirement,
      })
      : null;

    if (generalEducation?.notes?.length) warnings.push(...generalEducation.notes);

    const recommendations = buildCreditRecommendations({
      courses: await collectRecommendationCandidates(department, scope),
      scope,
      gaps,
      passedCourseCodes,
      rule,
      // 畢業頁以課程卡列出，一次給 20 門（2026-12-03 使用者要求；預設 3 門留給其他呼叫端）。
      limit: GRADUATION_RECOMMENDATION_LIMIT,
    });

    res.json({
      department,
      courseHistoryAvailable,
      courseHistoryMessage,
      totalRequired,
      totalEarned,
      required,
      earned,
      gaps,
      // 逐門認列追溯：每一筆帶課號、學分、修課學期、規則版本與出處。
      attribution,
      // 通識拆成基礎必修／選修兩個缺口。`gaps.general` 維持總數不變（向後相容），
      // 這裡是額外的細分——先前系統只知道「通識共缺 N」，不知道缺在哪一邊。
      generalEducation,
      // 本系選修拆成核心／一般（只有資工系）。`gaps.elective` 維持總數不變。
      electiveBreakdown: attribution ? buildElectiveBreakdown({
        department,
        electiveCourses: attribution.elective.courses,
        electiveRequired: required?.elective,
      }) : null,
      // 這次用的是哪一版規則、從哪來、是不是退回了預設版本。
      ruleVersion: rule.ruleVersion,
      ruleSource: rule.ruleSource,
      ruleCoverage: rule.coverage,
      appliedFallbackVersion: rule.appliedFallbackVersion,
      admissionYear: rule.admissionYear,
      warnings,
      recommendations,
      watchlist: user.watchlist || [],
      skillTree: user.skillTree || [],
      overallScore: user.overallScore || 0,
      overallScoreMax: user.overallScoreMax || 100,
    });
  } catch (err) {
    res.status(err.status || 500).json({
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
    });
  }
}

// 首次設定的建議學分（2026-12-07）：只算總學分缺口，不跑整份畢業進度與推薦課。
router.get('/credit-suggestion', requireIdentity, requireServiceConsent, async (req, res) => {
  try {
    const profile = await getUserPreferences(req.identity);
    const planning = buildGraduationPlanning({ ...profile, department: normalizeDepartment(profile?.department) });
    const floor = Number(profile?.targetCreditsMin) || 12;
    const suggestion = suggestSemesterCredits(planning, { floor });
    res.json({
      suggestion,
      reason: suggestion ? null : planning.warnings?.[0] ?? '資料不足，無法估算建議學分。',
    });
  } catch (err) {
    console.error('Credit suggestion error:', err.message);
    res.status(500).json({ error: '無法估算建議學分。' });
  }
});
router.get('/me', requireIdentity, requireServiceConsent, handleGraduation);
router.get('/:studentId', requireIdentity, requireServiceConsent, handleGraduation);

export default router;

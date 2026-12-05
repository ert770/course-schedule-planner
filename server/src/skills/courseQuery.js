import { getAll, getById } from '../db/database.js';
import { isCourseGradeEligible } from '../data/courseGradeLevel.js';
import { summarizeReviews } from './reviewStats.js';
import { attachReviewFacets } from './courseReviewFacets.js';
import { classSuffixCovers, isOwnDepartmentElective, parseClassName } from './courseScope.js';
import {
  annotateCourseCategory,
  refineOutsideElectiveScopeReason,
  CATEGORY_CORE_ELECTIVE,
  CATEGORY_ELECTIVE,
  CATEGORY_GENERAL_EDUCATION,
  CATEGORY_OUTSIDE_ELECTIVE,
  CATEGORY_REQUIRED,
} from './courseCategory.js';
import { evaluateOutsideElective } from './outsideElective.js';
import { getAbbreviations } from '../data/departmentMapping.js';
import { normalizeDepartment } from '../utils/text.js';

export const COURSE_SEARCH_CATEGORIES = new Set([
  CATEGORY_REQUIRED,
  CATEGORY_CORE_ELECTIVE,
  CATEGORY_ELECTIVE,
  CATEGORY_OUTSIDE_ELECTIVE,
  CATEGORY_GENERAL_EDUCATION,
]);

function courseSearchError(message, code, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

function textIncludes(value, keyword) {
  return String(value || '').toLowerCase().includes(keyword);
}

function getCourseTimeBlocks(course) {
  if (Array.isArray(course.timeBlocks) && course.timeBlocks.length > 0) {
    return course.timeBlocks;
  }

  if (course.dayOfWeek === null || course.dayOfWeek === undefined) return [];
  return [{
    dayOfWeek: course.dayOfWeek,
    startPeriod: course.startPeriod,
    endPeriod: course.endPeriod,
  }];
}

// 課程上所有可以拿來比對文字的欄位（2026-12-05 使用者要求：和課有關的欄位全部都要查得到）。
// 修課人數與上限不在內（使用者決定不用）。
const COURSE_TEXT_FIELDS = [
  'name', 'code', 'catalogCourseCode', 'courseId', 'selectionCode', 'instructor', 'teacher',
  'department', 'description', 'ragTag', 'location', 'prerequisites', 'assessmentSummary',
];

function textOf(value) {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(textOf).join(' ');
  if (typeof value === 'object') return Object.values(value).map(textOf).join(' ');
  return String(value);
}

// 一門課的全文：課程欄位，加上（有掛評價時）評價摘要與評價關鍵字。
function courseSearchText(course, { includeReviews = false } = {}) {
  const parts = COURSE_TEXT_FIELDS.map(field => textOf(course[field]));
  if (includeReviews && course.reviewFacets) {
    parts.push(textOf(course.reviewFacets.summaries), textOf(course.reviewFacets.keywords));
  }
  return parts.join('\n').toLowerCase();
}

// keyword 以空白分詞，每個詞都要出現（AND）；keywords 陣列任一個出現即可（OR）。
// 例：「人工 智慧」→ 兩個詞都要命中；keywords: [日文, 韓文] → 有一個命中就算。
export function splitKeyword(keyword) {
  return String(keyword ?? '').toLowerCase().split(/\s+/u).filter(Boolean);
}

function matchesFieldText(value, wanted) {
  return textOf(value).toLowerCase().includes(String(wanted).toLowerCase());
}

// 教室欄位只寫大樓簡稱加教室號（「人403」「忠308」「資電107」），學生講的是全名（「人言大樓」「圖書館」）。
// 全名先換成簡稱，比對教室欄位的開頭。
const BUILDING_ALIASES = {
  人言: '人', 忠勤: '忠', 圖書館: '圖', 語文: '語', 工學: '工', 理學: '理', 商學: '商',
  學思: '學', 土木: '土', 建築: '建', 紀念: '紀', 體育館: '體館', 行政: '行',
};

export function matchesLocation(location, wanted) {
  const text = textOf(location);
  const raw = String(wanted ?? '').trim();
  if (!raw) return true;
  if (text.toLowerCase().includes(raw.toLowerCase())) return true;
  const building = raw.replace(/(?:大樓|樓|館)$/u, '');
  const short = BUILDING_ALIASES[raw] ?? BUILDING_ALIASES[building] ?? building;
  if (!short) return false;
  // 教室欄位可能是「待排,學」這種多值，逐段比開頭。
  return text.split(/[,，]/u).some(part => part.trim().startsWith(short));
}

const BOOLEAN_FILTERS = ['hasMidterm', 'hasFinalExam', 'hasTeamwork', 'hasPresentation', 'isEnglishTaught'];
// 評價分數篩選：沒有評價資料的課一律不符合（不能把「沒有評價」當成「涼」）。
const REVIEW_MIN_FILTERS = {
  minSweetness: 'avgSweetness',
  minCoolness: 'avgCoolness',
  minRecommendScore: 'avgRecommend',
  minReviewCount: 'reviewCount',
};
const REVIEW_MAX_FILTERS = { maxDifficulty: 'avgDifficulty' };
export const REVIEW_FILTER_KEYS = [...Object.keys(REVIEW_MIN_FILTERS), ...Object.keys(REVIEW_MAX_FILTERS)];

function present(value) {
  return value !== undefined && value !== null && value !== '';
}

function applyCommonFilters(courseList, filters = {}, { filterCategory = true, matchReviews = false } = {}) {
  let courses = courseList;

  // 只比對課名與課號（全校查詢的「科目名稱」欄）；keyword 則比對所有課程文字欄位。
  if (filters.name) {
    const name = String(filters.name).toLowerCase();
    courses = courses.filter(course =>
      textIncludes(course.name, name)
      || textIncludes(course.code, name)
      || textIncludes(course.catalogCourseCode, name)
    );
  }

  const andTerms = splitKeyword(filters.keyword);
  if (andTerms.length > 0) {
    courses = courses.filter(course => {
      const text = courseSearchText(course, { includeReviews: matchReviews });
      return andTerms.every(term => text.includes(term));
    });
  }

  const orTerms = (Array.isArray(filters.keywords) ? filters.keywords : [])
    .map(term => String(term ?? '').trim().toLowerCase()).filter(Boolean);
  if (orTerms.length > 0) {
    courses = courses.filter(course => {
      const text = courseSearchText(course, { includeReviews: matchReviews });
      return orTerms.some(term => splitKeyword(term).every(part => text.includes(part)));
    });
  }

  // 單一文字欄位的篩選（部分比對、不分大小寫）。
  const FIELD_FILTERS = {
    // 開課班級。不用 department：查課頁與問答選單的 filters 已用 department 表示學生系所。
    offeringClass: course => course.department,
    location: course => course.location,
    tag: course => course.ragTag,
    prerequisite: course => course.prerequisites,
    assessment: course => course.assessmentSummary,
  };
  for (const [key, read] of Object.entries(FIELD_FILTERS)) {
    if (!present(filters[key])) continue;
    const match = key === 'location' ? matchesLocation : matchesFieldText;
    courses = courses.filter(course => match(read(course), filters[key]));
  }

  if (filterCategory && filters.category) {
    courses = courses.filter(course => course.category === filters.category);
  }

  // 一門 section 可能有多個上課區塊（例如正課分布在週一與週三）。星期與
  // 節次必須由同一個區塊同時命中，不能只看為相容舊資料保留的第一組欄位，
  // 也不能讓星期在區塊 A、節次在區塊 B 時形成假命中。
  const dayOfWeek = present(filters.dayOfWeek) ? Number(filters.dayOfWeek) : null;
  const period = present(filters.period) ? Number(filters.period) : null;
  const startFrom = present(filters.startPeriodFrom) ? Number(filters.startPeriodFrom) : null;
  const endTo = present(filters.endPeriodTo) ? Number(filters.endPeriodTo) : null;
  if (dayOfWeek !== null || period !== null || startFrom !== null || endTo !== null) {
    courses = courses.filter(course => getCourseTimeBlocks(course).some(block => (
      (dayOfWeek === null || Number(block.dayOfWeek) === dayOfWeek)
      && (period === null || (
        Number(block.startPeriod) <= period && period <= Number(block.endPeriod)
      ))
      && (startFrom === null || Number(block.startPeriod) >= startFrom)
      && (endTo === null || Number(block.endPeriod) <= endTo)
    )));
  }

  if (present(filters.credits)) {
    courses = courses.filter(course => Number(course.credits) === Number(filters.credits));
  }

  // 年級：課程的目標年級，或開課班級的年級（例：資訊三合 → 3）。
  // 用 targetGrade 而不是 gradeLevel：問答選單等呼叫端的 filters 本來就帶學生自己的 gradeLevel，
  // 那是範圍參數，不是篩選條件，共用名稱會把它們的候選池錯誤縮小。
  if (present(filters.targetGrade)) {
    const grade = Number(filters.targetGrade);
    courses = courses.filter(course => Number(course.gradeLevel) === grade
      || parseClassName(course.department).grade === grade);
  }

  if (filters.instructor) {
    courses = courses.filter(course => matchesFieldText(course.instructor ?? course.teacher, filters.instructor));
  }

  if (filters.maxStartPeriod) {
    courses = courses.filter(course => Number(course.startPeriod) >= Number(filters.maxStartPeriod));
  }

  if (filters.excludeIds && filters.excludeIds.length > 0) {
    const excluded = new Set(filters.excludeIds.map(String));
    courses = courses.filter(course => !excluded.has(String(course.id)));
  }

  // 課號、選課代碼都可以（2026-12-05：先前只比對 code，課號 IECS3021 查不到）。
  if (filters.code) {
    const codeSearch = String(filters.code).trim().toLowerCase();
    courses = courses.filter(course => [course.code, course.catalogCourseCode, course.selectionCode]
      .some(value => String(value ?? '').trim().toLowerCase() === codeSearch));
  }

  // 是／否欄位：資料沒有標示（null）的課不算符合，避免把「不知道」當成「沒有」。
  for (const key of BOOLEAN_FILTERS) {
    if (typeof filters[key] === 'boolean') {
      courses = courses.filter(course => course[key] === filters[key]);
    }
  }

  for (const [key, field] of Object.entries(REVIEW_MIN_FILTERS)) {
    if (present(filters[key])) {
      courses = courses.filter(course => Number.isFinite(course.reviewFacets?.[field])
        && course.reviewFacets[field] >= Number(filters[key]));
    }
  }
  for (const [key, field] of Object.entries(REVIEW_MAX_FILTERS)) {
    if (present(filters[key])) {
      courses = courses.filter(course => Number.isFinite(course.reviewFacets?.[field])
        && course.reviewFacets[field] <= Number(filters[key]));
    }
  }

  if (filters.language && filters.language !== 'All' && filters.language !== '全部') {
    // 課程資料沒有 language 欄位，只有 isEnglishTaught（全英授課）。先前比對 course.language，
    // 選任何語言都是 0 筆。查詢頁的選項是「English」與「中文 (Chinese)」。
    const wanted = String(filters.language).toLowerCase();
    const english = wanted.includes('english') || wanted.includes('英');
    const chinese = wanted.includes('chinese') || wanted.includes('中');
    if (english) courses = courses.filter(course => course.isEnglishTaught === true);
    else if (chinese) courses = courses.filter(course => course.isEnglishTaught !== true);
    else courses = courses.filter(course => course.language === filters.language);
  }

  return courses;
}

function isInStudentClass(course, scope) {
  const parsed = parseClassName(course.department);
  return parsed.isDepartmentClass
    && parsed.department === scope.department
    && parsed.degree === scope.degree
    && parsed.grade === scope.classYear
    && classSuffixCovers(parsed.classSuffix, scope.classSuffix);
}

function validateCategorizedSearch(filters, scope) {
  if (!scope?.resolved || !scope.classSuffix) {
    throw courseSearchError(
      '缺少班級資料，請先匯入學生班級再搜尋課程。',
      'CLASS_NAME_REQUIRED'
    );
  }

  if (filters.category && !COURSE_SEARCH_CATEGORIES.has(filters.category)) {
    throw courseSearchError('不支援的課程分類。', 'INVALID_COURSE_CATEGORY');
  }
}

function categorizeCourses(courseList, scope) {
  return courseList.map(rawCourse => {
    const course = annotateCourseCategory(rawCourse, scope);
    if (course.category !== CATEGORY_OUTSIDE_ELECTIVE) return course;

    const outsideElective = evaluateOutsideElective(course, scope);
    const refinedScopeReason = refineOutsideElectiveScopeReason(outsideElective);

    return {
      ...course,
      outsideElective,
      ...(refinedScopeReason ? { scopeReason: refinedScopeReason } : {}),
    };
  });
}

// 系外選修的搜尋與排課候選共用同一條範圍：其他系所班級、同學制。
function isSameDegreeOutsideElective(course, scope) {
  if (course.category !== CATEGORY_OUTSIDE_ELECTIVE) return false;
  const parsed = parseClassName(course.department);
  return parsed.isDepartmentClass && parsed.degree === scope.degree;
}

function isNonDepartmentClass(course) {
  const parsed = parseClassName(course.department);
  return !parsed.isDepartmentClass && Boolean(parsed.classGroup);
}

export const NON_DEPARTMENT_ELECTIVE_NOTE = '全校性選修班級，是否計入系外選修學分需向系辦確認。';

// 非系所班級開的選修（應用外語／英語選修、學院綜合班、學分學程等）：不屬於任何系所，也不是通識。
// 只收資格判定為「可修」的班級；體育、通識、必修不收（通識另有一組）。
function isEligibleNonDepartmentElective(course) {
  return isNonDepartmentClass(course)
    && course.eligibility === 'eligible'
    && course.category !== CATEGORY_GENERAL_EDUCATION
    && course.category !== CATEGORY_REQUIRED
    && !String(course.department ?? '').includes('體育');
}

// 系外與通識兩條篩選都收不到這類班級，於是西語、法文、iOS APP 這類課永遠推不出來（2026-11-28 使用者回報）。
// 探索頁的系外組與 Agent 查課共用這一份（2026-12-05 自 explorationService.js 移來）。
export function nonDepartmentElectiveSections(courses, scope) {
  return filterCategorizedCourses(courses, {}, scope, { schedulingPool: true }).filter(isEligibleNonDepartmentElective);
}

// `schedulingPool`：排課候選池比「本班課程＋通識」再寬一點（Roadmap #13C／#13D，
// 2026-09-18）。課程搜尋與 Agent 查課不帶這個選項——那兩條路徑的年級與班級
// 是使用者自己選的篩選條件，不是「這位學生能修什麼」。
//   - 同系任何年級的選修（排序由 scheduler 的跨年級扣分處理，本年級優先）
//   - B～F 類裡，依適用規則判定為 eligible 的班級（學院綜合班、學分學程等）
//   - 依規則判定為 ineligible 的 B～F 班級，連通識也不放進來——它們不是候選
//   - 同學制其他系所班級開的選修（系外選修，2026-10-07）。規格一直把它列為一般候選
//     （SCHEDULING_LOGIC.md「任何系所的選修：可修」），畢業配額也有系外這一格，但候選池
//     從來沒放進來，於是系外配額永遠補不到、對商管有興趣的學生也排不到任何一門商管課。
//     能不能認列由 scheduler 的 prepareCandidates() 依 outsideElective.js 判定，這裡不重做。
export function filterCategorizedCourses(
  courseList = [],
  filters = {},
  scope,
  { includeGeneralEducation = false, schedulingPool = false, matchReviews = false } = {}
) {
  validateCategorizedSearch(filters, scope);

  let courses = categorizeCourses(courseList, scope);
  // Roadmap #20：candidate 只能是 active term 的 sections，這是結構性過濾
  // （與下面的班級範圍過濾同一層級），不是可豁免的判斷——「明確指定仍保留」
  // 的例外只在排課階段（scheduler.js 的 prepareCandidates）適用，因為只有
  // 那裡才知道哪些課是使用者明確指定的。單純搜尋沒有這個概念，一律過濾掉。
  courses = courses.filter(course => course.term.isActiveTerm);
  // Courses.target_grade 已在資料層映射為 gradeLevel。0 表示全年級可修；
  // 1～5 必須與學生 gradeLevel 相同。未知值保留並交由 UI 標示，不假裝不符合。
  // 排課候選池例外：同系選修的 target_grade 只代表開課年級，不是限修年級。
  courses = courses.filter(course => (
    isCourseGradeEligible(course, scope.gradeLevel) !== false
    || (schedulingPool && isOwnDepartmentElective(course, scope))
  ));
  if (filters.category === CATEGORY_OUTSIDE_ELECTIVE) {
    const outside = courses.filter(course => isSameDegreeOutsideElective(course, scope));
    // 排課範圍（Agent 查課、換課）的系外選修也收全校性選修班級（例：應用外語選修），
    // 與探索頁系外組一致（2026-12-05：先前 Agent 查不到西、法、德、韓文等語言課）。
    if (schedulingPool) {
      const ids = new Set(outside.map(course => String(course.id)));
      outside.push(...courses.filter(course => isEligibleNonDepartmentElective(course) && !ids.has(String(course.id)))
        .map(course => ({ ...course, scopeReason: NON_DEPARTMENT_ELECTIVE_NOTE })));
    }
    courses = outside;
  } else if (filters.category === CATEGORY_GENERAL_EDUCATION) {
    courses = courses.filter(course => course.category === CATEGORY_GENERAL_EDUCATION);
  } else {
    courses = courses.filter(course => {
      if (schedulingPool && isNonDepartmentClass(course)) {
        if (course.eligibility === 'ineligible') return false;
        if (course.eligibility === 'eligible') return true;
      }
      return isInStudentClass(course, scope)
        || (includeGeneralEducation && course.category === CATEGORY_GENERAL_EDUCATION)
        || (schedulingPool && isOwnDepartmentElective(course, scope))
        || (schedulingPool && isSameDegreeOutsideElective(course, scope));
    });
    if (filters.category) {
      courses = courses.filter(course => course.category === filters.category);
    }
  }

  return applyCommonFilters(courses, filters, { filterCategory: false, matchReviews });
}

// 全校課程探索不代表「這位學生能修什麼」，因此不要求也不套用個人班級 scope。
// 仍沿用相同的課程分類、active term 與條件篩選；個人可修資格留給加選／排課驗證。
export function filterCatalogCourses(courseList = [], filters = {}) {
  if (filters.category && !COURSE_SEARCH_CATEGORIES.has(filters.category)) {
    throw courseSearchError('不支援的課程分類。', 'INVALID_COURSE_CATEGORY');
  }
  if ([CATEGORY_CORE_ELECTIVE, CATEGORY_ELECTIVE, CATEGORY_OUTSIDE_ELECTIVE].includes(filters.category)) {
    throw courseSearchError(
      '此課程分類需依學生修課範圍判定，請使用個人課程搜尋。',
      'STUDENT_SCOPE_REQUIRED'
    );
  }

  let activeCourses = courseList
    .map(course => annotateCourseCategory(course, null))
    .filter(course => course.term.isActiveTerm);

  if (filters.category === CATEGORY_REQUIRED) {
    activeCourses = activeCourses.filter(course => course.sourceCategory === CATEGORY_REQUIRED);
  } else if (filters.category === CATEGORY_GENERAL_EDUCATION) {
    activeCourses = activeCourses.filter(course => course.category === CATEGORY_GENERAL_EDUCATION);
  }

  return applyCommonFilters(activeCourses, filters, { filterCategory: false });
}

// 保留純函式供既有測試與內部低階用途使用；REST、排課與 Agent 應使用下方
// 三個具名入口，避免不同呼叫端的班級規則互相滲透。
export function filterCourses(courseList = [], filters = {}) {
  let courses = courseList;

  if (filters.department && filters.gradeLevel && filters.className) {
    const department = normalizeDepartment(filters.department);
    const gradeLevel = Number(filters.gradeLevel);
    const className = String(filters.className || '').trim();
    courses = courses.filter(course => {
      const parsed = parseClassName(course.department);
      return parsed.isDepartmentClass
        && parsed.department === department
        && parsed.grade === gradeLevel
        && classSuffixCovers(parsed.classSuffix, className);
    });
  } else if (filters.department) {
    courses = courses.filter(course => String(course.department || '').includes(filters.department));
  }

  return applyCommonFilters(courses, filters);
}

async function runCategorizedSearch(filters, scope, options) {
  return filterCategorizedCourses(await getAll('courses'), filters, scope, options);
}

export async function searchCoursesForStudent(filters, scope) {
  return runCategorizedSearch(filters, scope);
}

export async function searchCoursesAcrossCatalog(filters = {}) {
  return filterCatalogCourses(await getAll('courses'), filters);
}

export async function searchCoursesForSchedule(filters, scope) {
  // 換課時使用者可能用評價條件或評價內容找課；排課本身（不帶條件）不必載入評價。
  if (needsReviewFacets(filters)) {
    const [courses, reviews] = await Promise.all([getAll('courses'), getAll('reviews')]);
    return filterCategorizedCourses(attachReviewFacets(courses, reviews), filters, scope, {
      includeGeneralEducation: true, schedulingPool: true, matchReviews: true,
    });
  }
  return runCategorizedSearch(filters, scope, { includeGeneralEducation: true, schedulingPool: true });
}

function needsReviewFacets(filters = {}) {
  return Boolean(filters.keyword) || (Array.isArray(filters.keywords) && filters.keywords.length > 0)
    || REVIEW_FILTER_KEYS.some(key => present(filters[key]));
}

// Agent 查課：學生能修的全部課（與排課候選池同一範圍），並掛上評價資料，
// 讓關鍵字也能比對評價內容、能用甜度涼度等分數篩選（2026-12-05）。
export async function searchCoursesForAgent(filters, scope) {
  const [courses, reviews] = await Promise.all([getAll('courses'), getAll('reviews')]);
  return filterCategorizedCourses(attachReviewFacets(courses, reviews), filters, scope, {
    includeGeneralEducation: true, schedulingPool: true, matchReviews: true,
  });
}

export async function getCourseDetail(courseId) {
  const course = await getById('courses', courseId);
  if (!course) return null;

  const reviews = (await getAll('reviews')).filter(review => String(review.courseId) === String(course.id));

  // 一列評價可能代表多則評論，統計必須以 reviewCount 加權，
  // 否則 /api/courses/:id 與 /api/reviews/:courseId 對同一門課會回報不同數字。
  return {
    ...course,
    reviews,
    stats: summarizeReviews(reviews),
  };
}

export async function getDepartments() {
  const courses = await getAll('courses');
  return [...new Set(courses.map(course => course.department).filter(Boolean))];
}

export async function getInstructors() {
  const courses = await getAll('courses');
  return [...new Set(courses.map(course => course.instructor).filter(Boolean))];
}

// 某個系所某個年級實際存在的班別（例如 `資訊三甲`、`資訊三乙`、`資訊三合`）。
//
// 供前端讓學生選班別使用。班別清單從課程資料現場推導，而不是寫死在前端——
// 系所簡稱與班級命名的對照只有 `server/src/data/departmentMapping.js` 一份，
// 複製到前端就會有兩份各自漂移。
export async function getClassNames(department, gradeLevel, programType = null) {
  const normalized = normalizeDepartment(department);
  const abbreviations = normalized ? getAbbreviations(normalized) : [];
  if (abbreviations.length === 0) return [];

  const gradeValue = Number(gradeLevel);
  const requestedDegree = programType === 'master'
    ? 'master'
    : programType === 'doctoral'
      ? 'doctor'
      : null;
  const courses = await getAll('courses');
  const names = new Set();

  for (const course of courses) {
    const parsed = parseClassName(course.department);
    if (!parsed.isDepartmentClass) continue;
    if (!abbreviations.includes(parsed.abbreviation)) continue;
    if (gradeValue === 5) {
      if (requestedDegree && parsed.degree !== requestedDegree) continue;
      if (!requestedDegree && !['master', 'masterInService', 'doctor'].includes(parsed.degree)) continue;
    } else {
      if (parsed.degree !== 'bachelor') continue;
      if (Number.isFinite(gradeValue) && gradeValue > 0 && parsed.grade !== gradeValue) continue;
    }

    names.add(parsed.className);
  }

  return [...names].sort();
}

export default {
  searchCoursesForStudent,
  searchCoursesForSchedule,
  searchCoursesForAgent,
  filterCategorizedCourses,
  filterCatalogCourses,
  searchCoursesAcrossCatalog,
  filterCourses,
  getCourseDetail,
  getDepartments,
  getInstructors,
  getClassNames,
};

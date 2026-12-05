// AI Agent 的對話迴圈。
//
// **用 Responses API 而不是 Chat Completions**：`gpt-5.6-luna` 是推理模型，
// 在 /v1/chat/completions 上掛 function tools 會被直接擋下——
//   「Function tools with reasoning_effort are not supported for gpt-5.6-luna
//     in /v1/chat/completions. To use function tools, use /v1/responses or
//     set reasoning_effort to 'none'.」
// 兩條路都能走通，選 /v1/responses 是因為另一條要把推理關掉，而這個 Agent
// 要做的正是多步驟推理（判斷缺什麼資料 → 查課 → 排課 → 依結果追問）。
//
// 也因為是推理模型，這裡不送 `temperature`：推理模型不吃這個參數。

import crypto from 'node:crypto';
import OpenAI from 'openai';
import { buildSystemPrompt, getAgentTools, describeInterpretation, describeSavedPreferences } from './promptService.js';
import { getUserPreferences, updateUserPreferences } from './memoryService.js';
import { getChatHistory, saveChatExchange } from './privacyService.js';
import { searchCoursesAcrossCatalog, searchCoursesForAgent, searchCoursesForSchedule, COURSE_SEARCH_CATEGORIES } from '../skills/courseQuery.js';
import { describeExclusions, findReplacementCandidates, rankByEligibility } from './replacementService.js';
import { buildScheduleConstraints } from './constraintService.js';
import { describeTopicInterests, updateTopicInterests } from './topicInterestService.js';
import { loadCandidateVectorScores } from './externalInterestReservationService.js';
import { loadCfInterestContext } from './scheduleService.js';
import { getEasyCourses, getSentimentSummary } from '../skills/reviewSearch.js';
import { generateForUser } from './scheduleService.js';
import { recordScheduleFeedback } from './scheduleFeedbackService.js';
import { findLatestExposureRequestId } from './interactionEventService.js';
import {
  stagePendingChange, consumePendingChange, peekPendingChange,
} from './pendingChangeService.js';
import { checkPreflightContradictions } from './requirementPreflight.js';
import {
  PLANNING_CONTEXT_STATUS,
  resolvePlanningContext,
  toSessionAvoidances,
} from './planningContextService.js';
import { INTERACTION_FEEDBACK_REASONS } from '../data/interactionEventSchema.js';
import { getAll } from '../db/database.js';
import { isMysqlConfigured } from '../db/mysql.js';
import { logger } from '../utils/logger.js';
import { buildStudentScope } from '../skills/courseScope.js';
import { ALL_FLAGS, ALL_TAGS, tagsToFlags, flagsToTags } from '../data/preferenceTags.js';
import { ACTIVE_TERM } from '../data/activeTerm.js';
import {
  getConfirmationChangeType, isRenderableTool, listConfirmationChangeTypes,
} from './agentToolRegistry.js';
import {
  createEvidenceLedger, recordToolEvidence, recordContextCourseEvidence, enforceFaithfulReply,
} from './explanationFaithfulness.js';
import { sha256Hex } from '../utils/hash.js';
import {
  SCOPE_PROMPT, TEMPORARY_REPLY, SAVED_REPLY, preferenceScope, isScopeAnswer, declinesReplan,
  parseSimplePreference, creditGoalQuestion, cleanPreferenceArgs, mergeBlockedPeriodChanges,
  deferPreferenceScope, resolvePreferenceScope, stageTemporaryPreference,
  readTemporaryPreference, consumeTemporaryPreference,
  askSavedTopicChoice, resolveSavedTopicChoice,
} from './chatPreferenceService.js';
import {
  parseScheduleAction, prepareScheduleAction, rememberScheduleActionChoice, resumeScheduleAction,
} from './scheduleActionService.js';

let ai = null;

function getAIClient() {
  if (!ai && process.env.OPENAI_API_KEY) {
    ai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }
  return ai;
}

// model id 一律由環境變數決定，不寫死在程式裡——換模型是部署設定，不是改程式。
// fallback 值刻意與 `.env.example` 一致：若哪天 `.env` 少了這一行，系統會用
// 同一個模型而不是靜默改用另一個，否則你不會知道跑的不是指定的模型。
function getModel() {
  return process.env.OPENAI_MODEL || 'gpt-5.6-luna';
}

const DEFAULT_MAX_STEPS = 12;
export const MAX_COURSE_QUERIES_PER_TURN = 4;
// 算進每回合查課上限的工具：找替代課本質上也是一次查課。
const COURSE_QUERY_TOOLS = new Set(['query_course_db', 'find_replacement_courses']);
// 每一步都是一次模型往返，而且 `input` 會持續累積（推理項目 + 工具結果）。
// 不設天花板的話，一個卡住的模型會把延遲與費用拉到無界，也會重新逼近剛修好的
// context window 問題——設定值寫錯（AGENT_MAX_STEPS=1000）不該變成一次失控的請求。
const MAX_STEPS_CEILING = 20;

export function resolveMaxSteps(raw = process.env.AGENT_MAX_STEPS) {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_MAX_STEPS;
  return Math.min(parsed, MAX_STEPS_CEILING);
}

/**
 * 一次工具呼叫的結果，對回應信封（`intent` / `data`）代表什麼。
 *
 * **工具回 `{ error }` 代表那件事沒有發生**，`intent` 與 `data` 都不該宣稱它發生了。
 * 先前這兩個欄位是在工具執行**之前**就無條件設定的：`record_schedule_feedback`
 * 被驗證擋下時，回應照樣帶 `intent: "record_schedule_feedback"`，但資料庫裡一筆
 * 回饋都沒有；`data` 更直接被塞進一個錯誤物件。
 *
 * 目前兩個消費端（`ChatPanel.jsx`、`DashboardPage.jsx`）都額外檢查
 * `data?.success` 才躲過這件事，但那是呼叫端在替上游遮錯——一旦有人照字面相信
 * `intent`（例如顯示「已記錄你的回饋」），就會對使用者說謊。
 *
 * 抽成純函式是為了測得到：`handleChat` 需要真的資料庫與真的模型呼叫，整條迴圈
 * 無法在單元測試裡跑，但這個判斷本身完全不需要 I/O。
 *
 * 「哪些工具的結果算渲染資料」查 `agentToolRegistry.js`（Roadmap #25），
 * 不再是這裡另外維護的一份 Set——那份 Set 與 `getAgentTools()`／
 * `executeAgentTool()` 的 switch 各自為政，漏改一邊不會有任何錯誤訊息。
 */
export function applyToolOutcome(envelope, toolName, result) {
  if (result && typeof result === 'object' && result.error) return envelope;
  return {
    intent: toolName || envelope.intent,
    data: isRenderableTool(toolName) ? result : envelope.data,
  };
}

// 模型送來的參數字串不保證是合法 JSON。壞掉時回 null，讓呼叫端把錯誤當成
// tool result 餵回去讓模型自己修，而不是讓整個請求爆掉。
//
// export 是給 golden set eval 用的（roadmap #34）：eval 原本自己 `JSON.parse`
// 再 `catch { args = {} }`，會把「模型吐出壞 JSON」靜默變成「呼叫了工具但沒帶
// 參數」，失敗訊息因此指向錯的方向（說某個參數是 undefined，實際上是整包壞掉）。
// 兩邊共用同一份，eval 看到的解析結果才跟生產一致。
export function parseToolArguments(raw) {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

// 排課結果整包序列化是 **838 KB**（`excludedCourses` 一項就有 200+ 門完整課程
// 物件，`plans` 每個方案又各自帶一份完整課表）。原封不動餵回模型，第二次排課
// 就會撞上 `400 Your input exceeds the context window of this model`——瀏覽器
// 驗收時就是這樣壞的。
//
// 這裡投影出模型真正會用到的欄位（system prompt 明文提到的那些：solver、
// clarification、preferenceScore、reviewCoverage、reviewEvidence、warnings…），
// 課程物件只留可辨識與可解釋的欄位。**完整結果仍原封不動回傳給前端**渲染，
// 被裁掉的只有送進模型的那一份。
function compactCourse(course) {
  if (!course || typeof course !== 'object') return course;
  return {
    sectionId: course.sectionId ?? course.id,
    catalogCourseCode: course.catalogCourseCode,
    name: course.name,
    teacher: course.teacher ?? course.instructor,
    credits: course.credits,
    timeStr: course.timeStr,
    category: course.category,
    eligibility: course.eligibility,
    eligibilityReason: course.eligibilityReason,
    countsTowardGraduation: course.countsTowardGraduation,
    reviewEvidence: course.reviewEvidence ?? null,
    // roadmap #26：模型先前**完全看不到課為何被推薦**——這裡沒有理由欄位，
    // 所以它只能講空泛的話，而講空泛的話最容易變成編造。
    //
    // 只送代號與關鍵數字，不送整包（`scoreBreakdown` 對使用者沒有意義，
    // 而且會把 input 撐大），比照 `summarizeScheduleForModel()` 的既有做法。
    recommendationReason: compactReason(course.recommendationReason),
  };
}

// 給模型的理由精簡版。**刻意不含 `scoreBreakdown`**：分數是內部排序用的，
// 對使用者講「這門課得了 956 分」沒有意義，講「它命中了你的哪些偏好」才有。
function compactReason(reason) {
  if (!reason || typeof reason !== 'object') return null;
  const alternatives = reason.alternativesRejected;
  return {
    selectedBecause: reason.selectedBecause,
    matchedPreferences: (reason.matchedPreferences || []).map(item => item.label),
    // `reviews` 才是證據；`proxy` 只能說「依課程屬性推估」，`none` 是沒有依據。
    easinessSource: reason.easinessSource,
    confidence: reason.confidence,
    dataSources: reason.dataSources,
    constraintTradeoffs: reason.constraintTradeoffs,
    // 「沒有競爭者」與「還沒算」要分得出來，因此連 status 一起送。
    alternativesRejected: alternatives
      ? {
        status: alternatives.status,
        candidates: (alternatives.candidates || []).map(candidate => ({
          name: candidate.name,
          scoreDelta: candidate.scoreDelta,
          notScheduledBecause: candidate.notScheduledBecause ?? null,
        })),
      }
      : null,
  };
}

const EXCLUDED_SAMPLE_SIZE = 15;

export function summarizeScheduleForModel(result) {
  if (!result || typeof result !== 'object') return result;
  const excluded = Array.isArray(result.excludedCourses) ? result.excludedCourses : [];
  return {
    success: result.success,
    requestId: result.requestId,
    message: result.message,
    totalCredits: result.totalCredits,
    graduationCredits: result.graduationCredits,
    graduationPlanning: result.graduationPlanning ?? null,
    nonGraduationCredits: result.nonGraduationCredits,
    courseCount: result.courseCount,
    hasExpressedPreference: result.hasExpressedPreference,
    reviewDataLoaded: result.reviewDataLoaded,
    isDraft: result.isDraft,
    schedule: (result.schedule || []).map(compactCourse),
    draftSchedule: (result.draftSchedule || []).map(compactCourse),
    unscheduledCourses: (result.unscheduledCourses || []).map(compactCourse),
    watchedCourses: (result.watchedCourses || []).map(compactCourse),
    // 方案只保留可比較的中繼資料；每個方案自己那份完整課表不再重複送。
    plans: (result.plans || []).map(plan => ({
      planId: plan.planId,
      variantId: plan.variantId,
      title: plan.title,
      description: plan.description,
      success: plan.success,
      totalCredits: plan.totalCredits,
      courseCount: plan.courseCount,
      preferenceScore: plan.preferenceScore,
      preferenceBreakdown: plan.preferenceBreakdown,
      reviewCoverage: plan.reviewCoverage,
      graduationPlanning: plan.graduationPlanning ?? null,
      warnings: plan.warnings,
    })),
    // 被排除的課動輒 200+ 門，全送沒有意義；給總數與少量樣本讓模型能說明原因。
    excludedCourseCount: excluded.length,
    excludedCoursesSample: excluded.slice(0, EXCLUDED_SAMPLE_SIZE).map(item => ({
      ...compactCourse(item.course),
      reason: item.reason,
      constraintId: item.constraintId,
    })),
    unmetRequirements: result.unmetRequirements,
    clarification: result.clarification,
    solver: result.solver,
    warnings: result.warnings,
    preferenceProfile: result.preferenceProfile,
    // 目前只有排課前矛盾偵測（Roadmap #24）擋下時會帶這個欄位；正常排課結果沒有
    // `errorCode`，`buildToolResultEnvelope()` 會把 `undefined` 正規化成 `null`。
    errorCode: result.errorCode,
  };
}

// 模型看到的 tool result 信封版本（Roadmap #25）。改動信封形狀（新增／改名／
// 移除欄位）時遞增，讓 prompt 與模型都能依版本判斷要不要調整讀取方式。
const TOOL_RESULT_SCHEMA_VERSION = 1;

// 結果含課程物件的工具，模型需要知道目前的判斷基準是哪個學期；
// 偏好／身分寫入與排課後確認不含課程物件，跟學期無關，不附加這個欄位。
const COURSE_BEARING_TOOLS = new Set([
  'query_course_db', 'search_dcard_reviews', 'get_easy_courses', 'run_csp_scheduler',
  'find_replacement_courses', 'swap_course',
]);

/**
 * 把工具結果包成模型看得到的統一信封（Roadmap #25：schema version、data source、
 * term、warnings、error code）。
 *
 * **只作用在模型看到的那一份**，這個分岔本來就存在——`summarizeScheduleForModel()`
 * 已經證明「前端拿完整結果、模型拿投影後的版本」是安全的做法，這裡是同一道理。
 * 前端消費的是 `applyToolOutcome()` 寫進回應信封的原始 `result`，完全不經過這裡，
 * `ChatPanel.jsx`／`DashboardPage.jsx` 既有的 `res.data?.success` 判斷不受影響。
 *
 * 信封形狀不論成功或失敗、不論原始結果是陣列還是物件都一樣，模型不必先判斷
 * 這次拿到的是什麼形狀，才知道要去哪裡找答案——實際內容一律在 `result` 欄位。
 */
export function buildToolResultEnvelope(name, modelResult) {
  const warnings = Array.isArray(modelResult?.warnings) ? modelResult.warnings : [];
  const errorCode = typeof modelResult?.errorCode === 'string' ? modelResult.errorCode : null;

  const envelope = {
    schemaVersion: TOOL_RESULT_SCHEMA_VERSION,
    dataSource: isMysqlConfigured() ? 'mysql' : 'json-fallback',
    warnings,
    errorCode,
    result: modelResult,
  };

  if (COURSE_BEARING_TOOLS.has(name)) {
    envelope.term = { academicYear: ACTIVE_TERM.academicYear, semester: ACTIVE_TERM.semester };
  }

  return envelope;
}

// 只撈 `mustTakeCourseIds` 指到的那幾門課，供排課前的矛盾偵測比對時段用。
// `getAll('courses')` 有 TTL 快取（`database.js`），不會每回合都下全表查詢。
async function loadCoursesByIds(ids = []) {
  const wanted = new Set(ids.map(id => String(id)));
  if (wanted.size === 0) return new Map();
  const courses = await getAll('courses');
  const found = new Map();
  for (const course of courses) {
    if (wanted.has(String(course.id))) found.set(Number(course.id), course);
  }
  return found;
}

// 偏好旗標寫回時保住使用者沒提到的偏好。
//
// **瀏覽器驗收實際踩到的資料遺失**：`update_preferences` 只送了兩個旗標，
// `database.js` 的 `extractTags()` 找不到明確的標籤陣列就退回
// `flagsToTags(payload)`，用「這次這批旗標」重建整份 `preference_tags`——
// demo 帳號的標籤因此從 5 個被砍成 2 個，`#上機實作考試`／`#全英授課`／
// `#學到許多知識` 三個使用者從沒提過的偏好被靜默刪掉。
//
// 這是既有行為（改動前直接寫入時同樣會發生），但 #24 的主旨正是「不要在使用者
// 沒同意的情況下動他的資料」，因此一併修掉：把現有標籤換算回旗標，疊上這次
// 真正變更的旗標，再換算成完整標籤陣列明確送出，讓 `extractTags()` 走明確分支。
const PREFERENCE_FLAG_KEYS = new Set(ALL_FLAGS);

export function mergePreferenceTags(prefs = {}, staged = {}) {
  const changed = Object.entries(staged)
    .filter(([key, value]) => PREFERENCE_FLAG_KEYS.has(key) && typeof value === 'boolean');
  // 這次沒有動到任何旗標就不要碰標籤，避免無關的寫入順手重寫整份清單。
  if (changed.length === 0) return null;

  const current = tagsToFlags(prefs.preferenceTags ?? prefs.selectedTags ?? []);
  return flagsToTags({ ...current, ...Object.fromEntries(changed) });
}

// Roadmap #24：兩段式永久寫入的共用流程。
//
// 第一次呼叫（沒有 token）只暫存並把 token 交給模型，**完全不寫入**；模型必須
// 先把 `proposedChanges` 講給使用者確認，拿到同意後才帶 token 再呼叫一次。
// 回傳的是當初暫存的內容，因此第二次呼叫夾帶的任何額外欄位都會被忽略。
// `update_student_profile` 的參數清理。
//
// 四個欄位都是選填，但 JSON Schema 表達不了「沒有就別填」——實測模型會塞
// `admissionYear: 0`、`className: ''` 這類佔位值把欄位湊滿。這些不是使用者說的話，
// 不該被當成要變更的內容送去給使用者確認，更不該寫進資料庫。
export function sanitizeProfileScopeArgs(args = {}) {
  const cleaned = { ...args };

  for (const field of ['department', 'className']) {
    if (typeof cleaned[field] === 'string' && cleaned[field].trim() === '') delete cleaned[field];
  }
  // 年級與入學年度：0／負數／非整數都不是使用者講得出來的值。
  for (const field of ['gradeLevel', 'admissionYear']) {
    if (field in cleaned) {
      const value = Number(cleaned[field]);
      if (!Number.isInteger(value) || value <= 0) delete cleaned[field];
    }
  }

  return cleaned;
}

// 使用者在問題裡順口說「我是大一」時，模型常提議把年級「更新」成目前已經是的值，
// 結果整則回答變成確認流程、沒回答原本的問題（2026-10-15 Persona 實測）。
// 與目前 Profile 相同的欄位先拿掉；全部相同就回「不需要更新」（不是錯誤，不算失敗的操作）。
export function dropUnchangedProfileFields(args = {}, prefs = {}) {
  const { confirmationToken, ...changes } = args;
  const same = (field, value) => {
    const current = prefs?.[field];
    if (current === undefined || current === null || current === '') return false;
    return ['gradeLevel', 'admissionYear'].includes(field)
      ? Number(current) === Number(value)
      : String(current).trim() === String(value).trim();
  };
  const unchanged = Object.keys(changes).filter(field => same(field, changes[field]));
  for (const field of unchanged) delete changes[field];
  return { args: confirmationToken ? { ...changes, confirmationToken } : changes, unchanged };
}

async function runConfirmedWrite({
  identity, args, changeType, stageChange, consumeChange, write, turnId,
}) {
  const { confirmationToken, ...changes } = args;

  if (!confirmationToken) {
    if (Object.keys(changes).length === 0) {
      return { error: '沒有要變更的欄位，不需要呼叫這個工具。', errorCode: 'NOTHING_TO_CHANGE' };
    }
    const { token, expiresAt } = stageChange(identity, changeType, changes, { turnId });
    return {
      pendingConfirmation: true,
      confirmationToken: token,
      expiresAt,
      proposedChanges: changes,
      message: '**尚未寫入任何東西。** 請先用中文把以上變更講給使用者聽並詢問是否確認；'
        + '取得明確同意後，帶著這個 confirmationToken 再呼叫一次才會生效。',
    };
  }

  const staged = consumeChange(identity, changeType, confirmationToken, { turnId });
  if (!staged) {
    return {
      error: 'confirmationToken 無效、已過期、已使用過，或你想在提出變更的同一回合就'
        + '直接確認——使用者必須真的回覆同意（也就是下一則訊息）之後才能確認。'
        + '請先把變更內容講給使用者聽，等他回覆。',
      errorCode: 'CONFIRMATION_INVALID',
    };
  }
  return await write(staged);
}

/**
 * 執行一個工具呼叫，回傳要餵回模型的 Observation 物件。
 *
 * 抽成獨立函式而不是留在對話迴圈裡，是為了讓工具派送**可以被單元測試**——
 * 它決定了模型能對這位使用者的資料做什麼，卻因為卡在需要網路的迴圈中間，
 * 先前完全沒有測試覆蓋。
 *
 * 任何工具丟出的例外都會被包成 `{ error }` 回傳，不往外拋：一個工具失敗
 * 應該讓模型知道並改用別的方法，不是讓整段對話中止。
 *
 * @param name 工具名稱。
 * @param args 已解析的參數物件。
 * @param ctx  `{ identity, prefs, studentScope }`。
 * @param deps 可注入的下游實作；與 I/O 分離才測得到（比照
 *             `scheduleService.loadCourseReviewsSafely()` 與
 *             `scheduleFeedbackService` 的 `loadExposure`）。
 */

const FEEDBACK_REASON_SET = new Set(Object.values(INTERACTION_FEEDBACK_REASONS));

/**
 * 把 Agent 對「移除原因」的追問結果，套回這次的避開清單。
 *
 * ---------------------------------------------------------------------------
 * 職責分界（不要在文件或註解裡宣稱後端做得到它做不到的事）
 * ---------------------------------------------------------------------------
 * `outcome` 是 **Agent 依使用者的自然語言判斷**出來的：使用者到底有沒有說
 * 「不想講，直接排」，後端收到的只是一組 section ID，**無從核實**。
 *
 * 後端能驗證的只有三件事，其餘照模型說的採用：
 *   1. 這個 section 確實是本次規劃狀態裡「還沒問到原因」的項目；
 *   2. `outcome === 'resolved'` 時 `reason` 在既有的值域內；
 *   3. `scope` 由 `reason` 推導——所以工具 schema 根本不開 `scope` 這個欄位，
 *      模型沒有機會把「這個時段不方便」放大成排除整門課。
 *
 * 不合規的項目**丟棄**（維持 pending，下一輪再問），不讓整次排課失敗——
 * 模型偶爾拼錯一個 ID 不該害使用者排不了課。
 *
 * @returns `[{ sectionId, reason }]`，直接當成 `run_csp_scheduler` 的避開清單。
 */
export function applyRemovalReasonResolutions(planningContext, rawResolutions) {
  const removed = planningContext?.removedCourses ?? [];
  if (removed.length === 0) return [];

  const pendingIds = new Set(
    removed.filter(entry => entry.pendingReason).map(entry => Number(entry.sectionId))
  );
  const resolvedReasons = new Map();

  for (const entry of Array.isArray(rawResolutions) ? rawResolutions : []) {
    const sectionId = Number(entry?.sectionId);
    if (!pendingIds.has(sectionId)) continue;

    if (entry?.outcome === 'declined') {
      // 使用者不願意說明：保守地只排除該班次（`reason` 維持 null，
      // 因此 `deriveAvoidanceScope()` 會給 `section`），且**不產生學習事件**——
      // 這條路徑本來就不寫 `Interaction_Events`。
      resolvedReasons.set(sectionId, null);
      continue;
    }
    if (entry?.outcome !== 'resolved') continue;
    if (!FEEDBACK_REASON_SET.has(entry?.reason)) continue;
    resolvedReasons.set(sectionId, entry.reason);
  }

  return removed.map(entry => {
    const sectionId = Number(entry.sectionId);
    const answered = resolvedReasons.has(sectionId);
    return {
      sectionId,
      reason: answered ? resolvedReasons.get(sectionId) : entry.reason,
      // 問過就不再 pending，包含使用者說「不想說」的那些——否則 Agent 下一輪
      // 會把同一個問題再問一次。
      pendingReason: answered ? false : entry.pendingReason === true,
    };
  });
}

// 查課關鍵字若整個就是「分類用語」，模型其實是想用分類篩選（2026-11-24 實測：
// `keyword:"通識", category:"通識"` 讓星期一的 64 門通識課全部查不到——keyword 比對的是
// 課名與說明，沒有課名含「通識」）。只在 Agent 這一層處理：查課頁也用同一支搜尋，
// 使用者自己打「通識」想搜說明文字時不該被改。
const CATEGORY_KEYWORDS = new Map([
  ['通識', '通識'], ['通識課', '通識'], ['通識課程', '通識'],
  ['系外', '系外選修'], ['系外選修', '系外選修'], ['外系', '系外選修'],
  ['必修', '必修'], ['核心選修', '核心選修'],
  // 選修分核心／一般兩類，不猜；課／課程沒有篩選意義。
  ['選修', null], ['一般選修', null], ['課', null], ['課程', null],
]);

// 模型會把所有參數填滿（2026-12-05 實測：period: 0、credits: 0、code: ''、category 硬選一類），
// null、空字串、空陣列與數值欄位的 0 一律當成「沒填」。
const ELECTIVE_ORDER = ['核心選修', '一般選修', '系外選修'];

// 句子提到排課、偏好、興趣或「這次／以後」時，主題才當成排課主題；否則是在找課。
const TOPIC_PLAN_CUE = /排|課表|偏好|興趣|喜歡|以後|之後|往後|這次|本次|多修|少修|不想再|不要了|勾選|主題|interest|schedule|prefer/iu;

const ZERO_MEANS_UNSET = new Set([
  'dayOfWeek', 'period', 'startPeriodFrom', 'endPeriodTo', 'credits', 'targetGrade',
  'minSweetness', 'minCoolness', 'maxDifficulty', 'minRecommendScore', 'minReviewCount',
]);

export function normalizeCourseQueryArgs(args = {}) {
  const next = {};
  for (const [key, value] of Object.entries(args ?? {})) {
    if (value === null || value === undefined) continue;
    if (typeof value === 'string' && value.trim() === '' && key !== 'keyword') continue;
    if (Array.isArray(value) && value.filter(item => String(item ?? '').trim()).length === 0) continue;
    if (ZERO_MEANS_UNSET.has(key) && Number(value) === 0) continue;
    next[key] = Array.isArray(value) ? value.filter(item => String(item ?? '').trim()) : value;
  }
  if (typeof next.keyword !== 'string') return next;
  const keyword = next.keyword.trim();
  if (keyword === '') {
    delete next.keyword;
    return next;
  }
  if (!CATEGORY_KEYWORDS.has(keyword)) return next;
  const category = CATEGORY_KEYWORDS.get(keyword);
  delete next.keyword;
  if (category && !next.category) next.category = category;
  return next;
}

// 查課參數的範圍檢查（2026-12-05）。先前 0 會被當成「不篩選」，模型以為有加條件、其實查了全部。
const COURSE_QUERY_RANGES = {
  dayOfWeek: [1, 7, '星期 1～7（1＝週一，7＝週日）'],
  period: [1, 14, '節次 1～14'],
  startPeriodFrom: [1, 14, '節次 1～14'],
  endPeriodTo: [1, 14, '節次 1～14'],
  credits: [1, 12, '學分 1～12'],
  targetGrade: [1, 7, '年級 1～7'],
  minSweetness: [0, 5, '分數 0～5'],
  minCoolness: [0, 5, '分數 0～5'],
  maxDifficulty: [0, 5, '分數 0～5'],
  minRecommendScore: [0, 5, '分數 0～5'],
  minReviewCount: [1, 1000, '評價則數至少 1'],
};
const INTEGER_QUERY_FIELDS = new Set(['dayOfWeek', 'period', 'startPeriodFrom', 'endPeriodTo', 'credits', 'targetGrade', 'minReviewCount']);
export const MAX_QUERY_KEYWORDS = 8;

export function validateCourseQueryArgs(args = {}) {
  for (const [field, [min, max, label]] of Object.entries(COURSE_QUERY_RANGES)) {
    const value = args[field];
    if (value === undefined || value === null || value === '') continue;
    const number = Number(value);
    const integerOk = !INTEGER_QUERY_FIELDS.has(field) || Number.isInteger(number);
    if (!Number.isFinite(number) || !integerOk || number < min || number > max) {
      return {
        error: `${field} 的值 ${JSON.stringify(value)} 不合法，只接受${label}。沒有這個條件就不要填。`,
        errorCode: 'INVALID_COURSE_QUERY',
      };
    }
  }
  if (args.category && !COURSE_SEARCH_CATEGORIES.has(args.category)) {
    return {
      error: `不支援的課程分類「${args.category}」。可用分類：${[...COURSE_SEARCH_CATEGORIES].join('、')}。`,
      errorCode: 'INVALID_COURSE_CATEGORY',
    };
  }
  if (args.keywords !== undefined && (!Array.isArray(args.keywords) || args.keywords.length > MAX_QUERY_KEYWORDS)) {
    return { error: `keywords 必須是最多 ${MAX_QUERY_KEYWORDS} 個字串的陣列。`, errorCode: 'INVALID_COURSE_QUERY' };
  }
  return null;
}

function shortText(value, max = 120) {
  const text = String(value ?? '').replace(/\s+/gu, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text || null;
}

// 給模型看的查課結果：基本資料加上能回答「在哪上、考不考試、評價如何」的欄位，不送整包原始資料。
// 學生能修的範圍查不到時，用同樣條件查全校，說明「有這門課但不能修」。
// 全校查詢不支援依學生範圍判定的分類，所以拿掉 category；查不到就回 null。
// 「商用日語」→ 日語、商用；「人工智慧導論」→ 導論、人工。只取前後各兩個字，太短的關鍵字不拆。
function similarKeywords(keyword) {
  const text = String(keyword ?? '').replace(/[()（）\s]/gu, '');
  if (text.length < 4) return [text].filter(Boolean);
  return [...new Set([text.slice(-2), text.slice(0, 2)])];
}

async function describeOutsideScope(filters, ineligibleInScope, searchCatalog) {
  const blocked = ineligibleInScope.filter(course => course.eligibility === 'ineligible');
  let catalog = [];
  try {
    const { category: _category, ...rest } = filters;
    catalog = await searchCatalog(rest);
  } catch {
    catalog = [];
  }
  const pool = blocked.length > 0 ? blocked : catalog;
  if (pool.length === 0) return null;
  const reason = blocked.length > 0 ? '修課資格不符' : '開在其他系所或年級、不在你的排課範圍';
  return {
    count: pool.length,
    reason,
    examples: pool.slice(0, 3).map(course => ({
      name: course.name, offeringClass: course.department ?? null, category: course.category ?? null,
    })),
  };
}

export function describeQueryCourse(course) {
  const facets = course.reviewFacets;
  return {
    ...compactCourse(course),
    offeringClass: course.department ?? null,
    location: course.location ?? null,
    tags: Array.isArray(course.ragTag) ? course.ragTag.slice(0, 8) : course.ragTag ?? null,
    description: shortText(course.description, 160),
    prerequisites: shortText(course.prerequisites, 80),
    assessment: shortText(course.assessmentSummary, 120),
    hasMidterm: course.hasMidterm ?? null,
    hasFinalExam: course.hasFinalExam ?? null,
    hasTeamwork: course.hasTeamwork ?? null,
    hasPresentation: course.hasPresentation ?? null,
    isEnglishTaught: course.isEnglishTaught ?? null,
    scopeReason: course.scopeReason ?? null,
    reviews: facets ? {
      reviewCount: facets.reviewCount,
      sweetness: facets.avgSweetness,
      coolness: facets.avgCoolness,
      difficulty: facets.avgDifficulty,
      recommend: facets.avgRecommend,
      summaries: facets.summaries.slice(0, 2).map(text => shortText(text, 120)),
    } : null,
  };
}

// update_preferences 的 check／uncheck 清單換成旗標（ADR-036）。也接受直接送旗標
// （非 strict 模式下模型偶爾會這樣送）。同一項同時在 check 與 uncheck 時視為矛盾、不改。
export function expandPreferenceChecklist(args = {}) {
  const { check, uncheck, ...rest } = args ?? {};
  const known = new Set(ALL_FLAGS);
  const on = new Set((Array.isArray(check) ? check : []).filter(flag => known.has(flag)));
  const off = new Set((Array.isArray(uncheck) ? uncheck : []).filter(flag => known.has(flag)));
  const changes = { ...rest };
  for (const flag of on) if (!off.has(flag)) changes[flag] = true;
  for (const flag of off) if (!on.has(flag)) changes[flag] = false;
  return changes;
}

// 拿掉不會改變任何東西的欄位（2026-11-24 重跑實測：模型會把目前的學分上限、修課路徑與
// 空的 blockedPeriods 一起抄回來）。空的 blockedPeriods 視為「沒有要改」：照字面寫入會把
// 使用者已存的不能上課時段整個清掉。旗標維持原樣，mergePreferenceTags 對相同值本來就不改標籤。
export function dropNoopPreferenceChanges(changes = {}, prefs = {}) {
  const next = { ...changes };
  if (Array.isArray(next.blockedPeriods) && next.blockedPeriods.length === 0) delete next.blockedPeriods;
  for (const field of ['targetCreditsMax', 'preferredTrack']) {
    if (next[field] !== undefined && prefs[field] !== undefined && String(next[field]) === String(prefs[field])) {
      delete next[field];
    }
  }
  return next;
}

export { rankByEligibility };

// 只回前 10 筆給模型。可修的排前面（`rankByEligibility`，與換課備選共用）。
const MODEL_COURSE_LIMIT = 10;
const EASY_COURSE_LIMIT = 20;

function preferenceSummary(prefs) {
  return [
    prefs?.mondayFree && '星期一排空',
    prefs?.noMorningClasses && '不排早八',
    prefs?.noEveningClasses && '不排晚間課',
    prefs?.lunchBreakFree && '保留午休',
    prefs?.blockedPeriods?.length > 0 && '避開已設定的時段',
    prefs?.avoidInstructors?.length > 0 && '避開已設定的教師',
  ].filter(Boolean).join('、');
}

function describeChatTool(name, args, ctx, result) {
  const course = id => ctx.planningContext?.currentCourses.find(item => Number(item.sectionId) === Number(id))?.name;
  const top = Array.isArray(result) ? result[0] : result?.courses?.[0];
  const topLabel = top?.name && [top.name, top.timeStr].filter(Boolean).join('｜');
  const weekdays = ['', '週一', '週二', '週三', '週四', '週五', '週六', '週日'];
  const filters = normalizeCourseQueryArgs(args);
  const criteria = [
    weekdays[filters.dayOfWeek],
    filters.category,
    filters.keyword && `「${String(filters.keyword).slice(0, 80)}」`,
    filters.language === 'English' ? '全英授課' : filters.language === '中文 (Chinese)' ? '中文授課' : '',
  ].filter(Boolean).join('・');
  const applied = preferenceSummary(ctx.prefs);
  let title;
  let detail;
  switch (name) {
    case 'find_replacement_courses':
      title = `查詢${criteria || '本學期課程'}，替換${course(args.replaceSectionId) ? `「${course(args.replaceSectionId)}」` : '目前課程'}`;
      detail = ['保留其他課程，排除衝堂與不符資格的班次', applied && `沿用偏好：${applied}`].filter(Boolean).join('。');
      if (result && !result.error) {
        const count = result.totalCandidates ?? result.courses?.length ?? 0;
        title = count > 0 ? `找到 ${count} 個替代班次` : '沒有符合條件的替代班次';
        detail = topLabel ? `第一個候選：${topLabel}` : Object.entries(result.excludedCounts ?? {})
          .map(([reason, excluded]) => `${reason}：${excluded} 個`).join('、');
      }
      break;
    case 'query_course_db':
      title = `查詢${criteria || '本學期課程'}`;
      if (result && !result.error) {
        const count = Array.isArray(result) ? result.length : result.totalCount ?? result.courses?.length ?? 0;
        title = count ? `查詢回傳 ${count} 個班次` : '沒有查到符合條件的課程';
        detail = topLabel;
      }
      break;
    case 'swap_course':
      title = course(args.removeSectionId) ? `檢查「${course(args.removeSectionId)}」的替換條件` : '檢查所選班次的換課條件';
      detail = applied && `沿用偏好：${applied}`;
      if (result?.success) {
        title = topLabel ? `替代班次：${topLabel}` : '已確認所選班次的替換資格';
        detail = '候選資格檢查通過，待驗證整份課表';
      }
      break;
    case 'update_preferences': {
      const flags = result?.updatedFields ?? expandPreferenceChecklist(args);
      const changes = [
        typeof flags.mondayFree === 'boolean' && `${flags.mondayFree ? '勾選' : '取消'}「星期一排空」`,
        typeof flags.noMorningClasses === 'boolean' && `${flags.noMorningClasses ? '勾選' : '取消'}「不排早八」`,
      ].filter(Boolean);
      title = result?.noChange ? '排課偏好維持原設定' : result?.success ? '排課偏好已保存' : '更新排課偏好';
      detail = changes.join('、');
      break;
    }
    case 'run_csp_scheduler':
      title = result?.success ? `產生 ${result.plans?.length || 1} 個課表方案` : '依目前條件產生課表';
      detail = result?.success
        ? `推薦方案：${result.schedule?.length ?? 0} 門課、${result.totalCredits ?? 0} 學分`
        : applied && `沿用偏好：${applied}`;
      break;
    case 'search_dcard_reviews':
      title = result ? '已取得課程評價資料' : '查詢課程評價';
      detail = result?.courseName || criteria;
      break;
    default:
      return null;
  }
  const failed = Boolean(result && (result.error || result.success === false));
  if (failed) {
    const reasons = {
      REPLACE_TARGET_NOT_IN_SCHEDULE: '目前課表找不到要替換的課程',
      SWAP_TARGET_NOT_ELIGIBLE: '所選班次未通過候選資格或衝堂檢查',
      REVIEWS_NOT_FOUND: '找不到指定課程的評價',
      NOTHING_TO_CHANGE: '沒有收到可保存的偏好變更',
    };
    detail = reasons[result.errorCode] ?? '這一步未取得可用結果，請查看助理回覆。';
  }
  return {
    title: failed ? `${title}未完成` : title,
    detail,
    state: failed ? 'failed' : result ? 'done' : 'running',
    ...(name === 'update_preferences' && result?.success && { preferencesUpdated: true }),
  };
}

export async function executeAgentTool(name, args = {}, ctx = {}, deps = {}) {
  const { identity, prefs, studentScope } = ctx;
  const {
    searchCourses = searchCoursesForAgent,
    searchCatalog = searchCoursesAcrossCatalog,
    sentimentSummary = getSentimentSummary,
    generateSchedule = generateForUser,
    recordFeedback = recordScheduleFeedback,
    easyCourses = getEasyCourses,
    updatePreferences = updateUserPreferences,
    stageChange = stagePendingChange,
    consumeChange = consumePendingChange,
    preflight = checkPreflightContradictions,
    lookupCourses = loadCoursesByIds,
    searchScheduleCourses = searchCoursesForSchedule,
    readTopicInterests = (id, p, options) => describeTopicInterests(id, p, options, {
      loadVectorScores: loadCandidateVectorScores, loadCf: loadCfInterestContext,
    }),
    writeTopicInterests = updateTopicInterests,
  } = deps;

  try {
    switch (name) {
      case 'query_course_db': {
        // 「不用分組的選修」：只說「選修」時三種選修都算，本系的排前面（2026-12-05 百題實測 #48：
        // 沒限定類別，列出來的全是系外選修）。
        const { category: wantedCategory, ...otherArgs } = args ?? {};
        const anyElective = wantedCategory === '選修';
        const filters = normalizeCourseQueryArgs(anyElective ? otherArgs : args);
        const invalid = validateCourseQueryArgs(filters);
        if (invalid) return invalid;
        // 不能修的課不回給模型（2026-12-05：先前會排在後面一起回，模型可能拿來推薦）。
        const searched = await searchCourses(filters, studentScope);
        const ranked = rankByEligibility(anyElective
          ? ELECTIVE_ORDER.flatMap(category => searched.filter(course => course.category === category))
          : searched);
        const found = ranked.filter(course => course.eligibility !== 'ineligible');
        const courses = found.slice(0, MODEL_COURSE_LIMIT).map(describeQueryCourse);
        const truncated = found.length > courses.length;
        // 學生能修的課裡查不到時，看全校有沒有（2026-12-05：問「商用日語算不算系外學分」，
        // 課其實存在、只是不在學生能修的範圍，Agent 卻回答「查不到這門課」）。
        const outsideScope = found.length === 0
          ? await describeOutsideScope(filters, ranked, searchCatalog)
          : null;
        // 使用者能修的課裡沒有時，順便找名稱相近、能修的課（「商用日語」→「日語」「商用」），
        // 讓回答能說「你能修的課裡沒有 X，但有類似的 Y」（2026-12-05 使用者決定）。
        const similar = [];
        if (outsideScope && filters.keyword) {
          // 先找後半（通常是科目：「日語」），不夠再找前半（「商用」）。
          for (const term of similarKeywords(filters.keyword)) {
            const more = (await searchCourses({ keyword: term }, studentScope))
              .filter(course => course.eligibility !== 'ineligible' && !similar.some(item => item.sectionId === (course.sectionId ?? course.id)));
            similar.push(...more.slice(0, 5 - similar.length).map(describeQueryCourse));
            if (similar.length >= 3) break;
          }
        }
        return {
          courses,
          totalCount: found.length,
          returnedCount: courses.length,
          truncated,
          ...(outsideScope ? { outsideScope } : {}),
          ...(similar.length > 0 ? { similarCourses: similar } : {}),
          message: found.length === 0
            ? outsideScope
              ? `你能修的課裡查不到。全校有 ${outsideScope.count} 筆符合，但不在使用者能修的範圍（${outsideScope.reason}）。`
                + '回答時要說「你能修的課裡沒有這門／這類課」，不要說「查不到這門課」；'
                + (similar.length > 0 ? '再介紹 similarCourses 裡名稱相近、使用者能修的課。' : '再用相近的關鍵字查使用者能修的類似課。')
              : '這次條件查不到課程。可以換關鍵字、用 keywords 一次查多個具體科目，或放寬條件；不要改列無關的課。'
            : truncated
              ? `共 ${found.length} 筆，只列前 ${courses.length} 筆（可修的排前面）。向使用者說明還有更多，並建議加條件縮小範圍。`
              : `共 ${found.length} 筆。`,
        };
      }

      case 'find_replacement_courses': {
        const { replaceSectionId, ...rawFilters } = args;
        const filters = normalizeCourseQueryArgs(rawFilters);
        const invalid = validateCourseQueryArgs(filters);
        if (invalid) return invalid;
        const found = await findReplacementCandidates(
          { replaceSectionId, filters }, ctx, { lookupCourses, searchScheduleCourses }
        );
        if (found.error) return found;
        const courses = found.candidates.slice(0, MODEL_COURSE_LIMIT).map(compactCourse);
        return {
          // 只放 sectionId：這裡若帶課名，忠實度檢查會把它當成一門候選課。
          replacing: { sectionId: Number(replaceSectionId) },
          courses,
          totalCandidates: found.candidates.length,
          excludedCounts: describeExclusions(found.excluded),
          message: courses.length > 0
            ? `找到 ${found.candidates.length} 門符合條件的候選（可修的排前面，最多列 ${MODEL_COURSE_LIMIT} 門）。`
            : `沒有符合條件的候選。查到 ${found.poolSize} 門，排除原因見 excludedCounts。`,
        };
      }

      case 'get_topic_interests': {
        // ADR-037：只讀。s_cf 只能讀，共現表是全體學生彙總的，不提供修改。
        const sectionId = args.sectionId ?? null;
        if (sectionId !== null) {
          const found = await lookupCourses([Number(sectionId)]);
          if (!found.has(Number(sectionId))) {
            return { error: `查不到班次 ${sectionId}。請用課表或查課結果裡的 sectionId。`, errorCode: 'SECTION_NOT_FOUND' };
          }
        }
        return await readTopicInterests(identity, prefs ?? {}, { sectionId });
      }

      case 'update_topic_interests':
        // ADR-037：使用者說的主題直接寫進主題問答勾選；「不想再排」另記一筆既有的
        // not_interested 事件（使用者決定不新增排除欄位）。
        return await writeTopicInterests(identity, prefs ?? {}, args);

      case 'swap_course': {
        const removeSectionId = Number(args.removeSectionId);
        const addSectionId = Number(args.addSectionId);
        const found = await findReplacementCandidates(
          { replaceSectionId: removeSectionId, filters: {} }, ctx, { lookupCourses, searchScheduleCourses }
        );
        if (found.error) return found;
        const addCourse = found.candidates.find(course => Number(course.sectionId ?? course.id) === addSectionId);
        if (!addCourse) {
          return {
            error: `sectionId ${args.addSectionId} 不是可替換的候選（可能衝堂、已修過、不符合偏好、資格不符或不在可排課範圍）。`
              + '請先用 find_replacement_courses 查候選，再從結果中選。',
            errorCode: 'SWAP_TARGET_NOT_ELIGIBLE',
          };
        }
        return {
          success: true,
          // 前端拿完整課程物件加進課表；`courses` 是給忠實度檢查與模型看的精簡版。
          swap: { removeSectionId, addSectionId, addCourse },
          courses: [compactCourse(addCourse)],
          message: '已換課：前端會移除原課並加入新課，課表畫面隨之更新。',
        };
      }

      case 'manage_schedule':
        return await prepareScheduleAction(args, ctx, {
          lookupCourses, searchCourses, recordFeedback, searchCatalog,
          findReplacements: (replaceSectionId, filters) => findReplacementCandidates(
            { replaceSectionId, filters }, ctx, { lookupCourses, searchScheduleCourses },
          ),
        });

      case 'search_dcard_reviews': {
        // 評價全校的課都能查，不限學生能修的範圍（2026-12-05 使用者決定）。
        const keyword = String(args.keyword ?? '').trim();
        if (!keyword) return { error: '請提供課名、課號或教師。', errorCode: 'REVIEW_KEYWORD_REQUIRED' };
        const matches = await searchCatalog({ keyword });
        if (matches.length === 0) return { error: '找不到這門課。', errorCode: 'REVIEWS_NOT_FOUND' };
        // 同一課號的多個班次算同一門課；課名完全相符的優先，避免「人工智慧」默默拿到別門課的評價。
        const groups = new Map();
        for (const course of matches) {
          const key = course.catalogCourseCode || course.name;
          if (!groups.has(key)) groups.set(key, course);
        }
        const exact = [...groups.values()].filter(course => String(course.name ?? '').trim() === keyword);
        const picked = exact.length === 1 ? exact[0] : groups.size === 1 ? [...groups.values()][0] : null;
        if (!picked) {
          const candidates = [...groups.values()].slice(0, 5).map(course => ({
            name: course.name, catalogCourseCode: course.catalogCourseCode ?? null, teacher: course.instructor ?? null,
          }));
          return {
            needsChoice: true,
            candidates,
            totalMatches: groups.size,
            message: `「${keyword}」對到 ${groups.size} 門課，請把候選念給使用者選，再用完整課名查一次；不要自己挑一門回答。`,
          };
        }
        const summary = await sentimentSummary(picked.id);
        return { ...summary, courseName: picked.name, catalogCourseCode: picked.catalogCourseCode ?? null };
      }

      case 'run_csp_scheduler': {
        // 與 `POST /api/schedule/generate` **走同一條路徑**。
        // Chat 只是讓使用者用自然語言表達需求與條件的介面，不是另一套排課實作；
        // 先前這裡自己組一份，只要 REST 那條加了前置條件就會靜默落後。
        //
        // `surface`／`trigger` 在這裡固定寫死，不讓模型決定——這次推薦
        // 曝光在哪個畫面、被什麼觸發是系統事實（Chat 介面本身），不是
        // 模型需要理解或可能講錯的東西。
        // Roadmap #24：排課前先做確定性的矛盾與資料不足檢查。
        //
        // #22 的 clarification 是「排完發現排不出來」才產生的；有些問題不必真的
        // 跑一次排課就能斷定——例如系所無法解析（必修判定其實懸空，先前會靜默
        // 照排），或使用者指名必修的課正好落在他自己設的封鎖時段裡。
        // `interpretation` 是給使用者看的理解回講，不是排課條件——要從送進排課
        // 引擎的 constraints 裡拆出來，否則會被當成一個不認得的限制欄位。
        const { interpretation = null, removalReasonResolutions = null, ...directArgs } = args;
        const watchingIds = args.watchingCourseIds ?? [];
        const temporary = readTemporaryPreference(identity, prefs);
        const schedulingArgs = { ...temporary?.constraints, ...directArgs };
        if (temporary?.constraints.scheduleOptions || directArgs.scheduleOptions) {
          schedulingArgs.scheduleOptions = {
            ...temporary?.constraints.scheduleOptions, ...directArgs.scheduleOptions,
          };
        }
        const manualIds = ctx.planningContext?.selectedCourseIds;
        if (manualIds !== undefined) schedulingArgs.selectedCourseIds = manualIds;

        // 本次避開清單由**伺服器**合併，不依賴模型把它重送一次。
        //
        // 這與下面的 `watchingCourseIds` 過濾同一個位置、同一個理由：凡是
        // 「系統已經知道的事實」，就不該讓模型的記性決定它會不會生效。
        // 使用者剛移除的課如果因為模型忘了帶條件而被排回來，症狀跟完全沒做
        // 這個功能一模一樣。
        const sessionAvoidances = applyRemovalReasonResolutions(
          ctx.planningContext, removalReasonResolutions
        );
        if (sessionAvoidances.length > 0) {
          schedulingArgs.sessionAvoidances = sessionAvoidances;
        }

        // 關注課程也要查——不是為了跟 mustTake／selected 一樣擋下整次排課
        // （那兩者已由 #22 的 Z5 在排課層處理，這裡刻意不重複），而是為了下面
        // 濾掉查無對應課程的 id，見 Roadmap #25。
        // 避開的班次也要載入，否則 preflight 的「避開課與必修衝突」檢查在
        // `courseById` 裡查不到課程、永遠不會觸發。
        const effective = buildScheduleConstraints(schedulingArgs, prefs);
        const courseById = await lookupCourses([
          ...effective.mustTakeCourseIds,
          ...(schedulingArgs.selectedCourseIds ?? []),
          ...watchingIds,
          ...sessionAvoidances.map(entry => entry.sectionId),
        ]);

        const contradiction = preflight({
          constraints: {
            ...schedulingArgs,
            ...effective,
            interpretation,
          },
          studentScope,
          // chat 這條路一定要有理解回講——schema 的巢狀 required 在非 strict
          // 模式下不被 API 強制，實測模型會送空物件過來。
          requireInterpretation: true,
          courseById,
        });
        if (contradiction.required) {
          logger.info('排課前偵測到矛盾或資料不足，改為澄清', { label: 'Preflight' });
          // 沒有真的排課，所以不會寫入曝光事件——畫面上根本沒顯示過任何課表。
          return {
            success: false,
            clarification: contradiction,
            solver: { status: 'data-insufficient', repairAttempted: false, resultSource: 'none' },
            message: '需要先確認幾個條件才能排課。',
            errorCode: 'PREFLIGHT_CLARIFICATION_REQUIRED',
          };
        }

        // Roadmap #25：查無對應課程的關注 id 濾掉，不讓它進 `scheduler.js`。
        //
        // `mustTakeCourseIds`／`selectedCourseIds` 撞到不存在的 id 時，#22 已經讓
        // 整次排課回報 `data-insufficient` 並回頭問使用者——那是對的，因為那兩者
        // 是「這門課一定要在課表裡」的硬性宣告，答錯會讓整份課表偏離使用者真正
        // 要的東西。關注課程只是追蹤用途，不佔時段也不計學分，為了一個打錯的 id
        // 擋下整次排課並不相稱；改成濾掉並在結果附上原因，讓使用者看得到但不被
        // 卡住必要的課程排入。
        const droppedWatchingIds = watchingIds.filter(id => !courseById.has(Number(id)));
        if (droppedWatchingIds.length > 0) {
          schedulingArgs.watchingCourseIds = watchingIds.filter(id => courseById.has(Number(id)));
        }

        const scheduled = await generateSchedule(
          identity, { constraints: schedulingArgs, surface: 'chat', trigger: 'chat_tool' }, { prefs }
        );
        if (scheduled.success) consumeTemporaryPreference(identity, temporary);

        if (droppedWatchingIds.length > 0) {
          scheduled.warnings = [
            ...(scheduled.warnings ?? []),
            `關注課程 id ${droppedWatchingIds.join('、')} 查無對應課程，已略過。`,
          ];
        }

        // 回講跟著結果一起回去，讓前端與使用者看得到「Agent 理解成什麼」。
        // 模型輸出的是穩定的代號，中文由伺服器生成——兩邊都拿到：輸出可重現，
        // 使用者看到的仍是人話。
        //
        // **不寫進 log 也不進 Interaction_Events**：`sourcePhrases` 含使用者原話，
        // #33 明訂 log 只記 metadata 不記內容。
        return interpretation
          ? { ...scheduled, interpretation, interpretationText: describeInterpretation(interpretation) }
          : scheduled;
      }

      case 'record_schedule_feedback':
        // roadmap #2：排課後的確認就是「使用者最終選擇」。模型只轉述
        // 使用者說了什麼，欄位長相與合法性由 service 決定。
        return await recordFeedback(identity, args);

      case 'get_easy_courses': {
        // 只排學生能修的課；limit 1～20（2026-12-05：先前 -1 會回傳全部 3,559 筆）。
        const raw = Number(args.limit);
        const limit = Number.isInteger(raw) && raw >= 1 ? Math.min(raw, EASY_COURSE_LIMIT) : 10;
        return await easyCourses(limit, { scope: studentScope });
      }

      case 'update_preferences': {
        // ADR-032：長期興趣只能透過設定頁的課程主題問答設定。schema 已不含 interests／
        // preferredKeywords，但模型仍可能送來（非 strict 模式），這裡一律丟掉，不寫入。
        const { interests: _interests, preferredKeywords: _keywords, ...preferenceArgs } = args;
        const droppedInterest = _interests !== undefined || _keywords !== undefined;
        const { confirmationToken: _token, ...rawChanges } = preferenceArgs;
        const { addBlockedPeriods, removeBlockedPeriods, ...fields } = rawChanges;
        const requested = expandPreferenceChecklist(fields);
        const sectionIds = [
          ...(requested.scheduleOptions?.requiredSectionIds ?? []),
          ...(requested.scheduleOptions?.excludedSectionIds ?? []),
        ];
        if (sectionIds.length) {
          const matched = await lookupCourses(sectionIds);
          if (sectionIds.some(id => !matched.has(id))) {
            return { error: '查不到指定班次，請確認班次編號。', errorCode: 'SECTION_NOT_FOUND' };
          }
        }
        if (addBlockedPeriods?.length || removeBlockedPeriods?.length) {
          requested.blockedPeriods = mergeBlockedPeriodChanges(rawChanges, prefs?.blockedPeriods);
        }
        const changes = dropNoopPreferenceChanges(requested, prefs ?? {});
        if (removeBlockedPeriods?.length && requested.blockedPeriods?.length === 0) changes.blockedPeriods = [];
        if (droppedInterest && Object.keys(changes).length === 0 && !preferenceArgs.confirmationToken) {
          return {
            noChange: true,
            message: '長期想學的主題不能用聊天保存，請引導使用者到設定頁的「課程主題問答」勾選；'
              + '這次排課想排的主題可以直接帶進 run_csp_scheduler 的 interests。',
          };
        }
        // ADR-036（2026-11-24 使用者決定）：使用者在聊天中說出的排課偏好**直接寫入**，
        // 左側偏好跟著改；說「這次就好」時模型不呼叫這個工具，只把條件帶進排課。
        // 取代先前 #24 的兩段式確認——那套流程讓「星期一排空」講了也不會存，與畫面上的
        // 偏好互相矛盾。
        if (Object.keys(requested).length === 0) {
          return { error: '沒有要變更的欄位，不需要呼叫這個工具。', errorCode: 'NOTHING_TO_CHANGE' };
        }
        if (Object.keys(changes).length === 0) {
          return { noChange: true, message: '這些偏好和使用者目前已存的設定相同，沒有需要寫入的變更。' };
        }
        const mergedTags = mergePreferenceTags(prefs ?? {}, changes);
        const payload = mergedTags
          ? { ...changes, preferenceTags: mergedTags, selectedTags: mergedTags }
          : changes;
        const saved = await updatePreferences(identity, payload);
        // 同一次對話後續的排課要看得到剛更新的偏好，否則模型會以為存了卻沒生效。
        if (prefs) Object.assign(prefs, payload, saved);
        return {
          success: true,
          updatedFields: changes,
          ...(mergedTags ? { preferenceTags: mergedTags } : {}),
        };
      }

      case 'update_student_profile': {
        // 系所／年級／班別決定「哪些課是你的必修、你能修哪些課」，答錯會讓整份
        // 推薦失準，因此與偏好同樣走兩段式確認。
        const { args: changedArgs, unchanged } = args.confirmationToken
          ? { args, unchanged: [] }
          : dropUnchangedProfileFields(sanitizeProfileScopeArgs(args), prefs ?? {});
        if (!args.confirmationToken && unchanged.length > 0 && Object.keys(changedArgs).length === 0) {
          return {
            noChange: true,
            unchangedFields: unchanged,
            message: '這些資料和使用者目前的設定相同，不需要更新，也不要詢問是否更新；請直接回答使用者原本的問題。',
          };
        }
        return await runConfirmedWrite({
          identity,
          // **把佔位值當成「沒填」處理。** JSON Schema 沒有辦法表達「這個欄位可以
          // 不填」以外的語意，實測模型會用 `admissionYear: 0` 這種佔位值把欄位湊滿。
          // 不清掉的話，使用者會在確認訊息裡看到「入學年度改成 0」這種鬼東西。
          // 寫入層另有一道相同方向的防護（`database.js` 拒絕不合法年度）。
          args: args.confirmationToken ? sanitizeProfileScopeArgs(args) : changedArgs,
          changeType: getConfirmationChangeType(name), stageChange, consumeChange, turnId: ctx.turnId,
          write: async staged => {
            await updatePreferences(identity, staged);
            if (prefs) Object.assign(prefs, staged);
            // **寫回 ctx 而不是區域變數**：`ctx` 在同一次 handleChat 迴圈中是同一個
            // 物件參考，後續的 query_course_db 會重新從 ctx 取值，因此同回合就生效。
            // 先前 scope 只在回合開始算一次，改完 profile 也不會重算。
            ctx.studentScope = buildStudentScope(prefs ?? staged);
            return {
              success: true,
              updatedFields: staged,
              scopeResolved: ctx.studentScope.resolved,
            };
          },
        });
      }

      default:
        return { error: `不明的函數呼叫: ${name}`, errorCode: 'UNKNOWN_TOOL' };
    }
  } catch (err) {
    // 查課的已知錯誤（例如缺班級資料）帶原本的代碼與訊息，模型才知道該怎麼跟使用者說。
    if (err?.code && typeof err.code === 'string' && err.status === 400) {
      return { error: err.message, errorCode: err.code };
    }
    return { error: `執行工具發生錯誤: ${err.message}`, errorCode: 'TOOL_EXECUTION_FAILED' };
  }
}

// 把最近一次 chat 推薦補成「模型用得上」的形狀：requestId、planId，以及那份
// 課表每一門課的 sectionId 與課名。
//
// 曝光紀錄只存 sectionId 與課號（course name 不進 interaction event），但模型
// 需要的是「使用者說的『程式語言』是哪一個 sectionId」，因此課名在這裡才從課程
// 資料補上——`getAll('courses')` 有 TTL 快取，不會每回合都下全表查詢。
async function resolveLatestRecommendation(identity) {
  const latest = await findLatestExposureRequestId(identity);
  if (!latest?.requestId) return null;
  if (!latest.displayedSet?.length) return latest;

  const wanted = new Map(latest.displayedSet.map(course => [String(course.sectionId), course]));
  let courses = [];
  try {
    courses = await getAll('courses');
  } catch (err) {
    // 補課名失敗不該讓整段對話失敗；沒有課名時模型至少還有課號可用。
    logger.warn(`補齊推薦課程名稱失敗：${err.message}`, { label: 'AgentCore' });
  }
  for (const course of courses) {
    const entry = wanted.get(String(course.id));
    if (entry) entry.name = course.name;
  }
  return { ...latest, displayedSet: [...wanted.values()] };
}

// `identity` 為 `resolveIdentity()` 的結果，不是原始 userId。
// 聊天記憶與偏好更新都以 canonical ID（學號）為鍵，避免同一位學生的對話
// 依前端送的是學號還是 numeric id 而分裂成兩份。
// `options.onFaithfulness`：診斷與測試用，收到原始回答與檢查結果；伺服器日誌依 #33 不記錄內容。
function followsPreferenceQuestion(history) {
  const lastQuestion = history.findLast(entry => entry.role === 'user')?.content ?? '';
  return /排課偏好|偏好設定/u.test(lastQuestion) || ALL_TAGS.some(tag => lastQuestion.includes(tag.slice(1)));
}

async function replyToScheduleAction(identity, message, args, options, ctx) {
  const save = options.saveExchange ?? saveChatExchange;
  const run = options.executeTool ?? executeAgentTool;
  const result = options.invalidPlanningContext
    ? { error: '無法核對目前課表，請重新整理後再試。' }
    : await run('manage_schedule', args, { ...ctx, userMessage: message });
  if (result.choice) {
    rememberScheduleActionChoice(identity, {
      ...args, ...(result.resolvedSectionId ? { sectionId: result.resolvedSectionId } : {}),
    }, result.choice);
  }
  const reply = result.message ?? result.error ?? '已將操作交給目前課表處理。';
  await save(identity, message, reply);
  return { reply, intent: 'manage_schedule', data: result.scheduleAction ? result : null };
}

function describeTopicOutcome(term, schedule) {
  const wanted = String(term ?? '').trim().toLowerCase();
  if (!wanted) return '';
  const matched = schedule.filter(course => [course.name, course.description, ...(Array.isArray(course.ragTag) ? course.ragTag : [course.ragTag])]
    .some(text => String(text ?? '').toLowerCase().includes(wanted)));
  if (matched.length > 0) {
    return `「${term}」排入了${[...new Set(matched.map(course => `「${course.name}」`))].join('、')}。`;
  }
  return `這次沒有排入和「${term}」有關的課，可能和其他課衝堂、學分已滿或不在你能修的範圍；可以先查課，再指定要加入的班次。`;
}

async function applyChatPreference(identity, action, options) {
  const saveExchange = options.saveExchange ?? saveChatExchange;
  const loadPreferences = options.loadPreferences ?? getUserPreferences;
  const runTool = options.executeTool ?? executeAgentTool;
  const { message, planningContext, invalidPlanningContext } = options;
  const { scope, replan, toolName, args } = action;
  const replyWith = async (reply, extra = {}) => {
    await saveExchange(identity, message, reply);
    return { reply, intent: 'general_chat', data: null, ...extra };
  };

  if (toolName && !scope) {
    deferPreferenceScope(identity, toolName, args, replan);
    return replyWith(SCOPE_PROMPT);
  }

  const prefs = await loadPreferences(identity);
  const ctx = { identity, prefs, studentScope: buildStudentScope(prefs) };
  let saved = false;
  if (scope === 'saved') {
    const result = await runTool(toolName, args, ctx);
    if (result?.needsChoice?.length) return replyWith(askSavedTopicChoice(identity, result.needsChoice, replan));
    if (!result?.success && !result?.noChange) {
      return replyWith(result?.message ?? result?.error ?? '這項偏好暫時無法保存，請再試一次。');
    }
    if (result.tooCommon?.length && !result.success) {
      const terms = result.tooCommon.map(item => item.term);
      deferPreferenceScope(identity, toolName, { addTerms: terms }, replan);
      return replyWith(`「${terms.join('、')}」目前只能做本次排課的主題。回覆「這次」即可採用。`);
    }
    saved = result.success === true;
  } else if (toolName && scope === 'temporary') {
    if (toolName === 'update_topic_interests' && !args.addTerms?.length) {
      return replyWith('請告訴我這次想排的課程主題，我可以依照主題重排。');
    }
    stageTemporaryPreference(identity, args, { topic: toolName === 'update_topic_interests' });
  }

  const updated = saved ? { preferencesUpdated: true } : {};
  const acknowledgment = scope === 'temporary' ? TEMPORARY_REPLY
    : saved ? SAVED_REPLY : '這項偏好和目前保存的設定相同。';
  if (!replan) return replyWith(acknowledgment, updated);

  const resolvePlanning = options.resolvePlanning ?? resolvePlanningContext;
  const resolved = await resolvePlanning(identity, planningContext);
  if (invalidPlanningContext || resolved.status !== PLANNING_CONTEXT_STATUS.ACCEPTED) {
    return replyWith('目前無法核對課表，請重新整理後再重排。', updated);
  }
  ctx.planningContext = resolved.value;
  const interpretation = {
    nonNegotiable: [], flexible: [],
    creditGoal: { min: args.scheduleOptions?.minCredits ?? null, max: args.scheduleOptions?.maxCredits ?? args.targetCreditsMax ?? null },
    notMentioned: [],
  };
  const result = await runTool('run_csp_scheduler', { interpretation }, ctx);
  if (!result?.success) {
    const reason = result?.clarification?.questions?.[0]?.prompt ?? result?.unmetRequirements?.[0]?.reason
      ?? result?.message ?? result?.error;
    const reply = [scope === 'saved' ? '偏好已同步，課表保留原樣。' : '這次未能重排，課表保留原樣。', reason].filter(Boolean).join('');
    return replyWith(reply, updated);
  }
  const requiredNotes = (result.warnings ?? []).filter(warning => /必修優先/u.test(warning)).slice(0, 2);
  if (args.scheduleOptions?.includeCategories?.length
    && result.schedule.some(course => course.formallyRequired && !args.scheduleOptions.includeCategories.includes(course.category))) {
    requiredNotes.push('本人必修仍保留，課程類別條件已用於可選課。');
  }
  // 「這次想排西班牙文的課」：主題只是加分，不保證排得進去，要明說結果（2026-12-05 百題實測：
  // 只回「已依你剛才的條件重新排課」，使用者看不出西班牙文有沒有排進來）。
  const topicNotes = toolName === 'update_topic_interests'
    ? (args.addTerms ?? []).map(term => describeTopicOutcome(term, result.schedule ?? []))
    : [];
  return replyWith(['已依你剛才的條件重新排課。', ...topicNotes, ...requiredNotes].join(''), {
    ...updated, intent: 'run_csp_scheduler', data: result,
  });
}

export async function handleChat(identity, message, planningContext = null, options = {}) {
  logger.info('收到已驗證的聊天請求', { label: 'AgentCore', messageLength: message.length });

  const loadHistory = options.loadHistory ?? getChatHistory;
  const loadPreferences = options.loadPreferences ?? getUserPreferences;
  const saveExchange = options.saveExchange ?? saveChatExchange;
  const text = message.trim().replace(/[。？！?!]+$/u, '');
  const scheduleAction = resumeScheduleAction(identity, message) ?? parseScheduleAction(message);
  if (scheduleAction) {
    const prefs = await loadPreferences(identity);
    const resolvePlanning = options.resolvePlanning ?? resolvePlanningContext;
    const resolved = options.invalidPlanningContext ? null : await resolvePlanning(identity, planningContext);
    return replyToScheduleAction(identity, message, scheduleAction, options, {
      identity, prefs, studentScope: buildStudentScope(prefs), planningContext: resolved?.value ?? null,
    });
  }
  const isQuestion = /[?？]$/u.test(message.trim());
  const scopedAction = !isQuestion && resolvePreferenceScope(identity, text);
  const creditGoal = !isQuestion && !scopedAction && creditGoalQuestion(identity, text);
  const simplePreference = !isQuestion && parseSimplePreference(text);
  const scope = preferenceScope(text);
  // 講完條件就直接重排（2026-11-27 使用者決定），除非明說先不要排。
  const replan = !declinesReplan(text);
  const actionOptions = { ...options, message, planningContext };
  if (creditGoal?.reply) {
    await saveExchange(identity, message, creditGoal.reply);
    return { reply: creditGoal.reply, intent: 'general_chat', data: null };
  }
  if (creditGoal?.args) return applyChatPreference(identity, creditGoal, actionOptions);
  if (scopedAction || simplePreference) {
    return applyChatPreference(identity, scopedAction ?? {
      scope, replan, toolName: 'update_preferences', args: simplePreference,
    }, actionOptions);
  }
  if (!isQuestion && isScopeAnswer(text)) {
    const reply = '目前沒有待確認的條件，請告訴我你想調整哪一項。';
    await saveExchange(identity, message, reply);
    return { reply, intent: 'general_chat', data: null };
  }
  const bareReplan = /^(?:(?:請|再)?幫我)?(?:重排|重新排課|套用偏好排課|照這樣排|照這些條件排)(?:一下)?$/u.test(text);
  if (bareReplan && readTemporaryPreference(identity, {})) {
    return applyChatPreference(identity, { scope: 'temporary', replan: true, args: {} }, actionOptions);
  }
  const explicitStatusQuestion = /^(?:請問)?(?:現在|目前)(?:的)?(?:已存|已保存|已儲存)?(?:排課偏好|偏好設定)(?:有哪些|是什麼|是哪些)?$/u.test(text);
  const shortFollowUp = /^(?:那[， ]*)?(?:現在|目前)呢$/u.test(text);
  const earlierMessages = shortFollowUp ? await loadHistory(identity, 20) : null;
  if (explicitStatusQuestion || (earlierMessages && followsPreferenceQuestion(earlierMessages))) {
    const { checked, blocked } = describeSavedPreferences(await loadPreferences(identity));
    const reply = `目前已保存的排課偏好：${checked}。不能上課的時段：${blocked}。目前課表仍以最近一次排課結果為準，按「套用偏好排課」即可使用最新設定重排。`;
    await saveExchange(identity, message, reply);
    return { reply, intent: 'general_chat', data: null };
  }

  const client = options.aiClient ?? getAIClient();
  if (!client) {
    const errorMsg = '系統發生錯誤：伺服器未設定 OPENAI_API_KEY。';
    logger.error('遺失 OPENAI_API_KEY', { label: 'AgentCore' });
    return { reply: errorMsg, intent: 'error', data: null };
  }

  const prefs = await loadPreferences(identity);
  const studentScope = buildStudentScope(prefs);
  logger.debug('已載入使用者限制條件（內容不記錄）', { label: 'Memory' });

  // 上一輪排課的 requestId 只存在於那一輪的 tool 結果裡，而
  // `saveChatExchange()` 只保存使用者訊息與最終文字回覆——下一輪重建對話時
  // 它已經不存在了。少了它，模型手上沒有任何合法的 requestId，
  // `record_schedule_feedback` 實際上永遠呼叫不成功：Agent 問了「這份課表符合
  // 需求嗎」，使用者答了，訊號卻無處可記（瀏覽器驗收時模型自己講了這件事）。
  //
  // 因此由伺服器把「最近一次推薦是哪一次」直接補進 prompt，而不是要求模型
  // 自己記住或自行編造。來源驗證不受影響：`scheduleFeedbackService` 仍會
  // 對照曝光紀錄，這裡只是把資料庫裡本來就有的事實放回模型的視野。
  let latestExposure = null;
  try {
    latestExposure = await resolveLatestRecommendation(identity);
  } catch (err) {
    logger.warn(`查詢最近一次推薦失敗，本回合不提供 requestId：${err.message}`, { label: 'AgentCore' });
  }

  // 規劃狀態的來源驗證：班次 ID 解析成可信的課程事實，課名／課號／教師一律
  // 由伺服器重查（見 `planningContextService.js`）。
  let planningContextStatus = PLANNING_CONTEXT_STATUS.ACCEPTED;
  let resolvedPlanning = null;
  try {
    const outcome = await (options.resolvePlanning ?? resolvePlanningContext)(identity, planningContext);
    planningContextStatus = outcome.status;
    resolvedPlanning = outcome.value;
  } catch (err) {
    // 解析本身出錯屬於暫時性問題，不是這份資料壞掉——回 `rejected-invalid`
    // 會讓前端把仍然有效的避開清單一起清掉。
    logger.warn(`規劃狀態解析失敗，本回合不採用：${err.message}`, { label: 'AgentCore' });
    planningContextStatus = PLANNING_CONTEXT_STATUS.TEMPORARILY_UNAVAILABLE;
  }

  // 待確認的變更也必須由伺服器補進 prompt，理由與 latestExposure 完全相同：
  // 工具結果不跨回合保存，模型下一回合不會記得上一回合拿到的 confirmationToken
  // ——實測時它因此又重新暫存一次，永遠走不到寫入那一步。
  const pendingChanges = listConfirmationChangeTypes()
    .map(changeType => {
      const entry = peekPendingChange(identity, changeType);
      return entry ? { changeType, token: entry.token, changes: entry.changes } : null;
    })
    .filter(Boolean);

  // 優先順序：有通過驗證的規劃狀態時，**它**就是「目前課表」。
  //
  // `resolveLatestRecommendation()` 只認 `surface === 'chat'` 的曝光，而使用者現在
  // 看的很可能是 Dashboard 或 Schedule 剛排出來的課表。兩份同時當成「目前課表」
  // 放進 prompt，模型會分不出哪一份是現在的，`record_schedule_feedback` 也可能
  // 用到錯的 requestId。因此把舊的那一次降級成「較早的一次聊天推薦」，由
  // `promptService` 分開陳述。
  //
  // **學習事件的驗證不受影響**：仍由 `scheduleFeedbackService` 對照真實曝光紀錄，
  // 不因為 prompt 裡有規劃狀態就放寬。
  const hasPlanningState = Boolean(
    resolvedPlanning
    && (resolvedPlanning.currentCourses.length > 0 || resolvedPlanning.removedCourses.length > 0 || resolvedPlanning.plans?.length > 0)
  );
  const systemInstruction = buildSystemPrompt(prefs, {
    latestExposure,
    pendingChanges,
    planningContext: hasPlanningState ? resolvedPlanning : null,
    latestExposureIsCurrent: !hasPlanningState,
  });
  logger.info(`組合 Prompt 中。System prompt 長度：${systemInstruction.length} 字元。`, { label: 'Context' });

  if (options.onProgress && resolvedPlanning && planningContextStatus === PLANNING_CONTEXT_STATUS.ACCEPTED) {
    const { currentCourses, removedCourses } = resolvedPlanning;
    const mentionedCourse = currentCourses.find(course => course.name && message.includes(course.name));
    const courseCount = currentCourses.length;
    const preferences = preferenceSummary(prefs);
    options.onProgress({
      id: 'context',
      state: 'done',
      title: mentionedCourse
        ? `在目前課表找到「${mentionedCourse.name}」`
        : `已核對目前課表的 ${courseCount} 門課`,
      detail: [
        mentionedCourse && `目前課表共 ${courseCount} 門課`,
        removedCourses.length > 0 && `本次避開 ${removedCourses.length} 個班次`,
        preferences && `已存時段偏好：${preferences}`,
      ].filter(Boolean).join('。'),
    });
  }

  // `getChatHistory()` 已經是時序排好的 user／assistant 交替陣列，可以直接
  // 當成 Responses API 的 input items。先前這裡有一個 `contents.pop()`，等於
  // 每次都丟掉最近一則助理回覆——那是 Gemini `chats.create` 的 history 形狀
  // 限制留下的痕跡，在這裡只會弄壞對話連續性，因此不保留。
  const history = earlierMessages ?? await loadHistory(identity, 20);
  const input = [
    ...history.map(m => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content || '',
    })),
    { role: 'user', content: message },
  ];

  // 每一次 HTTP 回合一個 id。`pendingChangeService` 用它擋掉「同一回合內自己
  // 暫存又自己確認」——使用者在那中間根本沒機會說話。
  const turnId = crypto.randomUUID();
  // 規劃狀態放進 ctx，`run_csp_scheduler` 才能由**伺服器**強制合併避開條件，
  // 不依賴模型記得重送（與同一個分支既有的 `watchingCourseIds` 過濾同一個理由）。
  const ctx = {
    identity, prefs, studentScope, turnId,
    planningContext: resolvedPlanning,
  };
  const publish = (id, activity) => {
    if (activity) options.onProgress?.({ id, ...activity });
  };
  let responseData = null;
  let detectedIntent = 'general_chat';
  let finalReply = '';
  // #37：只記錄本回合模型實際看過的 tool result。最後回答若引用不到這份帳本，
  // 會先修正一次，再退回後端產生的保守回答。
  const evidenceLedger = createEvidenceLedger();
  // 規劃狀態的課程是伺服器從 `Courses` 解析出來的事實，登記成證據，
  // 否則 Agent 一提到課名就會被忠實度閘門判成幻覺——連「你為什麼移除 X？」
  // 這種它被要求要問的問題都問不出口（見 explanationFaithfulness 的說明）。
  if (ctx.planningContext) {
    recordContextCourseEvidence(evidenceLedger, [
      ...ctx.planningContext.currentCourses,
      ...ctx.planningContext.removedCourses,
    ]);
  }

  // 耗盡步數時，模型沿途寫出來的內容不該被丟掉換成罐頭訊息。
  let lastAssistantText = '';

  try {
    const maxSteps = resolveMaxSteps();
    let courseQueryCount = 0;
    let preferencesUpdated = false;
    for (let step = 0; step < maxSteps; step++) {
      logger.trace(`傳送訊息至模型，步驟：${step}`, { label: 'LLM_Stream' });

      const response = await client.responses.create({
        model: getModel(),
        instructions: systemInstruction,
        input,
        tools: getAgentTools(),
        tool_choice: 'auto',
      });

      const output = response.output || [];
      // 推理項目也要放回 input。少了它，下一輪的模型看不到自己上一輪的推理，
      // 多步驟排課（查課 → 排課 → 記錄回饋）會退化成互不相干的單步呼叫。
      input.push(...output);

      const toolCalls = output.filter(item => item.type === 'function_call');
      const text = (response.output_text || '').trim();
      if (text) lastAssistantText = text;

      // 原生 tool calling 的自然終止：這一輪沒有工具呼叫，就是最後的回答。
      if (toolCalls.length === 0) {
        finalReply = text;
        break;
      }

      // Interpret a preference change before considering a simultaneous solver call.
      // 「我想學投資理財」「I want to learn Japanese」是在找課，不是要改排課主題（2026-12-05 百題實測：
      // 模型呼叫 update_topic_interests，使用者只被問「這次還是以後」，沒有查到任何課）。
      // 句子沒有提到排課、偏好或興趣時，不走偏好流程，請模型改查課。
      const topicIsCourseSearch = !TOPIC_PLAN_CUE.test(message);
      const preferenceDraft = toolCalls.find(call => call.name === 'update_preferences'
        || (call.name === 'update_topic_interests' && !topicIsCourseSearch));
      if (preferenceDraft) {
        const submitted = parseToolArguments(preferenceDraft.arguments);
        const changes = submitted && (preferenceDraft.name === 'update_preferences' ? cleanPreferenceArgs(submitted) : submitted);
        if (changes && Object.keys(changes).length) {
          const topicChoice = preferenceDraft.name === 'update_topic_interests' && !scope
            ? resolveSavedTopicChoice(identity, changes) : null;
          return await applyChatPreference(identity, {
            scope: topicChoice ? 'saved' : scope,
            replan: replan || topicChoice?.replan,
            toolName: preferenceDraft.name, args: changes,
          }, actionOptions);
        }
      }
      for (const call of toolCalls) {
        logger.info(`LLM 請求呼叫工具：\`${call.name}\``, { label: 'ToolCall' });

        // 一回合最多查 MAX_COURSE_QUERIES_PER_TURN 次課程（2026-10-15 Persona 實測：一個問題連查 20 次、等 95 秒）。
        // 超過時不執行、也不記成失敗的操作（否則忠實度檢查會要求回答揭露「操作失敗」），只請模型用已查到的結果回答。
        if (call.name === 'update_topic_interests' && topicIsCourseSearch) {
          input.push({
            type: 'function_call_output',
            call_id: call.call_id,
            output: JSON.stringify(buildToolResultEnvelope(call.name, {
              notice: '使用者沒有提到排課、偏好或興趣，只是想找課。沒有寫入任何主題。'
                + '請改用 query_course_db 查這個主題的課（必要時用 keywords 拆成具體科目），再回答查到的課。',
            })),
          });
          continue;
        }
        if (COURSE_QUERY_TOOLS.has(call.name) && ++courseQueryCount > MAX_COURSE_QUERIES_PER_TURN) {
          input.push({
            type: 'function_call_output',
            call_id: call.call_id,
            output: JSON.stringify(buildToolResultEnvelope(call.name, {
              notice: `本回合已查詢課程 ${MAX_COURSE_QUERIES_PER_TURN} 次。請直接依已查到的結果回答；`
                + '沒有符合的課就明說沒有，並建議使用者放寬哪個條件，不要再換關鍵字查詢。',
            })),
          });
          continue;
        }

        const args = parseToolArguments(call.arguments);
        let result;
        if (args === null) {
          logger.error('工具參數不是合法 JSON', { label: 'AgentCore' });
          result = { error: '工具參數不是合法的 JSON 物件，請重新產生。', errorCode: 'MALFORMED_ARGUMENTS' };
        } else {
          logger.debug('工具參數已解析（內容不記錄）', { label: 'ToolCall' });
          if (call.name === 'update_preferences' || call.name === 'update_topic_interests') {
            finalReply = '請告訴我你想調整哪一項排課偏好。';
            break;
          }
          if (call.name === 'manage_schedule') {
            return await replyToScheduleAction(identity, message, args, options, ctx);
          }
          if (call.name === 'run_csp_scheduler' && !replan) {
            finalReply = '好，先不重排。需要時告訴我「幫我重排」。';
            break;
          }
          if (call.name === 'run_csp_scheduler'
            && (options.invalidPlanningContext || planningContextStatus !== PLANNING_CONTEXT_STATUS.ACCEPTED)) {
            finalReply = '目前無法核對課表，請重新整理後再重排。';
            break;
          }
          if (options.onProgress) publish(call.call_id, describeChatTool(call.name, args, ctx));
          result = await (options.executeTool ?? executeAgentTool)(call.name, args, ctx);
          if (options.onProgress) publish(call.call_id, describeChatTool(call.name, args, ctx, result));
        }

        // 偏好寫入成功時告訴前端重抓偏好，左側勾選才會跟著改（ADR-036）。
        if (['update_preferences', 'update_topic_interests'].includes(call.name) && result?.success === true) {
          preferencesUpdated = true;
        }

        // `intent` 與 `data` 只反映**真正成功**的工具（見 `applyToolOutcome()`）。
        ({ intent: detectedIntent, data: responseData } =
          applyToolOutcome({ intent: detectedIntent, data: responseData }, call.name, result));

        // 前端拿完整結果渲染課表；模型只拿投影後的版本（見
        // `summarizeScheduleForModel()`：完整結果有 800KB+，會撐爆 context），
        // 再包上統一信封（見 `buildToolResultEnvelope()`）。
        const modelResult = call.name === 'run_csp_scheduler' ? summarizeScheduleForModel(result) : result;
        const toolEnvelope = buildToolResultEnvelope(call.name, modelResult);
        // 同一工具、不同參數要算成不同操作——否則「對 A 課失敗、對 B 課成功」的
        // record_schedule_feedback 會被合併成一筆終態成功，A 課的失敗被靜默吃掉。
        // 只雜湊 args，不記錄內容本身，符合上面「工具參數已解析（內容不記錄）」的政策；
        // 參數解析失敗時退回原始字串，讓不同的錯誤輸入仍分屬不同操作。
        const operationKey = `${call.name}:${sha256Hex(args !== null ? args : (call.arguments ?? '')).slice(0, 16)}`;
        recordToolEvidence(evidenceLedger, {
          toolName: call.name,
          callId: call.call_id,
          result: modelResult,
          dataSource: toolEnvelope.dataSource,
          operationKey,
          searchTerms: args && typeof args === 'object'
            ? [args.keyword, ...(Array.isArray(args.keywords) ? args.keywords : []), args.tag, args.offeringClass, args.location,
              // 「全校有、但你不能修」的課名：回答會說「你能修的課裡沒有 X」，不是捏造。
              ...(modelResult?.outsideScope?.examples ?? []).flatMap(course => [course.name, course.offeringClass])]
            : [],
        });
        const outputStr = JSON.stringify(toolEnvelope);
        logger.info('工具執行完成', { label: 'ToolCall_Result', outputLength: outputStr.length });

        // 工具「被呼叫了」不等於「成功了」——驗證失敗時只是回一個 { error } 給模型，
        // 模型往往會自己換個說法圓過去，畫面上完全看不出來。這裡把錯誤留在伺服器
        // log（訊息是伺服器自己產生的固定文案，不含使用者輸入或工具結果內容），
        // 否則像 record_schedule_feedback 被拒這種事只會靜默地讓訊號消失。
        if (result && typeof result === 'object' && result.error) {
          logger.warn(`工具 ${call.name} 回報錯誤：${result.error}`, { label: 'ToolCall_Result' });
        }

        input.push({ type: 'function_call_output', call_id: call.call_id, output: outputStr });
      }
      if (finalReply) break;
    }

    if (!finalReply) {
      // 走到這裡代表迴圈跑滿了步數卻沒有收到「沒有工具呼叫」的那一則訊息。
      // 這件事先前在伺服器端完全沒有痕跡，跟工具靜默失敗是同一類問題。
      logger.warn(`已達最大思考步數（${resolveMaxSteps()}），回覆可能不完整`, { label: 'AgentCore' });
      finalReply = lastAssistantText
        || '任務過於複雜，已達最大思考步數。請嘗試簡化您的需求。';
    }

    const faithful = await enforceFaithfulReply({
      reply: finalReply,
      ledger: evidenceLedger,
      userMessage: message,
      repair: async ({ reply, violations, ledger }) => {
        const repairResponse = await client.responses.create({
          model: getModel(),
          instructions: [
            '你是課程規劃回答的事實修正器。只能使用提供的證據帳本修正原回答。',
            '不得新增帳本以外的課程、教師、學分、時間、評價、資格、畢業規則或操作結果。',
            '沒有評價時明確說沒有評價；資格或認列不確定時明確保留；工具失敗不得說成功。',
            '只輸出修正後要給使用者看的繁體中文，不要輸出分析、JSON 或證據帳本。',
          ].join('\n'),
          input: [{
            role: 'user',
            content: JSON.stringify({ originalReply: reply, violations, evidenceLedger: ledger }),
          }],
        });
        return repairResponse.output_text || '';
      },
    });
    if (!faithful.audit.passed || faithful.repaired || faithful.fallback) {
      logger.warn(
        `回答忠實度檢查：violations=${faithful.initialAudit.hallucinationCount}`
          + `（${[...new Set(faithful.initialAudit.violations.map(item => item.code))].join('、')}）`
          + `, repaired=${faithful.repaired}, fallback=${faithful.fallback}`,
        { label: 'AgentFaithfulness' }
      );
    }
    options.onFaithfulness?.({ originalReply: finalReply, ...faithful });
    finalReply = faithful.reply;

    // 只有整次處理成功才原子保存 user/assistant 一對加密訊息。
    const historyReply = responseData?.success && responseData.swap
      ? `已找到替代班次「${responseData.swap.addCourse.name}」。請以畫面上的課表為準。`
      : finalReply;
    await saveExchange(identity, message, historyReply);

    return {
      reply: finalReply, intent: detectedIntent, data: responseData, planningContextStatus,
      ...(preferencesUpdated ? { preferencesUpdated: true } : {}),
    };
  } catch (error) {
    logger.error(`Agent 聊天發生錯誤：${error.message}`, { label: 'AgentCore' });
    const errReply = '很抱歉，處理您的請求時發生錯誤。請確認後端金鑰是否設定正確，或稍後再試。';
    // 這裡刻意不回 `rejected-invalid`：對話失敗與「規劃狀態壞掉」是兩件事，
    // 前端不該因為一次錯誤就清掉使用者的避開清單。
    return { reply: errReply, intent: 'error', data: null, planningContextStatus };
  }
}

export default { handleChat, executeAgentTool };

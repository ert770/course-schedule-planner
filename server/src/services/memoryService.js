import {
  getAll, getUserPreferenceRow, insert, upsertByField, clearCollection, getUserCourseHistory,
} from '../db/database.js';
import { normalizeProfile } from '../data/profileSchema.js';
import { isMysqlConfigured, queryRows, withTransaction } from '../db/mysql.js';
import { DEFAULT_MIN_CREDITS } from '../data/creditPolicy.js';
import { mergeInterestPreferences, normalizePreferencesJson } from '../data/interestPreferences.js';
import { getCachedCourseCatalog } from './courseCatalogCache.js';
import { mergeScheduleOptions, syncCreditLimit } from '../data/scheduleOptions.js';
import {
  mergeSemesterPlanningPreferences,
  SEMESTER_PLANNING_PREFERENCE_FIELDS,
} from '../data/semesterPlanningPreferences.js';
import {
  mergePersonalizationPreferences,
  PERSONALIZATION_PREFERENCE_FIELDS,
} from '../data/personalizationPreferences.js';

// 沒有 profile 時的骨架。
//
// **不含任何偏好旗標。** 偏好一律由 `preference_tags` 推導，缺席即代表未勾選；
// 在這裡補 `noMorningClasses: false` 之類的合成值，會在與其他來源合併時
// 把使用者真正存的 true 蓋掉——那正是偏好靜默消失的成因。
//
// 同理**不含任何修課歷史的派生欄位**（`completedCourseCodes`、`completedCredits`
// 之類）。修課歷史只有 `courseHistory` 一個代表，課號與學分一律由
// `data/courseHistory.js` 的函式當場算。
function emptyProfile(identity) {
  return {
    userId: String(identity.canonicalId),
    studentId: identity.studentId ?? null,
    // 完全沒有 Profile 列，`User_Profiles.name` 無從查起，用通用預設。
    // `identity` 不再帶 displayName（2026-09-10 隨 users.json.name 一併移除，
    // 見 `identityService.js` 的說明），這裡不假裝還有別的來源可以退回。
    displayName: '使用者',
    courseHistory: [],
    // 完全沒有 profile 列時連年級都不知道，無法判斷是否適用四年級下限 9，
    // 因此仍用未知年級的安全預設（見 `data/creditPolicy.js`）。
    targetCreditsMin: DEFAULT_MIN_CREDITS,
    targetCreditsMax: 25,
    blockedPeriods: [],
    preferredCategories: [],
    preferenceTags: [],
    selectedTags: [],
    mustTakeCourses: [],
    avoidInstructors: [],
    preferencesJson: { schemaVersion: 1, values: {} },
  };
}

// 歷史修課存在 MySQL `User_Course_History`，與偏好一樣由 profile 層組合。
//
// **只回傳 `courseHistory` 本身，不派生任何欄位。** 先前這裡另外回傳
// `completedCourseCodes` 與 `completedCredits`，那是把同一份資料從檔案搬到
// 記憶體再存一次；需要課號或學分的呼叫端改為自行呼叫
// `data/courseHistory.js` 的 `getPassedCourseCodes()` / `getEarnedCredits()` /
// `getTotalEarnedCredits()`。
async function readCourseHistory(identity) {
  return { courseHistory: await getUserCourseHistory(identity) };
}

// Profile 的欄位擁有權契約。
//
// **源頭是 MySQL**，兩個 JSON 檔是解析後的物件資料，都要使用；但同一個欄位
// 只能有一個擁有者，否則就是先前那種「MySQL 說避開早八、JSON 說不避」的狀態。
//
// | 欄位 | 擁有者 | 理由 |
// | --- | --- | --- |
// | `department`、`gradeLevel` | `User_Profiles` | 有對應欄位，排課直接讀 |
// | 偏好標籤與其推導出的旗標 | `User_Profiles.preference_tags` | 有對應欄位；標籤是儲存格式 |
// | `blockedPeriods`（第 1～14 節） | `User_Profiles.avoid_time` | 有對應欄位 |
// | `targetCreditsMax` | `User_Profiles.max_credits` | 有對應欄位 |
// | `className` | `User_Profiles.class_name` | 有對應欄位（2026-09-09 起，原 `users.json` 後備已刪除） |
// | `studentId`、`name` | `users.json` | `User_Profiles` 雖有 `name` 欄位，但目前未被任何寫入路徑使用 |
// | `courseHistory` | `User_Course_History` | 11 欄完整歷史修課契約；只從 MySQL 讀取 |
//
// **修課歷史只有 `courseHistory` 一個代表。** `completedCourseCodes`、
// `completedCourseNames`、`completedCourseIds`、`completedCredits`、`earnedCredits`
// 五個欄位都是它算得出來的東西，已於 2026-08-11 從 `users.json` 移除；
// 課號與學分請呼叫 `data/courseHistory.js` 的派生函式，不要在 profile 上
// 重新長出同名欄位。
//
// **`User_Profiles` 是 profile 的唯一儲存體。** 曾經有第三個位置
// `server/data/user_preferences.json`，用來接住「MySQL 沒有這個人」的情況。
// 該檔已於 2026-08-11 刪除，理由是同一個欄位存兩份必然漂移——實測就出現過
// MySQL 說「避開早八」而 JSON 說「不避」，而且沒有任何東西能判斷誰對。
//
// 因此 `getAll('user_preferences')` 現在只會回傳 `User_Profiles` 的內容
// （集合名稱維持不變，是這個 store 的邏輯名稱）。寫不進 MySQL 時
// `upsertByField()` 會拋錯，不再有靜默落到本機檔案的後路。
export async function getUserPreferences(identity) {
  // 只查這一個人（2026-12-04），不再撈整張 User_Profiles。
  const prefs = await getUserPreferenceRow(identity.canonicalId);

  const history = await readCourseHistory(identity);

  return normalizeProfile({
    ...emptyProfile(identity),
    ...(prefs || {}),
    // 歷史修課的真相來源是 User_Course_History，偏好列不得覆蓋它。
    ...history,
  });
}

// 寫入走 canonical ID（學號），由 `db/database.js` 在 MySQL 邊界換成
// `User_Profiles.user_id`。先前對非數字 userId 直接 return null 再靜默落到
// 本機 JSON，前端送學號時每一次寫入都被跳過而毫無跡象；現在寫不進去會拋錯。
export async function updateUserPreferences(identity, rawUpdates) {
  const updates = syncCreditLimit(rawUpdates);
  const canonicalId = String(identity.canonicalId);

  // 興趣是 preferences_json 裡的可擴充偏好。寫入前先與既有 values 合併，
  // 避免 Setup 只改興趣時把其他個人化資料整包覆蓋。
  const jsonFields = [
    'preferredTrack', 'interestSelections', 'initialSetupStage',
    'scheduleOptions',
    ...PERSONALIZATION_PREFERENCE_FIELDS,
    ...SEMESTER_PLANNING_PREFERENCE_FIELDS,
  ];
  const hasJsonUpdate = jsonFields.some(field => Object.hasOwn(updates, field));
  let writeUpdates = updates;
  if (hasJsonUpdate) {
    const current = await getUserPreferences(identity);
    // 兩個 merger 串接：各自只動自己負責的鍵，所以「只改興趣」不會洗掉學習開關，
    // 「只改開關」也不會洗掉興趣。
    writeUpdates = {
      ...updates,
      preferencesJson: mergeSemesterPlanningPreferences(
        mergePersonalizationPreferences(
          mergeInterestPreferences(current.preferencesJson, updates),
          updates
        ),
        updates
      ),
    };
    if (Object.hasOwn(updates, 'scheduleOptions')) {
      writeUpdates.preferencesJson = mergeScheduleOptions(writeUpdates.preferencesJson, updates.scheduleOptions);
    }
    if (Object.hasOwn(updates, 'initialSetupStage')) {
      writeUpdates.preferencesJson.values.initialSetupStage = updates.initialSetupStage;
    }
  }

  await upsertByField('user_preferences', 'userId', canonicalId, {
    userId: canonicalId,
    ...writeUpdates,
    updatedAt: new Date().toISOString(),
  });
  return getUserPreferences(identity);
}

function scheduleIdentity(identity) {
  if (identity && typeof identity === 'object') {
    return { canonicalId: String(identity.canonicalId), numericId: Number(identity.numericId) };
  }
  return { canonicalId: String(identity), numericId: Number.NaN };
}

export function readScheduleAvoidances(preferencesJson) {
  const { values } = normalizePreferencesJson(parseScheduleJson(preferencesJson));
  if (!Array.isArray(values.scheduleAvoidances)) return [];
  return values.scheduleAvoidances.filter(item => Number.isSafeInteger(item?.sectionId) && item.sectionId > 0);
}

async function readScheduleAvoidanceProfile(identity, execute, lock = false) {
  const { canonicalId, numericId } = scheduleIdentity(identity);
  const rows = await execute(
    'SELECT preferences_json FROM User_Profiles WHERE user_id = ? AND (student_id = ? OR student_id IS NULL)'
      + (lock ? ' FOR UPDATE' : ''),
    [numericId, canonicalId]
  );
  if (!rows[0]) throw Object.assign(new Error('找不到可儲存避開課程的帳號資料。'), { status: 404 });
  return normalizePreferencesJson(parseScheduleJson(rows[0].preferences_json));
}

export async function getScheduleAvoidances(identity) {
  return readScheduleAvoidances(await readScheduleAvoidanceProfile(identity, queryRows));
}

export async function updateScheduleAvoidances(identity, sectionId, avoid, {
  loadCourses = getCachedCourseCatalog, transaction = withTransaction,
} = {}) {
  let entry = null;
  if (avoid) {
    const course = (await loadCourses()).find(item => Number(item.id ?? item.sectionId) === sectionId);
    if (!course) throw Object.assign(new Error('找不到這個課程班次。'), { status: 404 });
    entry = {
      sectionId,
      catalogCourseCode: String(course.catalogCourseCode ?? '').trim(),
      courseName: course.name,
    };
  }
  return transaction(async connection => {
    const profile = await readScheduleAvoidanceProfile(identity, async (sql, params) => {
      const [rows] = await connection.execute(sql, params);
      return rows;
    }, true);
    const current = readScheduleAvoidances(profile);
    const next = avoid
      ? [...current.filter(item => item.sectionId !== sectionId
        && (!entry.catalogCourseCode || item.catalogCourseCode !== entry.catalogCourseCode)), entry]
      : current.filter(item => item.sectionId !== sectionId);
    const preferences = { ...profile, values: { ...profile.values, scheduleAvoidances: next } };
    await connection.execute(
      'UPDATE User_Profiles SET preferences_json = ? WHERE user_id = ?',
      [JSON.stringify(preferences), Number(identity.numericId)]
    );
    return next;
  });
}

// 測試套件使用 DATA_DIR fixture；即使 dotenv 又載入 shared DB 設定，也不得讓
// account-isolation 測試寫進正式 Saved_Schedules。真實 runtime 仍以 MySQL 為主。
function usesMysqlSavedSchedules() {
  return isMysqlConfigured() && process.env.NODE_ENV !== 'test';
}

function parseScheduleJson(value) {
  if (value && typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return {}; }
}

function mapSavedScheduleRow(row, canonicalId) {
  const payload = parseScheduleJson(row.schedule_json);
  return {
    id: Number(row.schedule_id),
    userId: canonicalId,
    name: row.name,
    scheduleData: Array.isArray(payload) ? payload : (payload.courses ?? []),
    totalCredits: Number(row.total_credits ?? 0),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    schemaVersion: Array.isArray(payload) ? 0 : (payload.schemaVersion ?? 1),
    term: Array.isArray(payload) ? null : (payload.term ?? null),
  };
}

export async function getSavedSchedules(identity) {
  const resolved = scheduleIdentity(identity);
  if (usesMysqlSavedSchedules()) {
    if (!Number.isInteger(resolved.numericId) || resolved.numericId <= 0) {
      throw new Error('缺少 Saved_Schedules.user_id 所需的 numeric identity');
    }
    const rows = await queryRows(`
      SELECT \`schedule_id\`, \`name\`, \`schedule_json\`, \`total_credits\`, \`created_at\`
      FROM \`Saved_Schedules\`
      WHERE \`user_id\` = ?
      ORDER BY \`created_at\` ASC, \`schedule_id\` ASC
    `, [resolved.numericId]);
    return rows.map(row => mapSavedScheduleRow(row, resolved.canonicalId));
  }
  return (await getAll('saved_schedules'))
    .filter(schedule => String(schedule.userId) === resolved.canonicalId);
}

// 每次保存都會新增一筆（見 saveSchedule），首頁只需要最新那份。
// 整包取回曾讓 demo 帳號的首頁一次下載 3.4 MB（2026-12-04 Lighthouse）。
// 排序規則與前端 ScheduleContext 的 latestSavedSchedule 一致：時間新者優先，同時間取 id 大者。
export async function getLatestSavedSchedule(identity) {
  const resolved = scheduleIdentity(identity);
  if (usesMysqlSavedSchedules()) {
    if (!Number.isInteger(resolved.numericId) || resolved.numericId <= 0) {
      throw new Error('缺少 Saved_Schedules.user_id 所需的 numeric identity');
    }
    const [row] = await queryRows(`
      SELECT \`schedule_id\`, \`name\`, \`schedule_json\`, \`total_credits\`, \`created_at\`
      FROM \`Saved_Schedules\`
      WHERE \`user_id\` = ?
      ORDER BY \`created_at\` DESC, \`schedule_id\` DESC
      LIMIT 1
    `, [resolved.numericId]);
    return row ? mapSavedScheduleRow(row, resolved.canonicalId) : null;
  }
  const rows = (await getAll('saved_schedules'))
    .filter(schedule => String(schedule.userId) === resolved.canonicalId);
  return rows.sort((left, right) => {
    const timeDiff = Date.parse(right?.createdAt || '') - Date.parse(left?.createdAt || '');
    if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
    return Number(right?.id || 0) - Number(left?.id || 0);
  })[0] ?? null;
}

export async function saveSchedule(identity, name, scheduleData) {
  const resolved = scheduleIdentity(identity);
  const courses = Array.isArray(scheduleData) ? scheduleData : [];
  const totalCredits = courses.reduce((sum, course) => sum + (Number(course?.credits) || 0), 0);
  const safeName = String(name ?? '').trim().slice(0, 100) || '我的課表';
  if (usesMysqlSavedSchedules()) {
    if (!Number.isInteger(resolved.numericId) || resolved.numericId <= 0) {
      throw new Error('缺少 Saved_Schedules.user_id 所需的 numeric identity');
    }
    const first = courses[0];
    const payload = {
      schemaVersion: 1,
      term: first?.year && first?.semester ? { year: first.year, semester: first.semester } : null,
      courses,
    };
    const result = await queryRows(`
      INSERT INTO \`Saved_Schedules\`
        (\`user_id\`, \`name\`, \`schedule_json\`, \`total_credits\`, \`created_at\`)
      VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3))
    `, [resolved.numericId, safeName, JSON.stringify(payload), totalCredits]);
    const [saved] = await queryRows(`
      SELECT \`schedule_id\`, \`name\`, \`schedule_json\`, \`total_credits\`, \`created_at\`
      FROM \`Saved_Schedules\` WHERE \`schedule_id\` = ?
    `, [result.insertId]);
    return mapSavedScheduleRow(saved, resolved.canonicalId);
  }
  return insert('saved_schedules', {
    userId: resolved.canonicalId,
    name: safeName,
    scheduleData: courses,
    totalCredits,
    createdAt: new Date().toISOString(),
  });
}

async function replaceJsonCollection(collection, rows) {
  await clearCollection(collection);
  for (const row of rows) await insert(collection, row);
}

// 這是「刪除整個服務帳號與資料」，不是只清偏好。需要 privacy route 的短效
// 單次 token 與固定確認詞才可呼叫。先刪 shared MySQL profile，再刪本機課表與
// 登入列；每一步都是 idempotent，若中途失敗可由受控清理程序重試。
export async function deleteUserServiceData(identity) {
  if (!identity.numericId) throw new Error('缺少 User_Profiles numeric ID，無法執行完整刪除');

  const scheduleResult = await queryRows('DELETE FROM `Saved_Schedules` WHERE `user_id` = ?', [identity.numericId]);
  const profileResult = await queryRows('DELETE FROM `User_Profiles` WHERE `user_id` = ?', [identity.numericId]);

  const users = await getAll('users');
  const remainingUsers = users.filter(row => (
    String(row.studentId) !== String(identity.studentId)
    && String(row.id) !== String(identity.numericId)
  ));
  await replaceJsonCollection('users', remainingUsers);

  return {
    profileRowsDeleted: Number(profileResult.affectedRows || 0),
    savedSchedulesDeleted: Number(scheduleResult.affectedRows || 0),
    accountRowsDeleted: users.length - remainingUsers.length,
  };
}

export default {
  getUserPreferences,
  updateUserPreferences,
  getSavedSchedules,
  getLatestSavedSchedule,
  saveSchedule,
  deleteUserServiceData,
};

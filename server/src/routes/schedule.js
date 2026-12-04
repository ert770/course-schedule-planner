import { Router } from 'express';
import { validateSchedule } from '../skills/scheduler.js';
import { validateScheduleAgainstConstraints } from '../skills/scheduleValidator.js';
import { saveSchedule, getSavedSchedules, getLatestSavedSchedule, getScheduleAvoidances, updateScheduleAvoidances } from '../services/memoryService.js';
import { generateForUser, counterfactualForUser } from '../services/scheduleService.js';
import { listAlternatives } from '../services/replacementService.js';
import { requireIdentity } from '../middleware/requireIdentity.js';
import { requireServiceConsent } from '../middleware/requireConsent.js';

const router = Router();

router.get('/avoidances', requireIdentity, requireServiceConsent, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    res.json({ avoidances: await getScheduleAvoidances(req.identity) });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.status ? err.message : '無法載入避開課程。' });
  }
});

router.put('/avoidances/:sectionId', requireIdentity, requireServiceConsent, async (req, res) => {
  const sectionId = Number(req.params.sectionId);
  const { avoid } = req.body ?? {};
  if (!Number.isSafeInteger(sectionId) || sectionId <= 0 || typeof avoid !== 'boolean') {
    return res.status(400).json({ error: '避開課程的班次或動作無效。' });
  }
  try {
    return res.json({ avoidances: await updateScheduleAvoidances(req.identity, sectionId, avoid) });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.status ? err.message : '無法儲存避開課程，請再試一次。' });
  }
});

// 課程格「備選」：某一門課可以直接換上的非必修課（依排課分數排序）。
router.get('/alternatives', requireIdentity, requireServiceConsent, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const sectionId = Number(req.query.sectionId);
  const currentIds = String(req.query.current ?? '').split(',').filter(Boolean).map(Number);
  const valid = value => Number.isSafeInteger(value) && value > 0;
  if (!valid(sectionId) || currentIds.length === 0 || currentIds.length > 30 || !currentIds.every(valid)) {
    return res.status(400).json({ error: '班次識別碼無效。' });
  }
  try {
    return res.json(await listAlternatives(req.identity, { sectionId, currentIds }));
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.status ? err.message : '無法查詢備選課程，請再試一次。' });
  }
});

router.post('/generate', requireIdentity, requireServiceConsent, async (req, res) => {
  try {
    const { userId, courseIds = [], filters = {}, constraints = {}, surface, trigger } = req.body;

    // 排課流程只有一份實作，與 AI Agent 的 `run_csp_scheduler` 共用
    // （見 `services/scheduleService.js`），避免兩條路徑各自漂移。
    // `surface`／`trigger` 是哪個畫面、哪個動作觸發了這次排課——只用來標記
    // 曝光事件（roadmap #2），不影響候選池或排課結果。
    const result = await generateForUser(req.identity, { courseIds, filters, constraints, surface, trigger }, {
      useTemporaryPreference: surface === 'dashboard' && trigger === 'preference_regenerate',
    });
    res.json(result);
  } catch (err) {
    if (!err.status) console.error('Schedule error:', err);
    res.status(err.status || 500).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
  }
});

// Roadmap #27：counterfactual——「取消某項偏好，課表會怎麼變」。
//
// 只在使用者展開比較面板時才呼叫，不併進 `/generate`（見
// `scheduleService.counterfactualForUser()` 的效能說明）。這條路徑不會寫
// 任何互動事件、不記曝光——使用者只是在問假設性問題。
router.post('/counterfactual', requireIdentity, requireServiceConsent, async (req, res) => {
  try {
    const { courseIds = [], filters = {}, constraints = {} } = req.body;
    const result = await counterfactualForUser(req.identity, { courseIds, filters, constraints });
    res.json(result);
  } catch (err) {
    if (!err.status) console.error('Counterfactual error:', err);
    res.status(err.status || 500).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
  }
});

router.post('/validate', (req, res) => {
  try {
    const { courses, constraints = {} } = req.body;
    const result = validateSchedule(courses);

    // roadmap #21 + Codex adversarial review 修正（2026-08-20）：原本只在
    // 請求帶有非空 constraints 時才額外跑完整硬性限制檢查，導致目前唯一
    // 的實際呼叫模式（`client/src` 尚未呼叫這支端點，但外部呼叫端可能
    // 只送 `{courses}`）完全繞過了不需要 constraints 就能檢查的規則
    // （例如 roadmap #15 的共同必修配對完整性）——把生成好的一組配對課表
    // 拿掉其中一半再送回來驗證，回應仍會是 `valid`。現在一律執行，
    // 附加於既有欄位之外，不取代它們；沒有 constraints 時傳空物件即可，
    // `validateScheduleAgainstConstraints()` 已對每一項規則各自處理
    // constraints 資料不足的情況（回報進 `unchecked`，不是假裝通過）。
    const extended = validateScheduleAgainstConstraints(courses, constraints);
    result.violations = extended.violations;
    result.unchecked = extended.unchecked;
    result.hardConstraintsValid = extended.valid;

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/save', requireIdentity, requireServiceConsent, async (req, res) => {
  try {
    const { name = '我的課表', schedule } = req.body;
    const saved = await saveSchedule(req.identity, name, schedule);
    res.json({ success: true, schedule: saved });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/saved', requireIdentity, requireServiceConsent, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    // ?latest=1：只回最新一份（首頁載入用），回應格式不變，仍是陣列。
    if (req.query.latest === '1') {
      const latest = await getLatestSavedSchedule(req.identity);
      res.json({ schedules: latest ? [latest] : [] });
      return;
    }
    const schedules = await getSavedSchedules(req.identity);
    res.json({ schedules });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;

import { useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from '../contexts/useAuth';
import { useSchedule } from '../contexts/useSchedule';
import { Link, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { scheduleAPI, chatAPI, profileAPI, historyFeedbackAPI, controlledBrowserAPI } from '../services/api';
import ScheduleGrid from '../components/Schedule/ScheduleGrid';
import AgentExamples from '../components/Chat/AgentExamples';
import CreditEditor from '../components/Profile/CreditEditor';
import AlternativesDialog from '../components/Schedule/AlternativesDialog';
import ExportDropdown from '../components/Schedule/ExportDropdown';
import RemoveReasonDialog from '../components/Schedule/RemoveReasonDialog';
import ScheduleConfirmationBar from '../components/Schedule/ScheduleConfirmationBar';
import SessionAvoidanceBar from '../components/Schedule/SessionAvoidanceBar';
import { formatCourseTime, UNSCHEDULED_LABEL } from '../utils/courseTime';
import CourseDetailModal from '../components/CourseCard/CourseDetailModal';
import ChatMessageContent from '../components/Chat/ChatMessageContent';
import ScheduleNotice from '../components/Schedule/ScheduleNotice';
import PlanSwitcher from '../components/Schedule/PlanSwitcher';
import HistoryFeedbackModal from '../components/Profile/HistoryFeedbackModal';
import { makeNotice, buildScheduleNotice, buildScheduleNoticeForPlan } from '../utils/scheduleNotice';
import { applyAgentScheduleAction } from '../utils/applyAgentScheduleAction';
import { describeAcceptOutcome, wasRecorded } from '../services/interactionLog';
import { getUserIdentity } from '../utils/userIdentity';
import { Send, Search, Loader2, Calendar, LayoutDashboard, Settings, Moon, Sun, CheckCircle2, Sparkles, Compass } from 'lucide-react';

import TopNav from '../components/Layout/TopNav';

function ChatActivity({ items, pending = false }) {
  if (!items?.length) return null;
  const latest = items.at(-1);
  return (
    <details className="chat-activity" open={pending ? true : undefined}>
      <summary>
        <span role={pending ? 'status' : undefined}>
          {pending || items.length === 1 ? latest.title : `${latest.title} · ${items.length} 個步驟`}
        </span>
      </summary>
      <ol>
        {items.map(({ id, title, detail, action, state }) => (
          <li key={id} data-state={state}>
            <strong>{title}</strong>
            {detail && <span>{detail}</span>}
            {action && <small>{action}</small>}
          </li>
        ))}
      </ol>
    </details>
  );
}

function HistorySyncToast() {
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const timer = setTimeout(() => setVisible(false), 2000);
    return () => clearTimeout(timer);
  }, []);

  if (!visible) return null;

  return (
    <div className="history-sync-toast-position">
      <section className="history-sync-toast" role="status" aria-atomic="true">
        <CheckCircle2 size={26} aria-hidden="true" />
        <strong>修課紀錄同步完成</strong>
      </section>
    </div>
  );
}

function readPendingPreferences(identity) {
  try {
    return sessionStorage.getItem(`fcu:${identity}:preferencesPending`) === 'true';
  } catch {
    return false;
  }
}

// 偏好清單改由 `GET /api/profile/preference-tags` 提供。
//
// 這裡原本寫死一份 `PREFS`，用的是**排課旗標的 key**（`preferCompact` 等）
// 而不是標籤，而且**漏掉 `#不點名`**——它只有 12 項，後端有 13 項。
// 同一份資訊在前端兩處、後端一處各自維護，漂移只是時間問題，而它已經發生了。

export default function DashboardPage() {
  const { user } = useAuth();
  const userIdentity = getUserIdentity(user);
  return <Dashboard key={userIdentity} user={user} userIdentity={userIdentity} />;
}

function Dashboard({ user, userIdentity }) {
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  // MyFCU 本機同步入口（只在開發模式查詢）。本機模式沒開時後端回 404，視為未開放，不顯示錯誤。
  const [localMyFcuPreview, setLocalMyFcuPreview] = useState(false);
  const [localMyFcuImport, setLocalMyFcuImport] = useState(false);
  const [localMyFcuError, setLocalMyFcuError] = useState('');
  useEffect(() => {
    // 依後端是否開啟本機 MyFCU 決定要不要顯示同步入口，不看前端是不是開發模式（2026-12-05）。
    if (!userIdentity) return undefined;
    let active = true;
    controlledBrowserAPI.config().then(config => {
      if (!active) return;
      setLocalMyFcuPreview(config.mode === 'local');
      setLocalMyFcuImport(config.mode === 'local' && config.sessionImport === true);
      setLocalMyFcuError('');
    }).catch(error => {
      if (!active) return;
      setLocalMyFcuPreview(false);
      setLocalMyFcuImport(false);
      setLocalMyFcuError(error.status === 404 ? '' : (error.message || '無法確認本機同步設定'));
    });
    return () => { active = false; };
  }, [userIdentity]);
  const {
    schedule,
    loading: scheduleLoading,
    hasSavedSchedule,
    scheduleSaveError,
    applyGeneratedSchedule,
    beginScheduleGeneration,
    trackScheduleGeneration,
    isScheduleGenerating,
    scheduleGenerating,
    clearGeneratedSchedule,
    addCourse,
    removeCourse,
    applyCourseSwap,
    setCourseAvoidance,
    setCourseLocked,
    toggleWatchlist,
    buildRecommendation,
    logCourseViewed,
    logScheduleRegenerated,
    acceptRecommendation,
    personalizationEnabled,
    // roadmap #27
    plans,
    selectedPlanId,
    recommendedPlanId,
    planDiversity,
    selectPlan,
    // 本次規劃的避開清單
    sessionAvoidances,
    clearSessionAvoidances,
    savedAvoidances,
    restoreAvoidedCourse,
    applyResolvedAvoidances,
    buildAvoidanceConstraints,
    userAddedCourseIds,
    buildPlanningContext,
    captureScheduleState,
  } = useSchedule();
  const [scheduleNotice, setScheduleNotice] = useState(null);
  const [switchingPlan, setSwitchingPlan] = useState(false);
  const [localScheduling, setIsScheduling] = useState(false);
  // 排課中切頁再回來，本頁的 state 已重置，改看 context 裡進行中的請求。
  const isScheduling = localScheduling || scheduleGenerating;
  const [planningToast, setPlanningToast] = useState('');
  const planningToastTimer = useRef(null);
  useEffect(() => () => clearTimeout(planningToastTimer.current), []);
  const [isReschedulingImportedHistory, setIsReschedulingImportedHistory] = useState(false);
  // 偏好狀態就是**目前勾選的標籤集合**，來源是 profile API（即 MySQL
  // `User_Profiles.preference_tags`），與 Setup 頁讀的是同一支 API、同一份資料。
  //
  // 先前這裡讀 `localStorage.fcu_initial_prefs`——那是 Setup 儲存時順手寫的副本。
  // 副本與真相各自演化，Setup 改存標籤陣列之後，這裡讀 `prefs.noMorningClasses`
  // 全部是 undefined，側邊面板因此永遠不打勾。改讀同一份資料就沒有「同步」問題。
  const [selectedTags, setSelectedTags] = useState(new Set());
  const [savedProfile, setSavedProfile] = useState(null);
  const [prefsReadyFor, setPrefsReadyFor] = useState(null);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [preferencesPending, setPreferencesPending] = useState(() => readPendingPreferences(userIdentity));
  const preferenceWriteRef = useRef(Promise.resolve(true));
  const preferenceWriteVersion = useRef(0);
  const savedProfileRef = useRef(null);
  const selectedTagsRef = useRef(new Set());
  const refreshTopicSummaryRef = useRef(false);
  const applyingPreferencesRef = useRef(false);
  const preferenceReadVersion = useRef(0);
  const prefsReady = userIdentity !== null && prefsReadyFor === userIdentity;
  const [tagGroups, setTagGroups] = useState([]);
  const [tagsLoading, setTagsLoading] = useState(true);
  const [prefsError, setPrefsError] = useState('');
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [chatActivity, setChatActivity] = useState([]);
  const chatSendingRef = useRef(false);
  const [chatHistory, setChatHistory] = useState([]);
  const [restoredChat, setRestoredChat] = useState(null);
  // 對話紀錄或偏好選項載入失敗時，按「重試」遞增這兩個值重新載入（2026-12-04：連續操作時偶爾載不出來，原本失敗就一直空著）。
  const [chatReloadKey, setChatReloadKey] = useState(0);
  const [tagsReloadKey, setTagsReloadKey] = useState(0);
  const [tagsError, setTagsError] = useState(false);
  const chatHistoryLoading = userIdentity !== null && restoredChat === null;
  const [detailCourse, setDetailCourse] = useState(null);
  // roadmap #2：排課只是推薦，使用者是否覺得符合需求才是最終選擇。
  const [confirmation, setConfirmation] = useState(null);
  const [removalCandidate, setRemovalCandidate] = useState(null);
  const [alternativesFor, setAlternativesFor] = useState(null);
  // 階段 5：還有沒回答過的歷史修課時，進排課主頁自動跳出一次。
  const [historyFeedback, setHistoryFeedback] = useState(null);
  const chatInputRef = useRef(null);
  const chatScrollRef = useRef(null);
  const initialGenerationUserRef = useRef(null);
  const preferencesLocationRef = useRef(null);
  const importedHistoryLocationRef = useRef(null);
  const schedulingRef = useRef(false);
  const { historySyncSummary, courseHistoryImported, historyRescheduleHandled } = location.state ?? {};
  // 重新整理或瀏覽器返回會保留歷史摘要，只有這次同步導入首頁才顯示提示。
  const [showHistorySyncToast] = useState(() => Boolean(
    historySyncSummary && !historyRescheduleHandled && navigationType !== 'POP'
  ));
  const importedCount = historySyncSummary
    ? (historySyncSummary.inserted ?? 0) + (historySyncSummary.updated ?? 0)
    : courseHistoryImported;
  const needsHistoryReschedule = !historyRescheduleHandled && Number.isInteger(importedCount) && importedCount > 0;
  const refreshingImportedSchedule = needsHistoryReschedule || isReschedulingImportedHistory;
  useEffect(() => {
    if (userIdentity === null) return;
    let active = true;
    setRestoredChat(null);
    chatAPI.getHistory().then(({ messages }) => {
      if (active) {
        setRestoredChat({
          messages: messages.map(({ role, content }) => ({
            role: role === 'assistant' ? 'bot' : 'user',
            text: content,
          })),
        });
      }
    }).catch(() => {
      if (active) setRestoredChat({ messages: [], failed: true });
    });
    return () => { active = false; };
  }, [userIdentity, chatReloadKey]);

  useEffect(() => {
    // Scroll chat to bottom
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [chatHistory, restoredChat, chatLoading, chatActivity]);

  const totalCredits = schedule.reduce((sum, course) => sum + (course.credits || 0), 0);
  const unscheduledSelections = schedule.filter(course => formatCourseTime(course) === UNSCHEDULED_LABEL);
  // 軍訓國防科技、體育、班級活動要排進課表但不計入畢業學分（校規）。
  // 後端在每門課上標記 countsTowardGraduation；未標記者一律視為計入。
  const graduationCredits = schedule.reduce(
    (sum, course) => (course.countsTowardGraduation === false ? sum : sum + (course.credits || 0)),
    0
  );
  const hasNonGraduationCredits = graduationCredits !== totalCredits;

  const markPreferencesPending = useCallback(pending => {
    setPreferencesPending(pending);
    try {
      sessionStorage.setItem(`fcu:${userIdentity}:preferencesPending`, String(pending));
    } catch {
      // 瀏覽器禁止儲存時，本頁仍有待套用狀態。
    }
  }, [userIdentity]);

  const generateSchedule = useCallback(async (trigger = 'initial_load', {
    preferencesSaved = false, historyImported = false, selectedCourseIds,
  } = {}) => {
    if (schedulingRef.current || isScheduleGenerating()) return;
    const isLatest = beginScheduleGeneration();
    schedulingRef.current = true;
    setIsScheduling(true);
    clearTimeout(planningToastTimer.current);
    setPlanningToast(historyImported ? '正在依新修課紀錄排課…' : '正在規劃課表…');
    planningToastTimer.current = setTimeout(() => setPlanningToast(''), 1000);
    setScheduleNotice(null);
    try {
      const constraints = {
        sessionAvoidances: buildAvoidanceConstraints(),
        selectedCourseIds: selectedCourseIds ?? userAddedCourseIds(),
      };

      if (userIdentity === null) {
        setScheduleNotice(makeNotice({
          level: 'error',
          message: '尚未登入，無法產生個人化課表。請重新登入後再試。',
        }));
        return;
      }

      const data = await trackScheduleGeneration(scheduleAPI.generate({
        userId: userIdentity,
        constraints,
        surface: 'dashboard',
        trigger,
      }));
      if (!isLatest()) return;

      const notice = buildScheduleNotice(data);
      if (!data.success && historyImported) {
        setScheduleNotice(makeNotice({
          level: 'error',
          message: `修課紀錄已匯入，重新排課未完成。 ${notice?.message || '請再按「套用偏好排課」。'}`,
        }));
      } else {
        setScheduleNotice(!data.success && preferencesSaved
          ? { ...notice, message: `偏好已保存，課表未更新。 ${notice.message}` }
          : notice);
      }

      if (trigger !== 'initial_load') {
        logScheduleRegenerated(data.requestId, { surface: 'dashboard', trigger });
      }

      if (data.success) {
        if (applyGeneratedSchedule(data, buildRecommendation(data))) {
          markPreferencesPending(false);
          setConfirmation(data.requestId ? { state: 'pending' } : null);
        } else {
          setScheduleNotice(makeNotice({
            level: 'error',
            message: '新課表無法保留所有手動加入的課，已保留目前課表。',
          }));
        }
      } else {
        setChatHistory(prev => [...prev, {
          role: 'bot',
          text: data.message || '排課失敗，但後端沒有回傳原因。',
        }]);
      }
    } catch (err) {
      if (!isLatest()) return;
      console.error('Schedule generation failed:', err);
      setScheduleNotice(makeNotice({
        level: 'error',
        message: historyImported
          ? `修課紀錄已匯入，重新排課未完成。 ${err.message || '請再按「套用偏好排課」。'}`
          : preferencesSaved
          ? `偏好已保存，課表未更新。 ${err.message || '請再按「套用偏好排課」。'}`
          : (err.message || '無法連接到伺服器，請確認後端已啟動。'),
      }));
    } finally {
      schedulingRef.current = false;
      setIsScheduling(false);
    }
  }, [applyGeneratedSchedule, beginScheduleGeneration, buildAvoidanceConstraints, buildRecommendation, isScheduleGenerating, logScheduleRegenerated, markPreferencesPending, trackScheduleGeneration, userAddedCourseIds, userIdentity]);
  
  useEffect(() => {
    if (scheduleLoading || userIdentity === null) return;
    if (location.state?.firstScheduleReady === userIdentity && initialGenerationUserRef.current !== userIdentity) {
      initialGenerationUserRef.current = userIdentity;
      markPreferencesPending(false);
      navigate(location.pathname + location.search + location.hash, { replace: true, state: null });
      return;
    }
    if (location.state?.preferencesSavedFor === userIdentity) {
      if (preferencesLocationRef.current === location.key) return;
      preferencesLocationRef.current = location.key;
      initialGenerationUserRef.current = userIdentity;
      markPreferencesPending(true);
      navigate(location.pathname + location.search + location.hash, { replace: true, state: null });
      return;
    }
    // 兩種匯入入口都走同一條重排路徑。先清掉已載入的快照，重排失敗時也不顯示舊課。
    if (needsHistoryReschedule) {
      if (importedHistoryLocationRef.current === location.key || schedulingRef.current || isScheduleGenerating()) return;
      importedHistoryLocationRef.current = location.key;
      initialGenerationUserRef.current = userIdentity;
      const selectedCourseIds = userAddedCourseIds();
      setIsReschedulingImportedHistory(true);
      clearGeneratedSchedule();
      navigate(location.pathname + location.search + location.hash, {
        replace: true,
        state: historySyncSummary ? { historySyncSummary, historyRescheduleHandled: true } : null,
      });
      void generateSchedule('initial_load', { historyImported: true, selectedCourseIds })
        .finally(() => setIsReschedulingImportedHistory(false));
      return;
    }
    if (hasSavedSchedule || schedule.length > userAddedCourseIds().length) {
      initialGenerationUserRef.current = userIdentity;
      return;
    }
    if (initialGenerationUserRef.current === userIdentity) return;
    initialGenerationUserRef.current = userIdentity;
    void generateSchedule();
  }, [clearGeneratedSchedule, generateSchedule, hasSavedSchedule, historySyncSummary, isScheduleGenerating, markPreferencesPending, needsHistoryReschedule, schedule.length, scheduleLoading, userAddedCourseIds, userIdentity, location, navigate]);

  // 階段 5：歷史修課回饋。只在同意個人化學習時查；查不到不影響排課。
  useEffect(() => {
    let cancelled = false;
    if (userIdentity === null || !personalizationEnabled) return undefined;
    historyFeedbackAPI.get()
      .then(data => { if (!cancelled && data?.pendingCount > 0) setHistoryFeedback(data); })
      .catch(() => { /* 取不到就不跳出，不影響排課 */ });
    return () => { cancelled = true; };
  }, [userIdentity, personalizationEnabled]);

  // 標籤目錄不隨使用者變動，載入一次即可。
  useEffect(() => {
    let cancelled = false;
    setTagsLoading(true);
    setTagsError(false);

    profileAPI.getPreferenceTags()
      .then(data => {
        if (!cancelled) setTagGroups(data.groups || []);
      })
      // 取不到不影響課表，但要讓使用者知道並能重試，不能只留一個空面板。
      .catch(() => { if (!cancelled) setTagsError(true); })
      .finally(() => { if (!cancelled) setTagsLoading(false); });

    return () => { cancelled = true; };
  }, [tagsReloadKey]);

  const reflectSavedPreferences = useCallback(profile => {
    savedProfileRef.current = profile;
    setSavedProfile(profile);
    const tags = new Set(profile.selectedTags ?? []);
    selectedTagsRef.current = tags;
    setSelectedTags(tags);
    setPrefsReadyFor(userIdentity);
  }, [userIdentity]);

  const loadSavedPreferences = useCallback(async (isCancelled = () => false) => {
    const version = ++preferenceReadVersion.current;
    const isCurrent = () => !isCancelled() && version === preferenceReadVersion.current;
    try {
      const profile = await profileAPI.get();
      if (isCurrent()) {
        reflectSavedPreferences(profile);
        setPrefsError('');
      }
    } catch (err) {
      if (isCurrent()) setPrefsError(err.message || '偏好設定載入失敗');
    }
  }, [reflectSavedPreferences]);

  useEffect(() => {
    if (userIdentity === null) return undefined;
    let cancelled = false;
    void loadSavedPreferences(() => cancelled);
    return () => { cancelled = true; };
  }, [userIdentity, loadSavedPreferences]);

  const preferenceControlsDisabled = !prefsReady || isScheduling || scheduleLoading || chatLoading;
  // 版面位移（CLS）：學分標籤要等 Profile、課表與避開清單要等已存課表載入完才定稿。
  // 先畫出半成品再變形，會把下方課表往下推（2026-12-04 手機尺寸量到 0.20）。
  const scheduleReady = !scheduleLoading && !refreshingImportedSchedule;
  const statsReady = scheduleReady && prefsReady;
  const persistDashboardPreferences = updates => {
    if (preferenceControlsDisabled || chatSendingRef.current || schedulingRef.current || isScheduleGenerating()) return Promise.resolve(false);
    const version = ++preferenceWriteVersion.current;
    const isLatest = () => version === preferenceWriteVersion.current;
    setSavingPrefs(true);
    setPrefsError('');
    preferenceReadVersion.current += 1;
    if (updates.interestSelections) refreshTopicSummaryRef.current = true;
    if (updates.selectedTags) {
      selectedTagsRef.current = new Set(updates.selectedTags);
      setSelectedTags(selectedTagsRef.current);
    }

    const operation = profileAPI.update({ ...updates, userId: userIdentity }).then(async result => {
      const saved = result.preferences ?? updates;
      savedProfileRef.current = { ...savedProfileRef.current, ...saved };
      markPreferencesPending(true);
      if (isLatest()) {
        reflectSavedPreferences(savedProfileRef.current);
        if (refreshTopicSummaryRef.current) {
          refreshTopicSummaryRef.current = false;
          await loadSavedPreferences();
        }
        if (isLatest() && result.interestSelectionWarnings?.length) {
          setPrefsError('部分課程主題目前不適用，已依保存結果更新。');
        } else if (isLatest() && result.interestSelectionsStatus === 'unverified') {
          setPrefsError('目前無法驗證課程主題，請稍後再試。');
        }
      }
      return true;
    }).catch(err => {
      if (isLatest()) {
        if (savedProfileRef.current) reflectSavedPreferences(savedProfileRef.current);
        setPrefsError(err.message || '偏好儲存失敗，請再試一次。');
      }
      return false;
    }).finally(() => {
      if (isLatest()) setSavingPrefs(false);
    });
    preferenceWriteRef.current = operation;
    return operation;
  };

  const handlePrefToggle = tag => {
    const next = new Set(selectedTagsRef.current);
    if (next.has(tag)) next.delete(tag);
    else next.add(tag);
    void persistDashboardPreferences({ selectedTags: [...next] });
  };

  const waitForLatestPreferences = async () => {
    let write;
    let saved;
    do {
      write = preferenceWriteRef.current;
      saved = await write;
    } while (write !== preferenceWriteRef.current);
    return saved;
  };

  // 首頁改目標學分：先存進偏好，再用新偏好重排（2026-11-28 使用者指定要接到排課）。
  const handleCreditSave = async (payload) => {
    if (await persistDashboardPreferences(payload)) await handleRegenerate();
  };

  const handleRegenerate = async () => {
    if (applyingPreferencesRef.current || chatSendingRef.current) return;
    applyingPreferencesRef.current = true;
    try {
      if (await waitForLatestPreferences()) await generateSchedule('preference_regenerate', { preferencesSaved: true });
    } finally {
      applyingPreferencesRef.current = false;
    }
  };

  // 範例只填進輸入框，讓使用者修改後自己按送出（2026-11-28 使用者指定）。
  const pickExample = (text) => {
    setChatInput(text);
    requestAnimationFrame(() => {
      const input = chatInputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(text.length, text.length);
    });
  };

  const handleChatSend = async (overrideMsg) => {
    const msg = overrideMsg || chatInput.trim();
    if (!msg || chatSendingRef.current || chatHistoryLoading || applyingPreferencesRef.current || schedulingRef.current || isScheduleGenerating()) return;

    // 聊天記憶與偏好更新都寫進這位使用者，不得退回 `default`。
    if (userIdentity === null) {
      setChatHistory(prev => [...prev, {
        role: 'bot',
        text: '尚未登入，無法使用課表助手。請重新登入後再試。',
      }]);
      return;
    }

    setChatInput('');
    setChatHistory(prev => [...prev, { role: 'user', text: msg }]);
    chatSendingRef.current = true;
    setChatLoading(true);
    const planningContext = buildPlanningContext();
    const isSameSchedule = captureScheduleState();
    const courseCount = planningContext.currentCourses.length;
    const avoidedCount = planningContext.removedCourses.length;
    const submittedContext = {
      id: 'context',
      title: courseCount ? `本次帶入目前課表的 ${courseCount} 門課` : '目前課表沒有已排入的課程',
      detail: avoidedCount ? `另帶入 ${avoidedCount} 筆本次避開項目` : '',
      state: 'done',
    };
    setChatActivity([submittedContext]);
    const activity = new Map();
    activity.set(submittedContext.id, submittedContext);
    let preferencesChangedInProgress = false;
    const updateActivity = ({ id, title, detail, state, preferencesUpdated }) => {
      const previous = activity.get(id);
      activity.set(id, {
        id, title, detail, state,
        action: previous?.state === 'running' && previous.title !== title
          ? [previous.title, previous.detail].filter(Boolean).join('。')
          : previous?.action,
      });
      setChatActivity([...activity.values()]);
      if (preferencesUpdated) {
        preferencesChangedInProgress = true;
        void loadSavedPreferences();
      }
    };
    const appendReply = (text, extras = {}) => {
      setChatHistory(prev => [...prev, { role: 'bot', text, activity: [...activity.values()], ...extras }]);
    };

    try {
      await waitForLatestPreferences();
      // 把畫面目前的狀態一起送過去：Agent 才不會反問它其實問得到的資料
      // （目前課表、剛移除了哪些課、原因是什麼）。
      const res = await chatAPI.send(msg, planningContext, { onProgress: updateActivity });

      // 規劃狀態的三態回覆。
      //
      // 只有 `rejected-invalid`（格式不合法，通常是舊版本留在 sessionStorage 的資料）
      // 才清掉避開清單。`temporarily-unavailable` 是後端這次查不動，清掉會讓使用者
      // 仍然有效的避開條件無聲消失。
      if (res.planningContextStatus === 'rejected-invalid') clearSessionAvoidances();

      // Agent 改了已存偏好：重抓，讓左側勾選跟著改（ADR-036）。
      const preferencesUpdated = res.preferencesUpdated || preferencesChangedInProgress;
      if (preferencesUpdated) {
        markPreferencesPending(true);
        await loadSavedPreferences();
      }

      if (res.data?.scheduleAction) {
        if (!isSameSchedule()) {
          appendReply('送出指令後課表已變更，請再說一次要執行的操作。');
          return;
        }
        updateActivity({ id: 'schedule-action', title: '核對目前課表並執行', state: 'running' });
        const outcome = await applyAgentScheduleAction(res.data.scheduleAction, {
          addCourse, removeCourse, applyCourseSwap, setCourseAvoidance, setCourseLocked, toggleWatchlist,
          plans, selectedPlanId, selectPlan: handleSelectPlan,
          applyFeedback: async action => {
            if (action.feedback === 'accept') {
              const outcome = await handleConfirmFit();
              return { success: true, message: describeAcceptOutcome(outcome) };
            }
            setConfirmation({ state: 'adjusting' });
            if (wasRecorded(action.feedbackResult)) return { success: true, message: '已記錄這門課需要調整的原因。' };
            if (action.feedbackResult) return { success: true, message: '已標記需要調整。這次沒有可保存的學習紀錄。' };
            return { success: true, message: '已標記需要調整。你想調整哪一門課，原因是什麼？' };
          },
        });
        updateActivity({
          id: 'schedule-action', title: outcome.success ? '課表指令已處理' : '未套用課表操作',
          state: outcome.success ? 'done' : 'failed',
        });
        appendReply(outcome.success ? outcome.message : `已保留目前課表。${outcome.message}`);
      } else if (res.data?.success && res.data?.swap) {
        if (!isSameSchedule()) {
          appendReply('送出指令後課表已變更，請再指定要換的班次。');
          return;
        }
        // Agent 換課：伺服器已挑好新課，前端驗證整份課表後移除舊課、加入新課。
        const { swap } = res.data;
        const incoming = swap.addCourse;
        const proposed = [incoming.name, formatCourseTime(incoming)].filter(Boolean).join('｜');
        updateActivity({ id: 'apply-swap', title: '檢查替換後的整份課表', detail: proposed, state: 'running' });
        const outcome = await applyCourseSwap(swap);
        if (outcome?.success) {
          updateActivity({ id: 'apply-swap', title: '衝堂檢查通過，課表已更新', detail: proposed, state: 'done' });
          appendReply(`已把「${outcome.removed.name}」換成 **${proposed}**。只改目前這個方案，其他方案不受影響。`);
        } else {
          const reason = outcome?.message || '換課失敗。';
          updateActivity({ id: 'apply-swap', title: '換課未完成，保留原課表', detail: reason, state: 'failed' });
          appendReply(`課表沒有更新。${reason}`);
        }
      } else if (res.intent === 'run_csp_scheduler' && res.data?.success) {
        // 伺服器回報這次實際套用了哪些避開條件（含 Agent 追問原因後重算的範圍），
        // 寫回 sessionStorage，之後按一般「重新排課」才會沿用同樣的範圍。
        applyResolvedAvoidances(res.data.appliedSessionAvoidances);
        // Chat 路徑同樣不再由前端回報曝光——`agentService.js` 呼叫
        // `generateForUser()` 時已經固定帶 `surface:'chat', trigger:'chat_tool'`，
        // 伺服器在算出結果時就直接寫入了。
        if (!applyGeneratedSchedule(res.data, buildRecommendation(res.data))) {
          appendReply('新課表無法保留所有手動加入的課，已保留目前課表。可使用「套用偏好排課」，讓系統以手動加選為必排條件重排。');
          return;
        }
        if (preferencesUpdated) markPreferencesPending(false);
        // 顯示的文字必須是 res.reply（已經過忠實度檢查），不能換成固定字串——
        // 換掉等於讓忠實度檢查的結果沒有出現在使用者真正看到的畫面上。
        // 課表本身另外用下面的 schedule 卡片呈現，不需要靠這句文字重複交代。
        appendReply(res.reply, {
          schedule: res.data.schedule,
          totalCredits: res.data.totalCredits
        });
      } else {
        // 後端 agentService 回傳的欄位是 reply，不是 response
        appendReply(res.reply);
      }
    } catch (err) {
      console.error('Chat error:', err);
      for (const item of activity.values()) {
        if (item.state === 'running') updateActivity({ ...item, state: 'failed', title: '這一步未取得結果' });
      }
      appendReply(err.message || '處理訊息時發生錯誤。');
    } finally {
      chatSendingRef.current = false;
      setChatActivity([]);
      setChatLoading(false);
    }
  };

  // roadmap #2：明確回答「符合」才算接受。儲存課表刻意不算——存草稿也會按儲存。
  const handleConfirmFit = async () => {
    const outcome = await acceptRecommendation();
    setConfirmation(current => current === confirmation ? { state: 'accepted', outcome } : current);
    return outcome;
  };
  const dismissConfirmation = useCallback(() => setConfirmation(null), []);

  // 點擊「從課表移除」後，立即關閉背後的課程資訊視窗，只顯示退選原因視窗
  const handleRemoveClick = (course) => {
    setDetailCourse(null);
    setRemovalCandidate(course);
  };

  const handleRemoveConfirmed = async (feedbackReason) => {
    const result = await removeCourse(removalCandidate.id, { feedbackReason });
    if (result.success) {
      setRemovalCandidate(null);
      setDetailCourse(null);
    }
    return result;
  };

  const handleOpenDetail = (course) => {
    setDetailCourse(course);
    logCourseViewed(course);
  };

  // roadmap #27：切換方案後，提示訊息（排除原因、時間未定課程）也要換成
  // 選中方案自己的，不是繼續顯示前一個方案的——否則畫面上的課表已經換了，
  // 底下的「有 N 門課未被排入」卻還是舊方案的數字。
  const handleSelectPlan = async (variantId) => {
    if (variantId === selectedPlanId) return { success: true };
    if (switchingPlan || schedulingRef.current || isScheduleGenerating()) return { success: false, message: '課表正在更新，請稍後再切換。' };
    const target = plans.find(plan => plan.id === variantId);
    setSwitchingPlan(true);
    try {
      const result = await selectPlan(variantId);
      if (!result.success) {
        setScheduleNotice(makeNotice({
          level: 'error',
          message: `已保留目前方案。${result.message}`,
        }));
        return result;
      }
      setScheduleNotice(buildScheduleNoticeForPlan({ success: true }, target));
      return result;
    } finally {
      setSwitchingPlan(false);
    }
  };

  const avoidedRequirementWarnings = (scheduleNotice?.warnings ?? [])
    .filter(warning => warning.startsWith('必修或重補修尚未滿足：'));
  const visibleScheduleNotice = scheduleNotice?.level === 'error'
    ? scheduleNotice
    : avoidedRequirementWarnings.length > 0
      ? makeNotice({ level: 'warning', message: avoidedRequirementWarnings.join(' ') })
      : null;

  return (
    <div className="layout-container" id="dashboard-page">
      {/* Top Navbar */}
      <TopNav active="home" />
      {showHistorySyncToast && <HistorySyncToast />}
      {planningToast && (
        <div className="history-sync-toast-position">
          <section className="schedule-planning-toast" role="status" aria-atomic="true">
            <Loader2 size={22} className="spin-animation" aria-hidden="true" />
            <strong>{planningToast}</strong>
          </section>
        </div>
      )}

      <div className="dashboard-content">
        {/* Left Sidebar: Preferences */}
        {/* 窄螢幕時偏好面板在課表下方，載入中先佔住高度，避免標籤出現時把聊天面板往下推（CLS）。 */}
        <aside className="left-sidebar" aria-busy={tagsLoading}>
          <div className="sidebar-section">
            <h3 className="sidebar-section-title">我的排課偏好</h3>
            {prefsError && (
              <div className="error-text" role="alert" id="prefs-error">{prefsError}</div>
            )}
            {savingPrefs ? <p className="sidebar-skill-desc" role="status">正在保存偏好…</p>
              : preferencesPending && <p className="sidebar-skill-desc" role="status">偏好已保存，尚未套用到目前課表。</p>}
            {tagsError && (
              <p className="sidebar-skill-desc" role="alert">
                偏好選項載入失敗。
                <button type="button" className="link-button" onClick={() => setTagsReloadKey(key => key + 1)}>重試</button>
              </p>
            )}
            <div className="sidebar-prefs">
              {tagGroups.flatMap(group => group.tags).map(tag => (
                <label key={tag} className="sidebar-pref-item">
                  <input
                    type="checkbox"
                    checked={selectedTags.has(tag)}
                    disabled={preferenceControlsDisabled}
                    onChange={() => handlePrefToggle(tag)}
                  />
                  {tag.replace('#', '')}
                </label>
              ))}
            </div>
          </div>
        </aside>

        {/* Center: Schedule Area */}
        <div className="schedule-area">
          <div
            className="schedule-header-bar"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '12px',
            }}
          >
            <div
              className="schedule-stats"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: '8px',
                // 標籤載入前先佔住一行高度，出現時才不會把下面的按鈕往下推。
                minHeight: '34px',
              }}
            >
              {!statsReady && !refreshingImportedSchedule && (
                // 載入前放同樣寬度的隱形標籤，讓標題列一開始就是最終的排法，不會載入後才換行（CLS）。
                <span aria-hidden="true" style={{ visibility: 'hidden', display: 'contents' }}>
                  <span className="stat-badge course-badge" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>📚 10 門課</span>
                  <span className="stat-badge credit-badge" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>🎓 22 學分｜目標 12～25 ✎</span>
                </span>
              )}
              {statsReady && <span className="stat-badge course-badge" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
                📚 {schedule.length} 門課
              </span>}
              {statsReady && (
                <CreditEditor totalCredits={totalCredits} profile={savedProfile}
                  disabled={preferenceControlsDisabled || savingPrefs} onSave={handleCreditSave} />
              )}
              {statsReady && hasNonGraduationCredits && (
                <span
                  className="stat-badge credit-badge"
                  title="軍訓國防科技、體育、班級活動依校規不計入畢業學分"
                  style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                >
                  🧮 計入畢業 {graduationCredits} 學分
                </span>
              )}
            </div>

            <div
              className="schedule-actions"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                flexWrap: 'wrap',
                minWidth: 0,
              }}
            >
              {/* MyFCU 歷史修課：列表入口與本機同步（後端開啟本機 MyFCU 時顯示）。 */}
              <Link className="action-btn secondary history-entry" to="/course-history">歷史修課紀錄</Link>
              {((import.meta.env.DEV && user?.controlledBrowserMock === true) || localMyFcuPreview) ? (
                <Link className="action-btn secondary" to="/history-import-mock">
                  {localMyFcuImport ? '同步 MyFCU 修課紀錄' : localMyFcuPreview ? 'MyFCU 本機預覽' : '同步 MyFCU 修課紀錄（本機測試）'}
                </Link>
              ) : null}
              {localMyFcuError && <span role="status">本機同步設定查詢失敗：{localMyFcuError}</span>}
              {/* 固定不壓縮、不換行 */}
              {!refreshingImportedSchedule && <div style={{ flexShrink: 0, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center' }}>
                <ExportDropdown schedule={schedule} gridElementId="schedule-grid-container" />
              </div>}

              <button
                className="action-btn primary"
                onClick={handleRegenerate}
                disabled={refreshingImportedSchedule || isScheduling || scheduleLoading || chatLoading}
                style={{
                  flexShrink: 0,
                  whiteSpace: 'nowrap',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <Sparkles size={16} /> {isScheduling ? '排課中…' : '套用偏好排課'}
              </button>
            </div>
          </div>

          {/* 確認和錯誤提示有自己的捲動範圍，避免擠壓課表。 */}
          <div className="schedule-top-stack">
            {scheduleSaveError && <p className="schedule-notice error" role="alert">{scheduleSaveError}</p>}
            <ScheduleConfirmationBar
              confirmation={confirmation}
              personalizationEnabled={personalizationEnabled}
              onConfirmFit={handleConfirmFit}
              onRequestAdjust={() => setConfirmation({ state: 'adjusting' })}
              onDismiss={dismissConfirmation}
            />

            {/* 排課後的橘色說明（方案數、未排入、學分說明）依使用者要求不顯示（2026-10-26）；
                只保留紅色錯誤（未登入、連不上伺服器），出錯時畫面才不會毫無反應。 */}
            <ScheduleNotice
              notice={visibleScheduleNotice}
              onDismiss={() => setScheduleNotice(null)}
              domId="schedule-notice"
            />

          </div>

          {!scheduleLoading && ((!refreshingImportedSchedule && plans.length > 0) || sessionAvoidances.length > 0 || savedAvoidances.length > 0) && (
            <div className="schedule-plan-toolbar">
              {!refreshingImportedSchedule && (
                <PlanSwitcher plans={plans} selectedPlanId={selectedPlanId} recommendedPlanId={recommendedPlanId}
                  planDiversity={planDiversity} onSelectPlan={handleSelectPlan} />
              )}
              <SessionAvoidanceBar avoidances={sessionAvoidances} savedAvoidances={savedAvoidances}
                onClear={clearSessionAvoidances} onRestore={restoreAvoidedCourse} />
            </div>
          )}

          {/* 載入完成時換一個新的節點：上方工具列與課表同時出現，既有節點不會被推動。 */}
          <div key={scheduleReady ? 'ready' : 'loading'} className="schedule-wrapper"
            aria-busy={isScheduling || refreshingImportedSchedule || scheduleLoading}>
            {!refreshingImportedSchedule && <div id="schedule-grid-container">
              <ScheduleGrid courses={schedule} onCourseClick={handleOpenDetail} onAlternativesClick={setAlternativesFor} />
            </div>}
            {!refreshingImportedSchedule && unscheduledSelections.length > 0 && (
              <section aria-label="時間未定的已選課程">
                <p>時間未定的已選課程</p>
                {unscheduledSelections.map(course => (
                  <span key={course.id ?? course.sectionId} className="unscheduled-course">
                    <button type="button" className="action-btn secondary" onClick={() => handleOpenDetail(course)}>
                      {course.name}
                    </button>
                    <button type="button" className="action-btn secondary" aria-label={`查看${course.name}的備選課程`}
                      onClick={() => setAlternativesFor(course)}>
                      備選
                    </button>
                  </span>
                ))}
              </section>
            )}
          </div>
        </div>

        {/* Right Side: Chat Panel */}
        <aside className="chat-panel">
          <div className="chat-header">
            <div className="chat-bot-avatar">🤖</div>
            <div className="chat-title-info">
              <h3>課表規劃助手</h3>
              <p>用自然語言告訴我你的需求</p>
            </div>
          </div>

          <div className="chat-messages" ref={chatScrollRef}>
            {chatHistoryLoading && <p className="chat-history-status" role="status">正在載入對話…</p>}
            {restoredChat?.failed && (
              <p className="chat-history-status" role="status">
                暫時無法載入先前的對話。
                <button type="button" className="link-button" onClick={() => setChatReloadKey(key => key + 1)}>重試</button>
              </p>
            )}
            {!chatHistoryLoading && !restoredChat?.messages.length && !chatHistory.length && (
              <>
                <div className="chat-message bot">
                  <div className="message-bubble">你好！我是課表規劃助手，用自然語言告訴我你的需求吧！</div>
                </div>
                <AgentExamples schedule={schedule} onPick={pickExample} />
              </>
            )}
            {[...(restoredChat?.messages ?? []), ...chatHistory].map((msg, i) => (
              <div key={i} className={`chat-message ${msg.role}`}>
                {msg.role === 'bot' && (
                  <div className="message-bubble">
                    <ChatActivity items={msg.activity} />
                    {msg.schedule && <CheckCircle2 size={16} className="success-icon" />}
                    <ChatMessageContent text={msg.text} />

                    {msg.schedule && (
                      <div className="chat-schedule-list">
                        {msg.schedule.map(c => (
                          <div key={c.id} className="chat-course-item">
                            <div className="chat-course-color" style={{background: 'var(--accent-blue)'}}></div>
                            <div className="chat-course-details">
                              <strong>{c.name}</strong> ({c.code}) — {c.instructor}
                              <div className="chat-course-meta">
                                {formatCourseTime(c)} | {c.credits}學分
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {msg.role === 'user' && (
                  <div className="message-bubble">{msg.text}</div>
                )}
              </div>
            ))}
            {chatLoading && chatActivity.length > 0 && (
              <div className="chat-message bot">
                <div className="message-bubble">
                  <ChatActivity items={chatActivity} pending />
                </div>
              </div>
            )}
          </div>

          <div className="chat-input-area">
            {chatHistoryLoading ? (
              // 還不知道有沒有對話紀錄時先佔住「查看範例」的高度（多數使用者有紀錄），避免載入後輸入框被往上推（CLS）。
              <div style={{ visibility: 'hidden' }} aria-hidden="true" inert>
                <AgentExamples schedule={schedule} onPick={pickExample} compact />
              </div>
            ) : (restoredChat?.messages.length > 0 || chatHistory.length > 0) && (
              <AgentExamples schedule={schedule} onPick={pickExample} compact />
            )}
            <div className="input-box">
              <input
                ref={chatInputRef}
                type="text"
                placeholder="輸入你的需求... 例如「幫我排課表」"
                value={chatInput}
                onChange={e => setChatInput(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleChatSend()}
                disabled={chatLoading || isScheduling}
              />
              <button
                className="send-btn"
                onClick={() => handleChatSend()}
                disabled={!chatInput.trim() || chatLoading || chatHistoryLoading || isScheduling}
              >
                <Send size={18} />
              </button>
            </div>
          </div>
        </aside>
      </div>

      {historyFeedback && (
        <HistoryFeedbackModal
          data={historyFeedback}
          mode="initial"
          onClose={() => setHistoryFeedback(null)}
        />
      )}

      {/* Modal is same as before */}
      {alternativesFor && (
        <AlternativesDialog course={alternativesFor} schedule={schedule} onSwap={applyCourseSwap}
          onClose={() => setAlternativesFor(null)} />
      )}
      <CourseDetailModal
        course={detailCourse}
        onClose={() => setDetailCourse(null)}
        onRemove={handleRemoveClick}
        showTime={false}
      />

      <RemoveReasonDialog
        course={removalCandidate}
        collectReason={personalizationEnabled}
        onCancel={() => setRemovalCandidate(null)}
        onConfirm={handleRemoveConfirmed}
      />
    </div>
  );
}

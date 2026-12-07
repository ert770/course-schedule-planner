import { useState, useEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useAuth } from '../contexts/useAuth';
import { profileAPI, historyFeedbackAPI, graduationAPI } from '../services/api';
import CreditRangeInput from '../components/Profile/CreditRangeInput';
import { creditRangeFromProfile, creditRangePayload, validateCreditRange } from '../utils/creditRange';
import HistoryFeedbackModal from '../components/Profile/HistoryFeedbackModal';
import InterestQuestionnaire from '../components/Profile/InterestQuestionnaire';
import StudentScopeEditor from '../components/Profile/StudentScopeEditor';
import PreferenceJourneySteps, { PreferenceBackButton } from '../components/Layout/PreferenceJourneySteps';
import { ArrowRight } from 'lucide-react';
import { InlineLoading } from '../components/Loading/Loading';
import { getUserIdentity } from '../utils/userIdentity';
import './SetupPage.css';
import {
  getInterestExplorationState,
  startInterestExploration,
} from '../services/interestExplorationState';

// 解除避開課程在首頁課表上方的避開清單。
// 完成首次設定後多一個「課程探索」區塊（2026-12-03 使用者決定，原本在頁尾）。
// 「排課偏好與學分」放回首次設定、接在課程興趣之後（2026-12-07 使用者決定）；
// 學分預設依 (畢業總學分 − 已修學分) ÷ 剩餘學期估算，首頁一樣可以再改。
const setupSections = ['基本資料', '課程興趣', '排課偏好與學分'];
const editSections = [...setupSections, '課程探索'];

export default function SetupPage() {
  const navigate = useNavigate();
  const { state: navigationState } = useLocation();
  const navigationType = useNavigationType();
  const { user, markInitialSchedulePending, isSetupDone, privacyStatus } = useAuth();
  // 階段 5：「我修過的課」——隨時修改對歷史修課的喜好。
  const [historyFeedback, setHistoryFeedback] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyMessage, setHistoryMessage] = useState('');
  const personalizationGranted = privacyStatus?.consents?.personalization_learning?.granted === true;
  // 進設定頁就先在背景讀回饋資料，按「填寫回饋」時通常已經讀好（2026-12-07）。
  // 存檔後清掉，下次打開重讀，才看得到剛存的回答。
  const historyPrefetch = useRef(null);
  useEffect(() => {
    if (!personalizationGranted || historyPrefetch.current) return;
    historyPrefetch.current = historyFeedbackAPI.get().catch(() => null);
  }, [personalizationGranted]);
  const openHistoryFeedback = async () => {
    setHistoryLoading(true);
    setHistoryMessage('');
    try {
      const prefetched = historyPrefetch.current ? await historyPrefetch.current : null;
      historyPrefetch.current = null;
      const data = prefetched ?? await historyFeedbackAPI.get();
      const count = (data?.groups ?? []).reduce((sum, group) => sum + group.courses.length, 0);
      if (count === 0) setHistoryMessage('目前沒有可以回饋的選修、通識或系外修課紀錄。');
      else setHistoryFeedback(data);
    } catch (err) {
      setHistoryMessage(err.message || '修課紀錄載入失敗，請稍後再試。');
    } finally {
      setHistoryLoading(false);
    }
  };
  const userIdentity = getUserIdentity(user);
  const editing = isSetupDone() && !navigationState?.finishOnboarding;
  const exploration = getInterestExplorationState(userIdentity);
  const sections = editing ? editSections : setupSections;
  
  // 保留狀態以供 API 使用，但前端隱藏不顯示
  const [department, setDepartment] = useState('資訊工程學系');
  const [gradeLevel, setGradeLevel] = useState('1');
  const [className, setClassName] = useState('');
  const [programType, setProgramType] = useState('');
  const [college, setCollege] = useState('');
  const [enrolledPrograms, setEnrolledPrograms] = useState('');
  const [avoidInstructors, setAvoidInstructors] = useState('');
  // 載入時的系所、年級、班級；只有使用者改過才送出，不把頁面預設值寫進資料庫。
  const [loadedScope, setLoadedScope] = useState(null);
  const [scopeEditing, setScopeEditing] = useState(false);
  
  // 前端會顯示的選項
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [profileError, setProfileError] = useState('');

  // 排課偏好改在首頁勾選；這裡只原樣帶回已存的值，保存時不會被清掉。
  const [selectedTags, setSelectedTags] = useState(new Set());
  // 課程主題的選擇結果：[{ group, categoryId, level, mode, tagIds }]，以 (group, categoryId) 為鍵。
  // 通識與系外都有「語言」時各自一筆，取消其中一組不影響另一組。
  const [topicSelections, setTopicSelections] = useState([]);
  const [savedTopicSelections, setSavedTopicSelections] = useState(null);
  const [topicSummary, setTopicSummary] = useState(null);
  // 保存成功但有主題標籤沒能保存時，先讓使用者看到說明再離開。
  const [saveNotice, setSaveNotice] = useState(null);
  const [generating, setGenerating] = useState(false);
  const [saveError, setSaveError] = useState('');

  const [setupStep, setSetupStep] = useState(0);
  const [tagGroups, setTagGroups] = useState([]);
  const [creditFloor, setCreditFloor] = useState(12);
  const [creditDraft, setCreditDraft] = useState(null);
  const [creditSuggestion, setCreditSuggestion] = useState(null);
  const [loadedCredit, setLoadedCredit] = useState(null);

  const goToStep = (step) => {
    setSetupStep(step);
    window.scrollTo(0, 0);
  };

  useEffect(() => {
    let cancelled = false;
    if (userIdentity === null) {
      setProfileLoaded(true);
      return () => { cancelled = true; };
    }

    profileAPI.get()
      .then(profile => {
        if (cancelled || !profile) return;
        if (profile.department) setDepartment(profile.department);
        const savedGrade = profile.gradeLevel;
        if (savedGrade) setGradeLevel(String(savedGrade));
        if (profile.className) setClassName(profile.className);
        setLoadedScope({
          department: profile.department || '資訊工程學系',
          gradeLevel: savedGrade ? String(savedGrade) : '1',
          className: profile.className || '',
        });
        setProgramType(profile.programType || '');
        setCollege(profile.college || '');
        setEnrolledPrograms((profile.enrolledPrograms || []).join('、'));
        setAvoidInstructors((profile.avoidInstructors || []).join('、'));

        if (Array.isArray(profile.selectedTags)) {
          setSelectedTags(new Set(profile.selectedTags));
        }
        const range = creditRangeFromProfile(profile);
        setCreditFloor(range.floor);
        setCreditDraft(current => current ?? range.value);
        setLoadedCredit(range.value);
        const savedSelections = Array.isArray(profile.interestSelections) ? profile.interestSelections : [];
        setTopicSelections(savedSelections);
        setSavedTopicSelections(savedSelections);
        setTopicSummary(profile.interestSummary ?? null);
      })
      .catch(err => {
        if (!cancelled) setProfileError(err.message || '無法讀取偏好，請重新開啟設定頁。');
      })
      .finally(() => {
        if (!cancelled) setProfileLoaded(true);
      });

    return () => { cancelled = true; };
  }, [userIdentity]);

  // 排課偏好的選項與首頁左側同一份目錄。
  useEffect(() => {
    let cancelled = false;
    profileAPI.getPreferenceTags()
      .then(data => { if (!cancelled) setTagGroups(data.groups || []); })
      .catch(() => { if (!cancelled) setTagGroups([]); });
    return () => { cancelled = true; };
  }, []);

  // 建議學分：首次設定直接當預設；已設定過的人只顯示建議，保留自己存的值。
  useEffect(() => {
    if (userIdentity === null || !profileLoaded) return undefined;
    let cancelled = false;
    graduationAPI.creditSuggestion()
      .then(data => {
        if (cancelled || !data?.suggestion) return;
        setCreditSuggestion(data.suggestion);
        if (editing) return;
        setCreditDraft(current => {
          const floor = creditFloor;
          const max = String(Math.max(data.suggestion.min, floor));
          return { ...(current ?? { overload: false }), min: String(floor), max };
        });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [editing, userIdentity, profileLoaded, creditFloor]);

  const togglePreferenceTag = tag => setSelectedTags(current => {
    const next = new Set(current);
    if (next.has(tag)) next.delete(tag);
    else next.add(tag);
    return next;
  });

  const continueSetup = () => goToStep(setupStep + 1);

  const handleSubmit = () => {
    if (userIdentity === null) {
      setSaveError('尚未登入，請重新登入後再保存偏好。');
      return;
    }
    persist(topicSelections);
  };

  // 問答確認頁按下確認：首次設定接著到「排課偏好與學分」；修改偏好時直接保存。
  const confirmTopics = (selections) => {
    setTopicSelections(selections);
    if (editing) persist(selections);
    else goToStep(2);
  };

  const finishAfterSave = (wasSetupDone) => {
    if (!wasSetupDone) {
      // 首次設定：保存偏好後先做 2選1 探索，再進首次排課（2026-11-28 放回流程）。
      // 探索已完成或略過（例如從排課頁返回偏好再保存）時直接去排課。
      if (exploration.status === 'completed' || exploration.status === 'skipped') {
        navigate('/onboarding/schedule', { replace: true });
        return;
      }
      if (exploration.status !== 'in_progress') startInterestExploration(userIdentity);
      navigate('/interest-exploration', { replace: true });
      return;
    }
    if (exploration.status === 'in_progress') navigate('/interest-exploration');
    else navigate('/', { state: { preferencesSavedFor: userIdentity } });
  };

  const scopeChanged = Boolean(loadedScope) && (
    department !== loadedScope.department
    || gradeLevel !== loadedScope.gradeLevel
    || className !== loadedScope.className
  );

  const persist = async (selections) => {
    const wasSetupDone = editing;
    const creditError = creditDraft && validateCreditRange(creditDraft, creditFloor);
    if (creditError) {
      setSaveError(creditError);
      goToStep(2);
      return;
    }
    setSaveError('');
    setGenerating(true);
    try {
      const prefData = {
        userId: userIdentity,
        ...(scopeChanged ? { department, gradeLevel: Number(gradeLevel), className } : {}),
        programType: programType || null,
        college: college || null,
        enrolledPrograms: enrolledPrograms.split(/[、,，]/).map(value => value.trim()).filter(Boolean),
        avoidInstructors: avoidInstructors.split(/[、,，]/).map(value => value.trim()).filter(Boolean),
        selectedTags: [...selectedTags],
        // 首次設定一定存學分；修改偏好時只有改過才送，不把頁面算出的值覆寫回去。
        ...(creditDraft && (!wasSetupDone || JSON.stringify(creditDraft) !== JSON.stringify(loadedCredit))
          ? creditRangePayload(creditDraft) : {}),
        ...(!wasSetupDone ? { initialSetupStage: 'schedule' } : {}),
        // 長期興趣只由課程主題問答保存（ADR-032）；舊的文字興趣欄位已移除。
        ...(selections !== savedTopicSelections ? {
          interestSelections: selections.map(({ group, categoryId, level, mode, tagIds }) => ({
            group, categoryId, level, mode, tagIds,
          })),
        } : {}),
      };
      // 1. 儲存個人偏好設定（回應帶課程主題選擇的驗證狀態，下面據此決定要不要顯示提示）
      const result = await profileAPI.update(prefData);

      if (!wasSetupDone) markInitialSchedulePending();
      const warnings = result?.interestSelectionWarnings ?? [];
      // 改了系所或班級後，首頁已存的課表仍是依舊資料排的，要提醒重新套用。
      const scopeMessage = scopeChanged && wasSetupDone
        ? '基本資料已更新。首頁的課表仍是依原本的系所與班級排的，請回首頁按「套用偏好排課」更新課表。'
        : '';
      if (result?.interestSelectionsStatus === 'unverified') {
        setSaveNotice({
          wasSetupDone,
          message: [scopeMessage, '其他設定都已保存。目前無法確認課程主題的標籤是否適用，這次只保存了你選的類別，之後可以再回來補選具體主題。'].filter(Boolean).join(' '),
        });
        return;
      }
      if (warnings.length > 0) {
        setSaveNotice({
          wasSetupDone,
          message: [scopeMessage, '其他設定都已保存。有部分主題標籤不在你目前的候選課程裡，已略過，沒有保存。'].filter(Boolean).join(' '),
        });
        return;
      }
      if (scopeMessage) {
        setSaveNotice({ wasSetupDone, message: scopeMessage });
        return;
      }
      finishAfterSave(wasSetupDone);
    } catch (err) {
      console.error('Setup failed:', err);
      setSaveError(err.message || '偏好設定儲存失敗，請稍後重試。');
    } finally {
      setGenerating(false);
    }
  };

  const reopenInterestExploration = ({ restart = false } = {}) => {
    if (userIdentity === null) return;
    if (restart || exploration.status !== 'in_progress') startInterestExploration(userIdentity);
    navigate('/interest-exploration');
  };

  return (
    <div className="setup-page" id="setup-page">
      <div className="setup-card" style={{ maxWidth: '850px', width: '100%' }}>
        <PreferenceBackButton onClick={() => navigate(editing
          ? (exploration.status === 'in_progress' ? '/interest-exploration' : '/')
          : '/onboarding')}>
          {editing ? (exploration.status === 'in_progress' ? '返回探索' : '返回首頁') : '返回修課紀錄'}
        </PreferenceBackButton>
        {!editing && <PreferenceJourneySteps current={3} />}
        {navigationState?.historyImported && navigationType !== 'POP' && <p role="status">修課紀錄同步完成</p>}

        <header className="preference-page-header">
          <h1>{editing ? '調整排課偏好' : '設定你的排課偏好'}</h1>
          <p>{editing ? '直接選擇要修改的區塊，完成後保存。' : '先確認基本資料，再選課程興趣、排課偏好與學分。'}</p>
        </header>

        {generating ? (
          <div className="setup-generating">
            <InlineLoading text="正在保存偏好…" />
          </div>
        ) : (
          <div className="setup-content">
            <nav className="setup-journey-sections" aria-label="偏好設定區塊">
              {sections.map((section, index) => (
                <button type="button" key={section}
                  aria-current={index === setupStep ? 'step' : undefined}
                  onClick={() => goToStep(index)}
                  disabled={!profileLoaded || Boolean(profileError) || (!editing && index > setupStep)}>
                  {section}
                </button>
              ))}
            </nav>
            {setupStep === 0 && (
              <div className="setup-topic-section">
                <div className="setup-section-box" style={{ background: 'var(--bg-secondary, #f9fafb)', padding: '20px', borderRadius: '12px', border: '1px solid var(--border-color, #e5e7eb)' }}>
                  <h3 className="setup-section-title" style={{ marginBottom: '16px', fontSize: '1.05rem', fontWeight: '600' }}>確認基本資料</h3>
                  <p className="setup-student-scope" role="status">{profileLoaded
                    ? [department, gradeLevel ? gradeLevel + ' 年級' : '', className].filter(Boolean).join(' · ') || '尚無基本資料'
                    : '正在讀取基本資料…'}</p>

                  {profileLoaded && !className && <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', margin: '12px 0 0 0' }}>目前沒有班別資料，課程主題選項可能無法顯示。</p>}
                  {profileLoaded && !profileError && !scopeEditing && (
                    <button type="button" className="course-card-action" style={{ marginTop: '12px' }} onClick={() => setScopeEditing(true)}>
                      修改基本資料
                    </button>
                  )}
                  {scopeEditing && (
                    <StudentScopeEditor
                      initial={{ department, gradeLevel, className }}
                      onCancel={() => setScopeEditing(false)}
                      onApply={next => {
                        setDepartment(next.department);
                        setGradeLevel(next.gradeLevel);
                        setClassName(next.className);
                        setScopeEditing(false);
                      }}
                    />
                  )}
                  {scopeChanged && !scopeEditing && (
                    <p role="status" style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', margin: '8px 0 0 0' }}>基本資料已修改，保存偏好後才會生效。</p>
                  )}
                </div>
                <div className="setup-section-box history-feedback-setup" id="history-feedback">
                  <div>
                    <h3 className="setup-section-title">歷史修課回饋</h3>
                                        {!personalizationGranted && <p className="history-feedback-hint">需要先在隱私設定同意「從互動持續改善個人化」。</p>}
                    {historyMessage && <p className="history-feedback-hint">{historyMessage}</p>}
                  </div>
                  <button type="button" className="course-card-action" onClick={openHistoryFeedback} disabled={!personalizationGranted || historyLoading}>
                    {historyLoading ? '載入中…' : '填寫回饋'}
                  </button>
                </div>
              </div>
            )}

            {setupStep === 1 && (
              <div className="setup-topic-section">
                <div className="setup-pref-group" id="interest-preferences" style={{ marginBottom: '20px' }}>
                  <div style={{ marginBottom: '12px' }} id="interest-topic-groups">
                    <h5 className="setup-pref-category" style={{ fontSize: '0.85rem', marginBottom: '8px' }}>
                      想接觸的課程主題
                    </h5>
                    {/* 課程主題問答 v1（ADR-027）：取代原本三組分類按鈕與追問對話框。 */}
                    <InterestQuestionnaire
                      scope={{ department, gradeLevel: Number(gradeLevel), className }}
                      savedSelections={topicSelections}
                      savedSummary={topicSummary}
                      confirmLabel={editing ? '確認並儲存' : '確認並保存'}
                      onConfirm={confirmTopics}
                      directEdit={editing}
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setTopicSelections([]);
                    }}
                    style={{ marginTop: '8px', padding: 0, border: 'none', background: 'none', color: '#3b82f6', cursor: 'pointer' }}
                  >
                    目前沒有特定方向，先平均探索
                  </button>
                </div>

              </div>
            )}

            {setupStep === 2 && (
              <div className="setup-topic-section">
                <div className="setup-section-box" id="setup-preference-section">
                  <h3 className="setup-section-title">排課偏好</h3>
                  <p className="history-feedback-hint">勾選你希望課表符合的條件，之後在首頁左側也可以隨時改。</p>
                  <div className="setup-pref-checklist">
                    {tagGroups.flatMap(group => group.tags).map(tag => (
                      <label key={tag} className="setup-pref-check">
                        <input type="checkbox" checked={selectedTags.has(tag)} onChange={() => togglePreferenceTag(tag)} />
                        {tag.replace('#', '')}
                      </label>
                    ))}
                    {tagGroups.length === 0 && <p className="history-feedback-hint">偏好選項載入中…</p>}
                  </div>
                </div>
                <div className="setup-section-box" id="setup-credit-section">
                  <h3 className="setup-section-title">這學期想修幾學分</h3>
                  {creditSuggestion ? (
                    <p className="history-feedback-hint" role="status">
                      畢業還差 {creditSuggestion.remainingCredits} 學分、剩 {creditSuggestion.remainingSemesters} 個學期，
                      平均每學期約 {creditSuggestion.average} 學分{editing ? '，可以參考這個數字調整。' : '，已幫你預設。'}
                    </p>
                  ) : (
                    <p className="history-feedback-hint">沒有足夠的修課紀錄估算，先用一般的學分範圍，之後可以在首頁改。</p>
                  )}
                  {creditDraft && (
                    <CreditRangeInput idPrefix="setup-credit" value={creditDraft} floor={creditFloor} onChange={setCreditDraft} />
                  )}
                </div>
              </div>
            )}

            {setupStep === 3 && editing && (
              <div className="setup-topic-section">
                <div className="setup-section-box" id="setup-exploration-section">
                  <h3 className="setup-section-title">課程探索</h3>
                  <p className="history-feedback-hint">從兩門課中挑出比較想接觸的，系統會用選擇結果調整課程主題的興趣。最多 3 題，可以略過。</p>
                  <div className="setup-journey-explore" aria-label="課程興趣探索">
                    {exploration.status === 'in_progress' && (
                      <button type="button" className="course-card-action primary" onClick={() => reopenInterestExploration()}>
                        繼續探索課程
                      </button>
                    )}
                    <button type="button" className="course-card-action" id="setup-reopen-exploration"
                      onClick={() => {
                        if (exploration.status === 'in_progress' && !window.confirm('要清除目前卡片進度，從第一張重新開始嗎？')) return;
                        reopenInterestExploration({ restart: true });
                      }}>
                      {exploration.status === 'not_started' ? '開始探索課程' : '重新開始探索'}
                    </button>
                  </div>
                </div>
              </div>
            )}

          </div>
        )}

        {!generating && (
          <footer className="setup-footer">
            {(saveError || profileError) && <p className="setup-error" role="alert">{saveError || profileError}</p>}
            <div className="setup-journey-actions">
              {!editing && setupStep > 0 && (
                <button type="button" className="course-card-action" onClick={() => goToStep(setupStep - 1)}>上一步</button>
              )}
              {!editing && setupStep < sections.length - 1 ? (
                <button type="button" className="course-card-action primary" onClick={continueSetup} disabled={!profileLoaded || Boolean(profileError)}>
                  {setupStep === 0 ? '繼續選課程興趣' : '繼續設定排課偏好'} <ArrowRight size={17} />
                </button>
              ) : (
                <button type="button" className="course-card-action primary setup-save-button" onClick={handleSubmit} disabled={!profileLoaded || Boolean(profileError)}>
                  {editing ? (exploration.status === 'in_progress' ? '保存並繼續探索' : '保存變更') : '保存並開始排課'} <ArrowRight size={17} />
                </button>
              )}
            </div>

          </footer>
        )}
      </div>
      {saveNotice && (
        <div className="history-feedback-backdrop" role="alertdialog" aria-modal="true" aria-labelledby="save-notice-title" id="interest-save-notice">
          <div className="history-feedback-dialog" style={{ width: '480px' }}>
            <div className="history-feedback-header">
              <div>
                <h3 id="save-notice-title">偏好已保存</h3>
                <p>{saveNotice.message}</p>
              </div>
            </div>
            <div className="history-feedback-footer">
              <button
                type="button"
                className="course-card-action primary"
                id="interest-save-notice-continue"
                onClick={() => { const { wasSetupDone } = saveNotice; setSaveNotice(null); finishAfterSave(wasSetupDone); }}
              >
                繼續
              </button>
            </div>
          </div>
        </div>
      )}
      {historyFeedback && (
        <HistoryFeedbackModal
          data={historyFeedback}
          mode="edit"
          onClose={() => setHistoryFeedback(null)}
          onSaved={({ saved }) => {
            setHistoryMessage(saved > 0 ? `已更新 ${saved} 門課的喜好。` : '');
            historyPrefetch.current = historyFeedbackAPI.get().catch(() => null);
          }}
        />
      )}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShieldCheck, Download, Trash2, RotateCcw, ArrowLeft, Info } from 'lucide-react';
import { privacyAPI } from '../services/api';
import { useAuth } from '../contexts/useAuth';
import PreferenceJourneySteps from '../components/Layout/PreferenceJourneySteps';
import './PrivacyPage.css';

const SERVICE = 'service_processing';
const PERSONALIZATION = 'personalization_learning';
const RESEARCH = 'aggregate_research';
// 協同過濾：以個人化學習為前提，未勾選個人化學習時不能勾選。
const COLLABORATIVE = 'collaborative_learning';

export default function PrivacyPage() {
  const navigate = useNavigate();
  const { privacyStatus, refreshPrivacy, isSetupDone, logout } = useAuth();
  const [policy, setPolicy] = useState(privacyStatus?.policy || null);
  const [choices, setChoices] = useState({
    [SERVICE]: false, [PERSONALIZATION]: false, [COLLABORATIVE]: false, [RESEARCH]: false,
  });
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  // 各用途的說明與資料保存方式預設收合，按標題右側的 ⓘ 才展開（2026-12-03 使用者要求）。
  const [openInfo, setOpenInfo] = useState(new Set());
  const toggleInfo = (key, event) => {
    event?.preventDefault();
    setOpenInfo(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  useEffect(() => {
    privacyAPI.getPolicy().then(setPolicy).catch(err => setMessage(err.message));
  }, []);

  useEffect(() => {
    if (!privacyStatus) return;
    setPolicy(current => current || privacyStatus.policy);
    setChoices({
      [SERVICE]: privacyStatus.consents?.[SERVICE]?.granted || false,
      [PERSONALIZATION]: privacyStatus.consents?.[PERSONALIZATION]?.granted || false,
      [COLLABORATIVE]: privacyStatus.consents?.[COLLABORATIVE]?.granted || false,
      [RESEARCH]: privacyStatus.consents?.[RESEARCH]?.granted || false,
    });
  }, [privacyStatus]);

  const save = async () => {
    const wasGranted = privacyStatus?.consents?.[PERSONALIZATION]?.granted;
    if (wasGranted && !choices[PERSONALIZATION]) {
      const confirmed = window.confirm(
        '取消「個人化學習」會刪除已學到的偏好權重與互動事件紀錄，且無法復原；「協助推薦課程給其他同學」也會一併取消。重新勾選後會從零開始重新累積。確定？'
      );
      if (!confirmed) return;
    }

    setSaving(true);
    setMessage('');
    try {
      await privacyAPI.updateConsents(choices);
      const status = await refreshPrivacy();
      setMessage('資料使用設定已儲存。');
      if (status && !status.requiresAction) {
        navigate('/', { replace: true });
      }
    } catch (err) { setMessage(err.message); }
    finally { setSaving(false); }
  };

  const resetPersonalization = async () => {
    const confirmed = window.confirm(
      '這會刪除系統從你的行為學到的偏好權重，以及用來學習的互動事件紀錄，無法復原。'
      + '你自己勾選的偏好標籤、避開時段與 Profile 不會被刪除。確定重設？'
    );
    if (!confirmed) return;
    setResetting(true);
    try {
      const result = await privacyAPI.resetPersonalization();
      setMessage(`已重設個人化：清除 ${result.learnedWeightsDeleted} 筆學習結果與 ${result.interactionEventsDeleted} 筆互動事件；顯式偏好仍保留。`);
    } catch (err) { setMessage(err.message); }
    finally { setResetting(false); }
  };

  const download = async () => {
    try {
      const data = await privacyAPI.exportData();
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `privacy-export-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      setMessage('資料匯出已下載；檔案未保存在伺服器。');
    } catch (err) { setMessage(err.message); }
  };

  const clearChat = async () => {
    if (!window.confirm('確定刪除你目前保存的 Raw Chat？已寫入 Profile 的結構化偏好不會被刪除。')) return;
    try {
      const result = await privacyAPI.clearChat();
      setMessage(`已刪除 ${result.deletedCount} 則 Raw Chat；Profile 偏好仍保留。`);
    } catch (err) { setMessage(err.message); }
  };

  const deleteData = async () => {
    const confirmationPhrase = window.prompt('這會刪除服務帳號與所有服務資料，且無法復原。請輸入「刪除我的資料」確認：');
    if (confirmationPhrase !== '刪除我的資料') {
      setMessage('未輸入正確確認詞，沒有刪除任何資料。');
      return;
    }
    try {
      const intent = await privacyAPI.createDeletionIntent();
      await privacyAPI.deleteData({ requestId: intent.requestId, token: intent.token, confirmationPhrase });
      logout();
      navigate('/login', { replace: true });
    } catch (err) { setMessage(err.message); }
  };

  const purposeById = id => policy?.purposes?.find(item => item.id === id);
  const retention = policy?.retention;

  return (
    <main className="privacy-page" id="privacy-page">
      <section className="privacy-card" style={{ position: 'relative' }}>
        
        {/* 將原本在最下方的「返回首頁」改為左上角的返回箭頭圖示 */}
        {!privacyStatus?.requiresAction && (
          <button 
            onClick={() => navigate('/')}
            style={{
              position: 'absolute', top: '16px', left: '16px',
              background: 'none', border: 'none', cursor: 'pointer',
              color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', justifyContent: 'center',
              padding: '8px', borderRadius: '50%', transition: 'background 0.2s', zIndex: 10
            }}
            onMouseOver={(e) => e.currentTarget.style.background = '#f1f5f9'}
            onMouseOut={(e) => e.currentTarget.style.background = 'none'}
            title="返回首頁"
          >
            <ArrowLeft size={22} />
          </button>
        )}

        {!isSetupDone() && <PreferenceJourneySteps current={1} />}
        <div className="privacy-heading" style={{ paddingLeft: !privacyStatus?.requiresAction ? '40px' : '0' }}>
          <ShieldCheck size={34} />
          <div>
            <h1>隱私與資料使用</h1>
            <p>政策版本：{policy?.version || '載入中'}</p>
          </div>
        </div>

        {privacyStatus?.error && <div className="privacy-message" role="alert">{privacyStatus.error}</div>}

        {[SERVICE, PERSONALIZATION, COLLABORATIVE, RESEARCH].map(id => {
          const purpose = purposeById(id);
          if (!purpose && id === COLLABORATIVE) return null;
          const blocked = id === COLLABORATIVE && !choices[PERSONALIZATION];
          return (
            <label className={`privacy-purpose${blocked ? ' disabled' : ''}`} key={id}>
              <input
                id={`consent-${id}`}
                type="checkbox"
                checked={choices[id] && !blocked}
                disabled={blocked}
                onChange={event => setChoices(current => ({
                  ...current,
                  [id]: event.target.checked,
                  // 取消個人化學習時，協同過濾一併取消（伺服器也會這樣處理）。
                  ...(id === PERSONALIZATION && !event.target.checked ? { [COLLABORATIVE]: false } : {}),
                }))}
              />
              <span>
                <span className="privacy-purpose-title">
                  <strong>{purpose?.title || id}{purpose?.required ? '（必要）' : '（可選）'}</strong>
                  {purpose?.description && (
                    <button type="button" className="privacy-info-button" aria-expanded={openInfo.has(id)}
                      aria-label={`${purpose?.title || id}的詳細資訊`} title="詳細資訊" onClick={event => toggleInfo(id, event)}>
                      <Info size={16} />
                    </button>
                  )}
                </span>
                {openInfo.has(id) && <small>{purpose?.description}</small>}
              </span>
            </label>
          );
        })}

        <button type="button" className="privacy-info-toggle" id="privacy-facts-toggle" aria-expanded={openInfo.has('facts')}
          onClick={() => toggleInfo('facts')}>
          <Info size={16} /> 資料保存方式
        </button>
        {openInfo.has('facts') && <div className="privacy-facts" id="privacy-facts">
          <p>Raw Chat：AES-256-GCM 加密，保存 {retention?.rawChatDays ?? 30} 天，只供對話連續性，不用於個人化學習或研究。</p>
          <p>結構化偏好：你確認後寫入 Profile，因此清除 Raw Chat 不會清掉「不排早八」等偏好。</p>
          <p>研究：只輸出至少 {retention?.researchMinimumCohortSize ?? 5} 人的彙總統計，不輸出逐筆事件或完整修課歷史。</p>
        </div>}

        {message && <div className="privacy-message" role="status">{message}</div>}
        <button className="privacy-primary" id="privacy-save" disabled={!choices[SERVICE] || saving} onClick={save}>
          {saving ? '儲存中…' : '儲存資料使用設定'}
        </button>

        <div className="privacy-actions">
          <button onClick={download}><Download size={16} /> 匯出我的資料</button>
          <button onClick={clearChat}><Trash2 size={16} /> 清除 Raw Chat</button>
          {!privacyStatus?.requiresAction && (
            <button id="privacy-reset-personalization" disabled={resetting} onClick={resetPersonalization}>
              <RotateCcw size={16} /> {resetting ? '重設中…' : '重設學到的偏好'}
            </button>
          )}
          <button className="privacy-danger" onClick={deleteData}><Trash2 size={16} /> 刪除帳號與資料</button>
          {/* 原本最下方的返回首頁按鈕已移除 */}
        </div>
      </section>
    </main>
  );
}

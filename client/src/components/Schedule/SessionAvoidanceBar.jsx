import { useState } from 'react';

const SCOPE_TEXT = {
  section: '只避開這個班次',
  catalog_course: '避開整門課',
  instructor: '避開這位教師',
};

function describe(entry) {
  const name = entry.courseName || `班次 ${entry.sectionId}`;
  if (entry.scope === 'instructor' && entry.instructor) {
    return `${entry.instructor}老師的班次`;
  }
  return `${name}（${SCOPE_TEXT[entry.scope] ?? SCOPE_TEXT.section}）`;
}

// 首頁課表上方的避開清單：「本次避開」（這次規劃）與「永久避開」（已保存，可解除）。
// 解除永久避開原本在設定頁的「排課條件」，2026-11-28 該步驟拿掉後搬到這裡。
export default function SessionAvoidanceBar({ avoidances = [], savedAvoidances = [], onClear, onRestore }) {
  const [tab, setTab] = useState(avoidances.length > 0 || savedAvoidances.length === 0 ? 'session' : 'saved');
  const [restoring, setRestoring] = useState(null);
  const [restoreError, setRestoreError] = useState('');
  const sessionList = Array.isArray(avoidances) ? avoidances : [];
  const savedList = Array.isArray(savedAvoidances) ? savedAvoidances : [];
  if (sessionList.length === 0 && savedList.length === 0) return null;

  // `status` 不是 `applied` 的項目**不得**顯示成「已避開」。必修衝突時那門課
  // 其實還在課表上，說成已避開就是畫面跟課表自相矛盾。
  const conflicts = sessionList.filter(entry => entry.status === 'protected-conflict');
  const pending = sessionList.filter(entry => entry.pendingReason);
  const applied = sessionList.filter(entry => entry.status !== 'protected-conflict');

  const restore = async (sectionId) => {
    setRestoring(sectionId);
    setRestoreError('');
    try {
      const result = await onRestore(sectionId);
      if (!result?.success) setRestoreError(result?.message || '解除避開失敗，請再試一次。');
    } finally {
      setRestoring(null);
    }
  };

  return (
    <div className="schedule-temporary-avoidance">
      <button type="button" className="schedule-plan-button" popoverTarget="session-avoidance-popover">
        避開的課程（{sessionList.length + savedList.length}）
      </button>
      <section id="session-avoidance-popover" className="schedule-plan-popover schedule-avoidance-popover"
        popover="auto" aria-labelledby="session-avoidance-title">
        <h3 id="session-avoidance-title" className="visually-hidden">避開的課程</h3>
        <div className="avoidance-tabs" role="tablist" aria-label="避開的課程">
          <button type="button" role="tab" aria-selected={tab === 'session'}
            className={tab === 'session' ? 'active' : ''} onClick={() => setTab('session')}>
            本次避開（{sessionList.length}）
          </button>
          <button type="button" role="tab" aria-selected={tab === 'saved'}
            className={tab === 'saved' ? 'active' : ''} onClick={() => setTab('saved')}>
            永久避開（{savedList.length}）
          </button>
        </div>

        {tab === 'session' ? (
          <>
            {applied.length > 0 ? (
              <ul>{applied.map(entry => <li key={entry.sectionId}>{describe(entry)}</li>)}</ul>
            ) : <p>目前沒有生效的本次避開條件。</p>}

            {pending.length > 0 && (
              <p>
                {pending.map(entry => entry.courseName || `班次 ${entry.sectionId}`).join('、')}
                還沒說明移除原因，目前只避開該班次。在聊天中說明原因後，可以改成避開整門課或該教師。
              </p>
            )}

            {conflicts.map(entry => (
              <p className="session-avoidance-conflict" key={entry.sectionId}>
                未套用：{entry.courseName || `班次 ${entry.sectionId}`}
                {entry.statusMessage ? `，${entry.statusMessage}` : '為必修，仍保留在課表中。'}
              </p>
            ))}

            {sessionList.length > 0 && (
              <button type="button" className="action-btn secondary" onClick={onClear}>
                清除本次避開
              </button>
            )}
          </>
        ) : (
          <>
            {restoreError && <p className="session-avoidance-conflict" role="alert">{restoreError}</p>}
            {savedList.length > 0 ? (
              <ul className="saved-avoidance-list">
                {savedList.map(course => (
                  <li key={course.sectionId}>
                    <span>{course.courseName}{course.catalogCourseCode && `（${course.catalogCourseCode}）`}</span>
                    <button type="button" className="action-btn secondary" disabled={restoring !== null}
                      onClick={() => restore(course.sectionId)}>
                      {restoring === course.sectionId ? '處理中…' : '解除避開'}
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p>目前沒有永久避開的課程。</p>}
          </>
        )}
      </section>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { scheduleAPI } from '../../services/api';
import { formatCourseTime } from '../../utils/courseTime';
import CourseDetailModal from '../CourseCard/CourseDetailModal';
import { InlineLoading } from '../Loading/Loading';

const courseId = course => String(course?.id ?? course?.sectionId ?? '');

// 課程格的「備選」：列出可以換上的課（依排課分數排序）。
// 按課名看課程內容，按「替換」才換課（2026-12-07 使用者要求：原本按課名就直接換掉）。
export default function AlternativesDialog({ course, schedule, onSwap, onClose }) {
  const [state, setState] = useState({ loading: true, alternatives: [], error: '' });
  const [swapping, setSwapping] = useState(null);
  const [detail, setDetail] = useState(null);
  const currentIds = schedule.map(courseId).join(',');
  const sectionId = courseId(course);

  useEffect(() => {
    let cancelled = false;
    scheduleAPI.alternatives(sectionId, currentIds)
      .then(data => {
        if (!cancelled) setState({ loading: false, alternatives: data.alternatives ?? [], error: '' });
      })
      .catch(err => {
        if (!cancelled) setState({ loading: false, alternatives: [], error: err.message || '無法查詢備選課程。' });
      });
    return () => { cancelled = true; };
    // 只在打開時查一次；換課成功後視窗就關閉。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sectionId]);

  const choose = async item => {
    setSwapping(item.sectionId);
    const result = await onSwap({ removeSectionId: Number(sectionId), addCourse: item.course });
    setSwapping(null);
    if (result?.success) onClose();
    else setState(current => ({ ...current, error: result?.message || '換課失敗，課表沒有更動。' }));
  };

  return (
    <>
      <div className="alternatives-overlay" role="presentation" onClick={onClose}>
        <div className="alternatives-dialog" role="dialog" aria-modal="true" aria-label={`${course.name}的備選課程`}
          onClick={event => event.stopPropagation()}>
          <div className="alternatives-header">
            <h3>「{course.name}」的備選</h3>
            <button type="button" className="alternatives-close" aria-label="關閉" onClick={onClose}>✕</button>
          </div>
          {state.error && <p className="error-text" role="alert">{state.error}</p>}
          {state.loading && <InlineLoading text="正在查詢可以替換的課程…" />}
          {!state.loading && !state.error && state.alternatives.length === 0 && (
            <p>目前沒有可以直接替換的課程。</p>
          )}
          {state.alternatives.length > 0 && <p className="alternatives-hint">按課名看課程內容，按「替換」換上這門課。</p>}
          <ul className="alternatives-list">
            {state.alternatives.map(item => {
              const info = item.course ?? {};
              const meta = [info.instructor ?? info.teacher, formatCourseTime(info), info.credits != null && `${info.credits} 學分`]
                .filter(Boolean).join('｜');
              return (
                <li key={item.sectionId} className="alternatives-row">
                  <button type="button" className="alternatives-name" onClick={() => setDetail(info)}
                    aria-label={`查看${item.name}的課程內容`}>
                    <span className="alternatives-title">{item.name}</span>
                    {meta && <span className="alternatives-meta">{meta}</span>}
                  </button>
                  <button type="button" className="action-btn primary alternatives-swap" disabled={swapping !== null}
                    onClick={() => choose(item)} aria-label={`用${item.name}替換${course.name}`}>
                    {swapping === item.sectionId ? '替換中…' : '替換'}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
      {detail && <div className="alternatives-detail-layer"><CourseDetailModal course={detail} onClose={() => setDetail(null)} /></div>}
    </>
  );
}

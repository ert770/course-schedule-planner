import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import './Loading.css';

// 共用等待畫面（2026-12-07 使用者確認的三種樣式）：
//   StepProgress：幾秒以上的操作（排課、首次排課、MyFCU 匯入、保存回饋），顯示做到哪一步。
//   Skeleton*：頁面載入，先畫出版面輪廓。
//   InlineLoading／TypingDots：短等待，小轉圈或跳動的點加一句說明。

export function InlineLoading({ text, className = '' }) {
  return (
    <p className={`loading-inline ${className}`} role="status">
      <span className="loading-spinner" aria-hidden="true" />
      <span>{text}</span>
    </p>
  );
}

export function TypingDots({ text }) {
  return (
    <span className="loading-typing" role="status">
      <span className="loading-dot" aria-hidden="true" />
      <span className="loading-dot" aria-hidden="true" />
      <span className="loading-dot" aria-hidden="true" />
      {text && <span className="loading-typing-text">{text}</span>}
    </span>
  );
}

// 伺服器不會回報實際進度，所以步驟依時間推進，最後一步停住等到完成為止；不顯示假的 100%。
export function StepProgress({ title, steps, stepMs = 1800, hint }) {
  const [current, setCurrent] = useState(0);
  useEffect(() => {
    if (current >= steps.length - 1) return undefined;
    const timer = setTimeout(() => setCurrent(value => value + 1), stepMs);
    return () => clearTimeout(timer);
  }, [current, steps.length, stepMs]);
  const percent = Math.round((current / steps.length) * 100);
  return (
    <div className="loading-steps" role="status" aria-live="polite">
      <div className="loading-steps-head">
        <span className="loading-steps-title">{title}</span>
        <span className="loading-steps-percent">{percent}%</span>
      </div>
      <div className="loading-steps-track"><div className="loading-steps-bar" style={{ width: `${percent}%` }} /></div>
      <ol className="loading-steps-list">
        {steps.map((step, index) => {
          const state = index < current ? 'done' : index === current ? 'active' : 'pending';
          return (
            <li key={step} className={`loading-step ${state}`}>
              <span className="loading-step-dot" aria-hidden="true">{state === 'done' && <Check size={12} />}</span>
              <span>{step}</span>
            </li>
          );
        })}
      </ol>
      {hint && <p className="loading-steps-hint">{hint}</p>}
    </div>
  );
}

export function SkeletonBlock({ width = '100%', height = 14, className = '' }) {
  return <span className={`loading-skeleton ${className}`} style={{ width, height }} aria-hidden="true" />;
}

export function SkeletonLines({ lines = 3, label = '正在載入…' }) {
  return (
    <div className="loading-skeleton-lines" role="status" aria-label={label}>
      {Array.from({ length: lines }, (_, index) => (
        <SkeletonBlock key={index} width={index === lines - 1 ? '60%' : '100%'} />
      ))}
    </div>
  );
}

// 課表骨架：星期列加幾塊課程格的輪廓。
const GRID_PATTERN = [
  [0, 1, 0, 1, 0],
  [1, 0, 1, 0, 1],
  [0, 1, 0, 1, 0],
];
export function SkeletonSchedule({ label = '正在載入課表…' }) {
  return (
    <div className="loading-skeleton-schedule" role="status" aria-label={label}>
      <div className="loading-skeleton-grid">
        <span />
        {GRID_PATTERN[0].map((_, day) => <SkeletonBlock key={`h${day}`} height={14} />)}
        {GRID_PATTERN.map((row, rowIndex) => [
          <SkeletonBlock key={`t${rowIndex}`} height={12} />,
          ...row.map((filled, day) => (filled
            ? <SkeletonBlock key={`${rowIndex}-${day}`} height={64} />
            : <span key={`${rowIndex}-${day}`} />)),
        ])}
      </div>
    </div>
  );
}

export function SkeletonCards({ count = 3, label = '正在載入…' }) {
  return (
    <div className="loading-skeleton-cards" role="status" aria-label={label}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="loading-skeleton-card">
          <SkeletonBlock width="40%" height={16} />
          <SkeletonBlock height={12} />
          <SkeletonBlock width="70%" height={12} />
        </div>
      ))}
    </div>
  );
}

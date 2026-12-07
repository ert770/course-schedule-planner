// Roadmap #10 任務 4：系外與通識探索。
//
// 從一門修過、喜歡的課出發，列出課程說明最相近的系外選修與通識，每個系所／通識領域
// 只出一門（Pardos & Jiang 2020）。這份清單不影響自動排課，只是讓使用者看見平常不會
// 被排進來的課；要不要加入課表由使用者自己決定。
//
// 另有「依你的修課與興趣」模式（預設）：以標籤空間使用者向量（修過的非必修課、收藏、加選、
// 表示有興趣）排序，卡片附上共同主題與最接近的那門課當理由。需同意個人化學習。
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/useAuth';
import { getUserIdentity } from '../utils/userIdentity';
import { explorationAPI } from '../services/api';
import { EXPLORATION_SOURCE } from '../services/selectionSource';
import CourseActions, { CourseActionsProvider } from '../components/CourseCard/CourseActions';
import CourseDetailModal from '../components/CourseCard/CourseDetailModal';
import { formatCourseGradeLevel } from '../utils/courseGradeLevel';
import { formatCourseTime } from '../utils/courseTime';
import '../App.css';

import TopNav from '../components/Layout/TopNav';
import './ExplorePage.css';
import { InlineLoading, SkeletonCards } from '../components/Loading/Loading';
const EMPTY_REASON_TEXT = {
  'no-course-history': '目前沒有你的修課紀錄，無法從已修課程出發探索。',
  'no-available-favorite': '你修過的課目前都沒有可比較的課程資料，暫時無法當作探索起點。',
  'no-personalization-consent': '你尚未同意「個人化學習」，所以無法依你的修課與興趣推薦。可以到隱私設定開啟，或改用「從一門課出發」。',
  'no-profile-signal': '目前還沒有可用的選修、通識修課紀錄或興趣紀錄（必修不列入）。可以先收藏或加選幾門課，或改用「從一門課出發」。',
  'exploration-vectors-unavailable': '課程內容的比較資料尚未準備好，暫時無法從一門課出發探索。',
  'exploration-vectors-invalid': '課程內容的比較資料需要更新，暫時無法從一門課出發探索。',
  'favorite-no-course-vector': '這門課目前沒有可比較的課程資料，請換一門課。',
};

// 起點下拉選單中，不可用的課後面加的說明。
const FAVORITE_UNAVAILABLE_TEXT = {
  'no-course-vector': '（尚未建立比較資料）',
};

// 記住這位使用者上次的探索方式與起點（只存在這台瀏覽器；讀不到時用預設值）。
const exploreStateKey = identity => `fcu:${identity}:explore`;
function readExploreState(identity) {
  if (!identity) return {};
  try {
    return JSON.parse(localStorage.getItem(exploreStateKey(identity)) || '{}') || {};
  } catch {
    return {};
  }
}
function writeExploreState(identity, state) {
  if (!identity) return;
  try {
    localStorage.setItem(exploreStateKey(identity), JSON.stringify(state));
  } catch {
    // 私密模式或停用網站資料時無法保存，下次就用預設值。
  }
}

// 0～1 的相近程度顯示成百分比，沒有可比資料時不顯示。
const percent = value => (typeof value === 'number' ? `${Math.round(value * 100)}%` : null);

// 推薦理由中「最接近的證據」的來源。
const EVIDENCE_SOURCE_TEXT = {
  history: '修過',
  course_favorited: '收藏',
  interest_exploration_feedback: '表示有興趣',
  course_selected: '加選過',
  recommendation_accepted: '加選過',
  course_viewed: '看過',
  course_rated: '給過高分',
};

const MODE = { PROFILE: 'profile', FAVORITE: 'favorite' };

function ExploreReasons({ tags, evidence }) {
  if (tags.length === 0 && !evidence) return null;
  return (
    <div className="explore-shared-terms">
      {tags.length > 0 && (
        <>
          <p className="explore-topics-label">共同主題</p>
          <ul className="explore-topic-tags" aria-label="共同主題">
            {tags.map((tag, index) => <li key={`${tag}-${index}`}>{tag}</li>)}
          </ul>
        </>
      )}
      {evidence && <p className="explore-reason-evidence">{evidence}</p>}
    </div>
  );
}

function ProfileReasons({ reasons }) {
  if (!reasons) return null;
  const tags = (reasons.tags ?? []).map(tag => (
    tag.viaNeighbor ? `${tag.courseTag}（近似你的「${tag.userTag}」）` : tag.courseTag
  ));
  const evidence = reasons.closestEvidence;
  return <ExploreReasons tags={tags} evidence={evidence?.name
    ? `和你${EVIDENCE_SOURCE_TEXT[evidence.source] || '互動過'}的「${evidence.name}」相近。` : null} />;
}

function FavoriteReasons({ match, favoriteName }) {
  const similarities = [
    ['課名', match.parts?.name],
    ['課程說明', match.parts?.description],
    ['主題', match.parts?.topic],
  ].filter(([, value]) => percent(value)).map(([label, value]) => `${label} ${percent(value)}`);

  const evidence = `與「${favoriteName}」相近${similarities.length > 0 ? `（${similarities.join('、')}）` : ''}。`;
  return <ExploreReasons tags={match.commonTags ?? []} evidence={evidence} />;
}

// 起點選單：先選分類（必修、選修、通識、系外），再從該分類修過的課挑一門（2026-11-28 使用者指定）。
// 課程順序沿用後端（可用的在前，課名 A～Z、中文依筆畫）。
const FAVORITE_CATEGORIES = ['必修', '選修', '通識', '系外'];
const favoriteCategoryOf = item => item.category ?? '選修';
function FavoritePicker({ favorites, current, disabled, onPick }) {
  const [openCategory, setOpenCategory] = useState(null);
  const courses = openCategory ? favorites.filter(item => favoriteCategoryOf(item) === openCategory) : [];
  return (
    <div className="explore-favorite">
      <span>從這門課出發{current ? `：${current.name}` : ''}</span>
      <div className="explore-favorite-categories" role="group" aria-label="起點分類">
        {FAVORITE_CATEGORIES.map(category => {
          const count = favorites.filter(item => favoriteCategoryOf(item) === category).length;
          return (
            <button type="button" key={category} disabled={disabled || count === 0}
              aria-expanded={openCategory === category}
              className={`explore-favorite-category${openCategory === category ? ' active' : ''}`}
              onClick={() => setOpenCategory(openCategory === category ? null : category)}>
              {category}（{count}）
            </button>
          );
        })}
      </div>
      {openCategory && (
        <ul className="explore-favorite-list" aria-label={`${openCategory}課程`}>
          {courses.map(item => (
            <li key={item.courseCode}>
              <button type="button" disabled={disabled || !item.available}
                aria-current={current?.courseCode === item.courseCode ? 'true' : undefined}
                className={current?.courseCode === item.courseCode ? 'active' : ''}
                onClick={() => { setOpenCategory(null); onPick(item.courseCode); }}>
                {item.name}{item.available ? '' : (FAVORITE_UNAVAILABLE_TEXT[item.reason] ?? '（無法當起點）')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ExploreSection({ section, item, category, onOpenDetail }) {
  const time = formatCourseTime(section);
  const teacher = section.instructor || '教師未定';
  const credits = section.credits ?? item.credits;

  return (
    <div className="explore-section-row" onClick={event => {
      event.stopPropagation();
      onOpenDetail(section);
    }}>
      <button type="button" className="explore-section-info" aria-label={`查看${section.name}班次，${teacher}，${time}`}>
        <span className="explore-section-fields">
          <span>💡 {category}</span>
          <span>📍 {section.location || '地點未定'}</span>
          <span>👤 {teacher}</span>
          <span>📚 {credits == null ? '學分資料未知' : `${credits} 學分`}</span>
          <span>🎓 {section.gradeLevel == null ? '年級資料未知' : formatCourseGradeLevel(section.gradeLevel)}</span>
          <span>⏰ {time}</span>
        </span>
      </button>
      <CourseActions course={section} source={EXPLORATION_SOURCE} />
    </div>
  );
}

function ExploreCard({ item, category, favoriteName, onOpenDetail }) {
  const primarySection = item.sections.find(section => section.catalogCourseCode === item.courseCode) ?? item.sections[0];

  return (
    <article className="course-card explore-card" onClick={() => onOpenDetail(primarySection)}>
      <div className="course-card-header">
        <h4><button type="button" className="explore-course-title">{item.name}</button></h4>
        <span className="course-code">{item.courseCode}</span>
      </div>
      {item.semanticMatch ? (
        <FavoriteReasons match={item.semanticMatch} favoriteName={favoriteName} />
      ) : <ProfileReasons reasons={item.reasons} />}
      {/* 同一門課的其他班次（多半是同一位老師的其他時段）不列出（2026-11-28 使用者指定），只顯示主班次。 */}
      <div className="explore-sections">
        <ExploreSection section={primarySection} item={item} category={category} onOpenDetail={onOpenDetail} />
      </div>
    </article>
  );
}

function ExploreGroup({ title, hint, group, emptyText, ...cardProps }) {
  return (
    <section className="explore-group">
      <h3>{title}</h3>
      {hint && <p className="explore-group-hint">{hint}</p>}
      {group.items.length === 0 ? (
        <div className="no-results explore-empty">{emptyText}</div>
      ) : (
        <div className="results-grid">
          {group.items.map(item => <ExploreCard key={item.courseCode} item={item} {...cardProps} />)}
        </div>
      )}
    </section>
  );
}

export default function ExplorePage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const identity = getUserIdentity(user);

  const [data, setData] = useState(null);
  // 上次的探索方式與起點：換頁或重新整理後保留，不必重新選。
  const [mode, setMode] = useState(() => (readExploreState(identity).mode === MODE.FAVORITE ? MODE.FAVORITE : MODE.PROFILE));
  const [favoriteCode, setFavoriteCode] = useState(() => readExploreState(identity).favoriteCode || '');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [detailCourse, setDetailCourse] = useState(null);
  useEffect(() => {
    let cancelled = false;
    explorationAPI.get(favoriteCode || undefined, mode)
      .then(result => {
        if (cancelled) return;
        setData(result);
        setLoading(false);
      })
      .catch(err => {
        if (cancelled) return;
        // 記住的起點已不在選單（例如修課紀錄更新、實習課已移除）：改用預設起點重新載入。
        if (err.code === 'FAVORITE_NOT_IN_HISTORY' && favoriteCode) {
          setFavoriteCode('');
          return;
        }
        setError(err.message || '載入探索清單失敗，請稍後再試。');
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [favoriteCode, mode]);

  useEffect(() => {
    writeExploreState(identity, { mode, favoriteCode });
  }, [identity, mode, favoriteCode]);

  // 切換探索方式：與換起點相同，載入狀態在事件處理裡設定。
  const handleModeChange = (nextMode) => {
    if (nextMode === mode) return;
    setLoading(true);
    setError('');
    setData(null);
    setMode(nextMode);
  };

  // 換起點：載入狀態在這裡設定，而不是在 effect 裡同步 setState。
  const handleFavoriteChange = (courseCode) => {
    setLoading(true);
    setError('');
    setFavoriteCode(courseCode);
  };

  const profileMode = mode === MODE.PROFILE;
  const favorite = data?.favorite ?? null;
  const hasStart = profileMode ? Boolean(data && !data.emptyReason) : Boolean(favorite);
  const cardProps = {
    favoriteName: favorite?.name ?? '',
    onOpenDetail: setDetailCourse,
  };

  return (
    <div className="layout-container" id="explore-page">
      <TopNav active="explore" />

      <div className="explore-content">
        <div className="explore-intro">
          <h2>探索系外與通識</h2>
          <div className="explore-mode-switch" role="tablist" aria-label="探索方式">
            <button
              type="button"
              role="tab"
              aria-selected={profileMode}
              className={`explore-mode-btn${profileMode ? ' active' : ''}`}
              onClick={() => handleModeChange(MODE.PROFILE)}
            >
              依你的修課與興趣
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={!profileMode}
              className={`explore-mode-btn${profileMode ? '' : ' active'}`}
              onClick={() => handleModeChange(MODE.FAVORITE)}
            >
              從一門課出發
            </button>
          </div>

          {!profileMode && data?.favorites?.length > 0 && (
            <FavoritePicker favorites={data.favorites} current={favorite} disabled={loading} onPick={handleFavoriteChange} />
          )}
        </div>

        {error && <div className="search-action-notice error">{error}</div>}

        {loading ? (
          <div>
            <InlineLoading text={profileMode ? '正在比對你的修課與興趣…' : '正在比對課名、課程說明與主題…'} />
            <div style={{ marginTop: '16px' }}><SkeletonCards count={3} label="正在載入探索結果…" /></div>
          </div>
        ) : data && !hasStart ? (
          <div className="no-results">
            {EMPTY_REASON_TEXT[data.emptyReason] || '目前沒有可用的探索起點。'}
            {profileMode && (
              <div className="explore-empty-actions">
                <button type="button" className="course-card-action" onClick={() => handleModeChange(MODE.FAVORITE)}>
                  改用「從一門課出發」
                </button>
                {data.emptyReason === 'no-personalization-consent' && (
                  <button type="button" className="course-card-action" onClick={() => navigate('/privacy')}>
                    前往隱私設定
                  </button>
                )}
              </div>
            )}
          </div>
        ) : data ? (
          <CourseActionsProvider>
            <ExploreGroup
              title="跨系探索"
              category="系外選修"
              group={data.outside}
              emptyText={profileMode
                ? '本學期沒有與你的修課與興趣主題相同、且你可以修的系外選修。'
                : '本學期找不到和這門課夠相近的系外選修。可以換一門課試試。'}
              {...cardProps}
            />
            <ExploreGroup
              title="通識探索"
              category="通識"
              group={data.general}
              emptyText={profileMode
                ? '本學期沒有與你的修課與興趣主題相同、且你可以修的通識課。'
                : '本學期找不到和這門課夠相近的通識課。可以換一門課試試。'}
              {...cardProps}
            />
          </CourseActionsProvider>
        ) : null}
      </div>

      <CourseDetailModal course={detailCourse} onClose={() => setDetailCourse(null)} />
    </div>
  );
}

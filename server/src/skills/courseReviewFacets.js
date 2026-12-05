// 把評價資料掛到班次上（2026-12-05），讓 Agent 查課可以：
//   - 用關鍵字比對評價摘要與評價關鍵字（例：「報告很多」「老師很好」）。
//   - 用甜度、涼度、難度、推薦度、評價則數篩選。
// 評價依 courseId（= 班次 id）歸併；統計沿用 reviewStats.js 的加權平均（一列評價可能代表多則評論）。

import { summarizeReviews } from './reviewStats.js';

export function buildReviewFacets(reviews = []) {
  if (!reviews.length) return null;
  const stats = summarizeReviews(reviews);
  if (!stats.reviewCount) return null;
  return {
    reviewCount: stats.reviewCount,
    avgSweetness: stats.avgSweetness,
    avgCoolness: stats.avgCoolness,
    avgDifficulty: stats.avgDifficulty,
    avgRecommend: stats.avgRecommend,
    summaries: reviews.map(review => review.summary).filter(Boolean),
    keywords: [...new Set(reviews.flatMap(review => (Array.isArray(review.keywords) ? review.keywords : [])))],
  };
}

/** 回傳新的課程陣列（不改動傳入的物件）；沒有評價的課 reviewFacets 為 null。 */
export function attachReviewFacets(courses = [], reviews = []) {
  const byCourse = new Map();
  for (const review of reviews) {
    const key = String(review?.courseId ?? '');
    if (!key) continue;
    if (!byCourse.has(key)) byCourse.set(key, []);
    byCourse.get(key).push(review);
  }
  return courses.map(course => ({
    ...course,
    reviewFacets: buildReviewFacets(byCourse.get(String(course.id)) ?? []),
  }));
}

export default { buildReviewFacets, attachReviewFacets };

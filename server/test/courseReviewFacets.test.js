import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { attachReviewFacets, buildReviewFacets } from '../src/skills/courseReviewFacets.js';

describe('評價掛到班次上（2026-12-05）', () => {
  test('依 courseId 歸併並加權平均，不改動原物件', () => {
    const courses = [{ id: 1, name: 'A' }, { id: 2, name: 'B' }];
    const reviews = [
      { courseId: 1, sweetness: 4, coolness: 3, difficultyRating: 2, recommendScore: 5, reviewCount: 3, summary: '很好', keywords: ['輕鬆'] },
      { courseId: 1, sweetness: 2, coolness: 1, difficultyRating: 4, recommendScore: 3, reviewCount: 1, summary: '普通', keywords: ['輕鬆', '作業多'] },
    ];
    const [a, b] = attachReviewFacets(courses, reviews);
    assert.equal(a.reviewFacets.reviewCount, 4);
    assert.equal(a.reviewFacets.avgSweetness, 3.5);
    assert.deepEqual(a.reviewFacets.summaries, ['很好', '普通']);
    assert.deepEqual(a.reviewFacets.keywords, ['輕鬆', '作業多']);
    assert.equal(b.reviewFacets, null);
    assert.equal(courses[0].reviewFacets, undefined);
  });

  test('沒有評價回 null', () => {
    assert.equal(buildReviewFacets([]), null);
  });
});

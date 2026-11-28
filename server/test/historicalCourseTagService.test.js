// #50：修過的課依「學期 → 課號」取得 rag_tag，接進 s_vec 與歷史修課回饋。
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { interestTagCatalog } from '../src/data/interestTagCatalog.js';
import {
  buildHistoryTagLookup, consensusTags, historyTagVectors, resolveHistoryTags, HISTORY_TAG_SOURCE,
} from '../src/services/historicalCourseTagService.js';
import { buildCourseTagVectors } from '../src/skills/tagVectorSpace.js';
import { buildUserTagVector } from '../src/skills/userTagVector.js';
import { getHistoryFeedbackCourses } from '../src/services/historyFeedbackService.js';

const [A, B, C, D] = interestTagCatalog.canonicalTags
  .filter(tag => tag.eligibility?.crossCourseMatchEligible === true)
  .map(tag => tag.name);
const ACTIVE = { academicYear: 114, semester: '下學期' };
const row = (courseCode, academicYear, semester, ragTag) => ({ courseCode, academicYear, semester, ragTag });
const current = (code, ragTag, id = 1) => ({ id, sectionId: id, catalogCourseCode: code, name: code, ragTag, year: 114, semester: '下學期' });
const history = (courseCode, academicYear, semester, graduationCategory = 'elective', passed = true) => ({
  academicYear, semester, courseCode, courseName: courseCode, score: passed ? 85 : 40, letterGrade: null,
  credits: 3, passed, requirementType: graduationCategory === 'required' ? '必修' : '選修',
  generalEducationCategory: null, graduationCategory,
});

describe('HT1 查表順序：先學期，再課號', () => {
  const lookup = buildHistoryTagLookup([
    row('OLD1', 113, 1, [A]),
    row('OLD1', 114, 1, [B]),
    row('TIE1', 113, 1, [A]),
    row('TIE1', 114, 1, [C]),
  ], [current('NOW1', [D]), current('OLD1', [C], 2)], ACTIVE);

  test('當學期有就用當學期', () => {
    assert.deepEqual(resolveHistoryTags(lookup, 'old1', 113, 1),
      { academicYear: 113, semester: 1, ragTag: [A], source: HISTORY_TAG_SOURCE.SAME_TERM });
    assert.equal(resolveHistoryTags(lookup, 'NOW1', 114, '下學期').source, HISTORY_TAG_SOURCE.SAME_TERM, '114-2 查當期班次');
  });

  test('當學期查不到時取同課號最接近的學期，同距離取較新的', () => {
    assert.deepEqual(resolveHistoryTags(lookup, 'OLD1', 113, 2).ragTag, [B], '113-2 → 114-1（與 113-1 同距，取較新）');
    assert.equal(resolveHistoryTags(lookup, 'OLD1', 113, 2).source, HISTORY_TAG_SOURCE.NEAREST_TERM);
    assert.deepEqual(resolveHistoryTags(lookup, 'TIE1', 113, 2).ragTag, [C]);
    assert.deepEqual(resolveHistoryTags(lookup, 'NOW1', 112, 1).ragTag, [D], '只有當期有時用當期');
  });

  test('都查不到回 null；課號不做同名異碼對應', () => {
    assert.equal(resolveHistoryTags(lookup, 'NONE1', 113, 1), null);
    assert.equal(resolveHistoryTags(lookup, 'OLD12', 113, 1), null);
  });
});

test('HT2 當期多班次取過半班次都有的標籤，不足 3 個取班次數最多的組合', () => {
  assert.deepEqual(consensusTags([[A, B, C], [A, B, C, D], [A, B, C]]).sort(), [A, B, C].sort());
  assert.deepEqual(consensusTags([[A, B], [C, D], [A, B]]), [A, B].sort());
  assert.deepEqual(consensusTags([[], [A]]), [A]);
});

describe('HT3 s_vec：修過但當期沒開的課改用歷史標籤', () => {
  const index = buildCourseTagVectors([current('NOW1', [A, B]), current('NOW2', [C, D], 2), current('NOW3', [A, D], 3)]);
  const lookup = buildHistoryTagLookup([row('OLD1', 113, 1, [A, C]), row('REQ1', 113, 1, [A])], [], ACTIVE);
  const courseHistory = [history('OLD1', 113, 1), history('NOW1', 113, 1), history('REQ1', 113, 1, 'required'), history('MISS', 113, 1)];

  test('只替當期沒有向量的非必修課建向量，權重用當期索引', () => {
    const vectors = historyTagVectors(courseHistory, index, lookup);
    assert.deepEqual([...vectors.keys()], ['OLD1']);
    assert.ok(vectors.get('OLD1').norm > 0);
    assert.equal(index.vectors.has('OLD1'), false, '舊課不加進當期索引');
  });

  test('改前改後：historyWithoutVector 減少、historyCourses 增加', () => {
    const before = buildUserTagVector({ courseHistory, index, activeTerm: ACTIVE });
    const after = buildUserTagVector({ courseHistory, index, activeTerm: ACTIVE, historyVectors: historyTagVectors(courseHistory, index, lookup) });
    assert.equal(after.sources.historyCourses, before.sources.historyCourses + 1);
    assert.equal(after.sources.historyWithoutVector, before.sources.historyWithoutVector - 1);
    assert.equal(after.sources.historyFromArchive, 1);
  });
});

test('HT4 歷史修課回饋：當期沒開但有歷史標籤的課也會詢問', async () => {
  const profile = { courseHistory: [history('OLD1', 113, 1), history('NONE1', 113, 2)] };
  const deps = lookup => ({
    loadConsent: async () => true,
    loadProfile: async () => profile,
    // 當期要有多門課，idf 才不會全是 0。
    loadCourses: async () => [current('NOW1', [A, C]), current('NOW2', [B, D], 2), current('NOW3', [C, D], 3)],
    loadEvents: async () => [],
    loadHistoryLookup: async () => lookup,
    now: () => Date.parse('2026-11-29T00:00:00.000Z'),
  });
  const before = await getHistoryFeedbackCourses({ canonicalId: 'T1' }, deps(new Map()));
  const after = await getHistoryFeedbackCourses({ canonicalId: 'T1' },
    deps(buildHistoryTagLookup([row('OLD1', 113, 1, [A, B])], [], ACTIVE)));
  assert.equal(before.pendingCount, 0);
  assert.equal(after.pendingCount, 1);
  const old = after.groups.flatMap(group => group.courses).find(course => course.courseCode === 'OLD1');
  assert.equal(old.sectionId, null);
  assert.equal(old.availableForInitialReview, true);
  assert.deepEqual(after.excluded, { noTags: 0, notOfferedThisTerm: 1 });
});

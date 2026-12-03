// 校外、企業實習須另外申請：六條自動推薦路徑都不列，學生自己指定的保留。
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { isApplicationInternship } from '../src/data/internshipCourse.js';
import { generateSchedule } from '../src/skills/scheduler.js';
import { listAlternatives } from '../src/services/replacementService.js';
import { isExcludedFromExploration } from '../src/services/explorationService.js';
import { buildInterestExplorationCards } from '../src/services/interestExplorationService.js';
import { buildCreditRecommendations } from '../src/routes/graduation.js';
import { buildStudentScope } from '../src/skills/courseScope.js';
import { interestTagCatalog } from '../src/data/interestTagCatalog.js';
import { makeCourse } from './fixtures.js';

const learningTag = interestTagCatalog.canonicalTags.find(tag => tag.eligibility?.interestLearningEligible === true).name;

describe('IN1 判斷規則（名稱取自 114-2 真實課程）', () => {
  const yes = ['校外專業實習(三)', '學期校外專業實習(六)', '企業實習', '品牌行銷企業實習(二)', '專題產業實習(一)', '海外深度實習(二)',
    '海外教學與見習(一)', '進階職場專業實習(二)', '實習輔導與職涯發展(二)', '寒期校外專業實習'];
  const no = ['專業實習導論', '產業實習導論', '校外實習導論', '資料結構實習', '電磁相容實習', '紡紗工程實習(二)', '租稅實習', '企業管理', '專業英文', '實習法庭(二)'];
  test('職場實習都認得', () => {
    for (const name of yes) assert.equal(isApplicationInternship({ name, category: '選修', credits: 3, catalogCourseCode: 'X1' }), true, name);
    assert.equal(isApplicationInternship({ name: '運輸物流實習(二)', category: '選修', credits: 9 }), true, '看學分');
  });
  test('導論、校內實作課與一般課不算', () => {
    for (const name of no) assert.equal(isApplicationInternship({ name, category: '選修', credits: 2, catalogCourseCode: 'X1' }), false, name);
  });
  test('必修與正課搭配的實習（課號 P）不算', () => {
    assert.equal(isApplicationInternship({ name: '專業實習', category: '必修', credits: 3 }), false);
    assert.equal(isApplicationInternship({ name: '會計專業實習', category: '選修', credits: 0, catalogCourseCode: 'ACCT2031P' }), false);
  });
});

describe('IN2 自動排課', () => {
  const internship = extra => makeCourse(1, { name: '校外專業實習(三)', catalogCourseCode: 'IECS4943', dayOfWeek: 1, startPeriod: 3, endPeriod: 4, ...extra });
  const normal = makeCourse(2, { name: '機器學習', catalogCourseCode: 'IECS3001', dayOfWeek: 2, startPeriod: 3, endPeriod: 4 });
  const ids = result => (result.plans?.[0]?.schedule ?? result.schedule ?? []).map(course => Number(course.id));
  test('不自動排入，並留下排除原因', () => {
    const result = generateSchedule([internship(), normal], { minCredits: 0, maxCredits: 25 });
    assert.equal(ids(result).includes(1), false);
    assert.equal(ids(result).includes(2), true);
    assert.match(JSON.stringify(result), /INTERNSHIP_APPLICATION_REQUIRED/u);
  });
  test('學生指定時照樣排入', () => {
    const result = generateSchedule([internship(), normal], { minCredits: 0, maxCredits: 25, mustTakeCourseIds: [1] });
    assert.equal(ids(result).includes(1), true);
  });
});

test('IN3 備選不列', async () => {
  const block = [{ dayOfWeek: 1, startPeriod: 3, endPeriod: 4 }];
  const base = { credits: 2, category: '選修', eligibility: 'eligible', ragTag: [], department: '資訊三合', timeBlocks: block };
  const current = { ...base, id: 1, sectionId: 1, name: '目前的課', catalogCourseCode: 'A1' };
  const pool = [current, { ...base, id: 2, sectionId: 2, name: '企業實習', catalogCourseCode: 'A2' }, { ...base, id: 3, sectionId: 3, name: '一般課', catalogCourseCode: 'A3' }];
  const result = await listAlternatives({ canonicalId: 'D1' }, { sectionId: 1, currentIds: [1] }, {
    loadPreferences: async () => ({ department: '資訊工程學系', gradeLevel: 3, className: '資訊三甲', courseHistory: [] }),
    prepare: async () => ({ mergedConstraints: { maxCredits: 25, department: '資訊工程學系' } }),
    searchPool: async () => pool, lookupCourses: async () => new Map([[1, current]]),
    loadTag: async () => null, loadVector: async () => null, loadCf: async () => null,
  });
  assert.deepEqual(result.alternatives.map(item => item.name), ['一般課']);
});

test('IN4 探索：名稱結尾是序號的實習也排除，導論保留', () => {
  assert.equal(isExcludedFromExploration('校外專業實習(三)', 'IECS4943'), true);
  assert.equal(isExcludedFromExploration('產業實習導論', 'AITA3010'), false);
});

test('IN5 兩門課比較的候選不含實習', () => {
  const card = (id, name) => ({
    id, sectionId: id, catalogCourseCode: `T${id}`, name, department: '資訊一甲', category: '一般選修', type: '選修', credits: 3,
    dayOfWeek: 1, timeStr: '星期一 1-2 節', ragTag: [learningTag],
  });
  const cards = buildInterestExplorationCards([card(1, '專業實習'), card(2, '一般課')]);
  assert.deepEqual((cards.cards ?? cards).map(item => item.name ?? item.courseName), ['一般課']);
});

test('IN6 補學分建議不含實習', () => {
  const scope = buildStudentScope({ department: '資訊工程學系', gradeLevel: 4, className: '資訊四甲' });
  const make = (id, name) => makeCourse(id, { name, catalogCourseCode: `IECS49${id}`, department: '資訊四合', category: '選修', credits: 3 });
  const names = buildCreditRecommendations({ courses: [make(41, '校外專業實習(一)'), make(51, '一般選修課')], scope, gaps: { elective: 12 } })
    .map(item => item.course.name);
  assert.equal(names.includes('校外專業實習(一)'), false);
  assert.equal(names.includes('一般選修課'), true);
});

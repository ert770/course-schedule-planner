// 畢業頁「尚缺本系選修」拆成核心選修／一般選修（資工系，114 必選修科目表：核心 12、選修 16）。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { buildElectiveBreakdown } from '../src/routes/graduation.js';

const course = (courseCode, courseName, credits) => ({ courseCode, courseName, credits });
const CS = '資訊工程學系';

describe('buildElectiveBreakdown', () => {
  test('核心選修依課號與課名認列，其餘本系選修算一般', () => {
    const result = buildElectiveBreakdown({
      department: CS,
      electiveRequired: 28,
      electiveCourses: [
        course('IECS3001', '人工智慧導論', 3),
        course('IECS3002', '密碼學', 3),
        course('IECS3099', '影像處理', 3),
      ],
    });
    assert.deepEqual(result.core, { required: 12, earned: 6, gap: 6 });
    assert.deepEqual(result.general, { required: 16, earned: 3, gap: 13 });
  });

  test('核心超過 12 學分的部分計入一般，兩個缺口相加等於本系選修總缺口', () => {
    const names = ['人工智慧導論', '密碼學', '編譯器', '程式語言', '資訊與網路安全'];
    const electiveCourses = [...names.map((name, i) => course(`IECS30${i}0`, name, 3)), course('IECS3099', '影像處理', 3)];
    const result = buildElectiveBreakdown({ department: CS, electiveRequired: 28, electiveCourses });
    assert.deepEqual(result.core, { required: 12, earned: 15, gap: 0 });
    assert.deepEqual(result.general, { required: 16, earned: 6, gap: 10 });
    const total = electiveCourses.reduce((sum, item) => sum + item.credits, 0);
    assert.equal(result.core.gap + result.general.gap, Math.max(0, 28 - total));
  });

  test('他系同名課（課號不是 IECS）不算核心選修', () => {
    const result = buildElectiveBreakdown({
      department: CS, electiveRequired: 28, electiveCourses: [course('COME3016', '網路程式設計', 2)],
    });
    assert.equal(result.core.earned, 0);
    assert.equal(result.general.earned, 2);
  });

  test('非資工系或缺少畢業規則時不拆分', () => {
    assert.equal(buildElectiveBreakdown({ department: '電機工程學系', electiveRequired: 30, electiveCourses: [] }), null);
    assert.equal(buildElectiveBreakdown({ department: CS, electiveRequired: null, electiveCourses: [] }), null);
  });
});

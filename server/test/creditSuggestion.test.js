// 首次設定的建議學分（2026-12-07）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestSemesterCredits } from '../src/data/graduationPlanning.js';

const planning = (overrides = {}) => ({
  courseHistoryAvailable: true, totalRequired: 128, totalEarned: 80, remainingSemesters: 3, ...overrides,
});

test('剩餘學分平均到剩餘學期，無條件進位，範圍是平均值～平均值＋3', () => {
  assert.deepEqual(suggestSemesterCredits(planning()), {
    min: 16, max: 19, average: 16, remainingCredits: 48, remainingSemesters: 3, totalRequired: 128, totalEarned: 80,
  });
  assert.equal(suggestSemesterCredits(planning({ totalEarned: 81 })).average, 16);
  assert.equal(suggestSemesterCredits(planning({ totalEarned: 79 })).average, 17);
});

test('不低於年級下限、不超過 25', () => {
  const low = suggestSemesterCredits(planning({ totalEarned: 125, remainingSemesters: 1 }), { floor: 9 });
  assert.equal(low.min, 9);
  const high = suggestSemesterCredits(planning({ totalEarned: 0, remainingSemesters: 2 }));
  assert.deepEqual([high.min, high.max], [25, 25]);
});

test('缺修課紀錄、畢業總學分或剩餘學期時回 null', () => {
  assert.equal(suggestSemesterCredits(planning({ courseHistoryAvailable: false })), null);
  assert.equal(suggestSemesterCredits(planning({ totalRequired: null })), null);
  assert.equal(suggestSemesterCredits(planning({ remainingSemesters: null })), null);
});

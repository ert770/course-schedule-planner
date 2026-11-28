import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { applyPlanOverrides, planScheduleFor, withPlanOverride } from './planOverrides.js';

const course = (id, credits = 2) => ({ id, sectionId: id, credits });
const plans = [
  { id: 'personalized', schedule: [course(1), course(2)], unscheduledCourses: [], totalCredits: 4 },
  { id: 'personalized_easy', schedule: [course(3), course(4)], unscheduledCourses: [], totalCredits: 4 },
];

describe('PO 換課只改目前方案', () => {
  test('沒換過課時方案原樣回傳', () => {
    assert.equal(applyPlanOverrides(plans, new Map()), plans);
  });

  test('換過課的方案改用新課表並重算學分，其他方案不受影響', () => {
    const overrides = withPlanOverride(new Map(), 'personalized', [course(1), course(9, 3)]);
    const result = applyPlanOverrides(plans, overrides);
    assert.deepEqual(result[0].schedule.map(item => item.id), [1, 9]);
    assert.equal(result[0].totalCredits, 5);
    assert.equal(result[1], plans[1]);
  });

  test('切回換過課的方案時拿到換過的版本', () => {
    const overrides = withPlanOverride(new Map(), 'personalized', [course(1), course(9)]);
    assert.deepEqual(planScheduleFor(plans[0], overrides).map(item => item.id), [1, 9]);
    assert.deepEqual(planScheduleFor(plans[1], overrides).map(item => item.id), [3, 4]);
  });
});

// 換課只改目前這個方案（2026-11-28 使用者回報：用「備選」換課後切方案，換上的課跟著跑到每個方案）。
//
// overrides 是 Map<variantId, schedule>：某個方案被換過課之後的完整課表。
// 方案選單的門數與學分要照換過的課表算，畫面和選單才會一致。

const credits = courses => courses.reduce((sum, course) => sum + (Number(course?.credits) || 0), 0);

export function applyPlanOverrides(plans = [], overrides = new Map()) {
  if (!overrides || overrides.size === 0) return plans;
  return plans.map(plan => {
    const schedule = overrides.get(plan.id);
    if (!schedule) return plan;
    const unscheduledCourses = plan.unscheduledCourses ?? [];
    return {
      ...plan,
      schedule,
      totalCredits: credits([...schedule, ...unscheduledCourses]),
    };
  });
}

// 某方案要顯示的課表：換過課就用換過的版本，否則用排課結果。
export function planScheduleFor(plan, overrides = new Map()) {
  return overrides?.get(plan?.id) ?? plan?.schedule ?? [];
}

export function withPlanOverride(overrides, variantId, schedule) {
  const next = new Map(overrides ?? []);
  if (variantId) next.set(variantId, schedule);
  return next;
}

// 假設句不再用字詞擋下，交給模型依工具說明判斷（2026-12-05 使用者選做法 A）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareScheduleAction } from '../src/services/scheduleActionService.js';

const course = { id: 9, sectionId: 9, name: '商用日語', year: 114, semester: '下學期' };
const deps = {
  lookupCourses: async ids => new Map(ids.filter(id => id === 9).map(id => [id, course])),
  searchCourses: async () => [course],
  recordFeedback: async () => ({ success: true }),
};

test('句子有「如果」但其實是請求操作時照常執行', async () => {
  for (const userMessage of ['如果可以的話幫我關注商用日語', '假如有空的話幫我關注商用日語']) {
    const result = await prepareScheduleAction({ action: 'watch', courseQuery: '商用日語' }, { userMessage, planningContext: null }, deps);
    assert.equal(result.success, true, userMessage);
    assert.equal(result.scheduleAction.action, 'watch');
  }
});

import { replacementFiltersFrom } from '../src/services/scheduleActionService.js';

test('換課目標是描述（「一門系外課」）時列出替代候選讓使用者選（2026-12-05）', async () => {
  const current = { id: 1, sectionId: 1, name: '系統程式' };
  const candidate = { id: 2, sectionId: 2, name: '行為經濟學', instructor: '某老師', timeStr: '(四)07-09' };
  const seen = [];
  const result = await prepareScheduleAction(
    { action: 'swap', courseQuery: '系統程式', targetQuery: '一門星期四的系外課' },
    { planningContext: { currentCourses: [current] } },
    {
      lookupCourses: async ids => new Map(ids.map(id => [id, id === 1 ? current : candidate])),
      searchCourses: async () => [],
      recordFeedback: async () => ({}),
      findReplacements: async (sectionId, filters) => { seen.push({ sectionId, filters }); return { candidates: [candidate] }; },
    },
  );
  assert.deepEqual(seen, [{ sectionId: 1, filters: { category: '系外選修', dayOfWeek: 4 } }]);
  assert.equal(result.choice.field, 'targetSectionId');
  assert.equal(result.resolvedSectionId, 1);
  assert.match(result.message, /行為經濟學/);
  assert.deepEqual(replacementFiltersFrom('別的課'), {});
});

test('不能修的課也可以關注，並說明不能加選（2026-12-05）', async () => {
  const outside = { id: 7, sectionId: 7, name: '商用日語', department: '外文四合', year: 114, semester: '下學期' };
  const result = await prepareScheduleAction({ action: 'watch', courseQuery: '商用日語' }, { planningContext: null, studentScope: null }, {
    lookupCourses: async ids => new Map(ids.map(id => [id, outside])),
    searchCourses: async () => [],
    searchCatalog: async () => [outside],
    recordFeedback: async () => ({}),
  });
  assert.equal(result.success, true);
  assert.equal(result.scheduleAction.action, 'watch');
  assert.match(result.message, /不在你能修的範圍.*不能加選/);
});

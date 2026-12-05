import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { filterCatalogCourses, filterCategorizedCourses, filterCourses } from '../src/skills/courseQuery.js';
import { buildCourseQueryScope } from '../src/skills/courseScope.js';

const courses = [
  { id: 1, name: '甲班課程', department: '資訊三甲', category: '必修' },
  { id: 2, name: '乙班課程', department: '資訊三乙', category: '必修' },
  { id: 3, name: '合班課程', department: '資訊三合', category: '必修' },
  { id: 4, name: '二年級課程', department: '資訊二甲', category: '必修' },
  { id: 5, name: '其他系課程', department: '電機三甲', category: '必修' },
  { id: 6, name: '共同課程', department: '國文綜合班', category: '必修' },
];

describe('課程搜尋的班級範圍', () => {
  test('資訊三甲只取得本人班級與同年級合班', () => {
    const result = filterCourses(courses, {
      department: '資訊工程學系',
      gradeLevel: 3,
      className: '甲',
    });

    assert.deepEqual(result.map(course => course.id), [1, 3]);
  });

  test('年級與班別實際改變搜尋結果', () => {
    const gradeTwo = filterCourses(courses, {
      department: '資訊工程學系',
      gradeLevel: 2,
      className: '甲',
    });
    const gradeThreeB = filterCourses(courses, {
      department: '資訊工程學系',
      gradeLevel: 3,
      className: '乙',
    });

    assert.deepEqual(gradeTwo.map(course => course.id), [4]);
    assert.deepEqual(gradeThreeB.map(course => course.id), [2, 3]);
  });

  test('其他搜尋條件會在班級範圍內繼續收斂', () => {
    const result = filterCourses(courses, {
      department: '資訊工程學系',
      gradeLevel: 3,
      className: '甲',
      keyword: '合班',
    });

    assert.deepEqual(result.map(course => course.id), [3]);
  });
});

describe('多時段課程搜尋', () => {
  const timedCourses = [
    {
      id: 201,
      name: '跨日課程',
      timeBlocks: [
        { dayOfWeek: 1, startPeriod: 2, endPeriod: 3 },
        { dayOfWeek: 3, startPeriod: 7, endPeriod: 8 },
      ],
      // 舊欄位只保留第一個區塊，測試必須證明搜尋不再只看這裡。
      dayOfWeek: 1,
      startPeriod: 2,
      endPeriod: 3,
    },
    {
      id: 202,
      name: '單日時段',
      timeBlocks: [{ dayOfWeek: 3, startPeriod: 2, endPeriod: 3 }],
      dayOfWeek: 3,
      startPeriod: 2,
      endPeriod: 3,
    },
    { id: 203, name: '時間未定' },
  ];

  test('星期條件可命中第二個 time block', () => {
    assert.deepEqual(filterCourses(timedCourses, { dayOfWeek: 3 }).map(course => course.id), [201, 202]);
  });

  test('星期與節次必須命中同一個 time block', () => {
    assert.deepEqual(
      filterCourses(timedCourses, { dayOfWeek: 3, period: 7 }).map(course => course.id),
      [201]
    );
    assert.deepEqual(
      filterCourses(timedCourses, { dayOfWeek: 1, period: 7 }).map(course => course.id),
      []
    );
  });

  test('有時段篩選時不回傳時間未定課程', () => {
    assert.equal(filterCourses(timedCourses, { period: 2 }).some(course => course.id === 203), false);
  });
});

const categorizedCourses = [
  { id: 11, name: '計算機演算法', catalogCourseCode: 'IECS3002', department: '資訊三乙', category: '必修' },
  { id: 12, name: '人工智慧導論', catalogCourseCode: 'IECS3059', department: '資訊三合', category: '選修' },
  { id: 13, name: '嵌入式系統', catalogCourseCode: 'IECS3048', department: '資訊三合', category: '選修' },
  { id: 14, name: '財務報表分析', catalogCourseCode: 'ACCT3001', department: '會計三甲', category: '選修' },
  { id: 15, name: '他系必修', catalogCourseCode: 'ACCT3002', department: '會計三甲', category: '必修' },
  { id: 16, name: '共同選修', catalogCourseCode: 'GE001', department: '核心必修綜合班', category: '選修' },
  { id: 17, name: '碩士選修', catalogCourseCode: 'ACCT6001', department: '會計碩一', category: '選修' },
  { id: 18, name: '幸福水臺灣', catalogCourseCode: 'GEG1037', department: '全球氣候變遷與永續發展', category: '選修', year: 114, semester: '下學期' },
  { id: 19, name: '台灣考古學與原住民', catalogCourseCode: 'HSS1007', department: '文學與文化創意學分學程', category: '選修', year: 114, semester: '下學期' },
  { id: 20, name: '看似通識但沒有正式分類', catalogCourseCode: 'GEFAKE1001', department: '核心必修綜合班', category: '選修', year: 114, semester: '下學期' },
];

const studentScope = buildCourseQueryScope({
  department: '資訊工程學系',
  gradeLevel: 3,
  className: '乙',
});

const termMixedCourses = [
  { id: 101, name: '本學期資料結構', department: '資訊三乙', category: '必修', year: 114, semester: '下學期' },
  { id: 102, name: '舊學期資料結構', department: '資訊三乙', category: '必修', year: 113, semester: '上學期' },
  { id: 103, name: '未標註學期的選修', department: '資訊三乙', category: '選修' },
];

describe('全校課程目錄搜尋', () => {
  test('不要求個人班級，回傳各系目前學期的課程', () => {
    const result = filterCatalogCourses(categorizedCourses);

    assert.ok(result.some(course => course.id === 11), '本人系所課程要保留');
    assert.ok(result.some(course => course.id === 14), '其他系所課程要保留');
    assert.ok(result.some(course => course.id === 18), '通識課程要保留');
    assert.ok(result.every(course => course.term.isActiveTerm));
  });

  test('通識篩選使用官方分類，核心／一般選修拒絕使用全校範圍猜測', () => {
    const genEd = filterCatalogCourses(categorizedCourses, { category: '通識' });
    assert.ok(genEd.length > 0);
    assert.ok(genEd.every(course => course.category === '通識'));

    assert.throws(
      () => filterCatalogCourses(categorizedCourses, { category: '核心選修' }),
      error => error.code === 'STUDENT_SCOPE_REQUIRED'
    );
    assert.throws(
      () => filterCatalogCourses(categorizedCourses, { category: '一般選修' }),
      error => error.code === 'STUDENT_SCOPE_REQUIRED'
    );
  });

  test('仍套用學期和共用搜尋條件', () => {
    const result = filterCatalogCourses(termMixedCourses, { keyword: '資料結構' });
    assert.deepEqual(result.map(course => course.id), [101]);
  });
});

describe('#12A 先分類再搜尋', () => {
  test('未指定分類時維持 F7，只回本人班級與合班', () => {
    const result = filterCategorizedCourses(categorizedCourses, {}, studentScope);
    assert.deepEqual(result.map(course => course.id), [11, 12, 13]);
  });

  test('#20 每門候選課都帶有 term 與 scopeReason', () => {
    const result = filterCategorizedCourses(categorizedCourses, {}, studentScope);
    for (const course of result) {
      assert.equal(typeof course.term, 'object');
      assert.equal(typeof course.term.isActiveTerm, 'boolean');
      assert.equal(typeof course.scopeReason, 'string');
      assert.ok(course.scopeReason.length > 0);
    }
  });

  test('核心選修由 MySQL 選修解析後才進行篩選', () => {
    const [course] = filterCategorizedCourses(
      categorizedCourses,
      { category: '核心選修' },
      studentScope
    );

    assert.equal(course.id, 12);
    assert.equal(course.category, '核心選修');
    assert.equal(course.sourceCategory, '選修');
    assert.equal(course.classificationSource, 'cs_curriculum');
  });

  test('資工科目表的非核心課程解析為一般選修', () => {
    const result = filterCategorizedCourses(
      categorizedCourses,
      { category: '一般選修' },
      studentScope
    );
    assert.deepEqual(result.map(course => course.id), [13]);
  });

  test('只有明確搜尋系外選修時才擴展到其他系所', () => {
    const result = filterCategorizedCourses(
      categorizedCourses,
      { category: '系外選修' },
      studentScope
    );

    assert.deepEqual(result.map(course => course.id), [14]);
    assert.equal(result[0].outsideElective.needsOfficeConfirmation, true);
    // #20：認列結果算出來後，scopeReason 要被精修文字覆寫，不是留著
    // annotateCourseCategory() 給的系外選修預設文字。
    assert.match(result[0].scopeReason, /惟依規定仍須向系辦公室確認/);
  });

  test('系外選修不得混入與學生不同學制的碩士課程', () => {
    const result = filterCategorizedCourses(
      categorizedCourses,
      { category: '系外選修' },
      studentScope
    );
    assert.equal(result.some(course => course.id === 17), false);
  });

  test('通識搜尋會跨班級回傳直接領域課與官方認抵課', () => {
    const result = filterCategorizedCourses(
      categorizedCourses,
      { category: '通識' },
      studentScope
    );

    assert.deepEqual(result.map(course => course.id), [18, 19]);
    assert.equal(result[0].generalEducationDomain, '全球氣候變遷與永續發展');
    assert.equal(result[0].classificationSource, 'general_education_department');
    assert.equal(result[1].generalEducationDomain, '世界格局與歷史地理視野');
    assert.equal(result[1].classificationSource, 'general_education_recognition');
    // #13C／#13D（2026-09-18）：通識領域班級不限年級、學分學程不需報名，皆為 eligible。
    assert.equal(result[0].eligibility, 'eligible');
    assert.equal(result[0].classKind, 'commonCurriculum');
    assert.match(result[0].eligibilityReason, /任何學生皆可修/);
    assert.equal(result[1].eligibility, 'eligible');
    assert.equal(result[1].classKind, 'creditProgram');
  });

  test('#13C 排課候選池：同系他年級選修與可修的 B～F 班級納入，不可修的排除', () => {
    const courses = [
      ...categorizedCourses,
      { id: 30, name: 'Web程式設計', catalogCourseCode: 'IECS2072', department: '資訊二合', category: '選修', gradeLevel: 2 },
      { id: 31, name: '他年級必修', catalogCourseCode: 'IECS2001', department: '資訊二甲', category: '必修', gradeLevel: 2 },
      { id: 32, name: '資電學院選修', catalogCourseCode: 'EECS0001', department: '資電學院綜合班', category: '選修' },
      { id: 33, name: '商學院選修', catalogCourseCode: 'BUS0001', department: '商學院綜合班', category: '選修' },
      { id: 34, name: '外系他年級選修', catalogCourseCode: 'ACCT2001', department: '會計二甲', category: '選修', gradeLevel: 2 },
    ];
    const ids = options => filterCategorizedCourses(courses, {}, studentScope, options).map(course => course.id);

    const pool = ids({ includeGeneralEducation: true, schedulingPool: true });
    assert.ok(pool.includes(30), '同系他年級選修要納入');
    assert.ok(!pool.includes(31), '同系他年級必修不納入');
    assert.ok(pool.includes(32), '本學院綜合班要納入');
    assert.ok(!pool.includes(33), '別的學院綜合班不納入');
    assert.ok(!pool.includes(34), '外系他年級選修不納入');
    assert.ok(pool.includes(19), '學分學程要納入');
    assert.ok(!pool.includes(16) && !pool.includes(20), '核心必修綜合班限一、二年級，三年級不納入');

    // 一般搜尋（不帶 schedulingPool）維持原本的本班範圍。
    const ordinary = ids({});
    assert.ok(!ordinary.includes(30) && !ordinary.includes(32));
  });

  test('排課候選池納入同學制的系外選修；外系必修、其他學制與他年級的不納入', () => {
    const courses = [
      ...categorizedCourses,
      { id: 40, name: '投資學', catalogCourseCode: 'FIN3001', department: '財金三甲', category: '選修', gradeLevel: 3 },
      { id: 41, name: '行銷管理', catalogCourseCode: 'MKT3001', department: '行銷三甲', category: '選修', gradeLevel: 0 },
      { id: 42, name: '外系必修', catalogCourseCode: 'FIN3002', department: '財金三甲', category: '必修', gradeLevel: 3 },
      { id: 43, name: '碩班選修', catalogCourseCode: 'FIN6001', department: '財金碩一', category: '選修', gradeLevel: 0 },
      { id: 44, name: '外系他年級選修', catalogCourseCode: 'ACCT2001', department: '會計二甲', category: '選修', gradeLevel: 2 },
    ];
    const ids = options => filterCategorizedCourses(courses, {}, studentScope, options).map(course => course.id);

    const pool = ids({ includeGeneralEducation: true, schedulingPool: true });
    assert.ok(pool.includes(40), '同年級的系外選修要納入');
    assert.ok(pool.includes(41), '全年級可修的系外選修要納入');
    assert.ok(!pool.includes(42), '外系必修不納入');
    assert.ok(!pool.includes(43), '其他學制的課不納入');
    assert.ok(!pool.includes(44), '外系他年級選修不納入');

    // 候選池裡的系外選修帶著分類與認列結果，scheduler 才能放進系外配額並決定是否剔除。
    const investing = filterCategorizedCourses(
      courses, {}, studentScope, { includeGeneralEducation: true, schedulingPool: true }
    ).find(course => course.id === 40);
    assert.equal(investing.category, '系外選修');
    assert.equal(investing.outsideElective.checked, true);

    // 一般搜尋不帶 schedulingPool：沒有指定系外選修分類時仍看不到外系課。
    assert.ok(!ids({}).includes(40) && !ids({}).includes(41));
  });

  test('排課候選可在本人班級課程之外納入通識，普通搜尋仍維持 F7', () => {
    const ordinary = filterCategorizedCourses(categorizedCourses, {}, studentScope);
    const scheduling = filterCategorizedCourses(
      categorizedCourses,
      {},
      studentScope,
      { includeGeneralEducation: true }
    );

    assert.equal(ordinary.some(course => course.category === '通識'), false);
    assert.deepEqual(
      scheduling.filter(course => course.category === '通識').map(course => course.id),
      [18, 19]
    );
  });

  test('三個學生範圍欄位不完整時不得退回廣泛搜尋', () => {
    const incompleteScope = buildCourseQueryScope({ department: '資訊工程學系', gradeLevel: 3 });
    assert.throws(
      () => filterCategorizedCourses(categorizedCourses, {}, incompleteScope),
      error => error.code === 'CLASS_NAME_REQUIRED'
    );
  });
});

describe('#20 active term 過濾（courseQuery 無條件過濾，無「明確指定」豁免）', () => {
  test('非本學期課程即使其他篩選條件都符合也不出現在搜尋結果', () => {
    const result = filterCategorizedCourses(termMixedCourses, {}, studentScope);
    assert.deepEqual(result.map(course => course.id), [101, 103]);
  });

  test('未標註學年學期的課程視為本學期，不受影響', () => {
    const result = filterCategorizedCourses(termMixedCourses, {}, studentScope);
    const untagged = result.find(course => course.id === 103);
    assert.equal(untagged.term.isActiveTerm, true);
  });
});

describe('Agent 查課的範圍與欄位（2026-12-05）', () => {
  const term = { year: 114, semester: '下學期' };
  const agentCourses = [
    { id: 301, name: '本班選修', catalogCourseCode: 'IECS3101', department: '資訊三乙', category: '選修', ...term,
      location: '資電234', ragTag: ['機器學習', '深度學習'], prerequisites: '程式設計', assessmentSummary: '作業 40%、期末專題 60%',
      hasMidterm: false, hasFinalExam: true, hasTeamwork: true, hasPresentation: false, isEnglishTaught: false,
      credits: 3, timeBlocks: [{ dayOfWeek: 3, startPeriod: 6, endPeriod: 8 }] },
    { id: 302, name: '西班牙文(一)', catalogCourseCode: 'SPAN1001', department: '應用外語選修', category: '選修', ...term,
      location: '人言201', hasMidterm: true, hasFinalExam: true, hasTeamwork: false, hasPresentation: true, isEnglishTaught: false,
      credits: 2, timeBlocks: [{ dayOfWeek: 1, startPeriod: 3, endPeriod: 4 }],
      reviewFacets: { reviewCount: 3, avgSweetness: 4.2, avgCoolness: 3.8, avgDifficulty: 2.1, avgRecommend: 4.5, summaries: ['老師很好'], keywords: ['輕鬆'] } },
    { id: 303, name: '會計學選修', catalogCourseCode: 'ACCT3101', department: '會計三甲', category: '選修', ...term,
      credits: 3, timeBlocks: [{ dayOfWeek: 2, startPeriod: 1, endPeriod: 2 }] },
  ];
  const pool = filters => filterCategorizedCourses(agentCourses, filters, studentScope, {
    includeGeneralEducation: true, schedulingPool: true, matchReviews: true,
  }).map(course => course.id);

  test('排課範圍沒指定分類時包含全校性選修班級（應用外語選修）', () => {
    assert.ok(pool({}).includes(302));
    assert.ok(pool({ keyword: '西班牙文' }).includes(302));
  });

  test('排課範圍的系外選修也收全校性選修班級並附提醒；學生查課頁範圍不變', () => {
    const outside = filterCategorizedCourses(agentCourses, { category: '系外選修' }, studentScope, { schedulingPool: true });
    const spanish = outside.find(course => course.id === 302);
    assert.ok(spanish);
    assert.match(spanish.scopeReason, /全校性選修/u);
    const studentPage = filterCategorizedCourses(agentCourses, { category: '系外選修' }, studentScope);
    assert.equal(studentPage.some(course => course.id === 302), false);
  });

  test('關鍵字比對教室、主題標籤、先修、評分方式與評價', () => {
    assert.deepEqual(pool({ keyword: '資電' }), [301]);
    assert.deepEqual(pool({ keyword: '深度學習' }), [301]);
    assert.deepEqual(pool({ keyword: '期末專題' }), [301]);
    assert.deepEqual(pool({ keyword: '老師很好' }), [302]);
    assert.deepEqual(pool({ keyword: '輕鬆' }), [302]);
  });

  test('keyword 空白分詞為 AND，keywords 為 OR', () => {
    assert.deepEqual(pool({ keyword: '機器 深度' }), [301]);
    assert.deepEqual(pool({ keyword: '機器 西班牙' }), []);
    assert.deepEqual(pool({ keywords: ['西班牙文', '機器學習'] }).sort(), [301, 302]);
  });

  test('文字欄位單獨篩選', () => {
    assert.deepEqual(pool({ offeringClass: '應用外語' }), [302]);
    assert.deepEqual(pool({ location: '人言' }), [302]);
    assert.deepEqual(pool({ tag: '機器學習' }), [301]);
    assert.deepEqual(pool({ prerequisite: '程式' }), [301]);
    assert.deepEqual(pool({ assessment: '作業' }), [301]);
  });

  test('數值、是／否與評價分數篩選', () => {
    assert.deepEqual(pool({ credits: 2 }), [302]);
    assert.deepEqual(pool({ startPeriodFrom: 6 }), [301]);
    assert.deepEqual(pool({ endPeriodTo: 4, dayOfWeek: 1 }), [302]);
    assert.deepEqual(pool({ targetGrade: 3 }).includes(301), true);
    assert.deepEqual(pool({ hasMidterm: false }), [301]);
    assert.deepEqual(pool({ hasTeamwork: false }), [302]);
    assert.deepEqual(pool({ hasPresentation: true }), [302]);
    assert.deepEqual(pool({ minSweetness: 4 }), [302]);
    assert.deepEqual(pool({ maxDifficulty: 2 }), []);
    assert.deepEqual(pool({ minCoolness: 3.5, minReviewCount: 3 }), [302]);
  });

  test('code 比對課號與選課代碼，不分大小寫', () => {
    assert.deepEqual(pool({ code: 'span1001' }), [302]);
  });
});

test('教室篩選：大樓全名對到教室簡稱（2026-12-05）', async () => {
  const { matchesLocation } = await import('../src/skills/courseQuery.js');
  assert.equal(matchesLocation('人403', '人言大樓'), true);
  assert.equal(matchesLocation('資電107', '資電大樓'), true);
  assert.equal(matchesLocation('圖B01', '圖書館'), true);
  assert.equal(matchesLocation('待排,學', '學思樓'), true);
  assert.equal(matchesLocation('忠308', '人言大樓'), false);
  assert.equal(matchesLocation('工319（電腦實習室）', '電腦實習'), true);
});

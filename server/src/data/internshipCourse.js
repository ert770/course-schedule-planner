// 需另外申請、媒合的職場實習課（校外實習、企業實習、專業實習、海外實習、實習輔導…）。
// 2026-11 試用問卷 6 人中有 3 人指出「推薦了別系實習」「實習課不應直接加選」：這些課不是選課就能修，
// 而且多為各系自己的學生才能申請，所以系統**不主動推薦**；學生自己指定、手動加入或搜尋不受影響。
//
// 不算在內：
//   - 必修（正課搭配的實習、實驗）與課號以 P 結尾的搭配實習（roadmap #15 由正課帶入）；
//   - 「專業實習導論」「產業實習導論」這類在校內上課的導論；
//   - 「電磁相容實習」「紡紗工程實習」這類校內實作課。
const WORKPLACE_PATTERN = /(?:企業|專業|校外|產業|深度|職場|海外)[^()（）]*(?:實習|見習)|實習輔導/u;
// 名稱看不出來、但學分明顯是整學期實習的課（例如 9 學分的「運輸物流實習(二)」）。
const FULL_TERM_INTERNSHIP_CREDITS = 6;

export const INTERNSHIP_EXCLUSION_REASON = '校外或企業實習須另外申請，系統不主動推薦';

export function isApplicationInternship(course) {
  if (!course) return false;
  const name = String(course.name ?? course.courseName ?? '').trim();
  if (!/實習|見習/u.test(name) || /導論$/u.test(name)) return false;
  if (course.category === '必修' || course.type === '必修') return false;
  if (String(course.catalogCourseCode ?? course.courseCode ?? '').trim().toUpperCase().endsWith('P')) return false;
  return WORKPLACE_PATTERN.test(name) || Number(course.credits) >= FULL_TERM_INTERNSHIP_CREDITS;
}

// 設定頁「想接觸的課程主題」選單的設定。
//
// 這些是**需要人審核**的決定，不是可以從資料推導的事實，所以集中放在這裡、一眼看得到，
// 不散落在邏輯裡。改動前先看對應的註解。

// 三組選單。`level` 是這一組用哪一層標籤類別：本系用子類別（大類別太粗：資工的本系課幾乎全落在
// 「資訊與計算」一個大類別），通識與系外用大類別。
export const INTEREST_MENU_GROUPS = Object.freeze([
  { key: 'department', label: '本系', level: 'sub' },
  { key: 'generalEducation', label: '通識', level: 'main' },
  { key: 'outside', label: '系外（不含理工類學院）', level: 'main' },
]);

// 每一組最多顯示幾個選項，依課程數由多到少。
export const MENU_OPTION_LIMIT = 8;

// ── 追問（follow-up）──────────────────────────────────────────────────────────
// 追問時每個分類最多給 GPT 看幾個候選標籤（依課程數排序後取前 N 個）。
export const FOLLOWUP_CANDIDATE_LIMIT = 20;
// 學生實際看到的選項數（依 GPT 的排序取前 N 個）；學生以前選過、仍然有效的標籤不受這個上限限制。
export const FOLLOWUP_DISPLAY_LIMIT = 12;
// 一次請求最多追問幾個分類。
export const FOLLOWUP_MAX_CATEGORIES = 6;
// 呼叫 OpenAI 的逾時；超過就改用固定問句，不擋住保存。
export const FOLLOWUP_GPT_TIMEOUT_MS = 12_000;
// 同一個分類、同一份候選標籤的題目在伺服器記憶體快取多久（所有使用者共用，不含任何個人資料）。
export const FOLLOWUP_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
// 每位使用者每分鐘最多幾次追問請求。
export const FOLLOWUP_REQUESTS_PER_MINUTE = 6;
// GPT 寫的問題超過這個長度（或含網址）就視為不可用，改用固定問句。
export const FOLLOWUP_QUESTION_MAX_LENGTH = 80;

// ── 課程主題問答 v1（ADR-027）─────────────────────────────────────────────────
// 每題一次顯示幾個方向（A／B／C），細項追問也一樣。
export const QUESTIONNAIRE_BATCH_SIZE = 3;
// 一次列出全部方向（可捲動清單，2026-11-28 使用者要求拿掉「換一組」）時的上限。
export const QUESTIONNAIRE_ALL_OPTIONS_LIMIT = 30;
// 送給語言模型描述一個方向時，附幾個代表標籤名稱。
export const QUESTIONNAIRE_TOPIC_LABELS_PER_DIRECTION = 4;
// 每個方向底下列出幾個代表主題給使用者看（使用者 2026-11-22 要求「分類下列 4～6 個主題」）。只是說明，不會被選進 tagIds。
export const QUESTIONNAIRE_TOPICS_SHOWN_PER_DIRECTION = 6;
// 語言模型改寫的短標題、一句說明的長度上限；超過就整批退回固定文案。
export const QUESTIONNAIRE_TITLE_MAX_LENGTH = 24;
export const QUESTIONNAIRE_DESCRIPTION_MAX_LENGTH = 60;
// 每位使用者每分鐘最多幾次出題請求。逐題作答、換一組、上一題都會打一次，比舊追問（一次全部）頻繁。
export const QUESTIONNAIRE_REQUESTS_PER_MINUTE = 30;
// 請求裡「已看過的選項」「已選方向」等清單的長度上限（防止過大的請求）。
export const QUESTIONNAIRE_MAX_LIST_LENGTH = 60;

// 這兩個大類別描述的是「課程怎麼上」而不是「主題」，不當選項。
export const EXCLUDED_MAIN_CATEGORY_NAMES = Object.freeze([
  '學習階段與課程情境',
  '課程活動與評量',
]);

// ── 直接確認（direct）白名單 ──────────────────────────────────────────────
//
// 勾選這些本系子類別時不追問，直接把底下「候選池裡實際命中、可計分」的標籤展開，顯示給學生確認。
//
// **為什麼是白名單，不是「標籤數 ≤ N」**：2026-11-20 的盤點顯示小不等於一致。
// 「資訊安全與隱私」（資訊安全、數據保護、Cryptography、對稱加密、數位簽章、資通安全）確實
// 一致；但「人力資源與營運」（網路管理、企業資源規劃、商業法）、「經濟金融」（電子商務、案例分析、
// 邏輯思考）、「航太與製造」（資訊工程、製造業、工業自動化）標籤數都不多，內容卻混雜。
// 要加入新的項目，必須先看過它在候選池裡實際展開的標籤。
export const DIRECT_SUBCATEGORIES = Object.freeze([
  { mainCategory: '資訊與計算', subcategory: '資訊安全與隱私' },
]);

// ── 本系選單的隱藏清單（待使用者審核）─────────────────────────────────────────
//
// 目錄的子類別名稱常常對不到實際內容：這些子類別在候選池裡命中的標籤混雜，列成選項只會讓學生選到
// 看不懂的東西。依系所分開——同一個子類別在不同系所對到的課完全不同（資工的「人力資源與營運」是網路管理、
// 企業資源規劃，企管的同名子類別卻是行銷、消費者行為），所以不在這裡列出的系所一律不隱藏。
//
// 鍵是 `大類別/子類別`。同一組「池內標籤集合」相同的重複子類別會先併成一個選項，**只有當這組裡的
// 每一個成員都在清單內才隱藏**：只要有一個成員不在清單內，代表這個標籤集合同時也屬於別的、沒被標為雜訊
// 的子類別，就不能隱藏。
//
// 2026-11-20 盤點（資工三年級）：
//   - 人力資源與營運（網路管理、企業資源規劃、商業法、商業模式、資產管理）與併進來的「企業」「行銷」。
//   - 航太與製造（資訊工程、製造業、工業自動化）與併進來的「土木」「化工」「機械」「材料」「建設」。
export const HIDDEN_SUBCATEGORIES = Object.freeze({
  資訊工程學系: Object.freeze([
    '商業與管理/人力資源與營運',
    '商業與管理/企業',
    '商業與管理/行銷',
    '工程與製造/航太與製造',
    '工程與製造/土木',
    '工程與製造/化工',
    '工程與製造/機械',
    '工程與製造/材料',
    '工程與製造/建設',
  ]),
});

// 即使在白名單裡，展開的標籤超過這個數量就退回追問（目錄更版後內容可能變了，不能盲目展開）。
export const DIRECT_MAX_TAGS = 12;

// ── 人工策畫的直接確認選項（ADR-026）──────────────────────────────────────────
//
// 目錄的子類別無法表達的主題，改用人工列出的標籤清單。目前只有資工系的「人工智慧」：
//   - 目錄的「AI」子類別與「程式」「資料與資訊系統」標籤清單完全相同（各 137 個），已被併進
//     「資訊與計算：資訊科技、軟體開發、資訊安全 等」，選單上看不到 AI。
//   - 《人工智慧導論》帶的「人工智慧」「機器學習」在全校超過 2% 的課出現（too_common），既不能選也不計分，
//     這門課可計分的標籤只剩資料科學、金融科技、醫療科技，選了深度學習也加不到它。
//
// `tagNames` 是標準標籤名稱。其中屬於 too_common 的標籤（人工智慧、機器學習）**只有從這裡被明確選擇時**
// 才建立先驗並計分；行為學習仍然不學這些標籤（見 `curatedInterestOptions.js`）。
// `id` 不用目錄 ID，避免與併進「AI」子類別的那個選項撞在同一個 (group, categoryId)；
// 對應的目錄分類由 `mainCategory`／`subcategory` 指定，`categoryInterests` 記成那個子類別。
export const CURATED_DIRECT_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'curated_ai',
    name: '人工智慧',
    departments: Object.freeze(['資訊工程學系']),
    mainCategory: '資訊與計算',
    subcategory: 'AI',
    tagNames: Object.freeze(['人工智慧', '機器學習', '深度學習', '生成式AI', '自然語言處理', '語言模型', '電腦視覺']),
  }),
]);

// ── 系外選單的理工排除 ──────────────────────────────────────────────────────
//
// 系外選單與追問不推理工類學院的課。只適用系外組；排除的是**選單與追問**，不是排課計分：
// S_tag 依全域標籤配對，所以理工系外課仍可能因共享標籤被加分（盤點量測：每個類別只波及 1～7 門，
// 已知限制，驗收時量測並寫進報告）。
//
// `COLLEGE_DEPARTMENTS` 只涵蓋 27 個系所，這裡另外明列對照表沒有、但屬理工的單位。
// 不修改 `COLLEGE_DEPARTMENTS` 本身：它也用於學院綜合班的修課資格判定。
export const STEM_COLLEGES = Object.freeze(['資訊電機學院', '工程與科學學院', '建設學院']);

export const STEM_EXTRA_UNITS = Object.freeze([
  '環境工程與科學學系',
  '航太與系統工程學系',
  '人工智慧技術與應用學士學位學程',
  '應用數學系', // 使用者 2026-11-20 決定排除
  '創能學院綜合班', // 使用者 2026-11-20 決定排除
]);

// 候選池快取：重建一次約 2 秒，選單與保存驗證共用。
export const POOL_CACHE_TTL_MS = 10 * 60 * 1000;
export const POOL_CACHE_MAX_ENTRIES = 200;

export default {
  INTEREST_MENU_GROUPS,
  MENU_OPTION_LIMIT,
  FOLLOWUP_CANDIDATE_LIMIT,
  FOLLOWUP_DISPLAY_LIMIT,
  FOLLOWUP_MAX_CATEGORIES,
  FOLLOWUP_GPT_TIMEOUT_MS,
  FOLLOWUP_CACHE_TTL_MS,
  FOLLOWUP_REQUESTS_PER_MINUTE,
  FOLLOWUP_QUESTION_MAX_LENGTH,
  QUESTIONNAIRE_BATCH_SIZE,
  QUESTIONNAIRE_ALL_OPTIONS_LIMIT,
  QUESTIONNAIRE_TOPIC_LABELS_PER_DIRECTION,
  QUESTIONNAIRE_TOPICS_SHOWN_PER_DIRECTION,
  QUESTIONNAIRE_TITLE_MAX_LENGTH,
  QUESTIONNAIRE_DESCRIPTION_MAX_LENGTH,
  QUESTIONNAIRE_REQUESTS_PER_MINUTE,
  QUESTIONNAIRE_MAX_LIST_LENGTH,
  EXCLUDED_MAIN_CATEGORY_NAMES,
  DIRECT_SUBCATEGORIES,
  DIRECT_MAX_TAGS,
  CURATED_DIRECT_OPTIONS,
  HIDDEN_SUBCATEGORIES,
  STEM_COLLEGES,
  STEM_EXTRA_UNITS,
  POOL_CACHE_TTL_MS,
  POOL_CACHE_MAX_ENTRIES,
};

import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';

// 解析指令參數：--dry-run, --half=1|2, --limit=N, --codes=A,B,C, --concurrency=5
const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [k, v] = arg.replace(/^--/, '').split('=');
    return [k, v ?? true];
  })
);

const DRY_RUN = Boolean(args['dry-run']);
const HALF = args.half ? Number(args.half) : null;
const LIMIT = args.limit ? Number(args.limit) : null;
const CONCURRENCY = args.concurrency ? Number(args.concurrency) : 5;
const TARGET_CODES = args.codes ? new Set(args.codes.split(',').map((s) => s.trim()).filter(Boolean)) : null;

// 正確載入標準標籤庫與同義詞表
const catalogPath = path.resolve('server/src/data/interestTagCatalog.json');
const aliasPath = path.resolve('server/src/data/interestTagAliases.json');
const catalogData = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
const aliasData = fs.existsSync(aliasPath) ? JSON.parse(fs.readFileSync(aliasPath, 'utf8')) : {};

const normalizeKey = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, '');

// canonicalByNorm: normalizedName -> 官方標準名稱 (name)
const canonicalByNorm = new Map();
if (Array.isArray(catalogData.canonicalTags)) {
  for (const t of catalogData.canonicalTags) {
    if (t?.name) {
      canonicalByNorm.set(normalizeKey(t.name), t.name);
      if (t.normalizedName) canonicalByNorm.set(normalizeKey(t.normalizedName), t.name);
    }
  }
}

// aliasByNorm: normalizedAlias -> 官方標準名稱
const aliasByNorm = new Map();
if (aliasData?.aliases && typeof aliasData.aliases === 'object') {
  for (const [alias, target] of Object.entries(aliasData.aliases)) {
    aliasByNorm.set(normalizeKey(alias), target);
  }
}

function normalizeTagList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((s) => String(s).trim()).filter(Boolean);
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((s) => String(s).trim()).filter(Boolean) : [];
  } catch {
    return String(raw).split(/[,，、]/).map((s) => s.trim()).filter(Boolean);
  }
}

function mapCanonicalTags(tags) {
  const matched = new Set();
  for (const rawTag of tags) {
    const key = normalizeKey(rawTag);
    const aliased = aliasByNorm.get(key) || rawTag;
    const canonical = canonicalByNorm.get(normalizeKey(aliased));
    if (canonical) matched.add(canonical);
  }
  return Array.from(matched);
}

function escapeCsv(val) {
  const s = String(val ?? '');
  return `"${s.replaceAll('"', '""')}"`;
}

async function generateTagsWithOpenAI(courseCode, syllabusText) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('缺少 OPENAI_API_KEY，請確認 server/.env');

  const prompt = `你是大學課程標籤分類專家。請根據以下課程大綱，產出 5 到 8 個精準的課程主題標籤（rag_tag）。
規則：
1. 風格參考範例：["機器學習", "圖像處理", "物件偵測", "人機互動", "自動化"] 或 ["Unity", "C#", "VR", "互動設計", "建築設計"]。
2. 優先使用具體的學科領域、專業技術名詞或核心主題（繁體中文為主，常見英文縮寫如 Python, AI, VR, SQL, IFRS 可保留英文）。
3. 嚴格禁止出現非主題的泛用詞（例如：專業課程、實作、概論、測驗與檢討、習題演算、職場準備、問題解決能力、跨領域能力、溝通技巧、實務應用）。
4. 只回傳純 JSON 陣列（例如 ["標籤1", "標籤2"]），不要有任何其他文字或 Markdown 標記。

課號：${courseCode}
課綱內容：
${syllabusText.slice(0, 2500)}`;

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      temperature: 0.2,
      messages: [{ role: 'user', content: prompt }]
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenAI API 失敗 (${res.status}): ${errText}`);
  }
  const data = await res.json();
  const content = data.choices?.[0]?.message?.content?.trim() || '[]';
  const cleaned = content.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  return normalizeTagList(cleaned);
}

async function main() {
  const pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { ca: fs.readFileSync(path.resolve('server', process.env.DB_SSL_CA_PATH)) },
    connectionLimit: CONCURRENCY + 2
  });

  console.log(`已連線 Aiven MySQL（純唯讀模式，標準標籤庫共 ${canonicalByNorm.size} 筆，同義詞共 ${aliasByNorm.size} 筆）...`);

  // 1. 透過 Courses.subid3 讀取 114-2 既有 rag_tag
  const [secRows] = await pool.query(`
    SELECT cs.section_id, c.subid3, c.name AS course_name, cs.year, cs.semester, cs.rag_tag
    FROM Course_Sections cs
    JOIN Courses c ON cs.course_id = c.course_id
    WHERE cs.rag_tag IS NOT NULL AND LENGTH(cs.rag_tag) > 0
      AND c.subid3 IS NOT NULL AND LENGTH(c.subid3) > 0
  `);

  const ref114_2 = new Map();
  for (const r of secRows) {
    const tags = normalizeTagList(r.rag_tag);
    if (tags.length === 0) continue;
    const code = String(r.subid3).trim();
    if (!ref114_2.has(code)) ref114_2.set(code, []);
    ref114_2.get(code).push({
      section_id: r.section_id,
      course_name: r.course_name,
      term: `${r.year}-${r.semester}`,
      tags
    });
  }

  // 2. 輕量盤點 113-1 ~ 114-1 歷年課綱
  const [sylMeta] = await pool.query(`
    SELECT source_key, academic_year, semester, course_code,
           LENGTH(COALESCE(syllabus_text, syllabus_content, '')) AS text_len
    FROM Course_Syllabi
    WHERE course_code IS NOT NULL AND LENGTH(course_code) > 0
      AND (
        (academic_year = 114 AND semester = 1)
        OR (academic_year = 113 AND semester IN (1, 2))
      )
    ORDER BY academic_year DESC, semester DESC
  `);

  const byCourseCode = new Map();
  for (const r of sylMeta) {
    const code = String(r.course_code).trim();
    if (TARGET_CODES && !TARGET_CODES.has(code)) continue;
    if (!byCourseCode.has(code)) {
      byCourseCode.set(code, r);
    } else if (byCourseCode.get(code).text_len === 0 && r.text_len > 0) {
      byCourseCode.set(code, r);
    }
  }

  let courses = Array.from(byCourseCode.values()).sort((a, b) => a.course_code.localeCompare(b.course_code));
  const totalUnique = courses.length;

  if (HALF === 1 || HALF === 2) {
    const mid = Math.ceil(courses.length / 2);
    courses = HALF === 1 ? courses.slice(0, mid) : courses.slice(mid);
    console.log(`切分模式 --half=${HALF}：共 ${totalUnique} 門不重複課號，本次處理 ${courses.length} 門`);
  }
  if (LIMIT) {
    courses = courses
      .filter((c) => c.text_len > 0 && !ref114_2.has(c.course_code))
      .slice(0, LIMIT);
    console.log(`限制筆數 --limit=${LIMIT}（僅挑需 AI 新產者）：本次處理 ${courses.length} 門`);
  }

  const results = new Array(courses.length);
  let countReuse = 0;
  let countNew = 0;
  let countReview = 0;
  let countNoText = 0;
  let aiDone = 0;

  const aiQueue = [];

  // 先快速處理沿用、無正文與 dry-run
  for (let i = 0; i < courses.length; i++) {
    const c = courses[i];
    const targetTerm = `${c.academic_year}-${c.semester}`;
    const matched114 = ref114_2.get(c.course_code);

    if (matched114 && matched114.length > 0) {
      const uniqueTagSets = new Set(matched114.map((m) => [...m.tags].sort().join('|')));
      const status = uniqueTagSets.size > 1 ? '待核對(114-2多班次差異)' : '沿用';
      if (status === '沿用') countReuse++;
      else countReview++;

      const best = matched114[0];
      results[i] = {
        targetTerm,
        courseCode: c.course_code,
        sourceTerm: best.term,
        sourceRef: best.section_id,
        status,
        tags: best.tags,
        canonical: mapCanonicalTags(best.tags),
        note: uniqueTagSets.size > 1 ? `114-2 有 ${uniqueTagSets.size} 種不同標籤組合，需人工確認` : ''
      };
      continue;
    }

    if (c.text_len === 0) {
      countNoText++;
      results[i] = {
        targetTerm,
        courseCode: c.course_code,
        sourceTerm: targetTerm,
        sourceRef: c.source_key,
        status: '無正文略過',
        tags: [],
        canonical: [],
        note: 'Course_Syllabi 無課綱正文'
      };
      continue;
    }

    if (DRY_RUN) {
      countNew++;
      results[i] = {
        targetTerm,
        courseCode: c.course_code,
        sourceTerm: targetTerm,
        sourceRef: c.source_key,
        status: '待新產(dry-run)',
        tags: [],
        canonical: [],
        note: `正文長度 ${c.text_len} 字`
      };
      continue;
    }

    aiQueue.push({ index: i, course: c, targetTerm });
  }

  // 多併發執行 AI 新產
  if (aiQueue.length > 0) {
    console.log(`開始多併發新產標籤（共 ${aiQueue.length} 門，併發數=${CONCURRENCY}）...`);
    let cursor = 0;

    async function worker() {
      while (cursor < aiQueue.length) {
        const task = aiQueue[cursor++];
        const { index, course: c, targetTerm } = task;
        try {
          const [textRows] = await pool.query(
            `SELECT COALESCE(syllabus_text, syllabus_content, '') AS txt FROM Course_Syllabi WHERE source_key = ? LIMIT 1`,
            [c.source_key]
          );
          const syllabusText = String(textRows[0]?.txt || '').trim();
          const tags = await generateTagsWithOpenAI(c.course_code, syllabusText);
          const canonical = mapCanonicalTags(tags);
          countNew++;
          aiDone++;
          console.log(`[AI ${aiDone}/${aiQueue.length}] ${c.course_code} (${targetTerm}) -> ${tags.length} 標籤 (標準對中 ${canonical.length} 個)`);
          results[index] = {
            targetTerm,
            courseCode: c.course_code,
            sourceTerm: targetTerm,
            sourceRef: c.source_key,
            status: '新產',
            tags,
            canonical,
            note: ''
          };
        } catch (err) {
          countReview++;
          aiDone++;
          console.log(`[AI ${aiDone}/${aiQueue.length}] ${c.course_code} 失敗：${err.message}`);
          results[index] = {
            targetTerm,
            courseCode: c.course_code,
            sourceTerm: targetTerm,
            sourceRef: c.source_key,
            status: '待核對(API失敗)',
            tags: [],
            canonical: [],
            note: err.message
          };
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, aiQueue.length) }, () => worker()));
  }

  await pool.end();

  // 匯出 CSV
  const outDir = path.resolve('server/tmp');
  fs.mkdirSync(outDir, { recursive: true });
  const suffix = DRY_RUN ? 'dryrun' : HALF ? `half${HALF}` : 'all';
  const outFile = path.join(outDir, `historical_rag_tags_${suffix}.csv`);

  const header = ['目標學期', '正式課號', '來源學期', '來源班次或課綱鍵', '狀態', '產出標籤(rag_tag)', '標準標籤對應', '備註'];
  const lines = [
    header.map(escapeCsv).join(','),
    ...results.map((r) =>
      [
        r.targetTerm,
        r.courseCode,
        r.sourceTerm,
        r.sourceRef,
        r.status,
        JSON.stringify(r.tags),
        JSON.stringify(r.canonical),
        r.note
      ]
        .map(escapeCsv)
        .join(',')
    )
  ];

  fs.writeFileSync(outFile, '\ufeff' + lines.join('\r\n') + '\r\n', 'utf8');

  console.log('\n=== 執行統計 ===');
  console.log(`總處理課號：${results.length}`);
  console.log(`沿用 114-2：${countReuse}`);
  console.log(`新產標籤：${countNew}`);
  console.log(`待核對：${countReview}`);
  console.log(`無正文略過：${countNoText}`);
  console.log(`報表已輸出至：${outFile}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
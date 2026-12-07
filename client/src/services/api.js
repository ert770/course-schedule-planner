const API_BASE = import.meta.env.VITE_API_BASE || '/api';
let pendingLogout = Promise.resolve();
let pendingProfileWrite = Promise.resolve();

async function request(endpoint, options = {}) {
  const { noAuthRedirect = false, readResponse, ...requestOptions } = options;
  const url = `${API_BASE}${endpoint}`;
  const config = {
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    ...requestOptions,
  };

  try {
    const res = await fetch(url, config);
    if (!res.ok) {
      // 回應不是 JSON 通常代表沒有真正碰到後端（例如開發模式的轉址連不上後端，回 500／502）。
      // 先前一律顯示「Unknown error」，看不出原因（2026-12-05）。
      const err = await res.json().catch(() => ({
        error: res.status >= 500 ? '伺服器沒有回應，請確認後端已啟動。' : `HTTP ${res.status}`,
      }));
      if (res.status === 401 && !noAuthRedirect && endpoint !== '/auth/login' && endpoint !== '/auth/me') {
        localStorage.removeItem('fcu_user');
        if (window.location.pathname !== '/login') window.location.assign('/login');
      }
      const error = new Error(err.error || `HTTP ${res.status}`);
      error.status = res.status;
      error.code = err.code;
      throw error;
    }
    return await (readResponse ? readResponse(res) : res.json());
  } catch (err) {
    if (err.message === 'Failed to fetch') {
      throw new Error('無法連接到伺服器，請確認後端已啟動。');
    }
    throw err;
  }
}

async function readChatResponse(response, onProgress) {
  if (!response.headers.get('content-type')?.startsWith('text/event-stream')) {
    return response.json();
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error('對話連線已中斷，請確認課表或偏好狀態後再試。');
      buffer += value;
      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const [event, data] = frame.split('\n');
        if (data?.startsWith('data: ')) {
          const payload = JSON.parse(data.slice(6));
          if (event === 'event: progress') onProgress(payload);
          if (event === 'event: result') return payload;
          if (event === 'event: error') throw new Error(payload.message);
        }
        boundary = buffer.indexOf('\n\n');
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

// Auth API
export const authAPI = {
  login: async (studentId, password) => {
    await pendingLogout;
    return request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ studentId, password }),
    });
  },
  getMe: () => request('/auth/me', { cache: 'no-store' }),
  register: (data) => request('/auth/register', { method: 'POST', body: JSON.stringify(data) }),
  registerOptions: () => request('/auth/register-options'),
  logout: () => {
    const result = request('/auth/logout', { method: 'POST', keepalive: true });
    pendingLogout = result.catch(() => {});
    return result;
  },
  updateWatchlist: (watchlist) =>
    request('/auth/update-watchlist', {
      method: 'POST',
      body: JSON.stringify({ watchlist }),
    }),
};

// Graduation API
export const graduationAPI = {
  get: () => request('/graduation/me'),
  // 首次設定的建議學分：(畢業總學分 − 已修學分) ÷ 剩餘學期（2026-12-07）。
  creditSuggestion: () => request('/graduation/credit-suggestion'),
};

// Chat API
export const chatAPI = {
  getHistory: () => request('/chat/history'),
  // `planningContext` 是「使用者畫面上現在是什麼狀況」：目前留著哪些課、
  // 哪些課是手動加選、本次移除了哪些課、原因是什麼。
  //
  // 只送 ID 與原因代號，**不送課名、課號或教師**——那些字串會進 system prompt，
  // 由伺服器從 Courses 重查才是唯一能保證對上的做法（見 planningContextService.js）。
  // 省略時完全維持既有行為。
  send: (message, planningContext = null, { onProgress } = {}) =>
    request('/chat', {
      method: 'POST',
      body: JSON.stringify(planningContext ? { message, planningContext } : { message }),
      ...(onProgress && {
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        readResponse: response => readChatResponse(response, onProgress),
      }),
    }),
};

// Privacy API。server consent 是唯一真相來源；localStorage 不代表法律同意。
export const privacyAPI = {
  getPolicy: () => request('/privacy/policy'),
  getConsents: () => request('/privacy/consents'),
  updateConsents: (consents) => request('/privacy/consents', {
    method: 'PUT',
    body: JSON.stringify({ consents }),
  }),
  exportData: () => request('/privacy/export'),
  clearChat: () => request('/privacy/chat', { method: 'DELETE' }),
  createDeletionIntent: () => request('/privacy/deletion-intents', { method: 'POST' }),
  deleteData: (payload) => request('/privacy/data', {
    method: 'DELETE',
    body: JSON.stringify(payload),
  }),
  // roadmap #31：個人化現況（顯式／學習／資料不足／未同意）。
  // 這支 GET 在結果過期時會順手重算並寫回一列——它是快取填充，不是新的
  // 寫入語意，但呼叫端不該假設這是一支保證唯讀的 GET。
  getPersonalization: () => request('/privacy/personalization'),
  // roadmap #31：只清學習結果與其輸入的互動事件，顯式 Profile（偏好標籤、
  // 避開時段、學分上限）不受影響。
  resetPersonalization: () => request('/privacy/personalization', { method: 'DELETE' }),
};

// Interaction log API（roadmap #2）。
// 未同意 personalization_learning 時後端回 200 + recorded:false，不是錯誤——
// 這是可選用途，預設關閉是合法狀態，不該把使用者推到同意牆。
export const interactionsAPI = {
  record: (events) => request('/interactions', {
    method: 'POST',
    body: JSON.stringify({ events }),
  }),
};

// Courses API
export const coursesAPI = {
  search: (filters = {}) => {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => {
      if (v !== undefined && v !== '') params.append(k, v);
    });
    return request(`/courses?${params}`);
  },
  searchCatalog: (filters = {}) => {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') params.append(key, value);
    });
    return request(`/courses/catalog?${params}`);
  },
  getDetail: (id) => request(`/courses/${id}`),
  getDepartments: () => request('/courses/departments'),
  // 某系所某年級實際存在的班別（例如 資訊三甲）。必修不得換班，需指定班別。
  getClasses: (department, gradeLevel, programType) => {
    const params = new URLSearchParams({ department });
    if (gradeLevel) params.append('gradeLevel', gradeLevel);
    if (programType) params.append('programType', programType);
    return request(`/courses/classes?${params}`);
  },
  getInterestOptions: (department, gradeLevel, className) => {
    const params = new URLSearchParams({ department, gradeLevel });
    if (className) params.append('className', className);
    return request(`/courses/interest-options?${params}`);
  },
  getInstructors: () => request('/courses/instructors'),
};

// Schedule API
// Roadmap #10 任務 4：系外與通識探索清單（唯讀）。
export const explorationAPI = {
  // mode：'profile' 依你的修課與興趣（標籤空間使用者向量）；省略為從一門課出發。
  // 從一門課出發只剩語意相似一種比較方式，不再傳 representation。
  get: (favoriteCourseCode, mode) => {
    const params = new URLSearchParams();
    if (mode === 'profile') params.set('mode', 'profile');
    else if (favoriteCourseCode) params.set('favoriteCourseCode', favoriteCourseCode);
    const query = params.toString();
    return request(`/exploration${query ? `?${query}` : ''}`);
  },
};

// Roadmap #43 stage 4：登入後初始興趣探索卡片。這與系外／通識文字相似度探索
// (`explorationAPI`) 是不同流程。
export const interestExplorationAPI = {
  getCards: () => request('/interest-exploration/cards'),
};

// 協同過濾與 User Embedding 構想階段 5：可回饋的歷史修課與目前的回答（唯讀）。
// 回答本身以 history_course_feedback 事件經 interactionsAPI.record() 送出。
export const historyFeedbackAPI = {
  get: () => request('/history-feedback'),
};

export const scheduleAPI = {
  generate: (data) =>
    request('/schedule/generate', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  alternatives: (sectionId, currentIds) =>
    request('/schedule/alternatives?' + new URLSearchParams({ sectionId, current: currentIds })),
  validate: (courses) =>
    request('/schedule/validate', {
      method: 'POST',
      body: JSON.stringify({ courses }),
    }),
  save: (name, schedule, totalCredits, userId) =>
    request('/schedule/save', {
      method: 'POST',
      body: JSON.stringify({
        name,
        schedule,
        totalCredits,
        userId,
      }),
    }),
  getSaved: (userId, signal) => request(
    // latest=1：首頁只用最新一份，不必下載全部歷史版本。
    `/schedule/saved?userId=${encodeURIComponent(userId)}&latest=1`,
    { cache: 'no-store', noAuthRedirect: true, signal },
  ),
  getAvoidances: (userId, signal) => request(
    `/schedule/avoidances?userId=${encodeURIComponent(userId)}`,
    { cache: 'no-store', noAuthRedirect: true, signal },
  ),
  updateAvoidance: (userId, sectionId, avoid) => request(`/schedule/avoidances/${sectionId}`, {
    method: 'PUT',
    body: JSON.stringify({ userId, avoid }),
  }),
  // roadmap #27：counterfactual——只在使用者展開比較面板時才呼叫，
  // 不併入 `generate`（見 `scheduleService.counterfactualForUser()` 的效能說明）。
  counterfactual: (data) =>
    request('/schedule/counterfactual', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};

// Profile API
export const profileAPI = {
  get: async () => {
    await pendingProfileWrite;
    return request('/profile', { cache: 'no-store' });
  },
  update: data => {
    const result = pendingProfileWrite.then(() => request('/profile', {
      method: 'POST',
      body: JSON.stringify(data),
    }));
    pendingProfileWrite = result.catch(() => undefined);
    return result;
  },
  // 偏好標籤目錄。不帶身分——回傳的是標籤定義本身，不是任何人的資料。
  // 前端各頁不再自己寫死清單，避免像先前 Dashboard 那樣漏掉 `#不點名`。
  getPreferenceTags: () => request('/profile/preference-tags'),
  // 設定頁「想接觸的課程主題」的追問題目（見 server/src/services/interestFollowupService.js）。
  // payload：{ department, gradeLevel, className, selections: [{ group, categoryId }] }，一次最多 6 個分類。
  // 失敗（含 OpenAI 逾時）時後端回固定問句，不回錯誤；呼叫端仍要處理網路錯誤。
  getInterestFollowups: (payload) =>
    request('/profile/interest-followups', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  // 課程主題問答 v1（ADR-027，見 server/src/services/interestQuestionnaireService.js）。
  // payload：{ department, gradeLevel, className, stage: 'group' | 'detail' | 'summary', ... }。
  // 語言模型失敗時後端改用固定文案，不回錯誤；呼叫端仍要處理網路錯誤。
  getInterestQuestion: (payload) =>
    request('/profile/interest-questions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

// Reviews API
export const reviewsAPI = {
  getEasy: (limit = 10) => request(`/reviews/easy?limit=${limit}`),
  getByCourse: (courseId) => request(`/reviews/${courseId}`),
};

// MyFCU 歷史修課匯入（2026-11-23 自 feature/myfcu-session-import 移植）。
export const courseHistoryAPI = { list: () => request('/course-history') };

// Grants remain in module memory and are never stored or embedded in URLs.
const controlledGrants = new Map();
const controlledHeaders = id => controlledGrants.has(id) ? { 'Content-Type':'application/json', 'X-Controlled-Grant':controlledGrants.get(id) } : { 'Content-Type':'application/json' };
export const controlledBrowserAPI = {
  config: () => request('/controlled-browser/config'),
  start: async consent => { const result = await request('/controlled-browser/sessions', { method:'POST', body:JSON.stringify({ consent }) }); const {grant,...safe}=result; if (grant) controlledGrants.set(safe.id,grant); return safe; },
  state: id => request('/controlled-browser/sessions/' + encodeURIComponent(id), {headers:controlledHeaders(id), noAuthRedirect:true}),
  input: (id, event) => request('/controlled-browser/sessions/' + encodeURIComponent(id) + '/input', { method:'POST', headers:controlledHeaders(id), body:JSON.stringify(event) }),
  cancel: async id => { try { return await request('/controlled-browser/sessions/' + encodeURIComponent(id), { method:'DELETE', headers:controlledHeaders(id), keepalive:true }); } finally { controlledGrants.delete(id); } },
  frame: async id => { const res = await fetch(API_BASE + '/controlled-browser/sessions/' + encodeURIComponent(id) + '/frame', { credentials:'include', cache:'no-store', headers:controlledHeaders(id) }); if (!res.ok) throw new Error('無法取得模擬畫面'); return URL.createObjectURL(await res.blob()); },
};

export const courseHistoryImportAPI = {
  auto: snapshotHash => request('/course-history-import/auto', {method:'POST',body:JSON.stringify({consent:true,identityConfirmed:true,...(snapshotHash ? {snapshotHash} : {})})}),
  snapshot: () => request('/course-history-import/snapshot', {noAuthRedirect:true}),
  snapshotPreview: () => request('/course-history-import/snapshot-preview', {method:'POST',body:JSON.stringify({}),noAuthRedirect:true}),
  preview: body => request('/course-history-import/preview', {method:'POST',body:JSON.stringify(body)}),
  commit: body => request('/course-history-import/commit', {method:'POST',body:JSON.stringify(body)}),
};

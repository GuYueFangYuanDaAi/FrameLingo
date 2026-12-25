// 模型厂商预设、设置存取、AI 请求与结果规整
import { isNative, nativeHttp } from './bridge.js';
import { normalizeStudyMode, buildAnalysisPrompts } from './study-modes.js';
import { sanitizeCustomHits } from './word-match.js';

export { normalizeStudyMode, buildAnalysisPrompts } from './study-modes.js';
export { sanitizeCustomHits } from './word-match.js';

export const PROVIDERS = {
  deepseek: {
    label: 'DeepSeek',
    protocol: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    models: ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-chat', 'deepseek-reasoner'],
    defaultModel: 'deepseek-flash',
    note: 'DeepSeek 官方接口，使用 DeepSeek API Key（sk-…）。deepseek-flash 支持图片理解（Vision），推荐用于解析画面；deepseek-v4-pro 目前仅支持文本，不适合截图解析。',
  },
  'opencode-go': {
    label: 'OpenCode Go',
    protocol: 'openai',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    models: ['hy4-flash', 'deepseek-v4.1-flash', 'glm-5.3-flash', 'kimi-k3.1-pro', 'minimax-m3.1-flash', 'step-5'],
    defaultModel: 'hy4-flash',
    note: 'OpenCode Go 订阅计划（Go / Go Plus / Go Teams）：在 OpenCode Console 的 API keys 里创建 Key（oc_sk_…），Base URL 已填好，固定走 Chat Completions。默认 hy4-flash 是最便宜的识图模型；模型目录与额度会变动，可手动填写其它视觉模型。',
  },
  openai: {
    label: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1', 'gpt-5-mini', 'gpt-5'],
    defaultModel: 'gpt-4o-mini',
    note: '需要选择支持图像输入的模型（如 gpt-4o / gpt-4.1 / gpt-5 系列）。',
  },
  anthropic: {
    label: 'Anthropic Claude',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    models: ['claude-sonnet-4-5', 'claude-haiku-4-5', 'claude-opus-4-1'],
    defaultModel: 'claude-sonnet-4-5',
    note: 'Claude 3.5 及以上模型支持图片输入；Anthropic 使用 x-api-key 鉴权，由本机代理自动处理。',
  },
  gemini: {
    label: 'Google Gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite'],
    defaultModel: 'gemini-2.5-flash',
    note: 'Gemini 原生 generateContent 接口；Gemini 2.0 及以上支持图片输入。',
  },
  openrouter: {
    label: 'OpenRouter',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: ['google/gemini-2.5-flash', 'openai/gpt-4o-mini', 'openai/gpt-4o', 'qwen/qwen2.5-vl-72b-instruct'],
    defaultModel: 'google/gemini-2.5-flash',
    note: '一个 Key 调用多家模型；请选择模型名中带视觉能力的多模态模型。',
  },
  dashscope: {
    label: '阿里云百炼 · 通义千问',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-vl-max', 'qwen-vl-plus', 'qwen2.5-vl-72b-instruct', 'qwen3-vl-plus'],
    defaultModel: 'qwen-vl-max',
    note: '使用百炼 OpenAI 兼容模式；请选择 qwen-vl 或 qwen3-vl 等视觉模型。',
  },
  siliconflow: {
    label: '硅基流动 SiliconFlow',
    protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['Qwen/Qwen2.5-VL-72B-Instruct', 'Qwen/Qwen2.5-VL-32B-Instruct', 'Qwen/Qwen3-VL-32B-Instruct'],
    defaultModel: 'Qwen/Qwen2.5-VL-72B-Instruct',
    note: '使用 OpenAI 兼容接口，模型 ID 区分大小写，可手动填写平台提供的其它视觉模型。',
  },
  zhipu: {
    label: '智谱 BigModel',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4v-plus', 'glm-4v-flash', 'glm-4.5v'],
    defaultModel: 'glm-4v-plus',
    note: '使用智谱开放平台 OpenAI 兼容接口，选择 glm-4v / glm-4.5v 等视觉模型。',
  },
  moonshot: {
    label: '月之暗面 Kimi',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['moonshot-v1-8k-vision-preview', 'moonshot-v1-32k-vision-preview', 'kimi-latest'],
    defaultModel: 'moonshot-v1-8k-vision-preview',
    note: '请选择支持图片理解的 Kimi 视觉模型；模型列表可能随平台更新，可手动输入最新名称。',
  },
  ollama: {
    label: 'Ollama 本地模型',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['qwen2.5vl:7b', 'qwen2.5vl:3b', 'llama3.2-vision', 'gemma3:12b', 'minicpm-v'],
    defaultModel: 'qwen2.5vl:7b',
    note: '本地运行视觉模型，API Key 可留空；截图不会离开你的电脑。若无法连接，请确认已执行 ollama serve 并拉取对应模型。',
  },
  custom: {
    label: '自定义 · OpenAI 兼容',
    protocol: 'openai',
    baseUrl: '',
    models: [],
    defaultModel: '',
    note: '适配任意 OpenAI 兼容的 /chat/completions 接口（如 OneAPI、NewAPI、LiteLLM 等）。协议可在上方切换为 Anthropic / Gemini。',
  },
};

export const EXPLAIN_LANGS = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'zh-TW', label: '繁體中文' },
  { value: 'en', label: 'English' },
  { value: 'ja', label: '日本語' },
  { value: 'ko', label: '한국어' },
];

// ---------- 省 Token（发送给 AI 的内容） ----------
// standard：标准截图（长边 ≤1600，现状不变）；720p / 480p：发送前按短边缩小截图；
// text：纯文字，不上传截图（仅限当前帧有文本字幕时使用，由客户端判断与回退）。
export const TOKEN_MODES = {
  standard: { id: 'standard', label: '标准截图 · 1600 px', shortEdge: 0, textOnly: false },
  '720p': { id: '720p', label: '省流截图 · 720p', shortEdge: 720, textOnly: false },
  '480p': { id: '480p', label: '省流截图 · 480p（字幕需较大）', shortEdge: 480, textOnly: false },
  text: { id: 'text', label: '纯文字 · 不上传截图（仅限文本字幕）', shortEdge: 0, textOnly: true },
};
export const TOKEN_MODE_LIST = Object.values(TOKEN_MODES);
export const FRAME_MAX_EDGE = 1600;

export function normalizeTokenMode(value) {
  return Object.prototype.hasOwnProperty.call(TOKEN_MODES, value) ? value : 'standard';
}

// 计算“发送给 AI 的截图”尺寸：按比例缩小、不裁边、不放大。
// 本地展示与笔记附图固定用标准 1600 截图，不经过这里。
export function computeShotSize(width, height, tokenMode = 'standard', maxEdge = FRAME_MAX_EDGE) {
  const w = Math.max(1, Math.round(Number(width) || 0));
  const h = Math.max(1, Math.round(Number(height) || 0));
  const mode = TOKEN_MODES[normalizeTokenMode(tokenMode)];
  const even = (v) => Math.max(2, 2 * Math.round(v / 2));
  if (!mode || !mode.shortEdge) {
    const scale = Math.min(1, maxEdge / Math.max(w, h));
    return { width: even(w * scale), height: even(h * scale), scaled: scale < 1 };
  }
  const scale = Math.min(1, mode.shortEdge / Math.min(w, h), maxEdge / Math.max(w, h));
  return { width: even(w * scale), height: even(h * scale), scaled: scale < 1 };
}

export const DEFAULT_SETTINGS = {
  provider: 'openai',
  protocol: 'openai',
  baseUrl: PROVIDERS.openai.baseUrl,
  apiKey: '',
  model: PROVIDERS.openai.defaultModel,
  lang: 'zh-CN',
  mode: 'general',
  tokenMode: 'standard',
  extraPrompt: '',
};

const SETTINGS_KEY = 'fl.settings.v1';
export const PROFILES_KEY = 'fl.profiles.v1';
export const ACTIVE_PROFILE_KEY = 'fl.activeProfile.v1';
export const PREFS_KEY = 'fl.prefs.v1';
export const PROFILE_NAME_MAX = 24;

const PROFILE_FIELDS = ['provider', 'protocol', 'baseUrl', 'apiKey', 'model'];
const PREF_FIELDS = ['lang', 'mode', 'tokenMode', 'extraPrompt'];

export function normalizeSettings(raw) {
  const base = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) };
  const preset = PROVIDERS[base.provider] || PROVIDERS.custom;
  return {
    provider: PROVIDERS[base.provider] ? base.provider : 'custom',
    protocol: base.provider === 'opencode-go'
      ? 'openai'
      : (['openai', 'anthropic', 'gemini', 'deepseek'].includes(base.protocol) ? base.protocol : preset.protocol),
    baseUrl: String(base.baseUrl || '').trim(),
    apiKey: String(base.apiKey || '').trim(),
    model: String(base.model || '').trim(),
    lang: EXPLAIN_LANGS.some((l) => l.value === base.lang) ? base.lang : 'zh-CN',
    mode: normalizeStudyMode(base.mode),
    tokenMode: normalizeTokenMode(base.tokenMode),
    extraPrompt: String(base.extraPrompt || '').slice(0, 800),
  };
}

function normalizePrefs(raw) {
  const s = normalizeSettings(raw || {});
  const out = {};
  for (const k of PREF_FIELDS) out[k] = s[k];
  return out;
}

function makeProfileId() {
  const rand = Math.random().toString(36).slice(2, 7);
  return `p_${Date.now().toString(36)}_${rand}`;
}

export function defaultProfileName(settings) {
  const s = normalizeSettings(settings || {});
  const label = providerLabel(s) || '模型';
  const tail = s.model ? ` · ${s.model}` : '';
  return `${label}${tail}`.slice(0, PROFILE_NAME_MAX);
}

export function normalizeProfile(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const s = normalizeSettings(raw);
  const now = Date.now();
  const createdAt = Number(raw.createdAt) > 0 ? Number(raw.createdAt) : now;
  const updatedAt = Number(raw.updatedAt) > 0 ? Number(raw.updatedAt) : createdAt;
  const name = String(raw.name || '').replace(/\s+/g, ' ').trim().slice(0, PROFILE_NAME_MAX) || defaultProfileName(s);
  let lastTest = null;
  if (raw.lastTest && typeof raw.lastTest === 'object') {
    lastTest = {
      ok: Boolean(raw.lastTest.ok),
      at: Number(raw.lastTest.at) || 0,
      message: String(raw.lastTest.message || '').slice(0, 140),
    };
  }
  return {
    id: String(raw.id || '').trim().slice(0, 64) || makeProfileId(),
    name,
    ...PROFILE_FIELDS.reduce((acc, k) => { acc[k] = s[k]; return acc; }, {}),
    createdAt,
    updatedAt,
    lastTest,
  };
}

/** 新建档案的初始值：默认厂商预设、无 Key。 */
export function newProfileDraft({ name = '', id = '', createdAt = 0 } = {}) {
  const base = normalizeSettings({});
  return normalizeProfile({ ...base, id: id || makeProfileId(), name: name || defaultProfileName(base), createdAt: createdAt || Date.now(), updatedAt: createdAt || Date.now() });
}

export function normalizeProfilesStore(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.profiles)) return null;
  const seen = new Set();
  const profiles = [];
  for (const item of raw.profiles) {
    const p = normalizeProfile(item);
    if (!p) continue;
    if (seen.has(p.id)) p.id = makeProfileId();
    seen.add(p.id);
    profiles.push(p);
  }
  if (!profiles.length) return null;
  const activeId = profiles.some((p) => p.id === raw.activeId) ? raw.activeId : profiles[0].id;
  return { activeId, profiles };
}

function readJsonStorage(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

export function loadProfilesStore() {
  return normalizeProfilesStore(readJsonStorage(PROFILES_KEY));
}

export function loadPrefs(fallbackRaw = null) {
  const raw = readJsonStorage(PREFS_KEY);
  if (raw && typeof raw === 'object') return normalizePrefs(raw);
  return normalizePrefs(fallbackRaw || {});
}

function profileFromSettings(settings, { id = '', name = '', createdAt = 0 } = {}) {
  const now = Date.now();
  return normalizeProfile({
    ...normalizeSettings(settings), id: id || makeProfileId(), name,
    createdAt: createdAt || now, updatedAt: createdAt || now,
  });
}

/** 把设置合并进指定档案（保留 id/name/createdAt/lastTest，刷新 updatedAt）。 */
export function mergeSettingsIntoProfile(profile, settings) {
  const now = Date.now();
  return normalizeProfile({
    ...profile, ...normalizeSettings(settings),
    id: profile?.id || makeProfileId(), name: profile?.name || '',
    createdAt: profile?.createdAt || now, updatedAt: now,
    lastTest: profile?.lastTest || null,
  });
}

/** 档案 + 全局偏好 → 完整设置对象。 */
export function settingsForProfile(profile, prefs) {
  return normalizeSettings({ ...(profile || {}), ...normalizePrefs(prefs || {}) });
}

function writeProfilesRaw(store) {
  try {
    localStorage.setItem(PROFILES_KEY, JSON.stringify({ activeId: store.activeId, profiles: store.profiles }));
    localStorage.setItem(ACTIVE_PROFILE_KEY, store.activeId);
  } catch { /* 存储已满或被禁用 */ }
}

function writePrefsRaw(prefs) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* noop */ }
}

function writeLegacySettings(settings) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* noop */ }
}

/**
 * 一次性提交完整档案列表 + 全局偏好，并同步写入兼容键 fl.settings.v1。
 * @returns {{store: object, prefs: object, settings: object} | null}
 */
export function persistSettingsState(storeRaw, prefsRaw) {
  const store = normalizeProfilesStore(storeRaw);
  if (!store) return null;
  const prefs = normalizePrefs(prefsRaw);
  const active = store.profiles.find((p) => p.id === store.activeId) || store.profiles[0];
  const settings = settingsForProfile(active, prefs);
  writeLegacySettings(settings);
  writePrefsRaw(prefs);
  writeProfilesRaw(store);
  return { store, prefs, settings };
}

// 旧版单份设置 (fl.settings.v1) → 迁移为首个模型档案 + 全局偏好
function migrateLegacySettings(legacyRaw) {
  const legacy = normalizeSettings(legacyRaw);
  const profile = profileFromSettings(legacy, { name: defaultProfileName(legacy), createdAt: Date.now() });
  const store = { activeId: profile.id, profiles: [profile] };
  const prefs = normalizePrefs(legacy);
  writeProfilesRaw(store);
  writePrefsRaw(prefs);
  return store;
}

export function loadSettings() {
  const store = loadProfilesStore();
  if (store) {
    const active = store.profiles.find((p) => p.id === store.activeId) || store.profiles[0];
    const legacy = readJsonStorage(SETTINGS_KEY);
    return settingsForProfile(active, loadPrefs(legacy));
  }
  const legacyRaw = readJsonStorage(SETTINGS_KEY);
  if (legacyRaw && typeof legacyRaw === 'object') {
    migrateLegacySettings(legacyRaw);
    const migrated = loadProfilesStore();
    const active = migrated?.profiles.find((p) => p.id === migrated.activeId);
    return settingsForProfile(active, normalizePrefs(legacyRaw));
  }
  return { ...DEFAULT_SETTINGS };
}

export function saveSettingsToStorage(settings) {
  const s = normalizeSettings(settings);
  const prefs = normalizePrefs(s);
  let store = loadProfilesStore();
  if (!store) {
    const now = Date.now();
    const p = profileFromSettings(s, { name: defaultProfileName(s), createdAt: now });
    store = { activeId: p.id, profiles: [p] };
  } else {
    const idx = store.profiles.findIndex((p) => p.id === store.activeId);
    if (idx >= 0) store.profiles[idx] = mergeSettingsIntoProfile(store.profiles[idx], s);
    else {
      const p = profileFromSettings(s, { name: defaultProfileName(s), createdAt: Date.now() });
      store.profiles.unshift(p);
      store.activeId = p.id;
    }
  }
  persistSettingsState(store, prefs);
  return s;
}

/** 快速切换：激活指定档案并立即持久化；不存在时返回 null。 */
export function setActiveProfile(profileId) {
  const store = loadProfilesStore();
  if (!store) return null;
  const id = String(profileId || '');
  if (!store.profiles.some((p) => p.id === id)) return null;
  store.activeId = id;
  const prefs = loadPrefs(readJsonStorage(SETTINGS_KEY));
  const res = persistSettingsState(store, prefs);
  return res ? res.settings : null;
}

/** 当前档案 id（无档案库时为 ''）。 */
export function activeProfileId() {
  return loadProfilesStore()?.activeId || '';
}

/** 模型签名：同帧缓存与请求对比用（任一影响解析的模型/设置变化都会改变签名）。 */
export function profileSignature(s) {
  if (!s) return '';
  const n = normalizeSettings(s);
  return [
    n.provider, n.protocol, n.baseUrl.replace(/\/+$/, ''), n.model,
    normalizeTokenMode(n.tokenMode), n.lang, normalizeStudyMode(n.mode), n.extraPrompt,
  ].join('|');
}

// 是否已经具备调用条件。本地 Ollama 与自定义网关允许不填 Key。
export function isSettingsReady(s) {
  if (!s) return false;
  if (!String(s.baseUrl || '').trim() || !String(s.model || '').trim()) return false;
  if (s.provider === 'openai' || s.provider === 'anthropic' || s.provider === 'gemini') return Boolean(String(s.apiKey || '').trim());
  if (s.provider === 'ollama' || s.provider === 'custom') return true;
  return Boolean(String(s.apiKey || '').trim());
}

export function providerLabel(s) {
  return PROVIDERS[s?.provider]?.label || '自定义接口';
}

// OpenCode Go 订阅网关（https://opencode.ai/inference/go）：官方要求推理请求带稳定的
// x-opencode-session 与自有 User-Agent；hy4 / hy4-flash 可用 reasoning_effort: "none" 关闭思考。
export const OPENCODE_GO_NO_THINK_MODELS = new Set(['hy4', 'hy4-flash']);
const GO_SESSION_KEY = 'fl.go.session.v1';

export function isOpenCodeGo(s) {
  if (!s) return false;
  if (s.provider === 'opencode-go') return true;
  try {
    const u = new URL(String(s.baseUrl || ''));
    return /(^|\.)opencode\.ai$/i.test(u.hostname) && /^\/(?:inference|zen)\/go(?:\/|$)/i.test(u.pathname);
  } catch {
    return false;
  }
}

// 每台设备 / 浏览器一个稳定的会话 ID（ses_ + 32 位十六进制），用于路由与提示词缓存亲和。
export function goSessionId() {
  const valid = (v) => typeof v === 'string' && /^ses_[A-Za-z0-9_-]{8,64}$/.test(v);
  try {
    const saved = localStorage.getItem(GO_SESSION_KEY);
    if (valid(saved)) return saved;
  } catch { /* 存储不可用 */ }
  let hex = '';
  try {
    const buf = new Uint8Array(16);
    crypto.getRandomValues(buf);
    hex = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    hex = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  }
  const id = `ses_${hex}`;
  try { localStorage.setItem(GO_SESSION_KEY, id); } catch { /* noop */ }
  return id;
}

export class AIError extends Error {
  constructor(message, { status = 0, detail = '' } = {}) {
    super(message);
    this.name = 'AIError';
    this.status = status;
    this.detail = detail;
  }
}

function pickSettings(s) {
  return {
    provider: s.provider,
    protocol: s.protocol,
    baseUrl: s.baseUrl,
    apiKey: s.apiKey,
    model: s.model,
    lang: s.lang,
    mode: normalizeStudyMode(s.mode),
    tokenMode: normalizeTokenMode(s.tokenMode),
    extraPrompt: s.extraPrompt,
    sessionId: isOpenCodeGo(s) ? goSessionId() : '',
  };
}

async function postJson(path, payload, signal) {
  let res;
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new AIError('无法连接到帧语本机服务。请确认已通过 npm start 启动，并通过 http://localhost:5173 打开页面。', { detail: String(err?.message || err) });
  }
  let data = null;
  const raw = await res.text();
  try { data = JSON.parse(raw); } catch { data = null; }
  if (!res.ok) {
    const message = data?.error || `请求失败（HTTP ${res.status}）`;
    throw new AIError(message, { status: res.status, detail: data?.detail || (data ? '' : raw.slice(0, 400)) });
  }
  if (!data) throw new AIError('本机服务返回了无法识别的内容。', { status: res.status, detail: raw.slice(0, 300) });
  return data;
}

// ---------- Android 原生网络路径 ----------
// 浏览器版把提示词与请求交给本机 server.mjs 代理；APK 里没有 Node 服务，
// 因此在 JS 里复用同一套提示词与协议，只是把 HTTP 发送交给 Android 的 HttpURLConnection。
const LANG_NAMES = {
  'zh-CN': '简体中文', 'zh-TW': '繁體中文', en: 'English', ja: '日本語', ko: '한국어',
};

function endpointForNative(s) {
  const base = String(s.baseUrl || '').replace(/\/+$/, '');
  if (s.protocol === 'deepseek') {
    if (/\/chat\/completions$/i.test(base)) return base;
    return `${base}/chat/completions`;
  }
  if (s.protocol === 'anthropic') {
    if (/\/messages$/i.test(base)) return base;
    if (/\/v1$/i.test(base)) return `${base}/messages`;
    return `${base}/v1/messages`;
  }
  if (s.protocol === 'gemini') {
    const model = encodeURIComponent(s.model);
    if (/:generateContent$/i.test(base)) return base;
    if (/\/models$/i.test(base)) return `${base}/${model}:generateContent`;
    if (/\/v1(beta)?$/i.test(base)) return `${base}/models/${model}:generateContent`;
    return `${base}/v1beta/models/${model}:generateContent`;
  }
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

function extractNativeError(data, fallbackText) {
  if (!data) return String(fallbackText || '').slice(0, 500);
  if (typeof data === 'string') return data.slice(0, 500);
  const e = data.error;
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object') return e.message || e.msg || JSON.stringify(e).slice(0, 500);
  return data.message || data.msg || data.detail || String(fallbackText || '').slice(0, 500) || '模型服务返回了错误';
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (typeof p === 'string' ? p : p?.text || p?.content || '')).join('');
  return '';
}

async function nativeCallProvider(s, { system, user, image, timeoutMs = 120_000, maxTokens = 2600 }) {
  const url = endpointForNative(s);
  let headers;
  let body;
  let kind;
  const dataUrl = image ? /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,(.+)$/s.exec(image) : null;
  if (image && !dataUrl) throw new AIError('截图格式不受支持', { status: 400 });
  const go = isOpenCodeGo(s);
  const goHeaders = go ? { 'x-opencode-session': goSessionId(), 'user-agent': 'framelingo-android/1.7' } : {};

  if (s.protocol === 'anthropic') {
    const content = [];
    if (image) content.push({ type: 'image', source: { type: 'base64', media_type: dataUrl[1] === 'image/jpg' ? 'image/jpeg' : dataUrl[1], data: dataUrl[2] } });
    content.push({ type: 'text', text: user });
    headers = { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...goHeaders };
    if (go) headers.authorization = `Bearer ${s.apiKey}`;
    else if (s.apiKey) headers['x-api-key'] = s.apiKey;
    body = { model: s.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] };
    kind = 'anthropic';
  } else if (s.protocol === 'gemini') {
    headers = { 'content-type': 'application/json', ...goHeaders };
    if (go) headers.authorization = `Bearer ${s.apiKey}`;
    else if (s.apiKey) headers['x-goog-api-key'] = s.apiKey;
    const parts = [];
    if (image) parts.push({ inline_data: { mime_type: dataUrl[1] === 'image/jpg' ? 'image/jpeg' : dataUrl[1], data: dataUrl[2] } });
    parts.push({ text: user });
    body = {
      system_instruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts }],
      generationConfig: { temperature: 0.25, maxOutputTokens: maxTokens === 32 ? 32 : 4096 },
    };
    kind = 'gemini';
  } else {
    // OpenAI 兼容 / DeepSeek 官方协议（deepseek 额外关闭深度思考，减少等待并避免思考占用输出额度）
    headers = { 'content-type': 'application/json', ...goHeaders };
    if (s.apiKey) headers.authorization = `Bearer ${s.apiKey}`;
    const content = image
      ? [{ type: 'text', text: user }, { type: 'image_url', image_url: { url: image, detail: 'high' } }]
      : user;
    body = { model: s.model, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content }] };
    if (s.protocol === 'deepseek') body.thinking = { type: 'disabled' };
    else if (go && OPENCODE_GO_NO_THINK_MODELS.has(s.model)) body.reasoning_effort = 'none';
    kind = 'openai';
  }

  let res;
  try {
    res = await nativeHttp({ url, method: 'POST', headers, body: JSON.stringify(body), timeoutMs });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new AIError(`无法连接模型接口${err?.code === 'ENOBRIDGE' ? '' : `（${err?.message || '网络错误'}）`}`, { detail: String(err?.detail || err?.message || err) });
  }
  if (res?.aborted) {
    const err = new Error('已取消');
    err.name = 'AbortError';
    throw err;
  }
  if (!res?.ok && !res?.status) {
    throw new AIError(res?.error || '无法连接模型接口', { detail: String(res?.detail || '') });
  }
  const status = Number(res.status) || 0;
  const rawText = String(res.body || '');
  let data = null;
  try { data = JSON.parse(rawText); } catch { data = null; }
  if (status < 200 || status >= 300) {
    throw new AIError(extractNativeError(data, rawText) || `模型接口返回 ${status}`, { status, detail: rawText.slice(0, 800) });
  }
  if (!data || typeof data !== 'object') throw new AIError('模型接口返回了无法解析的内容', { status: 502, detail: rawText.slice(0, 500) });

  let text = '';
  let model = s.model;
  if (kind === 'anthropic') {
    text = Array.isArray(data.content) ? data.content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '';
    model = data.model || s.model;
  } else if (kind === 'gemini') {
    const cand = data.candidates?.[0];
    text = Array.isArray(cand?.content?.parts) ? cand.content.parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('') : '';
    if (!text.trim()) {
      const reason = data.promptFeedback?.blockReason || cand?.finishReason || '';
      throw new AIError(reason ? `Gemini 未返回文本内容（${reason}）` : '模型返回了空内容', { status: 502, detail: rawText.slice(0, 500) });
    }
    model = data.modelVersion || s.model;
    return { text, model };
  } else {
    const msg = data?.choices?.[0]?.message;
    text = contentText(msg?.content);
    if (!text.trim()) {
      const refusal = msg?.refusal || '';
      throw new AIError(refusal ? `模型拒绝了本次请求：${refusal}` : '模型返回了空内容', { status: 502, detail: rawText.slice(0, 500) });
    }
    model = data.model || s.model;
    return { text, model };
  }
  if (!text.trim()) throw new AIError('模型返回了空内容', { status: 502, detail: rawText.slice(0, 500) });
  return { text, model };
}

export async function requestAnalysis(settings, payload, signal) {
  if (isNative()) {
    if (signal?.aborted) { const e = new Error('Aborted'); e.name = 'AbortError'; throw e; }
    const s = normalizeSettings(settings);
    const langName = LANG_NAMES[s.lang] || LANG_NAMES['zh-CN'];
    const prompts = buildAnalysisPrompts({
      langName, extraPrompt: s.extraPrompt, subtitle: payload.subtitle || '', mode: s.mode,
      hasImage: Boolean(payload.image), context: payload.context || '',
      customHits: sanitizeCustomHits(payload.customHits || []),
      builtinEnabled: payload.builtinEnabled !== false,
    });
    const result = await nativeCallProvider(s, {
      system: prompts.system,
      user: prompts.user,
      image: payload.image || null,
      maxTokens: prompts.maxTokens,
    });
    const parsed = parseJSONLoose(result.text);
    return {
      ok: true, raw: result.text, parsed: parsed || null, parsedOk: Boolean(parsed),
      model: result.model || s.model, provider: s.provider, mode: prompts.mode,
      input: prompts.input,
      usageHint: parsed ? undefined : '模型没有按 JSON 格式回复，已改用原文展示',
    };
  }
  const data = await postJson('/api/analyze', {
    settings: pickSettings(settings),
    image: payload.image || '',
    subtitle: payload.subtitle || '',
    context: payload.context || '',
    customHits: sanitizeCustomHits(payload.customHits || []),
    builtinEnabled: payload.builtinEnabled !== false,
  }, signal);
  return data;
}

export async function testConnection(settings, signal) {
  if (isNative()) {
    if (signal?.aborted) { const e = new Error('Aborted'); e.name = 'AbortError'; throw e; }
    const s = normalizeSettings(settings);
    const result = await nativeCallProvider(s, {
      system: 'You are a connectivity tester. Reply with exactly: OK',
      user: '请只回复：OK',
      image: null, timeoutMs: 35_000, maxTokens: 32,
    });
    return { ok: true, text: String(result.text).trim().slice(0, 120), model: result.model || s.model };
  }
  return postJson('/api/test', { settings: pickSettings(settings) }, signal);
}

// 向用户解释常见错误
export function friendlyAIError(err, settings) {
  if (!err) return '解析失败，请重试。';
  if (err.name === 'AbortError') return '已取消解析。';
  const status = Number(err.status || 0);
  const detail = String(err.detail || '');
  const rawMsg = String(err.message || '');
  const lower = `${rawMsg} ${detail}`.toLowerCase();
  const go = isOpenCodeGo(settings);
  if (go && /missing session|x-opencode-session/i.test(lower)) return 'OpenCode Go 请求缺少会话标识（x-opencode-session），请刷新页面后重试。';
  if (go && status === 400 && /coming_soon/.test(lower)) return '这个模型在 OpenCode Go 暂时不可用，请在「模型设置」里换一个模型。';
  if (go && status === 403) return 'OpenCode Go 订阅未生效或已过期（HTTP 403）。请确认 API Key 所在的工作区有有效的 Go / Go Plus / Go Teams 订阅。';
  if (go && status === 429) return 'OpenCode Go 的用量额度暂时用尽（HTTP 429）。请等 5 小时 / 每周 / 每月额度窗口重置，或换一个模型再试。';
  if (lower.includes('timeout') || lower.includes('超时')) return '模型响应超时了，可以稍后重试，或在模型设置里换一个更快的视觉模型。';
  if (lower.includes('无法连接帧语本机服务')) return rawMsg;
  if (lower.includes('无法连接模型接口') || lower.includes('无法解析模型接口域名') || lower.includes('连接被拒绝') || lower.includes('证书') || lower.includes('模型接口域名')) return rawMsg.replace(/[。.]$/, '') + '。';
  if (status === 401 || status === 403) return `API Key 无效，或当前密钥没有调用该模型的权限（HTTP ${status}）。请到「模型设置」检查密钥与模型权限。`;
  if (status === 404) return '找不到这个接口或模型（HTTP 404）。请检查 Base URL 与模型名称是否填写正确。';
  if (status === 429) return '请求太频繁或额度不足（HTTP 429）。稍等片刻再试，或更换 API Key / 模型。';
  if (status === 400 && /(image|vision|multimodal|image_url|inline_data|content)/i.test(lower)) {
    return '当前模型似乎不支持图片输入。请在「模型设置」里换用支持视觉（Vision）的模型。';
  }
  if (status === 413) return '截图或请求内容过大（HTTP 413），请重试，或换用更小的截图。';
  if (status === 502 || status === 503 || status === 504) return `${rawMsg.replace(/[。.]$/, '')}（HTTP ${status}）。`;
  if (status >= 500) return `模型服务暂时不可用（HTTP ${status}）。请稍后重试，或更换模型接口。`;
  return rawMsg || '解析失败，请稍后重试。';
}

// ---------- 结果规整 ----------
function str(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v.trim();
  if (Array.isArray(v)) return v.map(str).filter(Boolean).join('；');
  if (typeof v === 'object') return Object.values(v).map(str).filter(Boolean).join('；');
  return String(v);
}

function arr(v) {
  if (Array.isArray(v)) return v;
  if (v == null || v === '') return [];
  return [v];
}

function firstValue(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  return '';
}

export function parseJSONLoose(text) {
  if (!text) return null;
  let t = String(text).trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence) t = fence[1].trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const slice = t.slice(start, end + 1);
  for (const candidate of [slice, slice.replace(/,\s*([}\]])/g, '$1')]) {
    try {
      const o = JSON.parse(candidate);
      if (o && typeof o === 'object' && !Array.isArray(o)) return o;
    } catch { /* next */ }
  }
  return null;
}

const LANG_CODE_BY_NAME = [
  [/日本|日文|japanese|\bja\b|にほん|日本語/i, 'ja'],
  [/英|english|\ben\b/i, 'en'],
  [/韩|韓|한국|korean|\bko\b/i, 'ko'],
  [/中|chinese|中文|普通话|普通话|國語|国语/i, 'zh'],
  [/法|french|français|\bfr\b/i, 'fr'],
  [/德|german|deutsch|\bde\b/i, 'de'],
  [/西|spanish|español|\bes\b/i, 'es'],
];
const LANG_LABEL_BY_CODE = { ja: '日语', en: '英语', ko: '韩语', zh: '中文', fr: '法语', de: '德语', es: '西班牙语' };
const VALID_CODES = new Set(['ja', 'en', 'ko', 'zh', 'fr', 'de', 'es']);

export function normalizeAnalysis(resp, settings) {
  let source = resp?.parsed && typeof resp.parsed === 'object' ? resp.parsed : null;
  if (!source) source = parseJSONLoose(resp?.raw);
  const rawText = String(resp?.raw || '').trim();
  const model = resp?.model || settings?.model || '';
  if (!source) {
    return {
      rawText, isFallback: true, model, study: null,
      language: '', languageCode: '', scene: '', dialogue: [], vocabulary: [], grammar: [],
      culture: '', takeaway: '', noDialogueReason: '',
    };
  }
  const langRaw = str(firstValue(source, ['language', 'detected_language', 'lang', 'source_language']));
  let code = str(firstValue(source, ['language_code', 'languageCode', 'lang_code', 'code'])).toLowerCase();
  if (!VALID_CODES.has(code)) {
    const name = str(source.language || '') + ' ' + str(source.language_name || '');
    const found = LANG_CODE_BY_NAME.find(([re]) => re.test(name));
    code = found ? found[1] : '';
  }
  if (!code) {
    const allText = rawText.slice(0, 2000);
    if (/[\u3040-\u30ff]/.test(allText)) code = 'ja';
    else if (/[\uac00-\ud7af]/.test(allText)) code = 'ko';
    else if (/[\u4e00-\u9fff]/.test(allText) && !/[A-Za-z]{4,}/.test(allText)) code = 'zh';
    else if (/[A-Za-z]{4,}/.test(allText)) code = 'en';
  }
  const language = langRaw || LANG_LABEL_BY_CODE[code] || '';
  const dialogue = arr(firstValue(source, ['dialogue', 'dialogues', 'lines', 'sentences', 'subtitles'])).map((item) => {
    if (typeof item === 'string') return { speaker: '', original: item.trim(), reading: '', translation: '', note: '' };
    return {
      speaker: str(firstValue(item, ['speaker', 'character', 'who', 'role'])) || '说话人',
      original: str(firstValue(item, ['original', 'text', 'line', 'source', 'sentence', 'original_text', 'jp', 'en'])),
      reading: str(firstValue(item, ['reading', 'romanization', 'romaji', 'phonetic', 'pronunciation', 'kana', 'furigana'])),
      translation: str(firstValue(item, ['translation', 'translated', 'translation_zh', 'zh', 'meaning', 'translate'])),
      note: str(firstValue(item, ['note', 'notes', 'nuance', 'tone', 'tip'])),
    };
  }).filter((d) => d.original || d.translation);
  const vocabulary = arr(firstValue(source, ['vocabulary', 'vocab', 'words', 'key_words', 'expressions', 'phrases'])).map((item) => {
    if (typeof item === 'string') return { word: item.trim(), reading: '', pos: '', meaning: '', note: '' };
    return {
      word: str(firstValue(item, ['word', 'term', 'expression', 'phrase', 'text', 'vocab'])),
      reading: str(firstValue(item, ['reading', 'pronunciation', 'phonetic', 'kana', 'romaji', 'pinyin', 'ipa'])),
      pos: str(firstValue(item, ['pos', 'part_of_speech', 'type', 'category', 'grammar_type'])),
      meaning: str(firstValue(item, ['meaning', 'definition', 'explanation', 'explain', 'translate', 'translation', 'zh'])),
      note: str(firstValue(item, ['note', 'notes', 'nuance', 'usage', 'tip'])),
      // 考级模式的扩展字段（通用模式没有，全部为空）
      level: str(firstValue(item, ['level', 'exam_level', 'jlpt', 'jlpt_level', 'cet_level'])),
      detail: str(firstValue(item, ['detail', 'details', 'exam_detail', 'examDetail', 'exam_explain'])),
      collocations: arr(firstValue(item, ['collocations', 'collocation', 'phrases', 'collocation_list'])).map((x) => str(x)).filter(Boolean).slice(0, 4),
      confusables: arr(firstValue(item, ['confusables', 'confusable', 'confusion', 'similar_words', 'compare'])).map((x) => str(x)).filter(Boolean).slice(0, 3),
      examTip: str(firstValue(item, ['exam_tip', 'examTip', 'exam_point', 'test_tip'])),
      example: str(firstValue(item, ['example', 'example_sentence', 'sentence', 'exampleSentence'])),
      exampleTranslation: str(firstValue(item, ['example_translation', 'exampleTranslation', 'example_zh', 'sentence_translation'])),
    };
  }).filter((v) => v.word);
  const grammar = arr(firstValue(source, ['grammar', 'grammar_points', 'grammarPoints', 'patterns', 'structures'])).map((item) => {
    if (typeof item === 'string') return { point: item.trim(), explanation: '' };
    return {
      point: str(firstValue(item, ['point', 'grammar', 'pattern', 'title', 'name', 'term'])),
      explanation: str(firstValue(item, ['explanation', 'explain', 'note', 'description', 'meaning', 'detail'])),
    };
  }).filter((g) => g.point);
  // 考级模式是否生效：模型声明了 study.mode 且确实给出了考级字段；语言不匹配 / 通用输出时这里为空
  const studyRaw = source.study && typeof source.study === 'object' ? source.study : {};
  const hasExamWords = vocabulary.some((v) => v.level || v.detail || v.examTip || v.example || (v.collocations && v.collocations.length) || (v.confusables && v.confusables.length));
  let studyMode = normalizeStudyMode(firstValue(studyRaw, ['mode']));
  if (studyMode === 'general' && hasExamWords) {
    const lvText = vocabulary.map((v) => v.level).join(' ');
    if (/N[1-5]/.test(lvText)) studyMode = 'n2';
    else if (/四级|六级|CET/i.test(lvText)) studyMode = 'cet';
  }
  const study = studyMode !== 'general' && hasExamWords
    ? { mode: studyMode, summary: str(firstValue(studyRaw, ['summary', 'overview', 'stats'])), note: str(firstValue(studyRaw, ['note', 'notes'])) }
    : { mode: '', summary: '', note: '' };
  return {
    rawText, isFallback: false, model, study,
    language, languageCode: code, scene: str(firstValue(source, ['scene', 'summary', 'context', 'overview', 'situation'])),
    dialogue, vocabulary, grammar,
    culture: str(firstValue(source, ['culture', 'cultural_note', 'culture_note', 'background', 'cultural_background'])),
    takeaway: str(firstValue(source, ['takeaway', 'tip', 'key_takeaway', 'keyTakeaway', 'remember'])),
    noDialogueReason: str(firstValue(source, ['no_dialogue_reason', 'noDialogueReason', 'no_text_reason', 'reason'])),
  };
}

export function analysisToMarkdown(a, meta = {}) {
  if (!a) return '';
  if (a.isFallback) return a.rawText || '';
  const out = [];
  if (a.scene) out.push(`> ${a.scene}`, '');
  if (a.dialogue.length) {
    out.push('## 台词原文', '');
    for (const d of a.dialogue) {
      if (d.speaker) out.push(`**${d.speaker}**`, '');
      if (d.original) out.push(`> ${d.original}`, '');
      if (d.reading) out.push(`*${d.reading}*`, '');
      if (d.translation) out.push(`**译文**：${d.translation}`, '');
      if (d.note) out.push(`**语感**：${d.note}`, '');
      out.push('');
    }
  } else if (a.noDialogueReason) {
    out.push('## 画面说明', '', a.noDialogueReason, '');
  }
  const examMode = a.study && (a.study.mode === 'n2' || a.study.mode === 'cet') ? a.study.mode : '';
  if (a.vocabulary.length) {
    if (examMode) {
      const title = examMode === 'n2' ? '日语 N2' : '英语四六级';
      out.push(`## 考级词汇（${title}）`, '');
      if (a.study.summary) out.push(`> ${a.study.summary}`, '');
      for (const v of a.vocabulary) {
        const read = v.reading ? `（${v.reading}）` : '';
        const tags = [v.level, v.pos].filter(Boolean).join(' · ');
        out.push(`### ${v.word}${read}${tags ? ` · ${tags}` : ''}`, '');
        if (v.meaning) out.push(`- **本句含义**：${v.meaning}`);
        const detail = v.detail || v.note;
        if (detail) out.push(`- **考级详解**：${detail}`);
        if (v.collocations && v.collocations.length) out.push(`- **常用搭配**：${v.collocations.join('；')}`);
        if (v.confusables && v.confusables.length) out.push(`- **近义 / 易混**：${v.confusables.join('；')}`);
        if (v.examTip) out.push(`- **考点**：${v.examTip}`);
        if (v.example) out.push(`- **例句**：${v.example}${v.exampleTranslation ? `（${v.exampleTranslation}）` : ''}`);
        out.push('');
      }
    } else {
      out.push('## 生词与表达', '');
      for (const v of a.vocabulary) {
        const read = v.reading ? `（${v.reading}）` : '';
        const pos = v.pos ? ` · ${v.pos}` : '';
        out.push(`- **${v.word}**${read}${pos}：${v.meaning}${v.note ? ` —— ${v.note}` : ''}`);
      }
      out.push('');
    }
  }
  if (a.grammar.length) {
    out.push('## 语法与语感', '');
    for (const g of a.grammar) out.push(`- **${g.point}**：${g.explanation}`);
    out.push('');
  }
  if (a.culture) out.push('## 语境与文化', '', a.culture, '');
  if (a.takeaway) out.push('---', '', `**记住这一句**：${a.takeaway}`);
  return out.join('\n').trim();
}

export function deriveNoteTitle(a, fallbackTime = '') {
  if (!a) return `台词笔记 ${fallbackTime}`.trim();
  if (a.dialogue?.length) {
    const line = a.dialogue[0].original || a.dialogue[0].translation || '';
    return truncateTitle(line, 34);
  }
  if (a.scene) return truncateTitle(a.scene, 28);
  if (a.rawText) {
    const first = a.rawText.split('\n').find((l) => l.trim()) || 'AI 解析';
    return truncateTitle(first.replace(/^[#>\-*\s]+/, ''), 30);
  }
  return `台词笔记 ${fallbackTime}`.trim();
}

function truncateTitle(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t || '未命名笔记';
}

export function buildInitialTags(a) {
  const tags = [];
  if (a?.language) tags.push(a.language);
  const examMode = a?.study && (a.study.mode === 'n2' || a.study.mode === 'cet') ? a.study.mode : '';
  if (examMode) {
    tags.push('考级词汇', examMode === 'n2' ? 'N2' : '四六级');
  } else {
    if (a?.dialogue?.length) tags.push('台词');
    if (a?.vocabulary?.length) tags.push('生词');
  }
  return [...new Set(tags)].filter((t) => t && t.length <= 12).slice(0, 3);
}

export function speakText(text, code = '') {
  if (!('speechSynthesis' in window) || !text) return false;
  try {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(String(text).slice(0, 500));
    const map = { ja: 'ja-JP', en: 'en-US', zh: 'zh-CN', ko: 'ko-KR', fr: 'fr-FR', de: 'de-DE', es: 'es-ES' };
    u.lang = map[code] || 'en-US';
    u.rate = code === 'ja' ? 0.92 : 0.96;
    window.speechSynthesis.speak(u);
    return true;
  } catch {
    return false;
  }
}

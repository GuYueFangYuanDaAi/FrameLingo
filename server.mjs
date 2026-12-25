// 帧语 FrameLingo 本机服务：静态文件 + AI 代理（零运行时依赖）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { normalizeStudyMode, buildAnalysisPrompts } from './public/js/study-modes.js';
import { sanitizeCustomHits } from './public/js/word-match.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 5173;
const MAX_BODY = 28 * 1024 * 1024;
const AI_TIMEOUT_MS = 120_000;
const TEST_TIMEOUT_MS = 35_000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

// ---------- 模型提示词 ----------
const LANG_NAMES = {
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
};

function buildTestPrompt() {
  return {
    system: 'You are a connectivity tester. Reply with exactly: OK',
    user: '请只回复：OK',
  };
}

// ---------- OpenCode Go 订阅网关（https://opencode.ai/inference/go） ----------
// 官方要求推理请求带稳定的 x-opencode-session 与自有 User-Agent；与 public/js/ai.js 的规则保持一致。
const GO_SESSION_RE = /^ses_[A-Za-z0-9_-]{8,64}$/;
const GO_NO_THINK_MODELS = new Set(['hy4', 'hy4-flash']);
function isOpenCodeGo(s) {
  if (!s) return false;
  if (s.provider === 'opencode-go') return true;
  try {
    const u = new URL(String(s.baseUrl || ''));
    return /(^|\.)opencode\.ai$/i.test(u.hostname) && /^\/(?:inference|zen)\/go(?:\/|$)/i.test(u.pathname);
  } catch {
    return false;
  }
}

// ---------- 上游模型调用 ----------
class UpstreamError extends Error {
  constructor(message, status = 502, detail = '') {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

function normalizeSettings(raw) {
  if (!raw || typeof raw !== 'object') throw new UpstreamError('缺少模型设置', 400);
  const protocol = ['openai', 'anthropic', 'gemini', 'deepseek'].includes(raw.protocol) ? raw.protocol : 'openai';
  const baseUrl = String(raw.baseUrl || '').trim().replace(/\/+$/, '');
  const model = String(raw.model || '').trim();
  const apiKey = String(raw.apiKey || '').trim();
  const lang = LANG_NAMES[raw.lang] ? raw.lang : 'zh-CN';
  const mode = normalizeStudyMode(raw.mode);
  const extraPrompt = String(raw.extraPrompt || '').trim().slice(0, 800);
  const provider = String(raw.provider || 'custom').slice(0, 40);
  if (!/^https?:\/\//i.test(baseUrl)) throw new UpstreamError('Base URL 需要以 http:// 或 https:// 开头', 400);
  if (!model) throw new UpstreamError('请填写模型名称', 400);
  if (model.length > 160 || baseUrl.length > 500) throw new UpstreamError('设置内容过长', 400);
  const rawSession = String(raw.sessionId || '').trim();
  const sessionId = GO_SESSION_RE.test(rawSession) ? rawSession : `ses_${randomBytes(16).toString('hex')}`;
  return { protocol, baseUrl, model, apiKey, lang, mode, extraPrompt, provider, sessionId };
}

function endpointFor(s, kind) {
  const base = s.baseUrl.replace(/\/+$/, '');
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

function textFromContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((p) => (typeof p === 'string' ? p : p?.text || p?.content || '')).join('');
  }
  return '';
}

function extractErrorMessage(data, fallbackText) {
  if (!data) return (fallbackText || '').slice(0, 500);
  if (typeof data === 'string') return data.slice(0, 500);
  const e = data.error;
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object') return e.message || e.msg || JSON.stringify(e).slice(0, 500);
  return data.message || data.msg || data.detail || (fallbackText || '').slice(0, 500) || '模型服务返回了错误';
}

async function callProvider(s, { system, user, image, timeoutMs = AI_TIMEOUT_MS, maxTokens = 2600 }) {
  const url = endpointFor(s);
  const signal = AbortSignal.timeout(timeoutMs);
  let res;
  let rawText = '';
  let data = null;
  const go = isOpenCodeGo(s);
  const goHeaders = go ? { 'x-opencode-session': s.sessionId, 'user-agent': 'framelingo/2.0' } : {};

  if (s.protocol === 'anthropic') {
    const content = [];
    if (image) {
      const m = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,(.+)$/s.exec(image);
      if (!m) throw new UpstreamError('截图格式不受支持', 400);
      content.push({ type: 'image', source: { type: 'base64', media_type: m[1] === 'image/jpg' ? 'image/jpeg' : m[1], data: m[2] } });
    }
    content.push({ type: 'text', text: user });
    const body = { model: s.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] };
    const headers = { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...goHeaders };
    if (go) headers.authorization = `Bearer ${s.apiKey}`;
    else if (s.apiKey) headers['x-api-key'] = s.apiKey;
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
    rawText = await res.text();
    try { data = JSON.parse(rawText); } catch { data = null; }
    if (!res.ok) throw new UpstreamError(extractErrorMessage(data, rawText) || `模型接口返回 ${res.status}`, res.status, rawText.slice(0, 800));
    const text = Array.isArray(data?.content) ? data.content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '';
    if (!text.trim()) throw new UpstreamError('模型返回了空内容', 502, rawText.slice(0, 500));
    return { text, model: data?.model || s.model };
  }

  if (s.protocol === 'gemini') {
    const headers = { 'content-type': 'application/json', ...goHeaders };
    if (go) headers.authorization = `Bearer ${s.apiKey}`;
    else if (s.apiKey) headers['x-goog-api-key'] = s.apiKey;
    const parts = [];
    if (image) {
      const m = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,(.+)$/s.exec(image);
      if (!m) throw new UpstreamError('截图格式不受支持', 400);
      parts.push({ inline_data: { mime_type: m[1] === 'image/jpg' ? 'image/jpeg' : m[1], data: m[2] } });
    }
    parts.push({ text: user });
    const body = {
      system_instruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts }],
      generationConfig: { temperature: 0.25, maxOutputTokens: 4096 },
    };
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
    rawText = await res.text();
    try { data = JSON.parse(rawText); } catch { data = null; }
    if (!res.ok) throw new UpstreamError(extractErrorMessage(data, rawText) || `模型接口返回 ${res.status}`, res.status, rawText.slice(0, 800));
    const cand = data?.candidates?.[0];
    const text = Array.isArray(cand?.content?.parts) ? cand.content.parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('') : '';
    if (!text.trim()) {
      const reason = data?.promptFeedback?.blockReason || cand?.finishReason || '';
      throw new UpstreamError(reason ? `Gemini 未返回文本内容（${reason}）` : '模型返回了空内容', 502, rawText.slice(0, 500));
    }
    return { text, model: data?.modelVersion || s.model };
  }

  // OpenAI-compatible chat/completions
  const content = image
    ? [{ type: 'text', text: user }, { type: 'image_url', image_url: { url: image, detail: 'high' } }]
    : user;
  const headers = { 'content-type': 'application/json', ...goHeaders };
  if (s.apiKey) headers.authorization = `Bearer ${s.apiKey}`;
  const body = { model: s.model, messages: [{ role: 'system', content: system }, { role: 'user', content }] };
  // OpenCode Go：显式限制输出长度（通用 2600 / 考级 3600），对支持关闭思考的模型走 reasoning_effort: none
  if (go) {
    body.max_tokens = maxTokens;
    if (GO_NO_THINK_MODELS.has(s.model)) body.reasoning_effort = 'none';
  }
  // DeepSeek 官方协议：关闭深度思考（更快返回精读 JSON），并显式限制输出长度
  if (s.protocol === 'deepseek') {
    body.max_tokens = maxTokens;
    body.thinking = { type: 'disabled' };
  }
  res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  rawText = await res.text();
  try { data = JSON.parse(rawText); } catch { data = null; }
  if (!res.ok) throw new UpstreamError(extractErrorMessage(data, rawText) || `模型接口返回 ${res.status}`, res.status, rawText.slice(0, 800));
  const msg = data?.choices?.[0]?.message;
  const text = textFromContent(msg?.content);
  if (!text.trim()) {
    const refusal = msg?.refusal || '';
    throw new UpstreamError(refusal ? `模型拒绝了本次请求：${refusal}` : '模型返回了空内容', 502, rawText.slice(0, 500));
  }
  return { text, model: data?.model || s.model };
}

// 从模型回复里尽量提取 JSON
function parseModelJSON(text) {
  if (!text) return null;
  let t = String(text).trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence) t = fence[1].trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const slice = t.slice(start, end + 1);
  const attempts = [
    slice,
    slice.replace(/,\s*([}\]])/g, '$1'),
    slice.replace(/[\u201c\u201d]/g, '"').replace(/,\s*([}\]])/g, '$1'),
  ];
  for (const candidate of attempts) {
    try {
      const obj = JSON.parse(candidate);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
    } catch { /* try next */ }
  }
  return null;
}

function friendlyNetworkError(err) {
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return '模型响应超时，请稍后重试';
  const code = err?.cause?.code || err?.code || '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '无法解析模型接口域名，请检查 Base URL 或网络';
  if (code === 'ECONNREFUSED') return '连接被拒绝，请检查 Base URL 是否正确、本地模型是否已启动';
  if (code === 'CERT_HAS_EXPIRED' || code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'SELF_SIGNED_CERT_IN_CHAIN') return '模型接口的 HTTPS 证书校验失败';
  return `无法连接模型接口${code ? `（${code}）` : ''}`;
}

// ---------- HTTP ----------
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const len = Number(req.headers['content-length'] || 0);
    if (len > MAX_BODY) {
      reject(new UpstreamError('请求内容过大（上限约 28MB），请使用更小的截图', 413));
      req.resume();
      return;
    }
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new UpstreamError('请求内容过大（上限约 28MB）', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        resolve(parsed);
      } catch {
        reject(new UpstreamError('请求体不是合法的 JSON', 400));
      }
    });
    req.on('error', (err) => reject(new UpstreamError(`读取请求失败：${err.message}`, 400)));
  });
}

async function handleAnalyze(req, res) {
  const body = await readJsonBody(req);
  const s = normalizeSettings(body.settings);
  const image = typeof body.image === 'string' ? body.image : '';
  const subtitle = String(body.subtitle || '').trim().slice(0, 1200);
  const context = String(body.context || '').trim().slice(0, 600);
  if (image) {
    if (!/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/.test(image)) {
      throw new UpstreamError('缺少有效的视频帧截图', 400);
    }
    if (image.length > 14 * 1024 * 1024) throw new UpstreamError('截图过大，请重试', 413);
  } else if (!subtitle) {
    // 省 Token 的纯文字模式：允许不带截图，但必须带台词文本
    throw new UpstreamError('缺少视频帧截图或台词文本', 400);
  }
  const langName = LANG_NAMES[s.lang];
  const customHits = sanitizeCustomHits(body.customHits);
  const prompts = buildAnalysisPrompts({
    langName, extraPrompt: s.extraPrompt, subtitle, context, mode: s.mode, hasImage: Boolean(image), customHits,
    builtinEnabled: body.builtinEnabled !== false,
  });
  const result = await callProvider(s, { system: prompts.system, user: prompts.user, image: image || null, maxTokens: prompts.maxTokens });
  const parsed = parseModelJSON(result.text);
  sendJson(res, 200, {
    ok: true,
    raw: result.text,
    parsed: parsed || null,
    parsedOk: Boolean(parsed),
    model: result.model || s.model,
    provider: s.provider,
    mode: prompts.mode,
    input: prompts.input,
    usageHint: parsed ? undefined : '模型没有按 JSON 格式回复，已改用原文展示',
  });
}

async function handleTest(req, res) {
  const body = await readJsonBody(req);
  const s = normalizeSettings(body.settings);
  const { system, user } = buildTestPrompt();
  const result = await callProvider(s, { system, user, image: null, timeoutMs: TEST_TIMEOUT_MS, maxTokens: 32 });
  sendJson(res, 200, { ok: true, text: String(result.text).trim().slice(0, 120), model: result.model || s.model });
}

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400).end('bad request');
    return;
  }
  if (rel === '/') rel = '/index.html';
  const file = path.resolve(PUBLIC_DIR, `.${rel}`);
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('404 · 这里什么都没有');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const headers = {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': ext === '.html' || ext === '.css' || ext === '.js' ? 'no-cache' : 'public, max-age=300',
      'accept-ranges': 'bytes',
      'x-content-type-options': 'nosniff',
    };
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (m) {
        let start = m[1] === '' ? NaN : Number(m[1]);
        let end = m[2] === '' ? NaN : Number(m[2]);
        if (Number.isNaN(start) && Number.isNaN(end)) { res.writeHead(416, { 'content-range': `bytes */${stat.size}` }).end(); return; }
        if (Number.isNaN(start)) { start = Math.max(0, stat.size - end); end = stat.size - 1; }
        else if (Number.isNaN(end) || end >= stat.size) end = stat.size - 1;
        if (start > end || start >= stat.size) { res.writeHead(416, { 'content-range': `bytes */${stat.size}` }).end(); return; }
        headers['content-range'] = `bytes ${start}-${end}/${stat.size}`;
        headers['content-length'] = end - start + 1;
        res.writeHead(206, headers);
        fs.createReadStream(file, { start, end }).pipe(res);
        return;
      }
    }
    headers['content-length'] = stat.size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const method = req.method || 'GET';
  let pathname = '/';
  try {
    pathname = new URL(req.url || '/', 'http://localhost').pathname;
  } catch {
    res.writeHead(400).end('bad request');
    return;
  }
  try {
    if (pathname === '/api/analyze') {
      if (method !== 'POST') { sendJson(res, 405, { error: '只支持 POST' }); return; }
      await handleAnalyze(req, res);
      return;
    }
    if (pathname === '/api/test') {
      if (method !== 'POST') { sendJson(res, 405, { error: '只支持 POST' }); return; }
      await handleTest(req, res);
      return;
    }
    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: '未知接口' });
      return;
    }
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end('method not allowed');
      return;
    }
    serveStatic(req, res, pathname);
  } catch (err) {
    if (res.headersSent) { try { res.end(); } catch { /* noop */ } return; }
    if (err instanceof UpstreamError) {
      sendJson(res, err.status >= 400 && err.status <= 599 ? err.status : 502, { error: err.message, detail: err.detail || '' });
      return;
    }
    const isNetwork = err instanceof TypeError || err?.name === 'TimeoutError' || err?.name === 'AbortError';
    const msg = isNetwork ? friendlyNetworkError(err) : '服务内部发生错误';
    sendJson(res, isNetwork ? 502 : 500, { error: msg, detail: String(err?.message || err).slice(0, 500) });
  }
});

server.on('clientError', (err, socket) => {
  try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch { /* noop */ }
});

server.listen(PORT, () => {
  console.log(`\n  帧语 FrameLingo 已启动 → http://localhost:${PORT}\n  视频与笔记都在本机；AI 请求由本机代理转发给你配置的模型服务。\n`);
});

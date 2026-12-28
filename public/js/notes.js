// 笔记：列表、编辑器、画面批注（画笔/荧光笔/橡皮）、导入导出
import {
  $, $$, esc, uid, formatTime, relativeTime, truncate, downloadText, toast, confirmDialog,
  icon, renderMarkdown, stripMarkdown, deepClone,
} from './util.js';
import { dbGetAllNotes, dbPutNote, dbDeleteNote } from './db.js';
import { isNative, syncNoteFile, syncNoteAudioFile, removeNoteFile, setNativeLightBars } from './bridge.js';
import { sanitizeAudioClips, formatAudioClock } from './audio-clip.js';
import { noteTier, tierRank, tierDef, sanitizeNoteCount } from './note-growth.js';
import { CATEGORY_UNCATEGORIZED, categoriesFromNotes, sanitizeCategory } from './note-category.js';

const COLORS = ['#ff5a3c', '#ffd23f', '#45d6c2', '#5aa9ff', '#ffffff'];
const COMMENT_PLACEHOLDER = '写下你的理解、疑问或记忆点…';

function readFileText(file, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    if (file.size > maxBytes) { reject(new Error('文件过大')); return; }
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ''));
    fr.onerror = () => reject(new Error('读取文件失败'));
    fr.readAsText(file, 'utf-8');
  });
}

function isDataImage(v) {
  return typeof v === 'string' && /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=\s]+$/.test(v) && v.length < 12 * 1024 * 1024;
}

function safeFilename(s = 'note') {
  return String(s).replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 48) || 'note';
}

function isDataImageUrl(v) {
  return typeof v === 'string' && /^data:image\//.test(v);
}

/** 把原声段落插到「## 台词原文」小节正下方；没有该小节时追加到正文末尾。 */
function placeAudioUnderDialogue(body, audioLines = []) {
  const base = String(body || '').replace(/\r\n?/g, '\n').trimEnd();
  const block = (Array.isArray(audioLines) ? audioLines : []).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!block) return base;
  if (!base) return block;
  const lines = base.split('\n');
  const start = lines.findIndex((line) => /^##\s+台词原文\s*$/.test(line.trim()));
  if (start < 0) return `${base}\n\n${block}`;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    const t = lines[i].trim();
    if (/^##\s+/.test(t) || /^-{3,}$/.test(t)) { end = i; break; }
  }
  const before = lines.slice(0, end).join('\n').replace(/\n+$/, '');
  const after = lines.slice(end).join('\n').replace(/^\n+/, '');
  return after ? `${before}\n\n${block}\n\n${after}` : `${before}\n\n${block}`;
}

// 生成一条笔记的 Markdown（内嵌截图），用于导出与同步到 Android 指定的笔记文件夹
// audioFiles：同步到笔记文件夹时随 Markdown 一起写出的原声旁路文件名（按 audioClips 顺序），浏览器下载式导出不传
export function buildNoteMarkdown(note, imgOverride = '', opts = {}) {
  const n = note || {};
  const lines = [`# ${n.title || '未命名笔记'}`, ''];
  const category = sanitizeCategory(n.category);
  const meta = [`来自视频《${n.videoName || '本地视频'}》`, ...(category ? [`归类：${category}`] : []), formatTime(n.time || 0), new Date(n.updatedAt || n.createdAt || Date.now()).toLocaleString('zh-CN')];
  lines.push(`> ${meta.join(' · ')}`, '');
  let img = imgOverride || n.annotatedImage || n.baseImage || '';
  if (img && !isDataImageUrl(img)) img = n.baseImage || '';
  if (img) lines.push(`![视频截图](${img.startsWith('data:') ? img : `data:image/jpeg;base64,${img.split(',')[1] || ''}`})`, '');
  if (n.tags?.length) lines.push(n.tags.map((t) => `#${t}`).join(' '), '');
  const content = String(n.content || '').replace(/\r\n?/g, '\n').trimEnd();
  const clips = sanitizeAudioClips(n.audioClips || []);
  const audioLines = [];
  if (clips.length) {
    audioLines.push('## 原声', '');
    clips.forEach((c, i) => {
      const label = `原声 ${i + 1}（${formatAudioClock(c.duration || Math.max(0, c.end - c.start))}）${c.text ? `：${c.text.slice(0, 80)}` : ''}`;
      const file = Array.isArray(opts.audioFiles) ? opts.audioFiles[i] : '';
      audioLines.push(file ? `- [${label}](${encodeURI(file)})` : `- ${label}`);
    });
    audioLines.push('');
  }
  lines.push(audioLines.length ? placeAudioUnderDialogue(content, audioLines) : content, '');
  const comments = (n.comments || []).map((c) => String(c.text || '').trim()).filter(Boolean);
  if (comments.length) {
    lines.push('## 我的批注', '');
    comments.forEach((text, i) => lines.push(`${i + 1}. ${text}`));
    lines.push('');
  }
  return lines.join('\n');
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('无法读取笔记截图'));
    img.src = src;
  });
}

function autoGrow(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = `${Math.max(38, Math.min(320, textarea.scrollHeight + 2))}px`;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx, cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

export class NotesController {
  constructor(ctx = {}) {
    this.ctx = ctx; // { getVideo, seekTo, onChange, goTab }
    this.notes = [];
    this.query = '';
    this.onlyCurrent = false;
    this.categoryFilter = ''; // 笔记列表归类筛选（空串 = 全部；__none__ = 未归类）
    this.saving = false;
    this.ed = {
      open: false, noteId: null, baseNote: null, draft: null, img: null,
      strokes: [], history: [], currentStroke: null, drawing: false, erasing: false,
      tool: 'pen', color: COLORS[0], dirty: false, mode: 'edit', lastPoint: null, fresh: false,
    };
    this.el = {
      list: $('#notes-list'), search: $('#notes-search'), filter: $('#notes-filter-current'), category: $('#notes-category-filter'), categoryBar: $('#notes-category-bar'),
      exportAll: $('#btn-notes-export'), importBtn: $('#btn-notes-import'), importInput: $('#input-notes-import'),
      modal: $('#modal-note'), canvas: $('#anno-canvas'), hint: $('#anno-hint'), annoCount: $('#anno-count'),
      comments: $('#ne-comments-list'), commentCount: $('#ne-comment-count'), addComment: $('#ne-add-comment'),
      title: $('#ne-title'), tags: $('#ne-tags'), content: $('#ne-content'), preview: $('#ne-content-preview'),
      neCategory: $('#ne-category'), neCategoryRow: $('#ne-category-row'),
      modeBox: $('#ne-content-mode'), save: $('#ne-save'), cancel: $('#ne-cancel'), close: $('#ne-close'),
      del: $('#ne-delete'), exportOne: $('#ne-export'), seek: $('#ne-seek'), saveState: $('#ne-save-state'),
      undo: $('#anno-undo'), clear: $('#anno-clear'), sourceMeta: $('#ne-source-meta'), audio: $('#ne-audio'),
    };
    // 原声播放器（笔记里的角色发音）：单例 <audio>，自己处理「循环洗脑」（播完回到 0 再播，直到再次点击）
    this.audio = { el: null, noteId: '', clipId: '', playing: false, loop: false };
    this.bindList();
    this.bindEditor();
    this.bindAnnotation();
  }

  async init() {
    try {
      const loaded = await dbGetAllNotes();
      this.notes = loaded.map((n) => ({ ...n, category: sanitizeCategory(n.category) }));
    } catch (err) {
      this.notes = [];
      toast(`读取本地笔记失败：${err.message}`, { type: 'error' });
    }
    this.renderList();
    this.notify();
  }

  notify() { this.ctx.onChange?.(); }
  getById(id) { return this.notes.find((n) => n.id === id) || null; }

  // ================= 笔记原声（角色发音） =================
  ensureAudioEl() {
    if (this.audio.el) return this.audio.el;
    const el = new Audio();
    el.preload = 'auto';
    el.addEventListener('ended', () => {
      if (this.audio.loop && this.audio.playing) {
        this.countListen(this.audio.noteId, 1); // 循环洗脑：每重复一轮读音听取次数 +1
        try { el.currentTime = 0; const p = el.play(); p?.catch?.(() => {}); } catch { /* ignore */ }
        return;
      }
      this.audio.playing = false;
      this.audio.loop = false;
      this.updateAudioUI();
    });
    this.audio.el = el;
    return el;
  }

  /** 读音听取计数：播放一次 / 循环洗脑每回卷一轮各 +1；生成笔记后首次编辑会话内的试听不计。 */
  countListen(noteId, amount = 1) {
    if (!noteId) return;
    if (this.ed.open && this.ed.fresh && this.ed.noteId === noteId) return;
    const note = this.getById(noteId);
    if (!note) return;
    const add = Math.max(1, Math.floor(Number(amount) || 1));
    const updated = { ...note, listenCount: sanitizeNoteCount(note.listenCount) + add };
    this.notes = this.notes.map((n) => (n.id === noteId ? updated : n));
    dbPutNote(updated).catch(() => {});
    if (this.ed.open && this.ed.noteId === noteId) {
      if (this.ed.draft) this.ed.draft.listenCount = updated.listenCount;
      if (this.ed.baseNote) this.ed.baseNote.listenCount = updated.listenCount;
    }
    this.ctx.onStudyEvent?.('listens', { noteId, amount: add });
    this.notify();
  }

  getAudioState() {
    const a = this.audio; const el = a.el;
    const note = this.getById(a.noteId);
    const clip = note?.audioClips?.find((c) => c.id === a.clipId) || null;
    return {
      noteId: a.noteId, clipId: a.clipId, playing: Boolean(a.playing && el && !el.paused && !el.ended), flaggedPlaying: Boolean(a.playing), loop: Boolean(a.playing && a.loop),
      currentTime: el ? Number(el.currentTime) || 0 : 0, duration: el && Number.isFinite(el.duration) ? el.duration : (clip ? clip.duration : 0),
      srcPrefix: el ? String(el.src || '').slice(0, 24) : '',
    };
  }

  stopAudio() {
    const a = this.audio;
    if (a.el) { try { a.el.pause(); a.el.currentTime = 0; } catch { /* ignore */ } }
    a.playing = false; a.loop = false; a.noteId = ''; a.clipId = '';
    this.updateAudioUI();
  }

  async playClip(note, clip, { loop = false } = {}) {
    if (!note || !clip || !clip.dataUrl) return false;
    const a = this.audio; const el = this.ensureAudioEl();
    const same = a.noteId === note.id && a.clipId === clip.id;
    if (same && a.playing) { // 再点一次正在播放的片段：停止
      try { el.pause(); el.currentTime = 0; } catch { /* ignore */ }
      a.playing = false; a.loop = false;
      this.updateAudioUI();
      return false;
    }
    a.noteId = note.id; a.clipId = clip.id; a.loop = Boolean(loop); a.playing = true;
    el.loop = false;
    if (el.getAttribute('src') !== clip.dataUrl) el.src = clip.dataUrl;
    try { el.currentTime = 0; } catch { /* ignore */ }
    this.updateAudioUI();
    try { await el.play(); }
    catch {
      if (a.noteId === note.id && a.clipId === clip.id) { a.playing = false; a.loop = false; this.updateAudioUI(); }
      toast('原声播放失败，请再试一次', { type: 'warn' });
      return false;
    }
    this.countListen(note.id, 1);
    return true;
  }

  /** 「循环洗脑」按钮：点一下一直循环，直到再次点击（同一按钮）或播放别的片段 / 关闭编辑器。 */
  async toggleClipLoop(note, clip) {
    if (!note || !clip || !clip.dataUrl) return false;
    const a = this.audio; const el = this.ensureAudioEl();
    const same = a.noteId === note.id && a.clipId === clip.id;
    if (same && a.playing && a.loop) {
      try { el.pause(); el.currentTime = 0; } catch { /* ignore */ }
      a.playing = false; a.loop = false;
      this.updateAudioUI();
      return false;
    }
    a.noteId = note.id; a.clipId = clip.id; a.loop = true; a.playing = true;
    if (el.getAttribute('src') !== clip.dataUrl) el.src = clip.dataUrl;
    try { el.currentTime = 0; } catch { /* ignore */ }
    this.updateAudioUI();
    try { await el.play(); }
    catch {
      if (a.noteId === note.id && a.clipId === clip.id) { a.playing = false; a.loop = false; this.updateAudioUI(); }
      toast('原声播放失败，请再试一次', { type: 'warn' });
      return false;
    }
    this.countListen(note.id, 1);
    return true;
  }

  /** 笔记列表卡片上的原声胶囊：点一下播放，再点停止。 */
  toggleNoteAudio(noteId) {
    const note = this.getById(noteId);
    const clip = note?.audioClips?.[0];
    if (!note || !clip) return;
    if (this.audio.noteId === noteId && this.audio.playing) { this.stopAudio(); return; }
    this.playClip(note, clip, { loop: false });
  }

  updateAudioUI() {
    const a = this.audio;
    // 列表卡片上的原声胶囊
    $$('#notes-list [data-action="play-audio"]').forEach((btn) => {
      const on = a.playing && btn.dataset.noteId === a.noteId;
      btn.classList.toggle('is-playing', on);
      btn.innerHTML = `${icon(on ? 'stop' : 'play')}<span>原声</span>`;
      btn.setAttribute('aria-label', on ? '停止播放原声' : '播放原声');
      btn.setAttribute('aria-pressed', String(on));
    });
    // 编辑器里的「原声 · 角色发音」块
    const host = this.el.audio;
    if (host && !host.classList.contains('hidden')) {
      $$('.ne-audio-item', host).forEach((item) => {
        const cid = item.dataset.clipId;
        const cur = this.ed.open && a.noteId === this.ed.noteId && a.clipId === cid && a.playing;
        const playBtn = item.querySelector('[data-ne-audio="play"]');
        const loopBtn = item.querySelector('[data-ne-audio="loop"]');
        const looping = Boolean(cur && a.loop);
        if (playBtn) {
          playBtn.classList.toggle('is-playing', Boolean(cur));
          playBtn.innerHTML = icon(cur ? 'pause' : 'play');
          playBtn.setAttribute('aria-label', cur ? '停止原声' : '播放原声');
        }
        if (loopBtn) {
          loopBtn.classList.toggle('is-looping', looping);
          loopBtn.setAttribute('aria-pressed', String(looping));
        }
      });
    }
  }

  renderEditorAudio() {
    const host = this.el.audio;
    if (!host) return;
    const note = this.ed.draft;
    const clips = sanitizeAudioClips(note?.audioClips || []);
    if (!clips.length) { host.classList.add('hidden'); host.innerHTML = ''; return; }
    host.innerHTML = `<div class="ne-audio-head"><span>原声 · 角色发音</span><span>${clips.length} 段 · 随时可听</span></div>` + clips.map((c) => `<div class="ne-audio-item" data-clip-id="${esc(c.id)}">
        <button class="ne-audio-play" type="button" data-ne-audio="play" aria-label="播放原声" title="播放 / 停止">${icon('play')}</button>
        <span class="ne-audio-text"><b>${esc(c.text || '原声片段')}</b><span>${esc(formatAudioClock(c.duration || Math.max(0, c.end - c.start)))} · 角色原声</span></span>
        <button class="ne-audio-loop" type="button" data-ne-audio="loop" aria-pressed="false" title="循环洗脑：点一下一直循环，直到再次点击">${icon('loop')}<span>循环洗脑</span></button>
      </div>`).join('');
    host.classList.remove('hidden');
    this.updateAudioUI();
  }

  // ================= 列表 =================
  bindList() {
    const e = this.el;
    e.list.addEventListener('click', (ev) => {
      const audioBtn = ev.target.closest('[data-action="play-audio"]');
      if (audioBtn) {
        ev.preventDefault();
        ev.stopPropagation();
        const id = audioBtn.dataset.noteId || audioBtn.closest('[data-note-id]')?.dataset.noteId;
        if (id) this.toggleNoteAudio(id);
        return;
      }
      const open = ev.target.closest('[data-action="open-note"]');
      if (open) {
        const id = open.closest('[data-note-id]')?.dataset.noteId;
        if (id) this.openEditor(id);
        return;
      }
      const action = ev.target.closest('[data-action]')?.dataset.action;
      if (action === 'go-ai') { this.ctx.goTab?.('ai'); return; }
      if (action === 'clear-filter') {
        this.query = '';
        this.onlyCurrent = false;
        this.categoryFilter = '';
        e.search.value = '';
        if (e.category) e.category.value = '';
        this.renderList();
      }
    });
    e.search.addEventListener('input', () => { this.query = e.search.value; this.renderList(); });
    e.filter.addEventListener('click', () => { this.onlyCurrent = !this.onlyCurrent; this.renderList(); });
    e.category?.addEventListener('change', () => { this.categoryFilter = String(e.category.value || ''); this.renderList(); });
    e.exportAll.addEventListener('click', () => this.exportAll());
    e.importBtn.addEventListener('click', () => { e.importInput.value = ''; e.importInput.click(); });
    e.importInput.addEventListener('change', async () => {
      const file = e.importInput.files?.[0];
      if (file) await this.importFile(file);
    });
  }

  renderList() {
    const list = this.el.list;
    const e = this.el;
    const video = this.ctx.getVideo?.();
    if (e.filter) {
      e.filter.classList.toggle('active', this.onlyCurrent);
      e.filter.setAttribute('aria-pressed', String(this.onlyCurrent));
    }
    const total = this.notes.length;
    // 归类筛选下拉：按当前笔记动态生成（全部归类 / 各视频文件夹名 / 未归类）；失效归类回到全部
    const cats = categoriesFromNotes(this.notes);
    if (e.category) {
      const opts = ['<option value="">全部归类</option>', ...cats.list.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`)];
      if (cats.hasUncategorized) opts.push(`<option value="${CATEGORY_UNCATEGORIZED}">未归类</option>`);
      e.category.innerHTML = opts.join('');
      const hasCats = cats.list.length > 0 || cats.hasUncategorized;
      if (e.categoryBar) e.categoryBar.hidden = !hasCats;
      let cf = this.categoryFilter;
      if (cf === CATEGORY_UNCATEGORIZED && !cats.hasUncategorized) cf = '';
      else if (cf && cf !== CATEGORY_UNCATEGORIZED && !cats.list.includes(cf)) cf = '';
      this.categoryFilter = cf;
      e.category.value = cf;
    }
    const q = this.query.trim().toLowerCase();
    let filtered = [...this.notes].sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
    if (this.onlyCurrent) filtered = filtered.filter((n) => video && n.videoKey === video.key);
    if (this.categoryFilter === CATEGORY_UNCATEGORIZED) filtered = filtered.filter((n) => !sanitizeCategory(n.category));
    else if (this.categoryFilter) filtered = filtered.filter((n) => sanitizeCategory(n.category) === this.categoryFilter);
    if (q) {
      filtered = filtered.filter((n) => {
        const hay = [
          n.title, n.content, n.videoName, n.category, ...(n.tags || []),
          ...(n.comments || []).map((c) => c.text),
          ...(n.analysis?.dialogue || []).flatMap((d) => [d.original, d.translation]),
        ].filter(Boolean).join('\n').toLowerCase();
        return hay.includes(q);
      });
    }
    if (!filtered.length) {
      if (!total) {
        list.innerHTML = `<div class="empty-state notes-empty">
          <div class="empty-icon">${icon('note')}</div>
          <h3>还没有笔记</h3>
          <button class="btn btn-ghost sm" type="button" data-action="go-ai">${icon('sparkles')}<span>去 AI 解析</span></button>
        </div>`;
      } else {
        const title = q
          ? `没有找到包含「${esc(truncate(this.query.trim(), 16))}」的笔记`
          : (this.categoryFilter ? '这个归类下还没有笔记' : (this.onlyCurrent && video ? '当前视频还没有笔记' : '还没有符合条件的笔记'));
        list.innerHTML = `<div class="empty-state notes-empty">
          <div class="empty-icon">${icon('search')}</div>
          <h3>${title}</h3>
          <button class="btn btn-ghost sm" type="button" data-action="clear-filter">${icon('refresh')}<span>清除筛选</span></button>
        </div>`;
      }
      return;
    }
    list.innerHTML = filtered.map((n) => this.renderCard(n)).join('');
  }

  renderCard(n) {
    const img = n.annotatedImage || n.baseImage || '';
    const tags = (n.tags || []).slice(0, 3);
    const extraTags = Math.max(0, (n.tags || []).length - tags.length);
    const excerpt = truncate(stripMarkdown(n.content || ''), 64);
    const penCount = (n.strokes || []).length;
    const comments = (n.comments || []).filter((c) => c.text?.trim());
    const source = n.videoName || '本地视频';
    const words = [];
    if (n.analysis?.language) words.push(n.analysis.language);
    const category = sanitizeCategory(n.category);
    const catHtml = category ? `<span class="note-tag is-cat" title="归类：视频所在文件夹「${esc(category)}」">${icon('folder')}<span>${esc(category)}</span></span>` : '';
    const tagsHtml = catHtml + tags.map((t, i) => `<span class="note-tag${i === 0 && n.analysis?.language ? ' is-lang' : ''}">#${esc(t)}</span>`).join('') + (extraTags ? `<span class="note-tag">+${extraTags}</span>` : '');
    const hasAudio = sanitizeAudioClips(n.audioClips || []).length > 0;
    const audioOn = hasAudio && this.audio.playing && this.audio.noteId === n.id;
    return `<article class="note-card" data-note-id="${esc(n.id)}">
      ${hasAudio ? `<button class="note-audio-btn${audioOn ? ' is-playing' : ''}" type="button" data-action="play-audio" data-note-id="${esc(n.id)}" aria-label="${audioOn ? '停止播放原声' : '播放原声'}" aria-pressed="${audioOn}" title="播放这段台词的角色原声">${icon(audioOn ? 'stop' : 'play')}<span>原声</span></button>` : ''}
      <button class="note-open" type="button" data-action="open-note" aria-label="打开笔记：${esc(n.title || '未命名笔记')}">
        <span class="note-thumb">
          ${img ? `<img src="${esc(img)}" alt="" loading="lazy" draggable="false">` : ''}
          <span class="note-time">${formatTime(n.time || 0)}</span>
        </span>
        <span class="note-info">
          <span class="note-title">${esc(n.title || '未命名笔记')}</span>
          <span class="note-excerpt">${esc(excerpt || '（没有正文）')}</span>
          <span class="note-tags">${tagsHtml}</span>
          <span class="note-foot">
            <span class="note-source">${esc(truncate(source, 14))} · ${esc(relativeTime(n.updatedAt || n.createdAt))}</span>
            <span class="note-marks">
              ${penCount ? `<span title="${penCount} 笔涂画">${icon('pen')}${penCount}</span>` : ''}
              ${comments.length ? `<span title="${comments.length} 条批注">${icon('chat')}${comments.length}</span>` : ''}
            </span>
          </span>
        </span>
      </button>
    </article>`;
  }

  async exportAll() {
    if (!this.notes.length) { toast('还没有可导出的笔记', { type: 'info' }); return; }
    const payload = { app: 'FrameLingo', version: 1, exportedAt: new Date().toISOString(), notes: this.notes };
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    if (downloadText(`framelingo-notes-${stamp}.json`, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8')) {
      toast(`已导出 ${this.notes.length} 条笔记（含截图的备份文件）`, { type: 'success' });
    }
  }

  // ================= 同步到 Android 笔记文件夹 =================
  syncNoteToFolder(note, { silent = false } = {}) {
    if (!note || !isNative()) return { ok: true, skipped: true };
    const base = safeFilename(note.title || '未命名笔记');
    const clips = sanitizeAudioClips(note.audioClips || []);
    // 自归类：开启时把笔记写入「<视频文件夹名>影视」子文件夹（未归类 / 关闭时写根目录）
    const folder = String(this.ctx.classifyFolder?.(note) || '');
    // 原声旁路文件：<标题>.原声1.wav、<标题>.原声2.wav……（Markdown 里以链接指向它们）
    const audioNames = clips.map((c, i) => `${base}.原声${i + 1}.wav`);
    const md = buildNoteMarkdown(note, '', { audioFiles: audioNames });
    let res = syncNoteFile(note.id, `${base}.md`, md, folder);
    let audioErr = null;
    if (res?.ok && clips.length) {
      for (let i = 0; i < clips.length; i += 1) {
        const c = clips[i];
        const b64 = String(c.dataUrl || '').split(',')[1] || '';
        const r = syncNoteAudioFile(`${note.id}#a${i + 1}`, audioNames[i], c.mime || 'audio/wav', b64, folder);
        if (r?.skipped) { audioErr = null; break; }
        if (!r?.ok) { audioErr = r || { ok: false }; break; }
      }
    }
    if (!res?.ok && !res?.skipped && !silent) {
      if (res?.code === 'no-folder') {
        toast('笔记已保存在本机，但还没有指定笔记文件夹：回到首页选择「笔记文件夹」后会自动写入', { type: 'info', duration: 5200 });
      } else {
        toast(`笔记已保存在本机，但写入笔记文件夹失败：${res?.error || '未知错误'}`, { type: 'warn', duration: 5200 });
      }
    } else if (res?.ok && audioErr && !silent) {
      toast(`笔记已写入文件夹，但原声文件写入失败：${audioErr.error || '未知错误'}`, { type: 'warn', duration: 5200 });
    }
    return res || { ok: false };
  }

  syncAllToFolder() {
    let ok = 0, fail = 0, firstErr = null;
    for (const note of this.notes) {
      const r = this.syncNoteToFolder(note, { silent: true });
      if (r?.skipped) continue;
      if (r?.ok) ok++;
      else { fail++; if (!firstErr) firstErr = r; }
    }
    return { ok, fail, firstErr };
  }

  async importFile(file) {
    try {
      if (file.size > 120 * 1024 * 1024) throw new Error('备份文件过大');
      const text = await readFileText(file, 120 * 1024 * 1024);
      let data;
      try { data = JSON.parse(text); } catch { throw new Error('不是有效的 JSON 备份文件'); }
      const rawList = Array.isArray(data) ? data : (Array.isArray(data?.notes) ? data.notes : null);
      if (!rawList) throw new Error('文件里没有找到笔记数据');
      const cleaned = [];
      for (const raw of rawList) {
        if (!raw || typeof raw !== 'object') continue;
        const baseImage = isDataImage(raw.baseImage) ? raw.baseImage : (isDataImage(raw.annotatedImage) ? raw.annotatedImage : '');
        const annotatedImage = isDataImage(raw.annotatedImage) ? raw.annotatedImage : baseImage;
        if (!baseImage) continue;
        const now = Date.now();
        cleaned.push({
          id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 80) : uid('note'),
          title: String(raw.title || '未命名笔记').slice(0, 120),
          content: String(raw.content || '').slice(0, 80_000),
          tags: Array.isArray(raw.tags) ? raw.tags.map((t) => String(t).slice(0, 20)).filter(Boolean).slice(0, 10) : [],
          baseImage, annotatedImage,
          strokes: Array.isArray(raw.strokes) ? raw.strokes.slice(0, 3000) : [],
          comments: Array.isArray(raw.comments) ? raw.comments.map((c) => ({
            id: typeof c?.id === 'string' ? c.id : uid('c'),
            text: String(c?.text || '').slice(0, 2000),
            createdAt: Number(c?.createdAt) || now,
          })) : [],
          time: Number(raw.time) || 0,
          videoKey: String(raw.videoKey || ''),
          videoName: String(raw.videoName || '本地视频').slice(0, 240),
          analysis: raw.analysis && typeof raw.analysis === 'object' && !Array.isArray(raw.analysis) ? raw.analysis : null,
          audioClips: sanitizeAudioClips(raw.audioClips || []),
          viewCount: sanitizeNoteCount(raw.viewCount),
          listenCount: sanitizeNoteCount(raw.listenCount),
          category: sanitizeCategory(raw.category),
          createdAt: Number(raw.createdAt) || now,
          updatedAt: Number(raw.updatedAt) || now,
        });
      }
      if (!cleaned.length) throw new Error('没有找到可导入的笔记（需要包含截图数据）');
      const ok = await confirmDialog({
        title: '导入笔记备份',
        message: `找到 ${cleaned.length} 条笔记。相同 ID 的笔记会被覆盖，其余现有笔记保留。是否继续？`,
        confirmText: `导入 ${cleaned.length} 条`,
      });
      if (!ok) return;
      for (const note of cleaned) await dbPutNote(note);
      for (const note of cleaned) this.syncNoteToFolder(note);
      this.notes = await dbGetAllNotes();
      this.renderList();
      this.notify();
      toast(`已导入 ${cleaned.length} 条笔记`, { type: 'success' });
    } catch (err) {
      toast(`导入失败：${err.message}`, { type: 'error' });
    }
  }

  // ================= 新建 / 打开 =================
  async createFromAnalysis({ title, content, tags, baseImage, time, videoKey, videoName, analysis, audioClips = [], category = '' }) {
    const now = Date.now();
    const note = {
      id: uid('note'), title: title || '未命名笔记', content: content || '', tags: Array.isArray(tags) ? tags : [],
      baseImage, annotatedImage: baseImage, strokes: [], comments: [], time: Number(time) || 0,
      videoKey: videoKey || '', videoName: videoName || '本地视频', analysis: analysis || null,
      audioClips: sanitizeAudioClips(audioClips || []),
      viewCount: 0, listenCount: 0,
      category: sanitizeCategory(category),
      createdAt: now, updatedAt: now,
    };
    await dbPutNote(note);
    this.notes = [note, ...this.notes.filter((n) => n.id !== note.id)];
    this.renderList();
    this.syncNoteToFolder(note);
    this.ctx.onStudyEvent?.('created', { noteId: note.id });
    this.notify();
    this.openEditor(note.id, { count: false }); // 生成后自动打开的首次编辑不计入浏览次数
    return note;
  }

  async openEditor(id, { count = true, mode = 'preview' } = {}) {
    let note = this.getById(id);
    if (!note) { toast('这条笔记已不存在', { type: 'error' }); return; }
    this.stopAudio(); // 打开别的笔记时停掉正在播放的原声
    let img;
    try {
      img = await loadImage(note.baseImage || note.annotatedImage);
    } catch (err) {
      toast(err.message, { type: 'error' });
      return;
    }
    const latest = this.getById(id);
    if (!latest) { toast('这条笔记已不存在', { type: 'error' }); return; }
    note = latest;
    if (count) {
      // 回看计数：只有用户生成笔记后再次打开才 +1（首次自动打开传 count:false）
      const prevTier = noteTier(note.viewCount);
      const nextCount = sanitizeNoteCount(note.viewCount) + 1;
      const updated = { ...note, viewCount: nextCount };
      note = updated;
      this.notes = this.notes.map((n) => (n.id === id ? updated : n));
      try { await dbPutNote(updated); } catch (err) { toast(`保存浏览次数失败：${err.message}`, { type: 'warn' }); }
      this.ctx.onStudyEvent?.('reviewed', { noteId: id });
      this.notify();
      const nextTier = noteTier(nextCount);
      if (tierRank(nextTier) > tierRank(prevTier) && nextTier !== 'none') {
        toast(`「${truncate(updated.title || '未命名笔记', 16)}」晋升${tierDef(nextTier).label}段位！`, { type: 'success', duration: 3400 });
      }
    }
    const startMode = mode === 'edit' ? 'edit' : 'preview';
    const draft = deepClone(note);
    this.ed = {
      open: true, noteId: id, baseNote: deepClone(note), draft, img,
      strokes: Array.isArray(draft.strokes) ? draft.strokes.filter((s) => s && Array.isArray(s.points) && s.points.length) : [],
      history: [], currentStroke: null, drawing: false, erasing: false,
      tool: 'pen', color: COLORS[0], dirty: false, mode: startMode, lastPoint: null,
      fresh: !count, // 生成笔记后首次自动打开的编辑会话：试听 / 循环不计入读音次数
    };
    const e = this.el;
    e.title.value = draft.title || '';
    e.tags.value = (draft.tags || []).join(', ');
    if (e.neCategory && e.neCategoryRow) {
      const cat = sanitizeCategory(draft.category);
      e.neCategoryRow.hidden = !cat;
      e.neCategory.textContent = cat ? `归类：${cat}（视频所在文件夹）` : '';
    }
    e.content.value = draft.content || '';
    e.preview.innerHTML = '';
    // 打开笔记默认先呈现「预览」（方便直接复习），需要改正文时再切「编辑」
    this.setContentMode(startMode);
    e.save.disabled = false;
    e.save.textContent = '保存笔记';
    this.renderComments();
    this.setTool('pen');
    this.setColor(COLORS[0]);
    this.el.canvas.width = img.naturalWidth || 1280;
    this.el.canvas.height = img.naturalHeight || 720;
    this.el.undo.disabled = true;
    this.updateSeekButton();
    if (this.el.sourceMeta) {
      this.el.sourceMeta.textContent = `${note.videoName || '本地视频'} · ${formatTime(note.time || 0)}`;
    }
    this.setDirty(false);
    this.renderEditorAudio();
    e.modal.classList.remove('hidden');
    document.body.classList.add('modal-open');
    setNativeLightBars(true);
    this.renderAnnotation();
    this.updateAnnoMeta();
    setTimeout(() => { try { e.close.focus({ preventScroll: true }); } catch { /* noop */ } }, 30);
  }

  isEditorOpen() { return this.ed.open; }

  async requestCloseEditor() {
    if (!this.ed.open || this.saving) return;
    if (this.ed.dirty) {
      const ok = await confirmDialog({
        title: '放弃未保存的修改？',
        message: '笔记里还有没保存的改动，关闭后将丢失这些修改。',
        confirmText: '放弃修改', cancelText: '继续编辑', danger: true,
      });
      if (!ok) return;
    }
    this.closeEditor();
  }

  closeEditor() {
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.el.modal.contains(active)) active.blur();
    this.stopAudio();
    this.saving = false;
    this.ed.open = false;
    this.ed.drawing = false;
    this.ed.fresh = false;
    this.ed.img = null;
    if (this.el.save) { this.el.save.disabled = false; this.el.save.textContent = '保存笔记'; }
    this.el.modal.classList.add('hidden');
    document.body.classList.remove('modal-open');
    setNativeLightBars(false);
    window.speechSynthesis?.cancel?.();
  }

  updateSeekButton() {
    const btn = this.el.seek;
    const { draft } = this.ed;
    if (!btn || !draft) return;
    const video = this.ctx.getVideo?.();
    const can = Boolean(video && video.key === draft.videoKey);
    btn.disabled = !can;
    btn.innerHTML = `${icon('play')}<span>回到视频 ${formatTime(draft.time || 0)}</span>`;
    btn.title = can ? '跳到这条笔记对应的视频画面' : '这条笔记来自其它视频，打开该视频后可用';
  }

  // ================= 编辑器表单 =================
  bindEditor() {
    const e = this.el;
    e.close.addEventListener('click', () => this.requestCloseEditor());
    e.cancel.addEventListener('click', () => this.requestCloseEditor());
    e.save.addEventListener('click', () => this.saveEditor());
    e.modal.addEventListener('mousedown', (ev) => { if (ev.target === e.modal) this.requestCloseEditor(); });
    e.title.addEventListener('input', () => this.setDirty(true));
    e.tags.addEventListener('input', () => this.setDirty(true));
    e.content.addEventListener('input', () => { this.setDirty(true); if (this.ed.mode === 'preview') this.updatePreview(); });
    e.modeBox.addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-mode]');
      if (btn) this.setContentMode(btn.dataset.mode);
    });
    e.addComment.addEventListener('click', () => this.addComment());
    e.comments.addEventListener('input', (ev) => {
      const ta = ev.target.closest('.comment-input');
      if (!ta) return;
      const cid = ta.closest('.comment-row')?.dataset.cid;
      const c = this.ed.draft?.comments?.find((x) => x.id === cid);
      if (c) c.text = ta.value;
      autoGrow(ta);
      this.updateCommentCount();
      this.setDirty(true);
    });
    e.comments.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); this.addComment(); }
    });
    e.comments.addEventListener('click', (ev) => {
      const btn = ev.target.closest('.comment-del');
      if (!btn) return;
      const cid = btn.closest('.comment-row')?.dataset.cid;
      if (!this.ed.draft) return;
      this.ed.draft.comments = this.ed.draft.comments.filter((c) => c.id !== cid);
      this.renderComments();
      this.setDirty(true);
    });
    // 编辑器里的「原声」块：播放 / 停止、「循环洗脑」开关
    e.audio?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-ne-audio]');
      if (!btn || !this.ed.open || !this.ed.draft) return;
      const item = btn.closest('.ne-audio-item');
      const clip = sanitizeAudioClips(this.ed.draft.audioClips || this.ed.baseNote?.audioClips || []).find((c) => c.id === item?.dataset.clipId);
      if (!clip) return;
      if (btn.dataset.neAudio === 'loop') this.toggleClipLoop(this.ed.draft, clip);
      else this.playClip(this.ed.draft, clip, { loop: false });
    });
    e.del.addEventListener('click', () => this.deleteCurrent());
    e.exportOne.addEventListener('click', () => {
      if (!this.ed.draft) return;
      this.exportOne(this.buildDraftForExport());
    });
    e.seek.addEventListener('click', async () => {
      if (e.seek.disabled || !this.ed.draft) return;
      if (this.ed.dirty) {
        const ok = await confirmDialog({
          title: '先跳回视频？', message: '跳回视频会放弃尚未保存的修改。', confirmText: '放弃并跳转', cancelText: '继续编辑', danger: true,
        });
        if (!ok) return;
      }
      const note = this.buildDraftForExport();
      this.closeEditor();
      this.ctx.seekTo?.(note.time || 0);
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden) window.speechSynthesis?.cancel?.(); });
  }

  setDirty(v) {
    this.ed.dirty = Boolean(v);
    const el = this.el.saveState;
    if (!el) return;
    el.textContent = this.ed.dirty ? '有未保存的修改' : '';
    el.classList.toggle('is-dirty', this.ed.dirty);
    this.el.save.textContent = this.ed.dirty ? '保存笔记' : '保存笔记';
  }

  setContentMode(mode) {
    const e = this.el;
    const m = mode === 'preview' ? 'preview' : 'edit';
    this.ed.mode = m;
    $$('button[data-mode]', e.modeBox).forEach((b) => b.classList.toggle('active', b.dataset.mode === m));
    if (m === 'preview') {
      this.updatePreview();
      e.content.classList.add('hidden');
      e.preview.classList.remove('hidden');
    } else {
      e.preview.classList.add('hidden');
      e.content.classList.remove('hidden');
    }
  }

  updatePreview() {
    const text = this.el.content.value.trim();
    this.el.preview.innerHTML = text ? renderMarkdown(text) : '<p class="preview-empty">还没有正文</p>';
  }

  renderComments() {
    const host = this.el.comments;
    const comments = this.ed.draft?.comments || [];
    host.replaceChildren();
    if (!comments.length) {
      const hint = document.createElement('p');
      hint.className = 'comments-empty';
      hint.textContent = '还没有文字批注';
      host.appendChild(hint);
    } else {
      comments.forEach((c, idx) => {
        const row = document.createElement('div');
        row.className = 'comment-row';
        row.dataset.cid = c.id;
        const no = document.createElement('span');
        no.className = 'comment-no';
        no.textContent = String(idx + 1).padStart(2, '0');
        const ta = document.createElement('textarea');
        ta.className = 'comment-input';
        ta.rows = 1;
        ta.maxLength = 2000;
        ta.placeholder = COMMENT_PLACEHOLDER;
        ta.setAttribute('aria-label', `批注 ${idx + 1}`);
        ta.value = c.text || '';
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'comment-del';
        del.title = '删除这条批注';
        del.setAttribute('aria-label', `删除批注 ${idx + 1}`);
        del.innerHTML = icon('x');
        row.append(no, ta, del);
        host.appendChild(row);
        requestAnimationFrame(() => autoGrow(ta));
      });
    }
    this.updateCommentCount();
  }

  updateCommentCount() {
    const comments = this.ed.draft?.comments || [];
    const count = comments.filter((c) => c.text?.trim()).length;
    if (this.el.commentCount) this.el.commentCount.textContent = `${count} 条`;
  }

  addComment() {
    if (!this.ed.draft) return;
    this.ed.draft.comments ||= [];
    this.ed.draft.comments.push({ id: uid('c'), text: '', createdAt: Date.now() });
    this.renderComments();
    this.setDirty(true);
    const inputs = $$('.comment-input', this.el.comments);
    const last = inputs[inputs.length - 1];
    if (last) {
      last.focus({ preventScroll: false });
      last.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  parseTags(str) {
    const arr = String(str || '').split(/[,，、;；\n]+/).map((t) => t.trim().replace(/^#+/, '').slice(0, 18)).filter(Boolean);
    return [...new Set(arr)].slice(0, 8);
  }

  buildDraftForExport() {
    const e = this.el;
    const d = this.ed.draft || {};
    return {
      ...d,
      title: e.title.value.trim() || '未命名笔记',
      tags: this.parseTags(e.tags.value),
      content: e.content.value,
      comments: (d.comments || []).map((c, i) => ({ ...c, text: String(c.text || '').trim(), _idx: i + 1 })).filter((c) => c.text).map(({ _idx, ...c }) => c),
      strokes: deepClone(this.ed.strokes),
      audioClips: sanitizeAudioClips(this.ed.baseNote?.audioClips || d.audioClips || []),
    };
  }

  /** 给已有笔记追加一段原声（手动「存入笔记」时用）；保留已有片段。 */
  async attachAudioClip(noteId, clip) {
    const rawClip = sanitizeAudioClips([clip])[0];
    if (!rawClip) return null;
    const note = this.getById(noteId);
    if (!note) return null;
    const cur = sanitizeAudioClips(note.audioClips || []);
    if (cur.some((c) => c.dataUrl === rawClip.dataUrl)) return note;
    const next = { ...note, audioClips: sanitizeAudioClips([...cur, rawClip]), updatedAt: Date.now() };
    await dbPutNote(next);
    this.notes = [next, ...this.notes.filter((n) => n.id !== next.id)];
    this.renderList();
    this.syncNoteToFolder(next);
    this.notify();
    if (this.ed.open && this.ed.noteId === next.id) {
      if (this.ed.draft) this.ed.draft.audioClips = next.audioClips;
      if (this.ed.baseNote) this.ed.baseNote.audioClips = next.audioClips;
      this.renderEditorAudio();
    }
    return next;
  }

  async saveEditor() {
    if (!this.ed.open || this.saving || !this.ed.draft) return;
    this.saving = true;
    const saveBtn = this.el.save;
    const oldLabel = saveBtn.textContent;
    saveBtn.disabled = true;
    saveBtn.textContent = '保存中…';
    try {
      const draft = this.buildDraftForExport();
      const note = {
        id: this.ed.noteId,
        title: draft.title,
        content: draft.content,
        tags: draft.tags,
        baseImage: this.ed.baseNote.baseImage || this.ed.baseNote.annotatedImage,
        annotatedImage: this.renderAnnotatedDataUrl(),
        strokes: this.ed.strokes,
        comments: draft.comments,
        time: this.ed.baseNote.time || 0,
        videoKey: this.ed.baseNote.videoKey || '',
        videoName: this.ed.baseNote.videoName || '本地视频',
        analysis: this.ed.baseNote.analysis || null,
        category: sanitizeCategory(this.ed.baseNote.category || draft.category),
        audioClips: sanitizeAudioClips(this.ed.baseNote.audioClips || draft.audioClips || []),
        viewCount: sanitizeNoteCount(this.ed.baseNote.viewCount ?? draft.viewCount),
        listenCount: sanitizeNoteCount(this.ed.baseNote.listenCount ?? draft.listenCount),
        createdAt: this.ed.baseNote.createdAt || Date.now(),
        updatedAt: Date.now(),
      };
      await dbPutNote(note);
      this.notes = [note, ...this.notes.filter((n) => n.id !== note.id)];
      this.renderList();
      this.syncNoteToFolder(note);
      this.notify();
      this.saving = false;
      this.ed.dirty = false;
      this.closeEditor();
      this.ctx.onSave?.();
      toast('笔记已保存，画面批注和文字修改都收好了', { type: 'success' });
    } catch (err) {
      this.saving = false;
      saveBtn.disabled = false;
      saveBtn.textContent = oldLabel;
      toast(`保存笔记失败：${err.message}`, { type: 'error' });
    }
  }

  async deleteCurrent() {
    if (!this.ed.draft || this.saving) return;
    const title = this.el.title.value.trim() || '未命名笔记';
    const ok = await confirmDialog({
      title: '删除这条笔记？', message: `「${truncate(title, 26)}」将被永久删除，包含截图、AI 讲解和所有批注，无法恢复。`,
      confirmText: '删除笔记', cancelText: '保留', danger: true,
    });
    if (!ok) return;
    try {
      const id = this.ed.noteId;
      await dbDeleteNote(id);
      removeNoteFile(id);
      this.notes = this.notes.filter((n) => n.id !== id);
      this.renderList();
      this.notify();
      this.ed.dirty = false;
      this.closeEditor();
      this.ctx.onSave?.();
      toast('笔记已删除', { type: 'info' });
    } catch (err) {
      toast(`删除失败：${err.message}`, { type: 'error' });
    }
  }

  exportOne(note) {
    // 正在编辑的笔记导出当前画布上的涂画；其他笔记用已保存的带批注截图。
    let img = '';
    if (this.ed.open && this.ed.noteId === note.id && this.ed.baseNote) img = this.renderAnnotatedDataUrl();
    const text = buildNoteMarkdown(note, img);
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    if (downloadText(`${stamp}-${safeFilename(note.title)}.md`, text, 'text/markdown;charset=utf-8')) {
      toast('已导出为 Markdown（内嵌截图）', { type: 'success' });
    }
  }

  // ================= 画面批注 =================
  bindAnnotation() {
    const canvas = this.el.canvas;
    const pos = (ev) => {
      const r = canvas.getBoundingClientRect();
      return { x: Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width))), y: Math.max(0, Math.min(1, (ev.clientY - r.top) / Math.max(1, r.height))) };
    };
    canvas.addEventListener('pointerdown', (ev) => {
      if (!this.ed.open || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
      ev.preventDefault();
      try { canvas.setPointerCapture(ev.pointerId); } catch { /* noop */ }
      const p = pos(ev);
      if (this.ed.tool === 'eraser') {
        this.pushHistory();
        this.ed.erasing = true;
        this.ed.drawing = true;
        this.ed.lastPoint = p;
        this.eraseAlong(p, p);
      } else {
        this.pushHistory();
        const stroke = {
          tool: this.ed.tool === 'marker' ? 'marker' : 'pen',
          color: this.ed.color,
          size: this.ed.tool === 'marker' ? 0.032 : 0.0065,
          points: [p],
        };
        this.ed.strokes.push(stroke);
        this.ed.currentStroke = stroke;
        this.ed.drawing = true;
      }
      this.renderAnnotation();
      this.updateAnnoMeta();
    });
    canvas.addEventListener('pointermove', (ev) => {
      if (!this.ed.drawing) return;
      const p = pos(ev);
      if (this.ed.erasing) {
        this.eraseAlong(this.ed.lastPoint || p, p);
        this.ed.lastPoint = p;
      } else if (this.ed.currentStroke) {
        const pts = this.ed.currentStroke.points;
        const last = pts[pts.length - 1];
        // 过滤过密的数据点
        if (Math.hypot((p.x - last.x) * canvas.width, (p.y - last.y) * canvas.height) < 1.2) return;
        pts.push(p);
      }
      this.renderAnnotation();
    });
    const finish = (ev) => {
      if (!this.ed.drawing) return;
      try { canvas.releasePointerCapture(ev.pointerId); } catch { /* noop */ }
      this.ed.drawing = false;
      this.ed.erasing = false;
      this.ed.currentStroke = null;
      this.ed.lastPoint = null;
      this.setDirty(true);
      this.updateAnnoMeta();
    };
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('pointercancel', finish);
    $$('.anno-tool').forEach((btn) => btn.addEventListener('click', () => this.setTool(btn.dataset.tool)));
    $$('.swatch').forEach((btn) => btn.addEventListener('click', () => this.setColor(btn.dataset.color)));
    this.el.undo.addEventListener('click', () => this.undo());
    this.el.clear.addEventListener('click', () => this.clearStrokes());
  }

  setTool(tool) {
    this.ed.tool = ['pen', 'marker', 'eraser'].includes(tool) ? tool : 'pen';
    $$('.anno-tool').forEach((b) => {
      const active = b.dataset.tool === this.ed.tool;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    this.el.canvas.dataset.tool = this.ed.tool;
  }

  setColor(color) {
    if (!COLORS.includes(color)) return;
    this.ed.color = color;
    $$('.swatch').forEach((b) => {
      const active = b.dataset.color === color;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    if (this.ed.tool === 'eraser') this.setTool('pen');
  }

  pushHistory() {
    this.ed.history.push(deepClone(this.ed.strokes));
    if (this.ed.history.length > 40) this.ed.history.shift();
    this.el.undo.disabled = false;
  }

  undo() {
    if (!this.ed.history.length) return;
    this.ed.strokes = this.ed.history.pop();
    this.el.undo.disabled = this.ed.history.length === 0;
    this.renderAnnotation();
    this.updateAnnoMeta();
    this.setDirty(true);
  }

  clearStrokes() {
    if (!this.ed.strokes.length) return;
    this.pushHistory();
    this.ed.strokes = [];
    this.renderAnnotation();
    this.updateAnnoMeta();
    this.setDirty(true);
  }

  eraseAlong(a, b) {
    if (!a || !b) return;
    const aspect = this.el.canvas.height / Math.max(1, this.el.canvas.width);
    const hitStroke = (s) => {
      const threshold = Math.max(0.018, (s.size || 0.01) * 1.3);
      const pts = s.points || [];
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const px = p.x, py = p.y * aspect;
        if (pts.length === 1) { if (Math.hypot(px - a.x, py - a.y * aspect) < threshold) return true; continue; }
        const prev = pts[i - 1] || p;
        const d1 = distToSegment(px, py, prev.x, prev.y * aspect, p.x, p.y * aspect);
        const d2 = distToSegment(px, py, a.x, a.y * aspect, b.x, b.y * aspect);
        if (Math.min(d1, d2) < threshold + (s.size || 0.01)) return true;
      }
      return false;
    };
    const before = this.ed.strokes.length;
    this.ed.strokes = this.ed.strokes.filter((s) => !hitStroke(s));
    return this.ed.strokes.length !== before;
  }

  updateAnnoMeta() {
    const n = this.ed.strokes.length;
    this.el.annoCount.textContent = n ? `${n} 笔涂画` : '还没有涂画';
    if (this.el.hint) this.el.hint.hidden = n > 0;
    this.el.clear.disabled = n === 0;
    this.el.undo.disabled = this.ed.history.length === 0;
  }

  renderAnnotation(targetCanvas = this.el.canvas, withBase = true) {
    const ctx = targetCanvas.getContext('2d');
    const w = targetCanvas.width, h = targetCanvas.height;
    ctx.clearRect(0, 0, w, h);
    if (withBase && this.ed.img) ctx.drawImage(this.ed.img, 0, 0, w, h);
    // 荧光笔在下，画笔在上
    const ordered = [...this.ed.strokes].sort((a, b) => (a.tool === 'marker' ? 0 : 1) - (b.tool === 'marker' ? 0 : 1));
    for (const s of ordered) this.paintStroke(ctx, s, w, h);
  }

  paintStroke(ctx, s, w, h) {
    const pts = s.points || [];
    if (!pts.length) return;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = s.color || '#ff5a3c';
    ctx.fillStyle = s.color || '#ff5a3c';
    ctx.globalAlpha = s.tool === 'marker' ? 0.36 : 1;
    ctx.lineWidth = Math.max(1.5, (s.size || 0.007) * w);
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0].x * w, pts[0].y * h, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(pts[0].x * w, pts[0].y * h);
    for (let i = 1; i < pts.length - 1; i++) {
      const p = pts[i], q = pts[i + 1];
      ctx.quadraticCurveTo(p.x * w, p.y * h, ((p.x + q.x) / 2) * w, ((p.y + q.y) / 2) * h);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x * w, last.y * h);
    ctx.stroke();
    ctx.restore();
  }

  renderAnnotatedDataUrl() {
    const base = this.ed.baseNote.baseImage || this.ed.baseNote.annotatedImage;
    if (!this.ed.strokes.length) return base;
    const c = document.createElement('canvas');
    c.width = this.el.canvas.width;
    c.height = this.el.canvas.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(this.ed.img, 0, 0, c.width, c.height);
    const ordered = [...this.ed.strokes].sort((a, b) => (a.tool === 'marker' ? 0 : 1) - (b.tool === 'marker' ? 0 : 1));
    for (const s of ordered) this.paintStroke(ctx, s, c.width, c.height);
    try { return c.toDataURL('image/jpeg', 0.9); } catch { return base; }
  }
}

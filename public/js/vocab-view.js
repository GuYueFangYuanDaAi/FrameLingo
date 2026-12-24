// 词表模式（黑纸白字的长单词清单）视图控制器：
// - 虚拟滚动：只渲染可视窗口内的行（内置词表 + 自定义词库可能有上万条）；
// - 行高 / 分组高度由 CSS 变量 --lx-row-h / --lx-sec-h 决定，手机（≤720px）自动更紧凑、每行只保留词形 + 读音；
// - 右上角搜索：定位到词表里的词（精确 → 前缀 → 子串 → 读音），找不到时给出明确报错；
// - 笔记里记录过的词汇以主题橙色显示；点词汇进入「相关笔记」列表，可打开任意一篇笔记浏览。
import { $, esc, icon, toast, formatTime, relativeTime, truncate } from './util.js';
import { findVocabIndex, noteHitCount, builtinHasWord } from './vocab-list.js';

export class VocabView {
  constructor({ onOpenNote, onGoVideo, onSelectList } = {}) {
    this.onOpenNote = typeof onOpenNote === 'function' ? onOpenNote : (() => {});
    this.onGoVideo = typeof onGoVideo === 'function' ? onGoVideo : (() => {});
    this.onSelectList = typeof onSelectList === 'function' ? onSelectList : (() => {});
    this.el = {
      screen: $('#lexicon-screen'), scroll: $('#lx-scroll'), spacer: $('#lx-spacer'), empty: $('#lx-empty'),
      filter: $('#lx-filter'),
      top: $('#lx-top'), searchBtn: $('#lx-search-btn'), searchBar: $('#lx-search-bar'), searchInput: $('#lx-search-input'),
      searchClose: $('#lx-search-close'), searchMsg: $('#lx-search-msg'),
      notes: $('#lx-notes'), notesBack: $('#lx-notes-back'), notesWord: $('#lx-notes-word'), notesSub: $('#lx-notes-sub'),
      notesList: $('#lx-notes-list'),
    };
    this.active = false;
    this.entries = [];
    this.entryByKey = new Map();
    this.sections = [];
    this.sectionMap = new Map();
    this.hitIndex = new Map();
    this.builtinEnabled = true;
    this.lists = []; // 选择栏选项：全部 / 各内置词表 / 各自定义词库
    this.activeList = 'all';
    this.hasData = false;
    this.items = [];
    this.entryItem = [];
    this.total = 0;
    this.rowH = 76;
    this.secH = 46;
    this.cols = 5; // 一行显示几个词：手机 2 / 平板 3 / 桌面 4–5（来自 CSS 变量 --lx-cols）
    this.range = { start: -1, end: -1 };
    this.foundKey = '';
    this.foundTimer = 0;
    this.searchOpen = false;
    this.notesOpen = false;
    this.notesKey = '';
    this.frame = 0;
    this.resizeTimer = 0;
    this.bind();
  }

  // ------------------------------------------------------------
  // 事件
  // ------------------------------------------------------------
  bind() {
    const el = this.el;
    if (!el.screen) return;
    el.scroll.addEventListener('scroll', () => {
      if (!this.active) return;
      if (this.frame) return;
      this.frame = requestAnimationFrame(() => { this.frame = 0; if (this.active) this.renderWindow(false); });
    }, { passive: true });
    el.searchBtn?.addEventListener('click', () => this.openSearch());
    el.filter?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('.lx-filter-btn[data-lx-list]');
      if (!btn) return;
      const id = btn.dataset.lxList || 'all';
      if (id === this.activeList) return;
      this.onSelectList(id);
    });
    el.searchClose?.addEventListener('click', () => this.closeSearch());
    el.searchInput?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        this.doSearch();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.closeSearch();
      }
    });
    el.searchInput?.addEventListener('input', () => {
      // 用户开始修改关键词后，清掉上一次的报错 / 定位提示
      this.setSearchMessage('', '');
    });
    el.spacer?.addEventListener('click', (ev) => {
      const row = ev.target.closest('.lx-row');
      if (!row) return;
      const entry = this.entries[Number(row.dataset.lxIndex)];
      if (entry) this.openNotes(entry);
    });
    el.notesBack?.addEventListener('click', () => this.closeNotes());
    el.notesList?.addEventListener('click', (ev) => {
      const go = ev.target.closest('[data-lx-action="go-video"]');
      if (go) { this.closeNotes(); this.onGoVideo(); return; }
      const item = ev.target.closest('[data-note-id]');
      if (item && item.dataset.noteId) this.onOpenNote(item.dataset.noteId);
    });
    window.addEventListener('resize', () => {
      if (!this.active) return;
      clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => { if (this.active) this.relayout(); }, 120);
    });
  }

  // ------------------------------------------------------------
  // 数据 / 布局
  // ------------------------------------------------------------
  /**
   * @param {{ entries: Array, sections: Array, hitIndex: Map, builtinEnabled: boolean, lists?: Array, activeList?: string }} data
   */
  setData({ entries = [], sections = [], hitIndex = new Map(), builtinEnabled = true, lists = null, activeList = null } = {}) {
    const prevList = this.activeList || 'all';
    if (lists != null) this.lists = Array.isArray(lists) ? lists : [];
    const nextList = activeList == null ? prevList : (String(activeList || 'all') || 'all');
    const listChanged = this.hasData && nextList !== prevList;
    const anchorKey = this.active && !listChanged ? this.anchorKey() : '';
    this.activeList = nextList;
    this.entries = Array.isArray(entries) ? entries : [];
    this.sections = Array.isArray(sections) ? sections : [];
    this.hitIndex = hitIndex instanceof Map ? hitIndex : new Map();
    this.builtinEnabled = builtinEnabled !== false;
    this.entryByKey = new Map();
    for (const e of this.entries) this.entryByKey.set(e.key, e);
    this.sectionMap = new Map(this.sections.map((s) => [s.id, s]));
    if (listChanged) {
      // 切换单词表：清掉搜索定位 / 报错与相关笔记面板，滚动回到新列表顶部
      clearTimeout(this.foundTimer);
      this.foundTimer = 0;
      this.foundKey = '';
      this.closeNotes({ silent: true });
      this.setSearchMessage('', '');
    }
    if (this.foundKey && !this.entryByKey.has(this.foundKey)) this.foundKey = '';
    if (this.notesOpen && !this.entryByKey.has(this.notesKey)) this.closeNotes({ silent: true });
    this.hasData = true;
    this.measure();
    this.rebuildLayout();
    this.syncEmpty();
    this.renderFilterBar();
    if (listChanged) { if (this.el.scroll) this.el.scroll.scrollTop = 0; }
    else this.restoreAnchorKey(anchorKey);
    this.renderWindow(true);
    if (this.notesOpen) this.renderNotes();
  }

  // 选择栏：每个单词表一个选项，选中后列表只展示该词表的词汇
  renderFilterBar() {
    const bar = this.el.filter;
    if (!bar) return;
    const lists = Array.isArray(this.lists) ? this.lists : [];
    bar.innerHTML = lists.map((l) => {
      const on = l.id === this.activeList;
      const kindTitle = l.kind === 'builtin' ? '内置词表' : (l.kind === 'custom' ? '自定义词库' : '所有词表');
      const count = Number(l.count) || 0;
      return `<button class="lx-filter-btn${on ? ' is-active' : ''}" type="button" role="tab" aria-selected="${on}" data-lx-list="${esc(l.id)}" data-lx-kind="${esc(l.kind || 'all')}" title="${esc(kindTitle)}：${esc(l.label || '')}（${count} 条）"><span class="lx-filter-label">${esc(l.label || '')}</span><span class="lx-filter-count">${count}</span></button>`;
    }).join('');
    this.syncFilterVisibility();
    const activeBtn = bar.querySelector('.lx-filter-btn.is-active');
    if (activeBtn) {
      const left = activeBtn.offsetLeft - Math.max(0, bar.clientWidth - activeBtn.offsetWidth) / 2;
      bar.scrollLeft = Math.max(0, left);
    }
  }

  syncFilterVisibility() {
    const bar = this.el.filter;
    if (!bar) return;
    const lists = Array.isArray(this.lists) ? this.lists : [];
    bar.classList.toggle('hidden', Boolean(this.searchOpen) || lists.length <= 1);
  }

  measure() {
    const cs = this.el.screen ? getComputedStyle(this.el.screen) : null;
    const row = parseFloat(cs?.getPropertyValue('--lx-row-h')) || 0;
    const sec = parseFloat(cs?.getPropertyValue('--lx-sec-h')) || 0;
    const cols = parseInt(cs?.getPropertyValue('--lx-cols'), 10) || 0;
    this.rowH = row > 0 ? row : 76;
    this.secH = sec > 0 ? sec : 46;
    this.cols = cols > 0 ? Math.max(1, Math.min(8, cols)) : 5;
  }

  rebuildLayout() {
    const items = [];
    const entryItem = [];
    let top = 0;
    let lastSection = '';
    let line = null; // 当前正在填充的「一行多词」网格行：{ type:'line', entries:[…], top, height }
    for (const e of this.entries) {
      if (e.sectionId !== lastSection) {
        const sec = this.sectionMap.get(e.sectionId);
        if (sec) {
          items.push({ type: 'section', id: sec.id, title: sec.title, sub: sec.sub, count: sec.count, kind: sec.kind, top, height: this.secH });
          top += this.secH;
          lastSection = e.sectionId;
          line = null; // 分组切换时另起一行，不同词库 / 分组的词不混在同一行
        }
      }
      if (lastSection === '') lastSection = e.sectionId;
      if (!line || line.entries.length >= this.cols) {
        line = { type: 'line', entries: [], top, height: this.rowH };
        items.push(line);
        top += this.rowH;
      }
      line.entries.push(e);
      entryItem[e.idx] = items.length - 1;
    }
    this.items = items;
    this.entryItem = entryItem;
    this.total = top;
    if (this.el.spacer) this.el.spacer.style.height = `${top}px`;
    this.range = { start: -1, end: -1 };
  }

  relayout() {
    if (!this.active) return;
    const key = this.anchorKey();
    this.measure();
    this.rebuildLayout();
    this.restoreAnchorKey(key);
    this.renderWindow(true);
  }

  padTop() { return this.el.spacer?.offsetTop || 0; }

  anchorKey() {
    const y = this.el.scroll.scrollTop - this.padTop() + 6;
    if (y <= 0) return '';
    for (let i = this.findItemAt(y); i < this.items.length; i += 1) {
      if (this.items[i].type === 'line' && this.items[i].entries.length) return this.items[i].entries[0].key;
    }
    return '';
  }

  restoreAnchorKey(key) {
    if (!key) return;
    const e = this.entryByKey.get(key);
    if (!e) return;
    const item = this.items[this.entryItem[e.idx]];
    if (item) this.el.scroll.scrollTop = Math.max(0, this.padTop() + item.top - 6);
  }

  findItemAt(y) {
    const items = this.items;
    let lo = 0;
    let hi = items.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (items[mid].top <= y) { ans = mid; lo = mid + 1; } else { hi = mid - 1; }
    }
    return ans;
  }

  syncEmpty() {
    const empty = this.entries.length === 0;
    if (this.el.empty) this.el.empty.classList.toggle('hidden', !empty);
    if (this.el.spacer) this.el.spacer.classList.toggle('hidden', empty);
    if (this.el.scroll) this.el.scroll.classList.toggle('is-empty', empty);
  }

  // ------------------------------------------------------------
  // 渲染（虚拟窗口）
  // ------------------------------------------------------------
  // 一个词格：上行「词形（橙色 + 圆点）+ 右侧 笔记数 / 级别」，下行「读音 + 释义（手机隐藏）」
  cellHTML(e) {
    const hits = noteHitCount(this.hitIndex, e);
    const hit = hits > 0;
    const found = this.foundKey !== '' && this.foundKey === e.key;
    const cls = `lx-row${hit ? ' is-hit' : ''}${found ? ' is-found' : ''}${hit && found ? ' is-found-hit' : ''}`;
    const meta = hit ? `笔记 · ${hits}` : (e.level || '');
    const label = [e.word, e.reading, hit ? `相关笔记 ${hits} 篇` : ''].filter(Boolean).join('，');
    return `<button type="button" class="${cls}" data-lx-index="${e.idx}" aria-label="${esc(label)}">
      <span class="lx-cell-top">
        <span class="lx-word"><span class="lx-word-t" data-lx-word>${esc(e.word)}</span>${hit ? '<i class="lx-hit-dot" aria-hidden="true"></i>' : ''}</span>
        <span class="lx-meta">${esc(meta)}</span>
      </span>
      <span class="lx-cell-sub">
        <span class="lx-reading">${esc(e.reading || '')}</span>
        <span class="lx-meaning">${esc(e.meaning || '')}</span>
      </span>
    </button>`;
  }

  // 一行：按当前列数（手机 2 / 平板 3 / 桌面 4–5）横向排开的多个词格
  lineHTML(item) {
    return `<div class="lx-line" style="top:${item.top}px;height:${item.height}px">
      <div class="lx-line-inner">${item.entries.map((e) => this.cellHTML(e)).join('')}</div>
    </div>`;
  }

  sectionHTML(item) {
    const kind = item.kind === 'custom' ? 'is-custom' : 'is-builtin';
    return `<div class="lx-sec ${kind}" style="top:${item.top}px;height:${item.height}px">
      <div class="lx-sec-inner">
        <span class="lx-sec-title">${esc(item.title)}</span>
        <span class="lx-sec-sub">${esc(item.sub)} · ${Number(item.count) || 0}</span>
      </div>
    </div>`;
  }

  renderWindow(force = false) {
    const el = this.el.scroll;
    if (!el || !this.el.spacer) return;
    if (!this.items.length) {
      if (this.range.start !== 0 || this.range.end !== 0 || force) {
        this.el.spacer.innerHTML = '';
        this.range = { start: 0, end: 0 };
      }
      return;
    }
    const vh = el.clientHeight || 800;
    const viewTop = Math.max(0, el.scrollTop - this.padTop());
    const first = this.findItemAt(viewTop);
    const start = Math.max(0, first - 4);
    let end = first;
    const limit = viewTop + vh + 280;
    while (end < this.items.length && this.items[end].top < limit) end += 1;
    end = Math.min(this.items.length, end + 4);
    if (!force && start === this.range.start && end === this.range.end) return;
    this.range = { start, end };
    const html = [];
    for (let i = start; i < end; i += 1) {
      const item = this.items[i];
      html.push(item.type === 'section' ? this.sectionHTML(item) : this.lineHTML(item));
    }
    this.el.spacer.innerHTML = html.join('');
  }

  // ------------------------------------------------------------
  // 进入 / 离开词表模式
  // ------------------------------------------------------------
  setActive(on) {
    const next = Boolean(on);
    if (this.active === next) return;
    this.active = next;
    if (next) {
      this.measure();
      this.rebuildLayout();
      this.syncEmpty();
      this.renderWindow(true);
      try { this.el.scroll?.focus({ preventScroll: true }); } catch { /* noop */ }
    } else {
      this.clearFound();
      if (this.searchOpen) this.closeSearch({ silent: true });
    }
  }

  scrollToEntryIndex(entryIdx, { center = true } = {}) {
    const e = this.entries[entryIdx];
    if (!e) return;
    const item = this.items[this.entryItem[entryIdx]];
    const el = this.el.scroll;
    if (!item || !el) return;
    const vh = el.clientHeight || 800;
    const target = center
      ? this.padTop() + item.top + item.height / 2 - vh / 2
      : this.padTop() + item.top - 10;
    const max = Math.max(0, el.scrollHeight - vh);
    el.scrollTop = Math.max(0, Math.min(max, Math.round(target)));
  }

  // ------------------------------------------------------------
  // 搜索
  // ------------------------------------------------------------
  isSearchOpen() { return this.searchOpen; }

  openSearch() {
    if (!this.el.searchBar) return;
    this.searchOpen = true;
    this.el.searchBar.classList.remove('hidden');
    this.el.top?.classList.add('hidden');
    this.syncFilterVisibility();
    this.setSearchMessage('', '');
    const input = this.el.searchInput;
    if (input) {
      setTimeout(() => { try { input.focus({ preventScroll: true }); input.select(); } catch { /* noop */ } }, 20);
    }
  }

  closeSearch({ silent = false } = {}) {
    if (!this.searchOpen) return;
    this.searchOpen = false;
    this.el.searchBar?.classList.add('hidden');
    this.el.top?.classList.remove('hidden');
    this.syncFilterVisibility();
    this.setSearchMessage('', '');
    this.clearFound();
    if (this.el.searchInput) this.el.searchInput.value = '';
    if (!silent) { try { this.el.searchBtn?.focus({ preventScroll: true }); } catch { /* noop */ } }
  }

  clearFound() {
    clearTimeout(this.foundTimer);
    this.foundTimer = 0;
    if (!this.foundKey) return;
    this.foundKey = '';
    if (this.active) this.renderWindow(true);
  }

  setSearchMessage(text, kind = '') {
    const msg = this.el.searchMsg;
    if (!msg) return;
    msg.textContent = text || '';
    msg.className = `lx-search-msg${text ? ` is-${kind || 'info'}` : ''}${text ? '' : ' hidden'}`;
  }

  doSearch() {
    const input = this.el.searchInput;
    const q = String(input?.value || '').trim();
    this.clearFound();
    if (!q) {
      this.setSearchMessage('请输入要查找的词汇', 'warn');
      input?.focus();
      return;
    }
    const res = findVocabIndex(this.entries, q);
    if (res.index < 0) {
      let msg = `词表里没有找到「${truncate(q, 24)}」`;
      if (!this.builtinEnabled && builtinHasWord(q)) msg += '——内置词表已屏蔽，可在「设置 › 自定义词库」中重新启用';
      else if (this.activeList !== 'all') msg += '——当前只搜索所选单词表，可切回「全部」';
      this.setSearchMessage(msg, 'error');
      toast(msg, { type: 'warn', duration: 3600 });
      const bar = this.el.searchBar;
      if (bar) { bar.classList.remove('is-shake'); void bar.offsetWidth; bar.classList.add('is-shake'); }
      try { input.focus(); input.select?.(); } catch { /* noop */ }
      return;
    }
    const entry = this.entries[res.index];
    this.setSearchMessage(res.type === 'exact' ? '' : `已定位到相近的词「${entry.word}」`, 'info');
    this.foundKey = entry.key;
    this.scrollToEntryIndex(entry.idx, { center: true });
    this.renderWindow(true);
    // 定位高亮动画结束后清除标记，下一次搜索同一个词还能再次闪烁
    this.foundTimer = setTimeout(() => {
      if (this.foundKey === entry.key) { this.foundKey = ''; this.renderWindow(true); }
    }, 3200);
  }

  // ------------------------------------------------------------
  // 相关笔记面板
  // ------------------------------------------------------------
  isNotesOpen() { return this.notesOpen; }
  currentNotesKey() { return this.notesOpen ? this.notesKey : ''; }

  openNotes(entry) {
    if (!entry) return;
    this.notesOpen = true;
    this.notesKey = entry.key;
    this.renderNotes();
    this.el.notes?.classList.remove('hidden');
    try { this.el.notesBack?.focus({ preventScroll: true }); } catch { /* noop */ }
  }

  renderNotes() {
    const entry = this.entryByKey.get(this.notesKey);
    if (!entry) { this.closeNotes({ silent: true }); return; }
    const notes = this.hitIndex.get(entry.key) || [];
    const hit = notes.length > 0;
    if (this.el.notesWord) {
      this.el.notesWord.textContent = entry.word;
      this.el.notesWord.classList.toggle('is-hit', hit);
    }
    if (this.el.notesSub) {
      this.el.notesSub.textContent = hit ? `${notes.length} 篇相关笔记 · 来自 AI 笔记` : '还没有相关笔记';
    }
    const list = this.el.notesList;
    if (!list) return;
    if (!hit) {
      list.innerHTML = `<div class="lx-notes-empty">
        <span class="lx-notes-empty-ic">${icon('note')}</span>
        <b>还没有和「${esc(entry.word)}」相关的笔记</b>
        <span>用 AI 解析画面并生成笔记后，分析过的词汇会自动在这里亮起橙色，并能找到对应的笔记。</span>
        <button class="lx-ghost-btn" type="button" data-lx-action="go-video">${icon('play')}<span>去视频模式看看</span></button>
      </div>`;
      return;
    }
    list.innerHTML = notes.map((n) => {
      const thumb = n.baseImage || n.annotatedImage || '';
      const tags = (Array.isArray(n.tags) ? n.tags : []).slice(0, 3);
      const time = Number(n.time) || 0;
      return `<button type="button" class="lx-note" data-note-id="${esc(n.id)}">
        <span class="lx-note-thumb">${thumb ? `<img src="${esc(thumb)}" alt="" draggable="false">` : icon('note')}</span>
        <span class="lx-note-body">
          <b class="lx-note-title">${esc(n.title || '未命名笔记')}</b>
          <span class="lx-note-meta">${esc(n.videoName || '本地视频')}${time > 0 ? ` · ${esc(formatTime(time))}` : ''} · ${esc(relativeTime(n.updatedAt || n.createdAt || Date.now()))}</span>
          ${tags.length ? `<span class="lx-note-tags">${tags.map((t) => `<em>#${esc(t)}</em>`).join('')}</span>` : ''}
        </span>
        <span class="lx-note-go" aria-hidden="true">${icon('chevronRight')}</span>
      </button>`;
    }).join('');
  }

  closeNotes({ silent = false } = {}) {
    if (!this.notesOpen) return;
    const key = this.notesKey;
    this.notesOpen = false;
    this.notesKey = '';
    this.el.notes?.classList.add('hidden');
    if (!silent) {
      const e = this.entryByKey.get(key);
      const row = e ? this.el.spacer?.querySelector(`.lx-row[data-lx-index="${e.idx}"]`) : null;
      if (row && typeof row.focus === 'function') {
        try { row.focus({ preventScroll: true }); } catch { /* noop */ }
      }
    }
  }
}

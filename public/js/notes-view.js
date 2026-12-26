// 笔记模式（快速浏览）视图：
// - 可自定义「每行显示 N 篇笔记」密度（1–6 列，保存在 fl.notesView.v1）
// - 按段位范围（普通 / 青铜 / 白银 / 黄金 / 非凡）与归类（视频所在文件夹名）筛选；卡片显示浏览次数与读音听取次数
// - 不同段位使用不同方框（普通 → 青铜 → 白银 → 黄金 → 非凡 逐级增加层次与色彩）
// - 顶部展示成就进度并可打开成就面板
import { $, esc, icon, truncate, relativeTime } from './util.js';
import {
  NOTES_VIEW_PREFS_KEY, NOTE_TIER_DEFS, NOTE_TIER_MAX_RANK, tierDef, noteTier, normalizeNotesViewPrefs,
  filterNotesByTierRange, tierCounts, achievementSummary, noteExcerpt, noteGrowth,
  NOTE_DENSITY_MIN, NOTE_DENSITY_MAX,
} from './note-growth.js';
import { CATEGORY_UNCATEGORIZED, categoriesFromNotes, filterNotesByCategory, sanitizeCategory } from './note-category.js';

export class NotesView {
  constructor({ onOpenNote, onGoVideo, onShowAchievements } = {}) {
    this.onOpenNote = typeof onOpenNote === 'function' ? onOpenNote : (() => {});
    this.onGoVideo = typeof onGoVideo === 'function' ? onGoVideo : (() => {});
    this.onShowAchievements = typeof onShowAchievements === 'function' ? onShowAchievements : (() => {});
    this.el = {
      screen: $('#notes-screen'),
      summary: $('#nv-summary'),
      density: $('#nv-density'),
      tierMin: $('#nv-tier-min'),
      tierMax: $('#nv-tier-max'),
      category: $('#nv-category'),
      achBtn: $('#nv-achievements-btn'),
      achCount: $('#nv-ach-count'),
      achScore: $('#nv-ach-score'),
      scroll: $('#nv-scroll'),
      grid: $('#nv-grid'),
      empty: $('#nv-empty'),
      emptyTitle: $('#nv-empty-title'),
      emptyText: $('#nv-empty-text'),
      emptyBtn: $('#nv-empty-btn'),
    };
    this.notes = [];
    this.notesReady = false;
    this.active = false;
    this.hasSavedPrefs = false;
    this.defaultCols = this.detectDefaultCols();
    this.prefs = this.loadPrefs();
    this.bind();
    this.applyControlValues();
    this.render();
  }

  detectDefaultCols() {
    const w = (typeof window !== 'undefined' && window.innerWidth) || 1280;
    if (w <= 560) return 2;
    if (w <= 960) return 3;
    return 4;
  }

  loadPrefs() {
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(NOTES_VIEW_PREFS_KEY) || 'null'); } catch { raw = null; }
    this.hasSavedPrefs = Boolean(raw && typeof raw === 'object');
    return normalizeNotesViewPrefs(raw, this.defaultCols);
  }

  savePrefs() {
    try { localStorage.setItem(NOTES_VIEW_PREFS_KEY, JSON.stringify(this.prefs)); this.hasSavedPrefs = true; } catch { /* 存储被禁用时仅本次会话生效 */ }
  }

  applyControlValues() {
    const e = this.el;
    if (e.density) {
      if (!e.density.options.length) {
        let opts = '';
        for (let i = NOTE_DENSITY_MIN; i <= NOTE_DENSITY_MAX; i += 1) opts += `<option value="${i}">${i} 列</option>`;
        e.density.innerHTML = opts;
      }
      e.density.value = String(this.prefs.cols);
    }
    for (const [key, value] of [['tierMin', this.prefs.tierMin], ['tierMax', this.prefs.tierMax]]) {
      const sel = e[key];
      if (!sel) continue;
      if (!sel.options.length) sel.innerHTML = NOTE_TIER_DEFS.map((t) => `<option value="${t.rank}">${esc(t.label)}</option>`).join('');
      sel.value = String(value);
    }
  }

  bind() {
    const e = this.el;
    e.density?.addEventListener('change', () => {
      const n = Math.round(Number(e.density.value) || this.defaultCols);
      this.prefs = normalizeNotesViewPrefs({ ...this.prefs, cols: n }, this.defaultCols);
      this.savePrefs();
      this.applyControlValues();
      this.render();
    });
    e.tierMin?.addEventListener('change', () => {
      let n = Math.round(Number(e.tierMin.value) || 0);
      n = Math.min(NOTE_TIER_MAX_RANK, Math.max(0, n));
      let max = this.prefs.tierMax;
      if (n > max) max = n;
      this.prefs = normalizeNotesViewPrefs({ ...this.prefs, tierMin: n, tierMax: max }, this.defaultCols);
      this.savePrefs();
      this.applyControlValues();
      this.render();
    });
    e.tierMax?.addEventListener('change', () => {
      let n = Math.round(Number(e.tierMax.value) || 0);
      n = Math.min(NOTE_TIER_MAX_RANK, Math.max(0, n));
      let min = this.prefs.tierMin;
      if (n < min) min = n;
      this.prefs = normalizeNotesViewPrefs({ ...this.prefs, tierMin: min, tierMax: n }, this.defaultCols);
      this.savePrefs();
      this.applyControlValues();
      this.render();
    });
    e.achBtn?.addEventListener('click', () => this.onShowAchievements());
    e.category?.addEventListener('change', () => {
      const raw = String(e.category.value || '');
      this.prefs = normalizeNotesViewPrefs({ ...this.prefs, category: raw }, this.defaultCols);
      this.savePrefs();
      this.applyControlValues();
      this.render();
    });
    e.grid?.addEventListener('click', (ev) => {
      const open = ev.target.closest('[data-nv-action="open"]');
      if (!open) return;
      const id = open.closest('[data-note-id]')?.dataset.noteId;
      if (id) this.onOpenNote(id);
    });
    e.emptyBtn?.addEventListener('click', () => {
      if (!this.notes.length) { this.onGoVideo(); return; }
      this.prefs = normalizeNotesViewPrefs({ ...this.prefs, tierMin: 0, tierMax: NOTE_TIER_MAX_RANK, category: '' }, this.defaultCols);
      this.savePrefs();
      this.applyControlValues();
      this.render();
    });
  }

  setActive(on) {
    const next = Boolean(on);
    if (this.active === next) return;
    this.active = next;
    if (next) {
      if (!this.hasSavedPrefs) {
        const d = this.detectDefaultCols();
        if (d !== this.defaultCols) { this.defaultCols = d; this.prefs = normalizeNotesViewPrefs(null, d); }
      }
      this.applyControlValues();
      this.render();
      if (this.el.scroll) {
        this.el.scroll.scrollTop = 0;
        try { this.el.scroll.focus({ preventScroll: true }); } catch { /* noop */ }
      }
    }
  }

  setNotes(notes) {
    this.notesReady = true;
    this.notes = Array.isArray(notes) ? notes.filter((n) => n && typeof n === 'object') : [];
    this.render();
  }

  /** 当前汇总（供成就面板 / 测试读取）。 */
  getSummary() {
    return {
      tierCounts: tierCounts(this.notes),
      achievements: achievementSummary(this.notes),
      prefs: { ...this.prefs },
      visible: this.visible ? this.visible.length : 0,
      total: this.notes.length,
    };
  }

  cardHTML(note) {
    const growth = noteGrowth(note);
    const def = growth.tierDef;
    const img = note.annotatedImage || note.baseImage || '';
    const title = note.title || '未命名笔记';
    const excerpt = noteExcerpt(note.content || '', this.prefs.cols >= 5 ? 42 : 86);
    const tags = (Array.isArray(note.tags) ? note.tags : []).slice(0, this.prefs.cols >= 5 ? 1 : 3);
    const views = growth.views;
    const listens = growth.listens;
    const category = sanitizeCategory(note.category);
    const tierBadgeIcon = growth.tier === 'none' ? '' : icon(def.icon);
    const aria = `${title}${category ? `，归类 ${category}` : ''}，${def.label}段位，浏览 ${views} 次，读音 ${listens} 次`;
    const frame = growth.tier === 'none' ? '' : '<span class="nv-frame" aria-hidden="true"><b class="g1"></b><b class="g2"></b></span>';
    return `<article class="nv-card tier-${growth.tier}" data-note-id="${esc(note.id)}" data-tier="${growth.tier}" data-category="${esc(category)}" data-views="${views}" data-listens="${listens}" role="listitem">
      ${frame}
      <button class="nv-open" type="button" data-nv-action="open" aria-label="${esc(aria)}">
        <span class="nv-thumb">
          ${img ? `<img src="${esc(img)}" alt="" loading="lazy" draggable="false">` : `<span class="nv-thumb-empty">${icon('note')}</span>`}
          <span class="nv-tier-badge tier-${growth.tier}" title="${esc(def.blurb)}">${tierBadgeIcon}<span>${esc(def.label)}</span></span>
        </span>
        <span class="nv-body">
          <span class="nv-title">${esc(title)}</span>
          ${category ? `<span class="nv-cat" title="归类：视频所在文件夹「${esc(category)}」">${icon('folder')}<span>${esc(category)}</span></span>` : ''}
          ${excerpt ? `<span class="nv-excerpt">${esc(excerpt)}</span>` : ''}
          ${tags.length ? `<span class="nv-tags">${tags.map((t) => `<span>#${esc(String(t).slice(0, 16))}</span>`).join('')}</span>` : ''}
          <span class="nv-meta">
            <span class="nv-stat nv-stat-views" title="被点击浏览次数">${icon('eye')}<span>浏览 ${views}</span></span>
            <span class="nv-stat nv-stat-listens${listens > 0 ? ' is-on' : ''}" title="读音听取 / 循环次数（生成笔记之后开始计数）">${icon('speaker')}<span>读音 ${listens}</span></span>
          </span>
          <span class="nv-foot">
            <span class="nv-source">${esc(truncate(note.videoName || '本地视频', 18))}</span>
            <span class="nv-time">${esc(relativeTime(note.updatedAt || note.createdAt || Date.now()))}</span>
          </span>
        </span>
      </button>
    </article>`;
  }

  render() {
    const e = this.el;
    if (!e.grid) return;
    const cols = this.prefs.cols;
    const counts = tierCounts(this.notes);
    const summary = achievementSummary(this.notes);
    const sorted = this.notes.slice().sort((a, b) => (Number(b.updatedAt || b.createdAt) || 0) - (Number(a.updatedAt || a.createdAt) || 0));

    // 归类下拉：按当前笔记动态生成（全部归类 / 各视频文件夹名 / 未归类）；已不存在的归类自动回到全部
    const cats = categoriesFromNotes(this.notes);
    if (e.category) {
      const opts = ['<option value="">全部归类</option>', ...cats.list.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`)];
      if (cats.hasUncategorized) opts.push(`<option value="${CATEGORY_UNCATEGORIZED}">未归类</option>`);
      e.category.innerHTML = opts.join('');
      let cat = this.prefs.category;
      if (this.notesReady) {
        if (cat === CATEGORY_UNCATEGORIZED && !cats.hasUncategorized) cat = '';
        else if (cat && cat !== CATEGORY_UNCATEGORIZED && !cats.list.includes(cat)) cat = '';
        if (cat !== this.prefs.category) { this.prefs = { ...this.prefs, category: cat }; this.savePrefs(); }
      }
      e.category.value = cat;
    }
    const rangeVisible = filterNotesByTierRange(sorted, this.prefs.tierMin, this.prefs.tierMax);
    const visible = filterNotesByCategory(rangeVisible, this.prefs.category);
    this.visible = visible;

    if (e.summary) {
      const filtered = visible.length !== counts.total ? ` · 当前显示 ${visible.length} 篇` : '';
      e.summary.textContent = `共 ${counts.total} 篇 · 普通 ${counts.none} · 青铜 ${counts.bronze} · 白银 ${counts.silver} · 黄金 ${counts.gold} · 非凡 ${counts.legendary}${filtered}`;
    }
    if (e.achCount) e.achCount.textContent = `${summary.unlocked}/${summary.total}`;
    if (e.achScore) e.achScore.textContent = `${summary.points} 分`;
    if (e.achBtn) e.achBtn.title = `查看成就：已解锁 ${summary.unlocked}/${summary.total} 项 · 成就 ${summary.definitionPoints}/${summary.totalPoints} + 笔记分 ${summary.notePoints}（每篇 +1，不设上限）= ${summary.points} 分`;

    e.grid.style.setProperty('--nv-cols', String(cols));
    e.grid.dataset.cols = String(cols);
    e.grid.dataset.tierMin = String(this.prefs.tierMin);
    e.grid.dataset.tierMax = String(this.prefs.tierMax);
    e.grid.dataset.category = this.prefs.category;
    e.grid.innerHTML = visible.map((n) => this.cardHTML(n)).join('');
    e.grid.classList.toggle('hidden', visible.length === 0);

    if (e.empty) {
      const none = visible.length === 0;
      e.empty.classList.toggle('hidden', !none);
      if (none) {
        if (!this.notes.length) {
          if (e.emptyTitle) e.emptyTitle.textContent = '还没有笔记';
          if (e.emptyText) e.emptyText.textContent = '在视频模式解析画面并点「生成笔记」后，笔记会出现在这里，方便快速浏览与复习。';
          if (e.emptyBtn) e.emptyBtn.textContent = '去视频模式';
        } else if (this.prefs.category) {
          const catLabel = this.prefs.category === CATEGORY_UNCATEGORIZED ? '未归类' : this.prefs.category;
          if (e.emptyTitle) e.emptyTitle.textContent = '这个归类下还没有笔记';
          if (e.emptyText) e.emptyText.textContent = `当前只看归类「${catLabel}」，其它归类或段位还有 ${counts.total} 篇笔记。`;
          if (e.emptyBtn) e.emptyBtn.textContent = '查看全部归类';
        } else {
          const lo = tierDef(NOTE_TIER_DEFS[this.prefs.tierMin]?.id || 'none').label;
          const hi = tierDef(NOTE_TIER_DEFS[this.prefs.tierMax]?.id || 'legendary').label;
          if (e.emptyTitle) e.emptyTitle.textContent = '这个段位范围内还没有笔记';
          if (e.emptyText) e.emptyText.textContent = `当前只看「${lo} – ${hi}」段位，其它段位还有 ${counts.total} 篇笔记。`;
          if (e.emptyBtn) e.emptyBtn.textContent = '查看全部段位';
        }
      }
    }
  }
}

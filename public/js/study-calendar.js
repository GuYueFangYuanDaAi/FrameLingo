// 学习日历：从笔记栏右上角打开；记录每天的学习行为（新建 / 回看 / 读音），
// 给出当日、本周、本月评价，并可点击任意一天查看当天记录 / 回看的笔记。
import { $, esc, icon } from './util.js';
import {
  addDays, buildMonthGrid, buildActivity, dayOf, dayScore, evaluateDay, evaluateWeek, evaluateMonth,
  notesRecordedOnDay, notesReviewedOnDay, parseDateKey, shortRangeLabel, todayKey,
} from './study-log.js';

const WEEKDAY_FULL = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const pad2 = (n) => String(n).padStart(2, '0');

function clockOf(ts) {
  const d = new Date(Number(ts) || Date.now());
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function dayLevel(score) {
  if (score <= 0) return 0;
  if (score < 10) return 1;
  if (score < 30) return 2;
  if (score < 60) return 3;
  return 4;
}

function noteItemHTML(n, extraCls = '') {
  const img = n.annotatedImage || n.baseImage || '';
  const meta = [clockOf(n.createdAt), n.category || '未归类', n.videoName || '本地视频'].filter(Boolean).map((s) => String(s)).join(' · ');
  return `<button class="cal-note ${extraCls}" type="button" data-note-id="${esc(n.id)}">
    <span class="cal-note-thumb">${img ? `<img src="${esc(img)}" alt="" loading="lazy" draggable="false">` : icon('note')}</span>
    <span class="cal-note-main"><b>${esc(n.title || '未命名笔记')}</b><small>${esc(meta)}</small></span>
  </button>`;
}

export class StudyCalendar {
  constructor({ onOpenNote } = {}) {
    this.onOpenNote = typeof onOpenNote === 'function' ? onOpenNote : () => {};
    this.el = {
      modal: $('#modal-calendar'),
      month: $('#cal-month'), grid: $('#cal-grid'), prev: $('#cal-prev'), next: $('#cal-next'), today: $('#cal-today'),
      selLabel: $('#cal-selected-label'), selSub: $('#cal-selected-sub'),
      dayCard: $('#cal-eval-day'), dayGrade: $('#cal-day-grade'), dayText: $('#cal-day-text'), dayMetrics: $('#cal-day-metrics'),
      weekCard: $('#cal-eval-week'), weekGrade: $('#cal-week-grade'), weekText: $('#cal-week-text'), weekMetrics: $('#cal-week-metrics'), weekRange: $('#cal-week-range'),
      monthCard: $('#cal-eval-month'), monthGrade: $('#cal-month-grade'), monthText: $('#cal-month-text'), monthMetrics: $('#cal-month-metrics'), monthRange: $('#cal-month-range'),
      notesTitle: $('#cal-notes-title'), notesCount: $('#cal-notes-count'), notesList: $('#cal-notes-list'),
      reviewedWrap: $('#cal-reviewed-wrap'), reviewedCount: $('#cal-reviewed-count'), reviewedList: $('#cal-reviewed-list'),
    };
    this.notes = [];
    this.log = { version: 1, days: {} };
    this.viewYear = 2026;
    this.viewMonth = 0;
    this.selectedKey = todayKey();
    this.active = false;
    this.bind();
  }

  isOpen() {
    return Boolean(this.el.modal && !this.el.modal.classList.contains('hidden'));
  }

  setData(notes, log) {
    this.notes = Array.isArray(notes) ? notes : [];
    this.log = log && typeof log === 'object' ? log : { version: 1, days: {} };
    if (this.isOpen()) this.render();
  }

  open(dateKey = '') {
    const modal = this.el.modal;
    if (!modal) return;
    const today = todayKey();
    const valid = parseDateKey(dateKey);
    const sel = valid ? dateKey : today;
    this.selectedKey = sel;
    const d = parseDateKey(sel);
    this.viewYear = d.getFullYear();
    this.viewMonth = d.getMonth();
    modal.classList.remove('hidden');
    this.active = true;
    this.render();
    setTimeout(() => {
      try { modal.querySelector('[data-close="calendar"]')?.focus({ preventScroll: true }); } catch { /* noop */ }
    }, 30);
  }

  close() {
    const modal = this.el.modal;
    if (!modal) return;
    modal.classList.add('hidden');
    this.active = false;
    const active = document.activeElement;
    if (active instanceof HTMLElement && modal.contains(active)) active.blur();
  }

  selectDate(key, { focusCell = false } = {}) {
    const d = parseDateKey(key);
    if (!d) return;
    this.selectedKey = key;
    this.viewYear = d.getFullYear();
    this.viewMonth = d.getMonth();
    this.render();
    if (focusCell) {
      try { this.el.grid?.querySelector(`[data-date="${key}"]`)?.focus({ preventScroll: true }); } catch { /* noop */ }
    }
  }

  moveMonth(delta) {
    const d = new Date(this.viewYear, this.viewMonth + Number(delta || 0), 1);
    this.viewYear = d.getFullYear();
    this.viewMonth = d.getMonth();
    this.selectedKey = `${this.viewYear}-${pad2(this.viewMonth + 1)}-01`;
    this.render();
  }

  bind() {
    const e = this.el;
    if (!e.modal) return;
    e.modal.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-close="calendar"]')) { this.close(); return; }
      const note = ev.target.closest('.cal-note[data-note-id]');
      if (note) {
        const id = note.dataset.noteId;
        this.close();
        if (id) this.onOpenNote(id);
        return;
      }
      const cell = ev.target.closest('.cal-cell[data-date]');
      if (cell) { this.selectDate(cell.dataset.date, { focusCell: true }); }
    });
    e.modal.addEventListener('mousedown', (ev) => { if (ev.target === ev.currentTarget) this.close(); });
    e.prev?.addEventListener('click', () => this.moveMonth(-1));
    e.next?.addEventListener('click', () => this.moveMonth(1));
    e.today?.addEventListener('click', () => this.selectDate(todayKey()));
    e.grid?.addEventListener('keydown', (ev) => {
      const delta = ev.key === 'ArrowLeft' ? -1 : ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowUp' ? -7 : ev.key === 'ArrowDown' ? 7 : 0;
      if (!delta) return;
      const cur = ev.target.closest('[data-date]');
      if (!cur) return;
      ev.preventDefault();
      ev.stopPropagation();
      this.selectDate(addDays(cur.dataset.date, delta), { focusCell: true });
    });
  }

  setEvalCard(card, gradeEl, textEl, metricsEl, result, metricsText) {
    if (card) {
      card.dataset.level = String(result.level);
      card.dataset.grade = result.grade;
      card.dataset.score = String(result.score);
    }
    if (gradeEl) gradeEl.textContent = result.label;
    if (textEl) textEl.textContent = result.text;
    if (metricsEl) metricsEl.innerHTML = metricsText;
  }

  render() {
    const e = this.el;
    if (!e.grid) return;
    const activity = buildActivity(this.log, this.notes);
    const today = todayKey();
    const y = this.viewYear;
    const m = this.viewMonth;

    // ---- 月历网格 ----
    if (e.month) e.month.textContent = `${y}年${m + 1}月`;
    const cells = buildMonthGrid(y, m);
    e.grid.innerHTML = cells.map((c) => {
      const day = dayOf(activity, c.key);
      const score = dayScore(day);
      const level = dayLevel(score);
      const date = parseDateKey(c.key);
      const isFuture = c.key > today;
      const cls = ['cal-cell', c.inMonth ? '' : 'is-out', c.key === this.selectedKey ? 'is-selected' : '', c.key === today ? 'is-today' : '', isFuture ? 'is-future' : '', score > 0 ? 'is-active' : ''].filter(Boolean).join(' ');
      const aria = `${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAY_FULL[date.getDay()]}，新建 ${day.created} 篇，回看 ${day.reviewed} 次，读音 ${day.listens} 次`;
      return `<button type="button" class="${cls}" data-date="${c.key}" data-level="${level}" data-created="${day.created}" data-reviewed="${day.reviewed}" data-listens="${day.listens}" aria-pressed="${c.key === this.selectedKey}" aria-label="${esc(aria)}">
        <span class="cal-d">${c.day}</span>
        ${day.created > 0 ? `<span class="cal-n">${day.created}</span>` : ''}
        <i class="cal-mark" aria-hidden="true"></i>
      </button>`;
    }).join('');

    // ---- 选中日 / 周 / 月评价 ----
    const selDate = parseDateKey(this.selectedKey) || parseDateKey(today);
    const selLabel = `${selDate.getMonth() + 1}月${selDate.getDate()}日 ${WEEKDAY_FULL[selDate.getDay()]}`;
    if (e.selLabel) e.selLabel.textContent = selLabel;
    if (e.selSub) e.selSub.textContent = this.selectedKey === today ? '今天' : this.selectedKey.slice(0, 4);
    const dayRes = evaluateDay(activity, this.selectedKey);
    this.setEvalCard(e.dayCard, e.dayGrade, e.dayText, e.dayMetrics, dayRes,
      `<span><b>${dayRes.metrics.created}</b> 新建</span><span><b>${dayRes.metrics.reviewed}</b> 回看</span><span><b>${dayRes.metrics.listens}</b> 读音</span>`);
    const weekRes = evaluateWeek(activity, this.selectedKey);
    if (e.weekRange) e.weekRange.textContent = shortRangeLabel(weekRes.range);
    this.setEvalCard(e.weekCard, e.weekGrade, e.weekText, e.weekMetrics, weekRes,
      `<span>活跃 <b>${weekRes.metrics.activeDays}</b>/7 天</span><span><b>${weekRes.metrics.created}</b> 新建</span><span><b>${weekRes.metrics.reviewed}</b> 回看</span><span><b>${weekRes.metrics.listens}</b> 读音</span>`);
    const monthRes = evaluateMonth(activity, this.selectedKey);
    if (e.monthRange) e.monthRange.textContent = `${selDate.getFullYear()}年${selDate.getMonth() + 1}月`;
    this.setEvalCard(e.monthCard, e.monthGrade, e.monthText, e.monthMetrics, monthRes,
      `<span>活跃 <b>${monthRes.metrics.activeDays}</b>/${monthRes.metrics.days} 天</span><span><b>${monthRes.metrics.created}</b> 新建</span><span><b>${monthRes.metrics.reviewed}</b> 回看</span><span><b>${monthRes.metrics.listens}</b> 读音</span>`);

    // ---- 当天记录 / 回看的笔记 ----
    const created = notesRecordedOnDay(this.notes, activity, this.selectedKey);
    const reviewed = notesReviewedOnDay(this.notes, activity, this.selectedKey);
    if (e.notesCount) e.notesCount.textContent = `${created.length} 篇`;
    if (e.notesList) {
      e.notesList.innerHTML = created.length
        ? created.map((n) => noteItemHTML(n, 'cal-created-item')).join('')
        : `<div class="cal-empty">${icon('note')}<span>这一天没有新建笔记</span></div>`;
    }
    if (e.reviewedWrap) e.reviewedWrap.hidden = reviewed.length === 0;
    if (e.reviewedCount) e.reviewedCount.textContent = `${reviewed.length} 篇`;
    if (e.reviewedList) e.reviewedList.innerHTML = reviewed.map((n) => noteItemHTML(n, 'cal-reviewed-item')).join('');
  }
}

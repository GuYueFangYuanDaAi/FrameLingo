// 帧语 FrameLingo · 应用主控
import {
  $, $$, esc, clamp, formatTime, relativeTime, truncate, getExt, isVideoFile, isSubtitleFile, baseName,
  icon, toast, confirmDialog, highlightText, downloadText, downloadBlob,
} from './util.js';
import { parseSubtitles, findActiveCueIndex, cueTimeLabel } from './subtitles.js';
import {
  PROVIDERS, EXPLAIN_LANGS, DEFAULT_SETTINGS, normalizeSettings, loadSettings, isSettingsReady,
  providerLabel, requestAnalysis, testConnection, friendlyAIError, normalizeAnalysis,
  analysisToMarkdown, deriveNoteTitle, buildInitialTags, speakText, normalizeStudyMode,
  normalizeTokenMode, computeShotSize, FRAME_MAX_EDGE,
  PROFILE_NAME_MAX, defaultProfileName, newProfileDraft, normalizeProfilesStore, normalizeProfile,
  loadProfilesStore, loadPrefs, mergeSettingsIntoProfile, settingsForProfile, persistSettingsState,
  setActiveProfile, activeProfileId, profileSignature, sanitizeCustomHits,
} from './ai.js';
import { Player } from './player.js';
import { NotesController } from './notes.js';
import {
  isNative, getNativeLibrary, chooseVideoFolder, rescanVideoFolder, chooseNotesFolder, chooseObsidianFolder,
  fetchVideoSubtitles, installNativeCallbacks,
} from './bridge.js';
import {
  createFileSource, createUrlSource, probeSubtitleTracks, extractAllSubtitles, rankPreferredTracks,
} from './embedded-subs.js';
import { PgsOverlay } from './pgs-overlay.js';
import { getPgsDisplayInfo } from './pgs.js';
import { collectCustomHits, studyModeLabel } from './study-modes.js';
import {
  LEXICON_LANGS, LEXICON_MODES, MAX_LEXICON_BYTES, MAX_LEXICON_NAME, MAX_LEXICONS_PER_MODE,
  parseLexiconText, createLexiconRecord, normalizeLexiconRecord, lexiconTemplate,
  lexiconModeLabel, byteLength,
} from './word-match.js';
import { dbGetAllLexicons, dbPutLexicon, dbDeleteLexicon } from './db.js';
import { buildVocabEntries, buildNoteHitIndex, lexiconSignature } from './vocab-list.js';
import { VocabView } from './vocab-view.js';
import { achievementSummary } from './note-growth.js';
import { NotesView } from './notes-view.js';
import {
  STUDY_LOG_KEY, normalizeStudyLog, seedStudyLogFromNotes, recordStudyEvent, todayKey,
} from './study-log.js';
import { StudyCalendar } from './study-calendar.js';
import { matchEpisodeSubtitles } from './episode-match.js';
import { CLASSIFY_PREFS_KEY, normalizeClassifyPrefs, folderNameFromRelativePath, categoryFolderName, sanitizeCategory } from './note-category.js';
import {
  AUDIO_DEFAULT_PAD, AUDIO_WINDOW_SEC, AUDIO_MAX_CLIP_SEC, normalizeAudioPrefs, formatAudioClock,
  clampAudioRange, captureVideoAudio, isAudioCaptureSupported, sanitizeAudioClips,
} from './audio-clip.js';
import { buildObsidianPlanAsync, buildObsidianCleanupPlan } from './obsidian-export.js';
import {
  isFsAccessSupported, loadObsidianHandle, storeObsidianHandle, pickObsidianFsHandle, queryFsPermission,
  ensureFsPermission, writePlanToFs, writePlanToNative, writeZipToNative, makeObsidianZip,
  cleanupObsidianAssetsFs, cleanupObsidianAssetsNative, yieldToMain,
  readObsidianManifestFs, readObsidianManifestNative,
} from './obsidian-sync.js';

const APP_VERSION = '2.4.4';
const LS_RECENT = 'fl.recent.v1';
const LS_LEXICON_PREFS = 'fl.lexiconPrefs.v1';
const LS_AUDIO_PREFS = 'fl.audioPrefs.v1';
const LS_OBSIDIAN_PREFS = 'fl.obsidianPrefs.v1';
const LS_PROGRESS = 'fl.progress.v1';
const DEMO_KEY = 'demo:rooftop-v1';
const DEMO_NAME = '示例片段 · 放学后的天台';
const DEMO_SRT_NAME = 'demo.srt';
const RECENT_LIMIT = 12;

// ============================================================
// 状态
// ============================================================
const state = {
  view: 'landing',
  appMode: 'video', // 'video' 视频模式 | 'lexicon' 词表模式（黑纸白字的长单词清单）
  video: null, // { key, name, isDemo, folderName }（folderName = 视频所在文件夹名，用于笔记归类）
  objectUrl: null,
  duration: 0,
  fileCache: new Map(), // key -> File，用于本次会话内从「最近观看」直接重开
  recent: [],
  progress: {},
  cues: [],
  subName: '',
  subOffset: 0,
  subsEnabled: true,
  subQuery: '',
  activeCueIndex: -1,
  lastRenderedCue: null,
  tab: 'ai',
  sheet: 0, // 竖屏面板档位：0 视频优先 / 1 内容优先（视频缩成迷你条）/ 2 收起（只留一行当前句）
  settings: loadSettings(),
  ai: {
    status: 'idle', seq: 0, controller: null, image: '', time: 0, subtitle: '', cueIndex: -1, inputMode: 'standard', fellBack: false,
    result: null, analysis: null, error: null, model: '', provider: '', videoKey: '', videoName: '',
    profileId: '', signature: '', lexSig: '', builtinEnabled: true,
  },
  creatingNote: false,
  testController: null,
  lastProgressAt: 0,
  dragDepth: 0,
  prevFocus: null,
  safCache: new Map(), // key -> 原生视频条目（用于本次会话内从「最近观看」重开）
  mediaSource: null, // 当前视频的字节来源：{ kind:'file', file } 或 { kind:'url', url, size }
  externalSub: null, // 当前激活的外挂 / 示例字幕：{ text, name }
  externalSubs: [], // 当前视频可用的全部外挂字幕（选中的文件 / 视频文件夹里的字幕）：[{ text, name }]
  externalSubIndex: -1, // 当前激活的外挂字幕在 externalSubs 里的下标
  subOrigin: null, // 当前字幕来源：{ kind:'external' } 或 { kind:'embedded', trackKey, bitmap? }
  bitmapSub: null, // 当前激活的位图字幕（PGS）：{ trackKey, label, count, width, height }
  embedded: {
    status: 'idle', // idle | probing | extracting | ready
    container: '', tracks: [], error: '', extractingKey: '', trackKey: '',
    controller: null, seq: 0, cache: new Map(), // cacheKey = `${videoKey}|${trackKey}`，值含 kind:'text'|'pgs'
    extractedVideo: '', // 已一次性抽取完成的「视频 key|媒体指纹」，切换轨道直接命中缓存，不重复读文件
  },
  native: {
    enabled: isNative(),
    loaded: false,
    autoScanned: false,
    prevScanning: false,
    library: {
      native: false, hasVideoFolder: false, hasNotesFolder: false, hasObsidianFolder: false,
      videoFolderName: '', notesFolderName: '', obsidianFolderName: '',
      videoPermissionLost: false, notesPermissionLost: false, obsidianPermissionLost: false,
      scanning: false, scannedAt: 0, error: '', videos: [],
    },
  },
};

let player;
let notes;
let bitmapOverlay = null;
let vocabView = null;
let notesView = null;
let studyCalendar = null;
let studyLog = normalizeStudyLog(null);
let achievementSeen = new Set();
let achievementsReady = false;
let notesLoaded = false;
let vocabListFilter = 'all'; // 词表模式选择栏当前选中的单词表（all / builtin:n2 / builtin:cet4 / builtin:cet6 / lex:<词库 id>）
let audioPrefs = normalizeAudioPrefs(null);
let classifyPrefs = normalizeClassifyPrefs(null);
let audioState = createAudioState();
let audioPanel = null;
let audioClipPreview = null; // 面板里「试听片段」用的 <audio>
let audioClipPreviewId = '';
let audioClipPreviewOn = false;
let loadSeq = 0;
let obsidianFsHandle = null;
let obsidianBusy = false;
let obsidianLastResult = null;
let obsidianPickWaiter = null;
let obsidianWithAssets = false;
let obsidianForceFull = false;

// ============================================================
// 本地持久化：最近观看与进度
// ============================================================
function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 存储不可用或已满 */ }
}

function loadPersisted() {
  const recent = readJson(LS_RECENT, []);
  state.recent = Array.isArray(recent)
    ? recent.filter((r) => r && typeof r.key === 'string' && typeof r.name === 'string').slice(0, RECENT_LIMIT)
    : [];
  const progress = readJson(LS_PROGRESS, {});
  state.progress = progress && typeof progress === 'object' && !Array.isArray(progress) ? progress : {};
}

function persistRecent() {
  writeJson(LS_RECENT, state.recent.slice(0, RECENT_LIMIT));
}

function persistProgress() {
  writeJson(LS_PROGRESS, state.progress);
}

function saveProgressValue(time) {
  if (!state.video || !state.duration) return;
  const key = state.video.key;
  const t = clamp(Number(time) || 0, 0, state.duration);
  const now = Date.now();
  state.progress[key] = { time: t, duration: state.duration, updatedAt: now };
  persistProgress();
  const rec = state.recent.find((r) => r.key === key);
  if (rec) {
    rec.time = t;
    rec.duration = state.duration;
    rec.updatedAt = now;
    persistRecent();
  }
}

function saveCurrentProgressNow() {
  if (state.video && state.duration) saveProgressValue(player.getTime());
}

function recordRecentOpen(key, name, isDemo, duration, time, folderName = '') {
  const entry = { key, name, isDemo: Boolean(isDemo), folderName: sanitizeCategory(folderName), duration, time: clamp(Number(time) || 0, 0, duration || 0), updatedAt: Date.now() };
  state.recent = [entry, ...state.recent.filter((r) => r.key !== key)].slice(0, RECENT_LIMIT);
  persistRecent();
}

function removeRecent(key) {
  state.recent = state.recent.filter((r) => r.key !== key);
  delete state.progress[key];
  persistRecent();
  persistProgress();
  renderRecent();
}

function clearRecent() {
  state.recent = [];
  state.progress = {};
  persistRecent();
  persistProgress();
  renderRecent();
}

function renderRecent() {
  const host = $('#recent-list');
  const section = $('#landing-recent');
  const bottom = $('#landing-bottom');
  const has = state.recent.length > 0;
  if (section) section.hidden = !has;
  if (bottom) bottom.classList.toggle('has-recent', has);
  if (!host) return;
  if (!has) { host.replaceChildren(); return; }
  host.innerHTML = state.recent.map((r) => {
    const pr = state.progress[r.key];
    const dur = Number(r.duration || pr?.duration || 0);
    const time = pr ? Number(pr.time || 0) : Number(r.time || 0);
    const ratio = dur > 0 ? clamp(time / dur, 0, 1) : 0;
    const ext = (getExt(r.name) || (r.isDemo ? 'webm' : 'video')).toUpperCase().slice(0, 4);
    const meta = dur > 0
      ? `${formatTime(time)} / ${formatTime(dur)} · ${relativeTime(pr?.updatedAt || r.updatedAt)}`
      : relativeTime(r.updatedAt);
    return `<div class="recent-card" data-recent-key="${esc(r.key)}">
      <button class="recent-main" type="button" data-action="open-recent" title="继续观看：${esc(r.name)}">
        <span class="recent-badge">${esc(ext)}<small>${r.isDemo ? 'DEMO' : 'LOCAL'}</small></span>
        <span class="recent-info">
          <span class="recent-name">${esc(r.name)}</span>
          <span class="recent-meta">${esc(meta)}</span>
          <span class="recent-progress"><i style="width:${(ratio * 100).toFixed(1)}%"></i></span>
        </span>
      </button>
      <button class="recent-remove" type="button" data-action="remove-recent" title="从最近观看移除" aria-label="从最近观看移除 ${esc(r.name)}">${icon('x')}</button>
    </div>`;
  }).join('');
}

// ============================================================
// Android 文件夹库：视频文件夹 / 笔记文件夹 / 自动扫描
// ============================================================
function formatBytes(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '';
  if (v < 1024) return `${Math.round(v)} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  if (v < 1024 * 1024 * 1024) return `${(v / 1024 / 1024).toFixed(v < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(v / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function normalizeLibrary(lib) {
  const d = state.native.library;
  const src = lib && typeof lib === 'object' ? lib : {};
  const videos = Array.isArray(src.videos)
    ? src.videos.filter((v) => v && typeof v.id === 'string' && typeof v.name === 'string')
    : [];
  return {
    ...d,
    native: true,
    hasVideoFolder: Boolean(src.hasVideoFolder),
    hasNotesFolder: Boolean(src.hasNotesFolder),
    hasObsidianFolder: Boolean(src.hasObsidianFolder),
    videoFolderName: String(src.videoFolderName || ''),
    notesFolderName: String(src.notesFolderName || ''),
    obsidianFolderName: String(src.obsidianFolderName || ''),
    videoPermissionLost: Boolean(src.videoPermissionLost),
    notesPermissionLost: Boolean(src.notesPermissionLost),
    obsidianPermissionLost: Boolean(src.obsidianPermissionLost),
    scanning: Boolean(src.scanning),
    scannedAt: Number(src.scannedAt) || 0,
    error: String(src.error || ''),
    videos,
  };
}

function renderNativeLibrary() {
  const section = $('#native-library');
  if (!section) return;
  if (!state.native.enabled) { section.hidden = true; return; }
  section.hidden = false;
  const lib = state.native.library;
  const vName = $('#lib-video-name'), nName = $('#lib-notes-name');
  const vBtn = $('#btn-choose-video-folder'), nBtn = $('#btn-choose-notes-folder');
  const count = $('#lib-count'), status = $('#lib-status');
  const list = $('#library-list'), rescan = $('#btn-rescan-folder');

  if (vName) vName.textContent = lib.hasVideoFolder ? (lib.videoFolderName || '已选择的文件夹') : (lib.videoPermissionLost ? '需要重新选择文件夹' : '尚未选择');
  if (vBtn) { const s = vBtn.querySelector('span'); if (s) s.textContent = lib.hasVideoFolder ? '更换' : '选择文件夹'; }
  if (nName) nName.textContent = lib.hasNotesFolder ? (lib.notesFolderName || '已选择的文件夹') : (lib.notesPermissionLost ? '需要重新选择文件夹' : '尚未指定');
  if (nBtn) { const s = nBtn.querySelector('span'); if (s) s.textContent = lib.hasNotesFolder ? '更换' : '选择文件夹'; }
  if (count) count.textContent = `${lib.videos.length} 个视频`;
  if (rescan) rescan.disabled = !lib.hasVideoFolder || lib.scanning;
  if (status) {
    status.className = 'lib-status';
    if (lib.scanning) { status.textContent = '正在扫描文件夹…'; status.classList.add('is-scanning'); }
    else if (lib.error) { status.textContent = lib.error; status.classList.add('is-error'); }
    else if (lib.hasVideoFolder) status.textContent = lib.videos.length ? `已匹配 ${lib.videos.filter((v) => v.subName).length} 条字幕` : '';
    else status.textContent = '';
  }
  if (!list) return;
  if (!lib.hasVideoFolder) {
    list.innerHTML = `<div class="lib-empty">
      <div class="empty-icon">${icon('folder')}</div>
      <div class="lib-empty-text"><b>${lib.videoPermissionLost ? '视频文件夹授权已失效' : '还没有选择视频文件夹'}</b></div>
      <button class="btn btn-primary sm" type="button" data-lib-action="choose-video">${icon('folder')}<span>选择视频文件夹</span></button>
    </div>`;
    return;
  }
  if (!lib.videos.length) {
    list.innerHTML = `<div class="lib-empty">
      <div class="empty-icon">${icon('search')}</div>
      <div class="lib-empty-text"><b>${lib.scanning ? '正在扫描…' : '没有找到视频'}</b></div>
      <button class="btn btn-ghost sm" type="button" data-lib-action="rescan">${icon('refresh')}<span>重新扫描</span></button>
    </div>`;
    return;
  }
  list.innerHTML = lib.videos.map((v) => {
    const key = `saf:${v.id}`;
    const pr = state.progress[key];
    const dur = Number(pr?.duration || 0);
    const time = Number(pr?.time || 0);
    const ratio = dur > 0 ? clamp(time / dur, 0, 1) : 0;
    const ext = (getExt(v.name) || 'video').toUpperCase().slice(0, 4);
    const size = formatBytes(v.size);
    const subCount = Array.isArray(v.subs) ? v.subs.length : 0;
    const subMeta = subCount > 1 ? `字幕 ${v.subName || v.subs[0]} 等 ${subCount} 条` : (v.subName ? `字幕 ${v.subName}` : '');
    const meta = [size, subMeta, ratio > 0.01 ? `上次看到 ${formatTime(time)}` : ''].filter(Boolean).join(' · ');
    return `<button class="lib-video" type="button" data-lib-video="${esc(v.id)}" title="播放：${esc(v.name)}">
      <span class="lib-video-badge" aria-hidden="true">${esc(ext)}</span>
      <span class="lib-video-info">
        <span class="lib-video-name">${esc(v.name)}</span>
        <span class="lib-video-meta">${esc(meta)}</span>
        ${ratio > 0.01 ? `<span class="lib-video-progress"><i style="width:${(ratio * 100).toFixed(1)}%"></i></span>` : ''}
      </span>
      <span class="lib-video-go" aria-hidden="true">${icon('play')}</span>
    </button>`;
  }).join('');
}

function applyNativeLibrary(raw, { silent = false } = {}) {
  if (!state.native.enabled) return;
  const prev = state.native.library;
  const prevScanning = state.native.prevScanning || prev.scanning;
  const next = normalizeLibrary(raw);
  state.native.library = next;
  state.native.prevScanning = next.scanning;
  renderNativeLibrary();
  renderNotesFolderBar();
  refreshObsidianUI();
  if (!silent && prevScanning && !next.scanning) {
    if (next.error) toast(next.error, { type: 'error', duration: 5200 });
    else if (next.hasVideoFolder) {
      const withSub = next.videos.filter((v) => v.subName).length;
      if (next.videos.length) toast(`扫描完成：找到 ${next.videos.length} 个视频${withSub ? `，${withSub} 个匹配了字幕` : ''}`, { type: 'success', duration: 3200 });
      else toast('扫描完成，但这个文件夹里没有找到视频', { type: 'info', duration: 3600 });
    }
  }
  if (state.view === 'landing') renderRecent();
}

function handleLibraryScanning() {
  state.native.prevScanning = true;
  state.native.library = { ...state.native.library, scanning: true };
  renderNativeLibrary();
}

function maybeAutoRescan() {
  const lib = state.native.library;
  if (state.native.autoScanned) return;
  state.native.autoScanned = true;
  if (lib.hasVideoFolder) {
    handleLibraryScanning();
    rescanVideoFolder();
  }
}

function renderNotesFolderBar() {
  const bar = $('#notes-folder-bar');
  if (!bar) return;
  if (!state.native.enabled) { bar.hidden = true; return; }
  const lib = state.native.library;
  bar.hidden = false;
  if (lib.hasNotesFolder) {
    bar.className = 'notes-folder-bar';
    const auto = classifyPrefs.autoFolder ? '（自归类：按〈归类〉影视 分子文件夹同步）' : '';
    bar.innerHTML = `${icon('folder')}<span>笔记 Markdown 会同步到「${esc(lib.notesFolderName || '笔记文件夹')}」${auto}</span>`;
  } else {
    bar.className = 'notes-folder-bar is-warn';
    bar.innerHTML = `${icon('info')}<span>还没有指定笔记文件夹，笔记暂存在本机</span><button class="link-btn" type="button" data-lib-action="choose-notes">去指定</button>`;
  }
}

async function openLibraryVideo(id, { autoplay = false } = {}) {
  const lib = state.native.library;
  const item = lib.videos.find((v) => v.id === id);
  if (!item) { toast('这个视频已不在视频文件夹里，请重新扫描或选择文件夹', { type: 'warn' }); return; }
  const key = `saf:${item.id}`;
  state.safCache.set(key, item);
  const seq = ++loadSeq;
  let subtitleItems = [];
  const nativeSubs = fetchVideoSubtitles(item.id);
  if (Array.isArray(nativeSubs) && nativeSubs.length) subtitleItems = nativeSubs;
  else if (item.subName && item.subText) subtitleItems = [{ name: item.subName, text: item.subText }];
  await startVideo({
    seq, key, name: item.name, url: item.url, revokeUrl: false, isDemo: false, autoplay, subtitles: subtitleItems,
    folderName: item.folderName || '',
    source: { kind: 'url', url: item.url, size: Number(item.size) || 0 },
  });
}

function handleNativeBack() {
  if (!$('#modal-confirm')?.classList.contains('hidden')) { $('#confirm-cancel')?.click(); return true; }
  if (notes?.isEditorOpen()) { notes.requestCloseEditor(); return true; }
  if (!$('#modal-audio')?.classList.contains('hidden')) { closeAudioPanel(); return true; }
  if (isObsidianModalOpen()) { if (!obsidianBusy) closeObsidianModal(); return true; }
  if ($('#modal-calendar') && !$('#modal-calendar').classList.contains('hidden')) { closeStudyCalendar(); return true; }
  if (!$('#modal-achievements')?.classList.contains('hidden')) { closeAchievements(); return true; }
  if (!$('#modal-lexicon')?.classList.contains('hidden')) { closeLexiconModal(); return true; }
  if (!$('#profile-pop')?.classList.contains('hidden')) { closeProfilePop(); return true; }
  if (!$('#modal-settings')?.classList.contains('hidden')) { closeSettings(); return true; }
  if (!$('#modal-help')?.classList.contains('hidden')) { closeHelp(); return true; }
  if ($('#more-menu')?.classList.contains('is-open')) { closeMoreMenu(); return true; }
  if (state.appMode === 'lexicon') {
    if (vocabView?.isSearchOpen()) { vocabView.closeSearch(); return true; }
    if (vocabView?.isNotesOpen()) { vocabView.closeNotes(); return true; }
    setAppMode('video');
    return true;
  }
  if (state.appMode === 'notes') {
    setAppMode('video');
    return true;
  }
  if (state.view === 'workspace') {
    if (player?.isFullscreenLike?.()) {
      if (player.immersive) player.exitImmersive();
      else { try { document.exitFullscreen?.(); } catch { /* noop */ } }
      return true;
    }
    // 面板不在默认档（内容优先 / 收起）时，返回键先把面板回到「视频优先」
    if (isSheetLayout() && state.sheet !== 0) { setSheet(0); return true; }
    goHome();
    return true;
  }
  return false;
}

function updateOpenButtons() {
  const topLabel = $('#btn-open-video-top-label');
  const heroLabel = $('#btn-open-video span');
  const dz = $('#dropzone');
  const folderBtn = $('#btn-open-folder');
  if (state.native.enabled) {
    if (topLabel) topLabel.textContent = state.view === 'workspace' ? '视频库' : '选择文件夹';
    if (heroLabel) heroLabel.textContent = '选择视频文件夹';
    if (dz) dz.hidden = true;
    if (folderBtn) folderBtn.hidden = true;
  } else {
    if (topLabel) topLabel.textContent = state.view === 'workspace' ? '更换视频' : '打开视频';
    if (heroLabel) heroLabel.textContent = '打开本地视频';
    if (dz) dz.hidden = false;
    if (folderBtn) folderBtn.hidden = false;
  }
}

function handleOpenVideoAction() {
  if (state.native.enabled) {
    if (state.view === 'workspace') {
      goHome();
      if (state.native.library.hasVideoFolder && !state.native.library.videoPermissionLost) {
        handleLibraryScanning();
        rescanVideoFolder();
      }
    } else {
      chooseVideoFolder();
    }
    return;
  }
  pickVideoFiles();
}

function installNative() {
  if (!isNative()) return;
  document.documentElement.classList.add('is-native');
  installNativeCallbacks({
    ready: (lib) => {
      state.native.loaded = true;
      applyNativeLibrary(lib, { silent: true });
      maybeAutoRescan();
      updateOpenButtons();
      renderRecent();
    },
    library: (lib) => applyNativeLibrary(lib),
    scanning: handleLibraryScanning,
    videoPicked: (lib) => {
      state.native.autoScanned = true; // 用户已手动选定文件夹并触发扫描，避免兜底逻辑重复扫描
      applyNativeLibrary(lib, { silent: true });
      updateOpenButtons();
      const sec = $('#native-library');
      if (sec && !sec.hidden) { try { sec.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch { /* noop */ } }
    },
    notesPicked: (lib) => {
      applyNativeLibrary(lib, { silent: true });
      const name = state.native.library.notesFolderName || '笔记文件夹';
      const total = notes?.notes?.length || 0;
      if (total) {
        const res = notes.syncAllToFolder();
        if (res && res.ok > 0 && !res.fail) toast(`笔记文件夹已设置：${name}，已写入 ${res.ok} 条笔记`, { type: 'success', duration: 4200 });
        else if (res && res.fail > 0) toast(`笔记文件夹已设置，但有 ${res.fail} 条笔记写入失败：${res.firstErr?.error || '请检查权限'}`, { type: 'warn', duration: 5200 });
        else toast(`笔记文件夹已设置：${name}`, { type: 'success', duration: 3200 });
      } else {
        toast(`笔记文件夹已设置：${name}，之后生成的笔记会自动写入这里`, { type: 'success', duration: 3600 });
      }
    },
    obsidianPicked: (lib) => {
      applyNativeLibrary(lib, { silent: true });
      const ok = Boolean(state.native.library.hasObsidianFolder && !state.native.library.obsidianPermissionLost);
      const name = state.native.library.obsidianFolderName || 'Obsidian 文件夹';
      if (obsidianPickWaiter) { const resolve = obsidianPickWaiter; obsidianPickWaiter = null; resolve(ok); }
      refreshObsidianUI();
      if (ok) toast(`已选择 Obsidian 文件夹：${name}`, { type: 'success', duration: 3200 });
    },
    pause: () => {
      try { saveCurrentProgressNow(); } catch { /* noop */ }
      try { player?.pause(); } catch { /* noop */ }
    },
    resume: () => { /* 回到前台：保持画面与进度 */ },
    back: handleNativeBack,
    toast: (msg) => toast(msg, { type: 'info', duration: 2200 }),
  });
  const initial = getNativeLibrary();
  if (initial && (initial.native || initial.hasVideoFolder || initial.videos)) {
    state.native.loaded = true;
    applyNativeLibrary(initial, { silent: true });
  }
  // 兜底：原生 ready 回调晚于模块初始化时，稍后主动拉一次
  setTimeout(() => {
    if (!state.native.loaded) {
      state.native.loaded = true;
      applyNativeLibrary(getNativeLibrary(), { silent: true });
    }
    maybeAutoRescan();
  }, 1200);
}

// ============================================================
// 设置弹窗
// ============================================================
const PROTOCOL_LABELS = {
  openai: 'OpenAI 兼容 · Chat Completions',
  deepseek: 'DeepSeek 官方 · Chat Completions',
  anthropic: 'Anthropic · Messages API',
  gemini: 'Google Gemini · generateContent',
};

function keyRequiredFor(s) {
  return !['ollama', 'custom'].includes(s.provider);
}

function keyPlaceholderFor(providerId) {
  if (providerId === 'ollama') return '本地模型可留空';
  if (providerId === 'custom') return '按你的网关要求填写，可留空';
  if (providerId === 'opencode-go') return 'oc_sk_…';
  return 'sk-…';
}

function updateModelSuggestions(models = []) {
  const list = $('#model-suggestions');
  if (!list) return;
  list.replaceChildren(...models.map((m) => {
    const o = document.createElement('option');
    o.value = m;
    return o;
  }));
}

function updateSettingsMeta() {
  const providerId = $('#set-provider').value;
  const p = PROVIDERS[providerId] || PROVIDERS.custom;
  const protocol = $('#set-protocol').value;
  const label = $('#set-protocol-label');
  if (label) label.textContent = PROTOCOL_LABELS[protocol] || protocol;
  // OpenCode Go 预设固定走 OpenAI 兼容的 Chat Completions（网关会互译其它模型），不让手动改协议
  const protocolSel = $('#set-protocol');
  if (protocolSel) protocolSel.disabled = providerId === 'opencode-go';
  const note = $('#provider-note');
  if (note) {
    note.textContent = `${p.note} 当前接口协议：${PROTOCOL_LABELS[protocol] || protocol}。`;
  }
}

function applyProviderPreset(providerId, { clearKey = false } = {}) {
  const p = PROVIDERS[providerId] || PROVIDERS.custom;
  $('#set-protocol').value = p.protocol;
  $('#set-baseurl').value = p.baseUrl || '';
  $('#set-model').value = p.defaultModel || '';
  updateModelSuggestions(p.models);
  const keyInput = $('#set-apikey');
  if (clearKey) {
    keyInput.value = '';
    keyInput.type = 'password';
    const tgl = $('#btn-toggle-key');
    if (tgl) { tgl.innerHTML = icon('eye'); tgl.setAttribute('aria-pressed', 'false'); }
  }
  keyInput.placeholder = keyPlaceholderFor(providerId);
  updateSettingsMeta();
}

function resetTestUI() {
  const btn = $('#btn-test-ai');
  const result = $('#settings-test-result');
  if (btn) {
    btn.disabled = false;
    btn.classList.remove('is-busy');
    const label = btn.querySelector('span');
    if (label) label.textContent = '测试连接';
  }
  if (result) { result.className = 'test-result hidden'; result.innerHTML = ''; }
}

// ============================================================
// 模型档案：设置弹窗草稿、保存、测试连接
// ============================================================
let profileStore = null; // 已保存的档案库内存缓存
let profileDraft = null; // 设置弹窗打开期间的草稿：{ activeId, profiles, prefs }

function prefsFromSettings(s) {
  const n = normalizeSettings(s || {});
  return { lang: n.lang, mode: n.mode, tokenMode: n.tokenMode, extraPrompt: n.extraPrompt };
}

function draftActiveProfile() {
  if (!profileDraft) return null;
  return profileDraft.profiles.find((p) => p.id === profileDraft.activeId) || profileDraft.profiles[0] || null;
}

function distinctProfileName(base, profiles, { excludeId = '' } = {}) {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, PROFILE_NAME_MAX);
  const taken = new Set((profiles || [])
    .filter((p) => p.id !== excludeId)
    .map((p) => clean(p.name).toLowerCase()));
  const stem = clean(base) || defaultProfileName(normalizeSettings({}));
  if (!taken.has(stem.toLowerCase())) return stem;
  for (let i = 2; i < 1000; i += 1) {
    const suffix = ` ${i}`;
    const cand = `${stem.slice(0, PROFILE_NAME_MAX - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(cand.toLowerCase())) return cand;
  }
  return `${stem.slice(0, PROFILE_NAME_MAX - 6)} ${Date.now() % 9999}`.slice(0, PROFILE_NAME_MAX);
}

function abortDraftTest() {
  state.testController?.abort();
  state.testController = null;
}

function hideProfileRename() {
  const form = $('#profile-rename-form');
  const input = $('#profile-rename-input');
  // 先主动失焦：隐藏输入框后焦点不会再停留在它上面，下一次 Esc 才能正常关闭设置
  if (input && document.activeElement === input) { try { input.blur(); } catch { /* noop */ } }
  if (form) form.classList.add('hidden');
  if (input) input.value = '';
  $('#profile-strip')?.classList.remove('is-renaming');
}

function fillSettingsForm(s) {
  const n = normalizeSettings(s || {});
  const provider = PROVIDERS[n.provider] ? n.provider : 'custom';
  const p = PROVIDERS[provider];
  $('#set-provider').value = provider;
  $('#set-protocol').value = provider === 'opencode-go' ? 'openai' : n.protocol;
  $('#set-baseurl').value = n.baseUrl;
  $('#set-apikey').value = n.apiKey;
  $('#set-apikey').type = 'password';
  const tgl = $('#btn-toggle-key');
  if (tgl) { tgl.innerHTML = icon('eye'); tgl.setAttribute('aria-pressed', 'false'); }
  $('#set-apikey').placeholder = keyPlaceholderFor(provider);
  $('#set-model').value = n.model;
  $('#set-lang').value = n.lang;
  if ($('#set-mode')) $('#set-mode').value = normalizeStudyMode(n.mode);
  if ($('#set-token-mode')) $('#set-token-mode').value = normalizeTokenMode(n.tokenMode);
  $('#set-extra').value = n.extraPrompt || '';
  updateModelSuggestions(p.models);
  updateSettingsMeta();
  resetTestUI();
  renderLexiconEntryMeta();
}

function renderProfileStrip() {
  const host = $('#profile-pills');
  if (!host) return;
  const store = profileDraft;
  const profiles = store?.profiles || [];
  const current = draftActiveProfile();
  // 设置弹窗打开时，当前档案的胶囊就绪点与摘要按表单里的最新值展示（不必等到保存/切换）
  const modalOpen = Boolean($('#modal-settings') && !$('#modal-settings').classList.contains('hidden'));
  const view = current && modalOpen && $('#set-model') ? mergeSettingsIntoProfile(current, readSettingsForm()) : current;
  host.innerHTML = profiles.map((p) => {
    const active = p.id === store.activeId;
    const src = active && view ? view : p;
    const ready = isSettingsReady(src);
    const title = `${p.name} · ${providerLabel(src)} · ${src.model || '未填模型'}`;
    return `<button class="profile-pill${active ? ' is-active' : ''}" type="button" role="tab" aria-selected="${active}" data-profile-id="${esc(p.id)}" title="${esc(title)}">
      <i class="profile-pill-dot${ready ? ' is-ok' : ''}"></i><span>${esc(p.name)}</span>
    </button>`;
  }).join('');
  const meta = $('#profile-active-meta');
  if (meta && view) {
    const lastTest = view.lastTest;
    const testText = lastTest && lastTest.at
      ? `上次测试${lastTest.ok ? '成功' : '失败'} · ${relativeTime(lastTest.at)}`
      : '尚未测试连接';
    meta.textContent = `${providerLabel(view)} · ${view.model || '未填模型'} · 档案 ${profiles.length} 个 · ${testText}`;
  }
}

function applyDraftToForm() {
  const active = draftActiveProfile();
  if (!active || !profileDraft) return;
  fillSettingsForm(settingsForProfile(active, profileDraft.prefs));
  renderProfileStrip();
}

function syncFormToDraft() {
  if (!profileDraft) return;
  const active = draftActiveProfile();
  if (!active) return;
  const s = readSettingsForm();
  const idx = profileDraft.profiles.findIndex((p) => p.id === active.id);
  if (idx >= 0) profileDraft.profiles[idx] = mergeSettingsIntoProfile(active, s);
  profileDraft.prefs = prefsFromSettings(s);
  renderProfileStrip();
}

function switchDraftProfile(id) {
  if (!profileDraft || !id || profileDraft.activeId === id) return;
  if (!profileDraft.profiles.some((p) => p.id === id)) return;
  abortDraftTest();
  syncFormToDraft();
  profileDraft.activeId = id;
  hideProfileRename();
  applyDraftToForm();
}

function createProfileDraft() {
  if (!profileDraft) return;
  abortDraftTest();
  syncFormToDraft();
  const name = distinctProfileName('新模型档案', profileDraft.profiles);
  const p = normalizeProfile(newProfileDraft({ name }));
  profileDraft.profiles.push(p);
  profileDraft.activeId = p.id;
  hideProfileRename();
  applyDraftToForm();
  toast(`已新建模型档案「${name}」，填写后点保存设置生效`, { type: 'info', duration: 2800 });
}

function duplicateProfileDraft() {
  if (!profileDraft) return;
  abortDraftTest();
  syncFormToDraft();
  const src = draftActiveProfile();
  if (!src) return;
  const stem = src.name.replace(/(?:\s*副本(?:\s*\d+)?)$/, '').trim() || src.name;
  const base = `${stem.slice(0, PROFILE_NAME_MAX - 3).trimEnd()} 副本`;
  const name = distinctProfileName(base, profileDraft.profiles);
  const now = Date.now();
  const copy = normalizeProfile({ ...src, id: '', name, createdAt: now, updatedAt: now, lastTest: null });
  profileDraft.profiles.push(copy);
  profileDraft.activeId = copy.id;
  hideProfileRename();
  applyDraftToForm();
  toast(`已复制为模型档案「${name}」，点保存设置后生效`, { type: 'info', duration: 2800 });
}

function startProfileRename() {
  if (!profileDraft) return;
  const active = draftActiveProfile();
  const form = $('#profile-rename-form');
  const input = $('#profile-rename-input');
  if (!active || !form || !input) return;
  input.value = active.name;
  input.setAttribute('maxlength', String(PROFILE_NAME_MAX));
  form.classList.remove('hidden');
  $('#profile-strip')?.classList.add('is-renaming');
  setTimeout(() => {
    try { input.focus({ preventScroll: true }); input.select(); } catch { /* noop */ }
  }, 20);
}

function commitProfileRename(id, name) {
  if (!profileDraft) return;
  const idx = profileDraft.profiles.findIndex((p) => p.id === id);
  if (idx < 0) return;
  profileDraft.profiles[idx] = normalizeProfile({ ...profileDraft.profiles[idx], name, updatedAt: Date.now() });
}

function submitProfileRename() {
  if (!profileDraft) return;
  const active = draftActiveProfile();
  const input = $('#profile-rename-input');
  if (!active) return;
  const raw = String(input?.value || '').replace(/\s+/g, ' ').trim().slice(0, PROFILE_NAME_MAX);
  if (!raw) {
    toast('档案名称不能为空', { type: 'warn' });
    input?.focus();
    return;
  }
  const dup = profileDraft.profiles.some((p) => p.id !== active.id && p.name.trim().toLowerCase() === raw.toLowerCase());
  if (dup) {
    toast(`已有同名档案「${raw}」，请换一个名称`, { type: 'warn' });
    input?.focus();
    return;
  }
  if (raw === active.name) { hideProfileRename(); return; }
  abortDraftTest();
  resetTestUI();
  commitProfileRename(active.id, raw);
  hideProfileRename();
  renderProfileStrip();
  toast(`档案已重命名为「${raw}」，保存设置后生效`, { type: 'success', duration: 2800 });
}

async function deleteProfileDraft() {
  if (!profileDraft) return;
  const active = draftActiveProfile();
  if (!active) return;
  if (profileDraft.profiles.length <= 1) {
    toast('至少保留 1 个模型档案', { type: 'warn' });
    return;
  }
  const targetId = active.id;
  const targetName = active.name;
  const ok = await confirmDialog({
    title: `删除模型档案「${targetName}」？`,
    message: '删除后需要点「保存设置」才会写入本机；其它档案和全局偏好不受影响。',
    confirmText: '删除档案', cancelText: '保留', danger: true,
  });
  if (!ok || !profileDraft) return;
  if (!profileDraft.profiles.some((p) => p.id === targetId) || profileDraft.profiles.length <= 1) return;
  abortDraftTest();
  syncFormToDraft();
  const idx = profileDraft.profiles.findIndex((p) => p.id === targetId);
  if (idx < 0) return;
  const wasActive = profileDraft.activeId === targetId;
  profileDraft.profiles.splice(idx, 1);
  if (!profileDraft.profiles.length) return;
  if (wasActive) {
    const next = profileDraft.profiles[Math.min(idx, profileDraft.profiles.length - 1)];
    profileDraft.activeId = next.id;
  } else if (!profileDraft.profiles.some((p) => p.id === profileDraft.activeId)) {
    profileDraft.activeId = profileDraft.profiles[0].id;
  }
  hideProfileRename();
  applyDraftToForm();
  toast(`已删除模型档案「${targetName}」，保存设置后生效`, { type: 'info', duration: 2800 });
}

function recordDraftTestResult(profileId, lastTest) {
  if (!profileDraft || !profileId) return;
  const idx = profileDraft.profiles.findIndex((p) => p.id === profileId);
  if (idx < 0) return;
  profileDraft.profiles[idx] = normalizeProfile({
    ...profileDraft.profiles[idx],
    lastTest: {
      ok: Boolean(lastTest?.ok),
      at: Number(lastTest?.at) || Date.now(),
      message: String(lastTest?.message || '').slice(0, 140),
    },
  });
  renderProfileStrip();
}

function openSettings() {
  abortDraftTest();
  closeProfilePop();
  if (audioState.loop) stopAudioLoop();
  closeAudioPanel({ silent: true });
  renderAudioPrefsUI();
  const saved = loadProfilesStore();
  profileStore = saved;
  let store;
  if (saved) {
    store = {
      activeId: saved.activeId,
      profiles: saved.profiles.map((p) => normalizeProfile(p)).filter(Boolean),
    };
  } else {
    const s = normalizeSettings(state.settings || {});
    const now = Date.now();
    const p = normalizeProfile({ ...s, id: '', name: defaultProfileName(s), createdAt: now, updatedAt: now, lastTest: null });
    store = { activeId: p.id, profiles: [p] };
  }
  profileDraft = { activeId: store.activeId, profiles: store.profiles, prefs: loadPrefs(state.settings) };
  hideProfileRename();
  resetTestUI();
  applyDraftToForm();
  // 从 IndexedDB 刷新一次词库摘要（其它页面/标签可能新增或删除了词库）
  loadLexiconItems();
  $('#modal-settings').classList.remove('hidden');
  setTimeout(() => { try { $('#set-provider').focus({ preventScroll: true }); } catch { /* noop */ } }, 30);
}

function closeSettings() {
  const modal = $('#modal-settings');
  const active = document.activeElement;
  modal.classList.add('hidden');
  if (active instanceof HTMLElement && modal.contains(active)) active.blur();
  abortDraftTest();
  resetTestUI();
  hideProfileRename();
  profileDraft = null;
}

function readSettingsForm() {
  return normalizeSettings({
    provider: $('#set-provider').value,
    protocol: $('#set-protocol').value,
    baseUrl: $('#set-baseurl').value,
    apiKey: $('#set-apikey').value,
    model: $('#set-model').value,
    lang: $('#set-lang').value,
    mode: $('#set-mode') ? $('#set-mode').value : 'general',
    tokenMode: $('#set-token-mode') ? $('#set-token-mode').value : 'standard',
    extraPrompt: $('#set-extra').value,
  });
}

function validateSettingsForm(s) {
  if (!s.baseUrl) return { field: '#set-baseurl', msg: '请填写 API Base URL' };
  try {
    const u = new URL(s.baseUrl);
    if (!/^https?:$/.test(u.protocol)) throw new Error('protocol');
  } catch {
    return { field: '#set-baseurl', msg: 'Base URL 格式不正确，应以 http:// 或 https:// 开头' };
  }
  if (!s.model) return { field: '#set-model', msg: '请填写模型名称（需要支持图片输入）' };
  return null;
}

function updateStatusUI() {
  const s = state.settings;
  const ready = isSettingsReady(s);
  const dot = $('#ai-status-dot');
  if (dot) {
    dot.classList.toggle('is-ok', ready);
    dot.title = ready ? `${providerLabel(s)} · ${s.model}` : '尚未完成模型配置';
  }
}

function saveSettingsFromForm() {
  const s = readSettingsForm();
  const invalid = validateSettingsForm(s);
  if (invalid) {
    toast(invalid.msg, { type: 'warn' });
    $(invalid.field)?.focus();
    return;
  }
  if (!profileDraft) {
    const now = Date.now();
    const p = normalizeProfile({ ...s, id: '', name: defaultProfileName(s), createdAt: now, updatedAt: now, lastTest: null });
    profileDraft = { activeId: p.id, profiles: [p], prefs: prefsFromSettings(s) };
  }
  const active = draftActiveProfile();
  const idx = active ? profileDraft.profiles.findIndex((p) => p.id === active.id) : -1;
  if (!active || idx < 0) {
    toast('保存设置失败：没有可用的模型档案', { type: 'error' });
    return;
  }
  profileDraft.profiles[idx] = mergeSettingsIntoProfile(active, s);
  profileDraft.prefs = prefsFromSettings(s);
  const res = persistSettingsState(profileDraft, profileDraft.prefs);
  if (!res) {
    toast('保存设置失败：本地存储不可用或档案数据无效', { type: 'error' });
    return;
  }
  profileStore = res.store;
  state.settings = res.settings;
  updateStatusUI();
  renderLexiconEntryMeta();
  if (state.ai.status === 'idle') renderAIPanel();
  else if (state.ai.status === 'done') updateAudioBar();
  closeSettings();
  const savedActive = res.store.profiles.find((p) => p.id === res.store.activeId) || res.store.profiles[0];
  const ready = isSettingsReady(res.settings);
  if (ready) toast(`模型设置已保存：${savedActive?.name || providerLabel(res.settings)} · ${res.settings.model}`, { type: 'success' });
  else toast('已保存设置，但还缺少 API Key（或接口信息），暂时无法开始解析', { type: 'warn', duration: 4600 });
}

async function handleTestConnection() {
  const s = readSettingsForm();
  const invalid = validateSettingsForm(s);
  if (invalid) {
    toast(invalid.msg, { type: 'warn' });
    $(invalid.field)?.focus();
    return;
  }
  if (keyRequiredFor(s) && !s.apiKey) {
    toast('请先填写 API Key，再测试连接', { type: 'warn' });
    $('#set-apikey').focus();
    return;
  }
  const targetProfileId = profileDraft?.activeId || '';
  state.testController?.abort();
  const ctrl = new AbortController();
  state.testController = ctrl;
  const btn = $('#btn-test-ai');
  const result = $('#settings-test-result');
  const label = btn.querySelector('span');
  btn.disabled = true;
  btn.classList.add('is-busy');
  label.textContent = '测试中…';
  result.className = 'test-result is-pending';
  result.innerHTML = `<span class="spinner"></span><div><b>正在连接模型…</b><small>向 ${esc(s.baseUrl)} 发送一条最小测试请求</small></div>`;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, 42000);
  try {
    const data = await testConnection(s, ctrl.signal);
    if (state.testController !== ctrl) return;
    const okMessage = `模型 ${data.model || s.model} 已响应：${String(data.text || 'OK').slice(0, 120)}`;
    recordDraftTestResult(targetProfileId, { ok: true, at: Date.now(), message: okMessage });
    result.className = 'test-result is-ok';
    result.innerHTML = `${icon('check')}<div><b>连接成功</b><small>${esc(okMessage)}</small></div>`;
  } catch (err) {
    if (state.testController !== ctrl) return;
    let msg;
    if (err?.name === 'AbortError') msg = timedOut ? '连接测试超时（42 秒）。请检查 Base URL、网络或代理设置。' : '已取消测试。';
    else msg = friendlyAIError(err, s);
    const abortedByUser = err?.name === 'AbortError' && !timedOut;
    if (!abortedByUser) recordDraftTestResult(targetProfileId, { ok: false, at: Date.now(), message: msg });
    const detail = err && err.name !== 'AbortError' ? String(err.detail || '').trim() : '';
    result.className = 'test-result is-error';
    result.innerHTML = `${icon('alert')}<div><b>连接失败</b><small>${esc(msg)}${detail ? `<br>详情：${esc(detail.slice(0, 260))}` : ''}</small></div>`;
  } finally {
    clearTimeout(timer);
    if (state.testController === ctrl) {
      state.testController = null;
      btn.disabled = false;
      btn.classList.remove('is-busy');
      label.textContent = '测试连接';
    }
  }
}

// ============================================================
// 自定义词库管理 & 快速切换模型档案
// ============================================================
let lexiconItems = [];
let lexiconRenameId = '';
let lexiconPrefs = { builtinEnabled: true }; // 是否启用内置词表（关闭 = 完全屏蔽，只用自定义词库）

function loadLexiconPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_LEXICON_PREFS) || 'null');
    lexiconPrefs = { builtinEnabled: raw?.builtinEnabled !== false };
  } catch { lexiconPrefs = { builtinEnabled: true }; }
  return lexiconPrefs;
}

const LEXICON_TEMPLATE_MIME = {
  csv: 'text/csv;charset=utf-8',
  tsv: 'text/tab-separated-values;charset=utf-8',
  txt: 'text/plain;charset=utf-8',
  json: 'application/json;charset=utf-8',
};

function lexiconSizeLabel(bytes) {
  return formatBytes(bytes) || '0 B';
}

function renderLexiconEntryMeta() {
  const el = $('#settings-lexicon-meta');
  if (!el) return;
  const modeEl = $('#set-mode');
  const settingsOpen = !$('#modal-settings')?.classList.contains('hidden');
  const mode = normalizeStudyMode(settingsOpen && modeEl ? modeEl.value : (profileDraft?.prefs?.mode || state.settings.mode));
  const total = lexiconItems.length;
  const builtinOn = lexiconPrefs.builtinEnabled !== false;
  if (!total) {
    el.textContent = builtinOn ? '内置词表始终启用，自定义词库命中优先' : '内置词表已屏蔽，只启用自定义词库';
    return;
  }
  const bound = lexiconItems.filter((l) => Array.isArray(l.modes) && l.modes.includes(mode)).length;
  el.textContent = `${builtinOn ? '内置词表始终启用' : '内置词表已屏蔽'} · ${total} 个自定义词库 · 当前「${studyModeLabel(mode)}」已绑定 ${bound}/${MAX_LEXICONS_PER_MODE} 个`;
}

function renderLexiconBuiltinState() {
  const sec = $('#lexicon-builtin');
  if (!sec) return;
  const on = lexiconPrefs.builtinEnabled !== false;
  sec.classList.toggle('is-off', !on);
  const sw = $('#builtin-lexicon-toggle');
  if (sw) sw.setAttribute('aria-checked', String(on));
  const hint = $('#lexicon-builtin-hint');
  if (hint) hint.textContent = on ? '考级模式自动匹配，补足自定义命中' : '已屏蔽内置词表：解析与词表只使用自定义词库';
  $$('#lexicon-builtin [data-builtin-badge]').forEach((b) => {
    b.classList.toggle('is-builtin', on);
    b.classList.toggle('is-off', !on);
    b.textContent = on ? '内置 · 始终启用' : '已屏蔽';
  });
}

function toggleBuiltinLexicons() {
  const next = !(lexiconPrefs.builtinEnabled !== false);
  lexiconPrefs = { builtinEnabled: next };
  try { localStorage.setItem(LS_LEXICON_PREFS, JSON.stringify(lexiconPrefs)); } catch { /* 存储被禁用时仅本次会话生效 */ }
  renderLexiconBuiltinState();
  renderLexiconEntryMeta();
  toast(next ? '已重新启用内置词表' : '已屏蔽内置词表，只启用自定义词库', { type: next ? 'success' : 'info', duration: 2800 });
  if (state.appMode === 'lexicon' && vocabView) refreshVocabScreen();
}

async function loadLexiconItems() {
  try {
    const list = await dbGetAllLexicons();
    lexiconItems = (Array.isArray(list) ? list : []).map(normalizeLexiconRecord).filter(Boolean);
  } catch {
    lexiconItems = [];
  }
  lexiconItems.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  renderLexiconEntryMeta();
  return lexiconItems;
}

function renderLexiconCount() {
  const el = $('#lexicon-count');
  if (!el) return;
  const n = lexiconItems.length;
  const entries = lexiconItems.reduce((sum, l) => sum + (Number(l.count) || (Array.isArray(l.entries) ? l.entries.length : 0)), 0);
  el.textContent = n ? `${n} 个词库 · ${entries.toLocaleString('en-US')} 条词条` : '';
}

function lexiconCardHTML(l) {
  const modes = Array.isArray(l.modes) ? l.modes : [];
  const modeChecks = LEXICON_MODES.map((m) => {
    const on = modes.includes(m.id);
    return `<label class="lexicon-mode-check${on ? ' is-on' : ''}">
      <input type="checkbox" data-lexicon-mode="${esc(m.id)}"${on ? ' checked' : ''}>
      <span>${esc(m.label)}</span>
    </label>`;
  }).join('');
  const renaming = lexiconRenameId === l.id;
  const actions = renaming ? '' : `<div class="lexicon-card-actions">
      <button class="link-btn" type="button" data-lexicon-action="rename">重命名</button>
      <button class="link-btn danger" type="button" data-lexicon-action="delete">删除</button>
    </div>`;
  const renameForm = renaming ? `<form class="lexicon-rename-form" data-lexicon-rename-form autocomplete="off">
      <input class="lexicon-rename-input" type="text" maxlength="${MAX_LEXICON_NAME}" value="${esc(l.name)}" placeholder="词库名称（最多 ${MAX_LEXICON_NAME} 字）" aria-label="词库名称">
      <button class="btn btn-primary sm" type="submit">保存</button>
      <button class="btn btn-ghost sm" type="button" data-lexicon-action="rename-cancel">取消</button>
    </form>` : '';
  const langLabel = LEXICON_LANGS[l.language] || '其他';
  const count = Number(l.count) || (Array.isArray(l.entries) ? l.entries.length : 0);
  return `<article class="lexicon-card" data-lexicon-id="${esc(l.id)}">
    <div class="lexicon-card-head">
      <div class="lexicon-card-title">
        <b class="lexicon-name">${esc(l.name)}</b>
        <span class="lexicon-badge">${esc(langLabel)}</span>
      </div>
      ${actions}
    </div>
    <div class="lexicon-meta">
      <span>${count.toLocaleString('en-US')} 条词条</span>
      <span>${esc(lexiconSizeLabel(l.bytes))}</span>
      <span>更新于 ${esc(relativeTime(l.updatedAt))}</span>
    </div>
    ${renameForm}
    <div class="lexicon-mode-checks" role="group" aria-label="绑定学习模式">
      <span class="lexicon-mode-label">绑定学习模式</span>
      ${modeChecks}
    </div>
  </article>`;
}

function renderLexiconList() {
  const host = $('#lexicon-list');
  if (!host) return;
  if (!lexiconItems.length) {
    host.innerHTML = `<div class="lexicon-empty"><b>还没有自定义词库</b><span>导入 CSV、TSV、TXT 或 JSON 文件，就能在学习模式里优先匹配你的生词。</span></div>`;
  } else {
    host.innerHTML = lexiconItems.map(lexiconCardHTML).join('');
  }
  renderLexiconCount();
  if (lexiconRenameId) {
    const input = host.querySelector('.lexicon-rename-input');
    if (input) setTimeout(() => { try { input.focus({ preventScroll: true }); input.select(); } catch { /* noop */ } }, 20);
  }
}

function hideLexiconImportPreview() {
  const el = $('#lexicon-import-preview');
  if (!el) return;
  el.className = 'lexicon-preview hidden';
  el.innerHTML = '';
}

function showLexiconImportPreview(parsed, record) {
  const el = $('#lexicon-import-preview');
  if (!el) return;
  const fmt = String(parsed.format || '').toUpperCase();
  const lang = LEXICON_LANGS[parsed.language] || '其他';
  const notes = [];
  if (parsed.duplicates) notes.push(`去重 ${parsed.duplicates} 条`);
  if (parsed.skipped) notes.push(`跳过 ${parsed.skipped} 行`);
  const size = lexiconSizeLabel(parsed.bytes ?? record.bytes);
  const sample = (record.entries || []).slice(0, 3).map((e) => {
    const read = e.r ? `（${e.r}）` : '';
    const mean = e.m ? `：${e.m}` : '';
    return `<li><b>${esc(e.w)}</b>${esc(read)}${esc(mean)}</li>`;
  }).join('');
  el.className = 'lexicon-preview is-ok';
  el.innerHTML = `<div class="lexicon-preview-head">${icon('check')}<div><b>导入成功：${esc(record.name)}</b><span>${esc(fmt)} · ${esc(lang)} · ${Number(parsed.count) || 0} 条 · ${esc(size)}${notes.length ? ` · ${esc(notes.join(' · '))}` : ''}</span></div></div>${sample ? `<ul class="lexicon-preview-list">${sample}</ul>` : ''}`;
}

function showLexiconImportError(message) {
  const el = $('#lexicon-import-preview');
  if (!el) return;
  el.className = 'lexicon-preview is-error';
  el.innerHTML = `<div class="lexicon-preview-head">${icon('alert')}<div><b>导入失败</b><span>${esc(message || '词库解析失败')}</span></div></div>`;
}

async function importLexiconFile(file) {
  if (!file) return;
  hideLexiconImportPreview();
  if (Number(file.size) > MAX_LEXICON_BYTES) {
    const msg = `文件大小 ${lexiconSizeLabel(file.size)} 超过 5MB 上限`;
    showLexiconImportError(msg);
    toast(msg, { type: 'warn' });
    return;
  }
  let text;
  try {
    text = await file.text();
  } catch (err) {
    const msg = `读取文件失败：${err?.message || '请检查文件是否可读'}`;
    showLexiconImportError(msg);
    toast(msg, { type: 'error' });
    return;
  }
  const parsed = parseLexiconText(text, { filename: file.name || '' });
  if (!parsed.ok) {
    const msg = parsed.error || '词库解析失败';
    showLexiconImportError(msg);
    toast(msg, { type: 'warn' });
    return;
  }
  const nameInput = $('#lexicon-import-name');
  const typedName = String(nameInput?.value || '').replace(/\s+/g, ' ').trim().slice(0, MAX_LEXICON_NAME);
  const base = (typedName || parsed.metaName || baseName(file.name || '') || '自定义词库').slice(0, MAX_LEXICON_NAME) || '自定义词库';
  const record = createLexiconRecord({
    name: base,
    language: parsed.language,
    entries: parsed.entries,
    bytes: parsed.bytes ?? byteLength(text),
    modes: [],
  });
  try {
    await dbPutLexicon(record);
  } catch (err) {
    const msg = `保存词库失败：${err?.message || '本地存储写入失败'}`;
    showLexiconImportError(msg);
    toast(msg, { type: 'error' });
    return;
  }
  await loadLexiconItems();
  lexiconRenameId = '';
  renderLexiconList();
  renderLexiconEntryMeta();
  if (nameInput) nameInput.value = '';
  showLexiconImportPreview(parsed, record);
  toast(`已导入词库「${record.name}」：${Number(record.count) || 0} 条词条`, { type: 'success', duration: 3200 });
}

async function openLexiconModal() {
  lexiconRenameId = '';
  hideLexiconImportPreview();
  const nameInput = $('#lexicon-import-name');
  if (nameInput) nameInput.value = '';
  await loadLexiconItems();
  renderLexiconBuiltinState();
  renderLexiconList();
  renderLexiconEntryMeta();
  $('#modal-lexicon')?.classList.remove('hidden');
  setTimeout(() => {
    try { ($('#btn-lexicon-import') || $('#modal-lexicon .icon-close'))?.focus({ preventScroll: true }); } catch { /* noop */ }
  }, 30);
}

function closeLexiconModal() {
  const modal = $('#modal-lexicon');
  if (!modal) return;
  const active = document.activeElement;
  modal.classList.add('hidden');
  if (active instanceof HTMLElement && modal.contains(active)) active.blur();
  lexiconRenameId = '';
}

async function toggleLexiconMode(id, modeId, checked) {
  const idx = lexiconItems.findIndex((l) => l.id === id);
  if (idx < 0) return;
  if (!LEXICON_MODES.some((m) => m.id === modeId)) return;
  const item = lexiconItems[idx];
  const prevModes = Array.isArray(item.modes) ? [...item.modes] : [];
  let nextModes = prevModes.filter((m) => m !== modeId);
  if (checked) nextModes.push(modeId);
  nextModes = LEXICON_MODES.map((m) => m.id).filter((m) => nextModes.includes(m));
  if (checked) {
    const bound = lexiconItems.filter((l) => l.id !== id && Array.isArray(l.modes) && l.modes.includes(modeId)).length;
    if (bound >= MAX_LEXICONS_PER_MODE) {
      toast(`「${lexiconModeLabel(modeId)}」最多绑定 ${MAX_LEXICONS_PER_MODE} 个自定义词库，请先取消其它词库的绑定`, { type: 'warn', duration: 3800 });
      renderLexiconList();
      return;
    }
  }
  if (nextModes.join(',') === prevModes.join(',')) { renderLexiconList(); return; }
  // 绑定关系变更不修改 updatedAt，也不打乱列表顺序，避免勾选时当前卡片突然跳走
  const updated = normalizeLexiconRecord({ ...item, modes: nextModes });
  lexiconItems[idx] = updated;
  renderLexiconList();
  renderLexiconEntryMeta();
  try {
    await dbPutLexicon(updated);
  } catch (err) {
    const curIdx = lexiconItems.findIndex((l) => l.id === id);
    if (curIdx >= 0) {
      lexiconItems[curIdx] = item;
      renderLexiconList();
      renderLexiconEntryMeta();
    }
    toast(`更新词库绑定失败：${err?.message || '本地存储写入失败'}`, { type: 'error' });
    return;
  }
  if (checked) toast(`已绑定到「${lexiconModeLabel(modeId)}」：${updated.name}`, { type: 'success', duration: 2200 });
  else toast(`已取消「${lexiconModeLabel(modeId)}」绑定：${updated.name}`, { type: 'info', duration: 2200 });
}

async function submitLexiconRename(id, input) {
  const idx = lexiconItems.findIndex((l) => l.id === id);
  if (idx < 0) return;
  const item = lexiconItems[idx];
  const raw = String(input?.value || '').replace(/\s+/g, ' ').trim().slice(0, MAX_LEXICON_NAME);
  if (!raw) {
    toast('词库名称不能为空', { type: 'warn' });
    input?.focus();
    return;
  }
  if (lexiconItems.some((l) => l.id !== id && l.name.trim().toLowerCase() === raw.toLowerCase())) {
    toast(`已有同名词库「${raw}」，请换一个名称`, { type: 'warn' });
    input?.focus();
    return;
  }
  if (raw === item.name) { lexiconRenameId = ''; renderLexiconList(); return; }
  const updated = normalizeLexiconRecord({ ...item, name: raw, updatedAt: Date.now() });
  try {
    await dbPutLexicon(updated);
  } catch (err) {
    toast(`重命名词库失败：${err?.message || '本地存储写入失败'}`, { type: 'error' });
    input?.focus();
    return;
  }
  lexiconItems[idx] = updated;
  lexiconItems.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  lexiconRenameId = '';
  renderLexiconList();
  renderLexiconEntryMeta();
  toast(`词库已重命名为「${raw}」`, { type: 'success', duration: 2400 });
}

async function deleteLexiconById(id) {
  const item = lexiconItems.find((l) => l.id === id);
  if (!item) return;
  const ok = await confirmDialog({
    title: `删除自定义词库「${item.name}」？`,
    message: '删除后，它在各学习模式里的绑定与命中会一并移除；内置词表和其他词库不受影响。',
    confirmText: '删除词库', cancelText: '保留', danger: true,
  });
  if (!ok) return;
  try {
    await dbDeleteLexicon(id);
  } catch (err) {
    toast(`删除词库失败：${err?.message || '本地存储写入失败'}`, { type: 'error' });
    return;
  }
  lexiconItems = lexiconItems.filter((l) => l.id !== id);
  if (lexiconRenameId === id) lexiconRenameId = '';
  renderLexiconList();
  renderLexiconEntryMeta();
  toast(`已删除自定义词库「${item.name}」`, { type: 'info', duration: 2400 });
}

// ---- 快速切换模型档案浮层 ----
function renderProfilePop(store) {
  const list = $('#profile-pop-list');
  if (!list) return;
  const profiles = store?.profiles || [];
  if (!profiles.length) {
    list.innerHTML = `<div class="profile-pop-empty"><b>还没有模型档案</b><span>打开设置保存一个模型档案后，就能在这里快速切换。</span></div>`;
    return;
  }
  list.innerHTML = profiles.map((p) => {
    const active = p.id === store.activeId;
    const ready = isSettingsReady(p);
    const test = p.lastTest;
    const testText = test && test.at
      ? `上次测试${test.ok ? '成功' : '失败'} · ${relativeTime(test.at)}`
      : '尚未测试连接';
    const meta = `${providerLabel(p)} · ${p.model || '未填模型'} · ${ready ? '可用' : '未配置完整'} · ${testText}`;
    return `<button class="profile-pop-item${active ? ' is-active' : ''}" type="button" role="option" aria-selected="${active}" data-pop-profile="${esc(p.id)}">
      <span class="profile-pop-item-main">
        <i class="profile-pill-dot${ready ? ' is-ok' : ''}"></i>
        <span class="profile-pop-name">${esc(p.name)}</span>
        <span class="profile-pop-meta">${esc(meta)}</span>
      </span>
      <span class="profile-pop-check" aria-hidden="true">${active ? icon('check') : ''}</span>
    </button>`;
  }).join('');
}

function openProfilePop() {
  const store = loadProfilesStore();
  if (!store) {
    toast('还没有可切换的模型档案，先到设置里保存一个模型档案', { type: 'info', duration: 3200 });
    openSettings();
    return;
  }
  profileStore = store;
  renderProfilePop(store);
  $('#profile-pop')?.classList.remove('hidden');
  setTimeout(() => {
    try {
      ($('#profile-pop .profile-pop-item.is-active') || $('#profile-pop .profile-pop-item'))?.focus({ preventScroll: true });
    } catch { /* noop */ }
  }, 30);
}

function closeProfilePop() {
  const modal = $('#profile-pop');
  if (!modal) return;
  const active = document.activeElement;
  modal.classList.add('hidden');
  if (active instanceof HTMLElement && modal.contains(active)) active.blur();
}

function quickSwitchProfile(profileId) {
  const next = setActiveProfile(profileId);
  closeProfilePop();
  if (!next) {
    toast('这个模型档案已不存在，请重新选择', { type: 'warn' });
    return;
  }
  const store = loadProfilesStore();
  profileStore = store;
  state.settings = next;
  updateStatusUI();
  if (state.ai.status === 'idle') renderAIPanel();
  const active = store?.profiles.find((p) => p.id === store.activeId);
  toast(`已切换到模型档案：${active?.name || providerLabel(next)} · ${next.model}`, { type: 'success', duration: 2600 });
}

// ============================================================
// 指南弹窗 & 工作区切换 & 标签页
// ============================================================
function openHelp() {
  $('#modal-help').classList.remove('hidden');
  setTimeout(() => { try { $('#modal-help [data-close="help"]').focus({ preventScroll: true }); } catch { /* noop */ } }, 30);
}

function closeHelp() {
  const modal = $('#modal-help');
  const active = document.activeElement;
  modal.classList.add('hidden');
  if (active instanceof HTMLElement && modal.contains(active)) active.blur();
}

function showWorkspace() {
  state.view = 'workspace';
  $('#landing').hidden = true;
  $('#workspace').hidden = false;
  document.body.classList.add('in-workspace');
  closeMoreMenu();
  $('#workspace')?.classList.remove('is-ui-hidden');
  if (isSheetLayout()) setSheet(0);
  $('#topbar-video').hidden = false;
  $('#top-video-name').textContent = state.video?.name || '本地视频';
  updateOpenButtons();
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  requestAnimationFrame(() => player?.updateGeometry());
}

function showLanding() {
  state.view = 'landing';
  closeMoreMenu();
  $('#workspace').hidden = true;
  $('#landing').hidden = false;
  document.body.classList.remove('in-workspace');
  $('#topbar-video').hidden = true;
  updateOpenButtons();
  renderRecent();
  renderNativeLibrary();
  const landing = $('#landing');
  if (landing) landing.scrollTop = 0;
}

function goHome() {
  if (state.view === 'landing') return;
  if (audioState.loop) stopAudioLoop();
  closeAudioPanel({ silent: true });
  saveCurrentProgressNow();
  player?.pause();
  showLanding();
}

// ============================================================
// 角色原声：原声循环 / 选区截取（自动收紧静音）/ 随笔记保存
// ============================================================
function createAudioState() {
  return { key: '', range: null, source: 'manual', clip: null, attachNext: false, loop: null };
}

function loadAudioPrefs() {
  try { audioPrefs = normalizeAudioPrefs(JSON.parse(localStorage.getItem(LS_AUDIO_PREFS) || 'null')); }
  catch { audioPrefs = normalizeAudioPrefs(null); }
  return audioPrefs;
}

function saveAudioPrefs() {
  try { localStorage.setItem(LS_AUDIO_PREFS, JSON.stringify(audioPrefs)); } catch { /* 存储被禁用时仅本次会话生效 */ }
}

function renderAudioPrefsUI() {
  const auto = $('#audio-pref-autosave');
  if (auto) auto.setAttribute('aria-checked', String(audioPrefs.autoSaveToNotes));
  const trim = $('#audio-pref-autotrim');
  if (trim) trim.setAttribute('aria-checked', String(audioPrefs.autoTrim));
  const quality = $('#audio-pref-quality');
  if (quality) quality.value = audioPrefs.quality === 'high' ? 'high' : 'standard';
}

function audioQualityText(clipOrQuality) {
  const q = typeof clipOrQuality === 'string' ? clipOrQuality : (clipOrQuality?.quality || 'standard');
  if (q === 'high') {
    const rate = Number(typeof clipOrQuality === 'object' ? clipOrQuality?.sampleRate : 0) || 48000;
    const ch = Number(typeof clipOrQuality === 'object' ? clipOrQuality?.channels : 0) || 2;
    return `高音质 · ${Math.round(rate / 100) / 10}kHz ${ch > 1 ? '立体声' : '单声道'}`;
  }
  return '标准音质 · 16kHz 单声道';
}

function setAudioQuality(value) {
  audioPrefs = { ...audioPrefs, quality: value === 'high' ? 'high' : 'standard' };
  saveAudioPrefs();
  renderAudioPrefsUI();
  toast(audioPrefs.quality === 'high' ? '已切换高音质：保留原采样率与立体声，抓取较慢、文件更大' : '已切换标准音质：16kHz 单声道，3× 加速抓取更省空间', { type: 'info', duration: 3600 });
  if (audioPanel) renderAudioPanel();
  if (state.ai.status === 'done') updateAudioBar();
}

function toggleAudioPref(which) {
  if (which === 'autosave') {
    audioPrefs = { ...audioPrefs, autoSaveToNotes: !audioPrefs.autoSaveToNotes };
    saveAudioPrefs();
    renderAudioPrefsUI();
    toast(audioPrefs.autoSaveToNotes ? '已开启：生成笔记时自动保存本帧原声' : '已关闭：生成笔记不再自动保存原声，可在结果下方手动「存入笔记」', { type: 'info', duration: 3000 });
  } else {
    audioPrefs = { ...audioPrefs, autoTrim: !audioPrefs.autoTrim };
    saveAudioPrefs();
    renderAudioPrefsUI();
    toast(audioPrefs.autoTrim ? '已开启原声自动纠错（自动收紧静音）' : '已关闭原声自动纠错（按选区原样截取）', { type: 'info', duration: 3000 });
  }
  if (state.ai.status === 'done') updateAudioBar();
}

// ============================================================
// 自归类设置（fl.classifyPrefs.v1）：开启后笔记写入「<视频文件夹名>影视」子文件夹
// ============================================================
function loadClassifyPrefs() {
  try { classifyPrefs = normalizeClassifyPrefs(JSON.parse(localStorage.getItem(CLASSIFY_PREFS_KEY) || 'null')); }
  catch { classifyPrefs = normalizeClassifyPrefs(null); }
  return classifyPrefs;
}

function saveClassifyPrefs() {
  try { localStorage.setItem(CLASSIFY_PREFS_KEY, JSON.stringify(classifyPrefs)); } catch { /* 存储被禁用时仅本次会话生效 */ }
}

function renderClassifyPrefsUI() {
  const btn = $('#classify-pref-autofolder');
  if (btn) btn.setAttribute('aria-checked', String(classifyPrefs.autoFolder));
}

/** 自归类文件夹名：开启时为「<视频所在文件夹名>影视」，关闭或未归类时为空串（笔记文件夹根目录）。 */
function noteClassifyFolder(note) {
  if (!classifyPrefs.autoFolder) return '';
  return categoryFolderName(note?.category);
}

function toggleClassifyAutoFolder() {
  classifyPrefs = { ...classifyPrefs, autoFolder: !classifyPrefs.autoFolder };
  saveClassifyPrefs();
  renderClassifyPrefsUI();
  renderNotesFolderBar();
  toast(classifyPrefs.autoFolder ? '已开启自归类：对应影视作品的笔记会放进「<视频文件夹名>影视」子文件夹' : '已关闭自归类：笔记写回笔记文件夹根目录', { type: 'info', duration: 3600 });
  if (isNative() && state.native.library.hasNotesFolder && notes?.notes?.length) {
    const res = notes.syncAllToFolder();
    if (res.ok > 0 || res.fail > 0) {
      toast(`已按归类重新整理 ${res.ok} 条笔记${res.fail ? `（${res.fail} 条失败）` : ''}`, { type: res.fail ? 'warn' : 'success', duration: 3600 });
    }
  }
}

function videoEl() { return player?.video || $('#video') || null; }
function audioDuration() { return Number.isFinite(state.duration) && state.duration > 0 ? state.duration : 0; }
function newClipId() { return `clip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`; }

function audioSentenceText() {
  const a = state.ai.analysis;
  const lines = Array.isArray(a?.dialogue) ? a.dialogue.map((d) => String(d?.original || '').trim()).filter(Boolean) : [];
  if (lines.length) return lines.join(' / ').slice(0, 600);
  return String(state.ai.subtitle || '').trim().slice(0, 600);
}

function audioFrameKey() {
  const ai = state.ai || {};
  return `${state.video?.key || ai.videoKey || ''}|${Number(ai.seq) || 0}|${Math.round((Number(ai.time) || 0) * 10)}|${Number(ai.cueIndex) || 0}`;
}

/** 当前帧的默认选区：有字幕时间轴 → 按字幕 cue（前后留一点气口）；没有 → 当前时间前后各 3.3 秒。 */
function defaultAudioRange({ anchor = null } = {}) {
  const ai = state.ai || {};
  const dur = audioDuration();
  const cue = anchor == null && Number(ai.cueIndex) >= 0 ? state.cues?.[ai.cueIndex] : null;
  if (cue && Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.end > cue.start) {
    return { range: clampAudioRange(Math.max(0, cue.start - 0.1), cue.end + 0.2, dur, { minLen: 0.2 }), source: 'cue' };
  }
  const t = anchor != null ? Number(anchor) || 0 : (Number(ai.time) || 0);
  return { range: clampAudioRange(t - AUDIO_DEFAULT_PAD, t + AUDIO_DEFAULT_PAD, dur, { minLen: 0.2 }), source: 'manual' };
}

function ensureAudioState() {
  const key = audioFrameKey();
  if (audioState.key !== key) {
    if (audioState.loop) stopAudioLoop();
    closeAudioPanel({ silent: true });
    const d = defaultAudioRange();
    audioState = { ...createAudioState(), key, range: d.range, source: d.source };
  }
  if (!audioState.range) { const d = defaultAudioRange(); audioState.range = d.range; audioState.source = d.source; }
  return audioState;
}

function resetAudioFrame() {
  if (audioState.loop) stopAudioLoop();
  closeAudioPanel({ silent: true });
  audioState = createAudioState();
}

// ---- 原声循环（在视频上按选区反复播真实原声） ----
function startAudioLoop({ start, end, owner = 'bar' } = {}) {
  const v = videoEl();
  if (!v || !state.video || state.view !== 'workspace' || state.appMode !== 'video') { toast('先打开一个视频，再听原声', { type: 'info' }); return false; }
  const dur = audioDuration();
  const r = clampAudioRange(start, end, dur, { minLen: 0.2 });
  if (dur > 0 && r.end > dur + 0.05) return false;
  if (r.end - r.start < 0.15) return false;
  stopAudioLoop();
  const loop = { start: r.start, end: r.end, owner, raf: 0, startedAt: performance.now(), videoKey: state.video?.key || '' };
  audioState.loop = loop;
  try { v.currentTime = r.start; } catch { /* ignore */ }
  try { const p = v.play(); p?.catch?.(() => { if (audioState.loop === loop) stopAudioLoop(); }); } catch { stopAudioLoop(); return false; }
  if (owner === 'panel' && audioPanel) audioPanel.previewing = true;
  const tick = () => {
    if (audioState.loop !== loop) return;
    if (state.view !== 'workspace' || state.appMode !== 'video' || (state.video?.key || '') !== loop.videoKey) { stopAudioLoop(); return; }
    const cur = Number(v.currentTime) || 0;
    if (cur < loop.start - 0.6 || cur > loop.end + 1.0) { stopAudioLoop(); return; } // 用户拖动 / 快进离开选区
    if (cur >= loop.end - 0.015 || v.ended) { try { v.currentTime = loop.start; } catch { /* ignore */ } }
    if (v.paused && performance.now() - loop.startedAt > 400) { stopAudioLoop(); return; }
    if (loop.owner === 'panel') syncAudioRuler();
    loop.raf = requestAnimationFrame(tick);
  };
  loop.raf = requestAnimationFrame(tick);
  updateAudioBar();
  if (loop.owner === 'panel') syncAudioPanelPreview();
  return true;
}

function stopAudioLoop() {
  const loop = audioState.loop;
  if (!loop) return;
  audioState.loop = null;
  cancelAnimationFrame(loop.raf);
  const v = videoEl();
  if (v && !v.paused) { try { v.pause(); } catch { /* ignore */ } }
  if (loop.owner === 'panel' && audioPanel) { audioPanel.previewing = false; syncAudioPanelPreview(); }
  updateAudioBar();
}

function toggleAudioLoopForBar() {
  if (audioState.loop && audioState.loop.owner === 'bar') { stopAudioLoop(); return; }
  const st = ensureAudioState();
  const r = st.clip ? { start: st.clip.start, end: st.clip.end } : st.range;
  if (!startAudioLoop({ start: r.start, end: r.end, owner: 'bar' })) toast('无法循环这段原声，请先打开视频并停在解析过的画面', { type: 'info', duration: 2800 });
}

function audioBarHTML() {
  if (state.ai.status !== 'done') return '';
  const st = ensureAudioState();
  const looping = Boolean(audioState.loop && audioState.loop.owner === 'bar');
  const clip = st.clip;
  const rangeTxt = audioRangeText(clip ? { start: clip.start, end: clip.end } : st.range);
  let status;
  if (clip) status = `<span class="is-ok">已截取原声 ${formatAudioClock(clip.duration)}</span>${clip.autoTrimmed ? '<span>已自动纠错收紧首尾静音</span>' : ''}<span>${esc(audioQualityText(clip))}</span>`;
  else if (st.source === 'cue') status = '<span>按字幕时间轴</span>';
  else status = `<span>无字幕时间轴 · 默认前后 ${AUDIO_DEFAULT_PAD} 秒</span>`;
  return `<div class="frame-audio" data-audio-bar>
    <div class="fa-row">
      <button class="fa-btn${looping ? ' is-on' : ''}" type="button" data-action="audio-loop" aria-pressed="${looping}" title="原声循环：反复听这段台词的角色原声">${icon(looping ? 'stop' : 'loop')}<span>${looping ? '停止循环' : '原声循环'}</span></button>
      <button class="fa-btn" type="button" data-action="audio-range" title="调整选区 / 截取原声">${icon('sliders')}<span>选区 ${esc(rangeTxt)}</span></button>
      ${audioPrefs.autoSaveToNotes ? '' : `<button class="fa-btn" type="button" data-action="audio-save" title="把这段原声存入本帧笔记">${icon('note')}<span>存入笔记</span></button>`}
    </div>
    <div class="fa-status">${status}<span>原声来自视频里的角色本人</span></div>
  </div>`;
}

function audioRangeText(r) { return r ? `${formatAudioClock(r.start)}–${formatAudioClock(r.end)}` : ''; }

function updateAudioBar() {
  const bar = document.querySelector('#ai-panel [data-audio-bar]');
  if (!bar) return;
  const tmp = document.createElement('div');
  tmp.innerHTML = audioBarHTML();
  const next = tmp.firstElementChild;
  if (next) bar.replaceWith(next);
}

// ---- 选区面板 / 截取 ----
function audioPanelWindow(anchor) {
  const dur = audioDuration();
  const a = dur > 0 ? clamp(anchor, 0, dur) : Math.max(0, anchor);
  const winMin = Math.max(0, a - AUDIO_WINDOW_SEC);
  const winMax = dur > 0 ? Math.min(dur, a + AUDIO_WINDOW_SEC) : a + AUDIO_WINDOW_SEC;
  return { anchor: a, winMin, winMax };
}

function openAudioPanel() {
  if (state.ai.status !== 'done' || state.appMode !== 'video' || state.view !== 'workspace') { toast('先解析当前画面，再调整原声选区', { type: 'info' }); return; }
  if (state.creatingNote) return;
  stopAudioLoop();
  const st = ensureAudioState();
  const v = videoEl();
  if (!v) { toast('当前没有可播放的视频', { type: 'info' }); return; }
  const wasPaused = v.paused;
  try { v.pause(); } catch { /* ignore */ }
  const geo = audioPanelWindow(Number(v.currentTime) || 0);
  const dur = audioDuration();
  const frameDefault = defaultAudioRange();
  const inWindow = (r) => r.start >= geo.winMin - 0.05 && r.end <= geo.winMax + 0.05;
  const def = inWindow(frameDefault.range)
    ? { start: Math.round(frameDefault.range.start * 100) / 100, end: Math.round(frameDefault.range.end * 100) / 100 }
    : clampAudioRange(geo.anchor - AUDIO_DEFAULT_PAD, geo.anchor + AUDIO_DEFAULT_PAD, dur || geo.winMax, { minLen: 0.3 });
  // 初始选区：已截取的原声范围 / 当前帧选区；若不在当前窗口内，则用默认选区（字幕时间轴或前后 3.3 秒）
  const cur = st.clip ? { start: st.clip.start, end: st.clip.end } : st.range;
  let sel = inWindow(cur) ? { start: cur.start, end: cur.end } : { ...def };
  sel = { start: clamp(sel.start, geo.winMin, geo.winMax), end: clamp(sel.end, geo.winMin, geo.winMax) };
  if (sel.end - sel.start > AUDIO_MAX_CLIP_SEC) sel.end = sel.start + AUDIO_MAX_CLIP_SEC;
  if (sel.end - sel.start < 0.3) {
    sel = clampAudioRange(sel.start, geo.winMax, dur || geo.winMax, { minLen: 0.3 });
    sel = { start: clamp(sel.start, geo.winMin, geo.winMax), end: clamp(sel.end, geo.winMin, geo.winMax) };
  }
  audioPanel = {
    ...geo, sel, defaultSel: def,
    defaultSource: inWindow(frameDefault.range) ? frameDefault.source : 'manual',
    wasPaused, previewing: false, capturing: false, clip: st.clip || null, error: '', source: st.source || 'manual', progress: 0,
  };
  renderAudioPanel();
  $('#modal-audio')?.classList.remove('hidden');
}

function closeAudioPanel({ silent = false } = {}) {
  const p = audioPanel;
  const modal = $('#modal-audio');
  if (p) {
    if (audioState.loop && audioState.loop.owner === 'panel') stopAudioLoop();
    stopClipPreview();
    audioPanel = null;
    if (modal) modal.classList.add('hidden');
    const v = videoEl();
    if (v && state.view === 'workspace' && !silent) {
      try { v.currentTime = p.anchor; } catch { /* ignore */ }
      if (!p.wasPaused) { try { const pr = v.play(); pr?.catch?.(() => {}); } catch { /* ignore */ } }
    } else if (v && silent && audioState.loop) {
      stopAudioLoop();
    }
  } else if (modal) {
    modal.classList.add('hidden');
  }
  if (state.ai.status === 'done' && !silent) updateAudioBar();
}

function syncAudioRuler() {
  const p = audioPanel;
  if (!p) return;
  const span = Math.max(0.001, p.winMax - p.winMin);
  const selEl = $('#audio-ruler-sel');
  if (selEl) {
    const l = clamp(((p.sel.start - p.winMin) / span) * 100, 0, 100);
    const w = clamp(((p.sel.end - p.sel.start) / span) * 100, 0, 100);
    selEl.style.left = `${l}%`; selEl.style.width = `${w}%`;
  }
  const playEl = $('#audio-ruler-play');
  if (playEl) {
    const v = videoEl();
    const show = Boolean(v && (p.previewing || p.capturing));
    playEl.hidden = !show;
    if (show) {
      const t = Number(v.currentTime) || 0;
      playEl.style.left = `${clamp(((t - p.winMin) / span) * 100, 0, 100)}%`;
    }
  }
}

function syncAudioPanelPreview() {
  const p = audioPanel;
  if (!p) return;
  const pv = $('#audio-preview');
  if (pv) {
    pv.classList.toggle('is-on', p.previewing);
    pv.setAttribute('aria-pressed', String(p.previewing));
    const sp = pv.querySelector('span');
    if (sp) sp.textContent = p.previewing ? '停止试听' : '试听选区';
  }
  syncAudioRuler();
}

function renderAudioProgress() {
  const p = audioPanel;
  const box = $('#audio-progress');
  if (!box) return;
  if (!p || !p.capturing) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  const total = Math.max(0.1, p.sel.end - p.sel.start);
  const el = clamp(p.progress || 0, 0, total);
  box.classList.remove('hidden');
  box.innerHTML = `<div>正在截取原声… ${el.toFixed(1)}s / ${total.toFixed(1)}s（加速抓取中，请稍候）</div><div class="audio-progress-bar"><i style="width:${Math.round((el / total) * 100)}%"></i></div>`;
}

function renderAudioResult() {
  const p = audioPanel;
  const box = $('#audio-result');
  if (!box) return;
  if (!p) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  if (p.error && !p.clip) {
    box.classList.remove('hidden');
    box.innerHTML = `<div class="audio-error">${esc(p.error)}</div>`;
    return;
  }
  if (!p.clip) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  const c = p.clip;
  const playing = Boolean(audioClipPreviewOn && audioClipPreviewId === c.id);
  const bars = (Array.isArray(c.bars) && c.bars.length ? c.bars : []).map((v) => `<i style="height:${Math.max(8, Math.round(clamp(Number(v) || 0, 0, 1) * 100))}%"></i>`).join('');
  const req = c.requested ? `${formatAudioClock(c.requested.start)}–${formatAudioClock(c.requested.end)}（${(c.requested.end - c.requested.start).toFixed(1)} 秒）` : '';
  const actual = `${formatAudioClock(c.start)}–${formatAudioClock(c.end)}（${c.duration.toFixed(1)} 秒）`;
  const trimNote = c.autoTrimmed ? '已自动纠错：按声音能量对齐真实发声，首尾静音已收紧' : (c.trimmed ? '已收紧首尾静音' : '自动纠错已关闭：按选区原样截取');
  box.classList.remove('hidden');
  box.innerHTML = `<div class="audio-res-head">${icon('check')}<b>已截取原声 · ${formatAudioClock(c.duration)}</b></div>
    <div class="audio-wave" aria-hidden="true">${bars}</div>
    <div class="audio-res-meta">原选区 ${esc(req)} → 实际保留 ${esc(actual)} · ${esc(trimNote)} · ${esc(audioQualityText(c))}</div>
    <div class="audio-res-actions">
      <button class="btn btn-ghost sm" type="button" data-audio-action="clip-preview" aria-pressed="${playing}">${icon(playing ? 'stop' : 'play')}<span>${playing ? '停止片段' : '试听片段'}</span></button>
      <button class="btn btn-ghost sm" type="button" data-audio-action="recapture">${icon('refresh')}<span>重新截取</span></button>
    </div>`;
}

function renderAudioPanel() {
  const p = audioPanel;
  if (!p) return;
  const sentence = $('#audio-sentence');
  if (sentence) sentence.innerHTML = `<small>本帧台词 · 原声取自视频里的角色</small>${esc(audioSentenceText() || '（本帧没有可读台词）')}`;
  const anchorLabel = $('#audio-anchor-label');
  if (anchorLabel) anchorLabel.textContent = `当前 ${formatAudioClock(p.anchor)} · 可调范围 ${formatAudioClock(p.winMin)}–${formatAudioClock(p.winMax)}（前后 ${AUDIO_WINDOW_SEC} 秒）`;
  const spanLabel = $('#audio-span-label');
  const len = p.sel.end - p.sel.start;
  if (spanLabel) spanLabel.textContent = `已选 ${len.toFixed(1)} 秒${len >= AUDIO_MAX_CLIP_SEC - 0.01 ? '（已达 30 秒上限）' : ''}`;
  const sl = $('#audio-start'); const el = $('#audio-end');
  if (sl) { sl.min = String(p.winMin); sl.max = String(p.winMax); sl.step = '0.05'; sl.value = String(p.sel.start); sl.disabled = p.capturing; }
  if (el) { el.min = String(p.winMin); el.max = String(p.winMax); el.step = '0.05'; el.value = String(p.sel.end); el.disabled = p.capturing; }
  const slL = $('#audio-start-label'); if (slL) slL.textContent = formatAudioClock(p.sel.start);
  const elL = $('#audio-end-label'); if (elL) elL.textContent = formatAudioClock(p.sel.end);
  const resetBtn = $('#audio-reset-range'); if (resetBtn) resetBtn.disabled = p.capturing;
  const cap = $('#audio-capture');
  if (cap) { cap.disabled = p.capturing; const sp = cap.querySelector('span'); if (sp) sp.textContent = p.capturing ? '正在截取…' : '截取原声'; }
  const pv = $('#audio-preview'); if (pv) pv.disabled = p.capturing;
  const hint = $('#audio-hint');
  if (hint) hint.textContent = `以打开面板时的播放位置为中心，前后各 ${AUDIO_WINDOW_SEC} 秒内可调；单条最长 ${AUDIO_MAX_CLIP_SEC} 秒${audioPrefs.autoTrim ? '；截取时自动收紧首尾静音' : '；自动纠错已关闭，按选区原样截取'}；当前音质：${audioQualityText(audioPrefs.quality)}`;
  syncAudioPanelPreview();
  renderAudioProgress();
  renderAudioResult();
}

function setAudioPanelRange(which, rawValue) {
  const p = audioPanel;
  if (!p || p.capturing) return;
  let v = Math.round((Number(rawValue) || 0) * 20) / 20;
  v = clamp(v, p.winMin, p.winMax);
  let s = p.sel.start; let e = p.sel.end;
  if (which === 'start') s = Math.min(v, e - 0.3);
  else e = Math.max(v, s + 0.3);
  if (e - s > AUDIO_MAX_CLIP_SEC) { if (which === 'start') s = e - AUDIO_MAX_CLIP_SEC; else e = s + AUDIO_MAX_CLIP_SEC; }
  s = clamp(s, p.winMin, p.winMax); e = clamp(e, p.winMin, p.winMax);
  if (e - s < 0.3 - 1e-9) return;
  p.sel = { start: Math.round(s * 100) / 100, end: Math.round(e * 100) / 100 };
  p.source = 'manual';
  if (p.clip) { p.clip = null; stopClipPreview(); }
  p.error = '';
  if (p.previewing) startAudioLoop({ start: p.sel.start, end: p.sel.end, owner: 'panel' });
  renderAudioPanel();
}

function stopClipPreview() {
  audioClipPreviewOn = false;
  if (audioClipPreview) { try { audioClipPreview.pause(); audioClipPreview.currentTime = 0; } catch { /* ignore */ } }
  audioClipPreviewId = '';
  if (audioPanel) renderAudioResult();
}

async function toggleClipPreview() {
  const p = audioPanel;
  const c = p?.clip;
  if (!c || !c.dataUrl) return;
  if (audioClipPreviewOn && audioClipPreviewId === c.id) { stopClipPreview(); return; }
  if (!audioClipPreview) {
    audioClipPreview = new Audio();
    audioClipPreview.preload = 'auto';
    audioClipPreview.addEventListener('ended', () => { audioClipPreviewId = ''; audioClipPreviewOn = false; if (audioPanel) renderAudioResult(); });
  }
  audioClipPreviewId = c.id;
  audioClipPreviewOn = false;
  try { audioClipPreview.pause(); } catch { /* ignore */ }
  audioClipPreview.src = c.dataUrl;
  try { audioClipPreview.currentTime = 0; } catch { /* ignore */ }
  try {
    await audioClipPreview.play();
    if (audioClipPreviewId === c.id) { audioClipPreviewOn = true; if (audioPanel) renderAudioResult(); }
  } catch {
    if (audioClipPreviewId === c.id) { audioClipPreviewId = ''; audioClipPreviewOn = false; }
    renderAudioResult();
    toast('片段播放失败，请再试一次', { type: 'warn' });
  }
}

async function runAudioCapture() {
  const p = audioPanel;
  if (!p || p.capturing) return;
  if (!isAudioCaptureSupported()) { p.error = '当前环境不支持截取原声（需要 Web Audio）'; renderAudioPanel(); return; }
  if (p.previewing) stopAudioLoop();
  stopClipPreview();
  p.error = ''; p.clip = null; p.capturing = true; p.progress = 0;
  renderAudioPanel();
  const panelRef = p;
  let timer = 0;
  const tickProgress = () => { if (audioPanel === panelRef && panelRef.capturing) renderAudioProgress(); };
  timer = setInterval(tickProgress, 120);
  try {
    const res = await captureVideoAudio(videoEl(), {
      start: p.sel.start, end: p.sel.end, autoTrim: audioPrefs.autoTrim, quality: audioPrefs.quality,
      onProgress: (elapsed) => { panelRef.progress = elapsed; },
    });
    if (audioPanel !== panelRef) return;
    const clip = {
      ...res, id: newClipId(), text: audioSentenceText(), source: p.source,
      autoTrimmed: Boolean(audioPrefs.autoTrim && res.trimmed),
    };
    panelRef.clip = clip;
    const st = ensureAudioState();
    st.clip = clip;
    st.range = { start: res.start, end: res.end };
    st.source = p.source;
    st.attachNext = false;
    toast(`已截取原声 ${formatAudioClock(clip.duration)}${clip.autoTrimmed ? '（已自动纠错收紧）' : ''}`, { type: 'success', duration: 2400 });
  } catch (err) {
    if (audioPanel === panelRef) panelRef.error = String(err?.message || err || '截取原声失败');
  } finally {
    clearInterval(timer);
    if (audioPanel === panelRef) { panelRef.capturing = false; renderAudioPanel(); updateAudioBar(); }
  }
}

function toggleAudioPanelPreview() {
  const p = audioPanel;
  if (!p || p.capturing) return;
  if (p.previewing) { stopAudioLoop(); return; }
  stopClipPreview();
  startAudioLoop({ start: p.sel.start, end: p.sel.end, owner: 'panel' });
}

function resetAudioPanelRange() {
  const p = audioPanel;
  if (!p || p.capturing) return;
  p.sel = { ...p.defaultSel };
  p.source = p.defaultSource || 'manual';
  p.clip = null; p.error = '';
  stopClipPreview();
  if (p.previewing) startAudioLoop({ start: p.sel.start, end: p.sel.end, owner: 'panel' });
  renderAudioPanel();
}

function toNoteClip(clip) {
  return {
    id: clip.id || newClipId(), text: clip.text || '', start: clip.start, end: clip.end, duration: clip.duration,
    mime: clip.mime || 'audio/wav', dataUrl: clip.dataUrl, source: clip.source === 'cue' ? 'cue' : 'manual', createdAt: Date.now(),
    quality: clip.quality === 'high' ? 'high' : 'standard',
    sampleRate: Number(clip.sampleRate) || (clip.quality === 'high' ? 48000 : 16000),
    channels: Number(clip.channels) || 1,
  };
}

/** 确保当前帧有一段已截取的原声（已有就复用；没有就按默认选区截取）。 */
async function ensureFrameClip() {
  const st = ensureAudioState();
  if (st.clip && st.clip.dataUrl) return st.clip;
  const def = defaultAudioRange();
  const res = await captureVideoAudio(videoEl(), { start: def.range.start, end: def.range.end, autoTrim: audioPrefs.autoTrim, quality: audioPrefs.quality });
  const clip = { ...res, id: newClipId(), text: audioSentenceText(), source: def.source, autoTrimmed: Boolean(audioPrefs.autoTrim && res.trimmed) };
  st.clip = clip;
  st.range = { start: res.start, end: res.end };
  st.source = def.source;
  if (state.ai.status === 'done') updateAudioBar();
  return clip;
}

/** 手动「存入笔记」（自动保存关闭时）：已有本帧笔记 → 追加进去；还没有笔记 → 记下来，下次生成本帧笔记时一并保存。 */
async function saveAudioToNoteManual() {
  if (state.ai.status !== 'done') return;
  const st = ensureAudioState();
  const btn = document.querySelector('#ai-panel [data-audio-save], #ai-panel [data-action="audio-save"]');
  if (st.saving) return;
  st.saving = true;
  if (btn) { btn.disabled = true; const sp = btn.querySelector('span'); if (sp && !st.clip) sp.textContent = '截取中…'; }
  try {
    const clip = await ensureFrameClip();
    const frameKey = state.ai.videoKey || state.video?.key || '';
    const frameTime = Number(state.ai.time) || 0;
    const note = (notes?.notes || []).find((n) => (n.videoKey || '') === frameKey && Math.abs((Number(n.time) || 0) - frameTime) < 0.9) || null;
    if (note) {
      await notes.attachAudioClip(note.id, toNoteClip(clip));
      toast(`已把原声存入笔记「${truncate(note.title || '未命名笔记', 14)}」`, { type: 'success', duration: 2800 });
    } else {
      st.attachNext = true;
      toast('已选好原声：下次生成本帧笔记时会一起保存', { type: 'info', duration: 3200 });
    }
  } catch (err) {
    toast(`存入笔记失败：${err?.message || err}`, { type: 'warn', duration: 3600 });
  } finally {
    st.saving = false;
    updateAudioBar();
  }
}

// ============================================================
// 模式切换：视频模式 ⇄ 词表模式（黑纸白字的长单词清单 + 知识库命中）
// ============================================================
function updateModeBar() {
  $$('#task-bar .task-btn').forEach((b) => {
    const on = b.dataset.appMode === state.appMode;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-selected', String(on));
  });
}

/**
 * 重新生成词表模式的数据：内置（未屏蔽时）+ 所有自定义词库 → 词表条目 / 分段，
 * 并把当前笔记里记录过的词汇（analysis.vocabulary）算成橙色命中索引。
 */
async function refreshVocabScreen() {
  if (!vocabView) return;
  let lexicons = [];
  try {
    const list = await dbGetAllLexicons();
    lexicons = (Array.isArray(list) ? list : []).map(normalizeLexiconRecord).filter(Boolean);
    lexicons.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    lexiconItems = lexicons;
  } catch {
    lexicons = lexiconItems.slice();
  }
  const builtinEnabled = lexiconPrefs.builtinEnabled !== false;
  const { entries, sections, lists, activeList } = buildVocabEntries({ builtinEnabled, lexicons, listFilter: vocabListFilter });
  const hitIndex = buildNoteHitIndex(notes?.notes || []);
  const emptyTitle = $('#lx-empty-title');
  if (emptyTitle) emptyTitle.textContent = builtinEnabled ? '词表是空的' : '内置词表已屏蔽，还没有自定义词库';
  if (activeList !== vocabListFilter) vocabListFilter = activeList;
  vocabView.setData({ entries, sections, hitIndex, builtinEnabled, lists, activeList });
  renderLexiconBuiltinState();
  renderLexiconEntryMeta();
}

function isAchievementsOpen() {
  return Boolean($('#modal-achievements') && !$('#modal-achievements').classList.contains('hidden'));
}

function renderAchievementsModal() {
  const summary = achievementSummary(notes?.notes || []);
  const host = $('#ach-summary');
  const list = $('#ach-list');
  if (host) {
    const pct = summary.total ? Math.round((summary.unlocked / summary.total) * 100) : 0;
    const c = summary.counts;
    host.innerHTML = `<div class="ach-score"><span>成就点</span><b>${summary.points}</b><small>不设上限 · 每篇笔记 +${summary.notePointsPerNote}</small></div>
      <div class="ach-progress" aria-hidden="true"><i style="width:${pct}%"></i></div>
      <div class="ach-meta">已解锁 <b>${summary.unlocked}</b> / ${summary.total} 项 · 成就 <b>${summary.definitionPoints}</b> / ${summary.totalPoints} + 笔记分 <b>${summary.notePoints}</b>（每篇 +${summary.notePointsPerNote}，不设上限）· 笔记 <b>${c.total}</b> 篇 · 青铜 <b>${c.bronze}</b> · 白银 <b>${c.silver}</b> · 黄金 <b>${c.gold}</b> · 非凡 <b>${c.legendary}</b></div>`;
  }
  if (list) {
    list.innerHTML = summary.list.map((a) => {
      const ic = a.category === 'notes' ? 'noteAdd' : a.category === 'bronze' ? 'medal' : a.category === 'silver' ? 'spark' : a.category === 'gold' ? 'trophy' : 'crown';
      const pct = Math.round(Math.min(1, a.progress) * 100);
      return `<div class="ach-item${a.unlocked ? ' is-unlocked' : ''}" data-ach-id="${esc(a.id)}" data-category="${esc(a.category)}" data-unlocked="${a.unlocked}">
        <span class="ach-ic">${icon(ic)}</span>
        <span class="ach-main">
          <span class="ach-name">${esc(a.title)}<em>+${a.points} 点</em></span>
          <span class="ach-desc">${esc(a.description)}</span>
          <span class="ach-bar" aria-hidden="true"><i style="width:${pct}%"></i></span>
        </span>
        <span class="ach-state">${a.unlocked ? '已解锁' : `${a.current}/${a.target}`}</span>
      </div>`;
    }).join('');
  }
}

function openAchievements() {
  renderAchievementsModal();
  const modal = $('#modal-achievements');
  if (!modal) return;
  modal.classList.remove('hidden');
  setTimeout(() => {
    try { modal.querySelector('[data-close="achievements"]')?.focus({ preventScroll: true }); } catch { /* noop */ }
  }, 30);
}

function closeAchievements() {
  const modal = $('#modal-achievements');
  if (!modal) return;
  const active = document.activeElement;
  modal.classList.add('hidden');
  if (active instanceof HTMLElement && modal.contains(active)) active.blur();
}

/** 比较成就集合，给新解锁的成就弹出提示（首次载入笔记时静默建立基线）。 */
function syncAchievements({ toastNew = false } = {}) {
  const summary = achievementSummary(notes?.notes || []);
  if (toastNew && achievementsReady) {
    const fresh = summary.list.filter((a) => a.unlocked && !achievementSeen.has(a.id));
    if (fresh.length) {
      const points = fresh.reduce((sum, a) => sum + a.points, 0);
      const more = fresh.length > 1 ? ` 等 ${fresh.length} 项` : '';
      toast(`解锁成就：${fresh[0].title}${more}（+${points} 成就点）`, { type: 'success', duration: 4200 });
    }
  }
  achievementSeen = new Set(summary.unlockedIds);
  achievementsReady = true;
  if (isAchievementsOpen()) renderAchievementsModal();
  if (state.appMode === 'notes' && notesView) notesView.setNotes(notes?.notes || []);
}

function refreshNotesScreen() {
  if (!notesView) return;
  notesView.setNotes(notes?.notes || []);
  if (isAchievementsOpen()) renderAchievementsModal();
}

// ============================================================
// 学习日志 / 日历（fl.studyLog.v1）：每天新建 / 回看 / 读音行为
// ============================================================
function loadStudyLog() {
  try { studyLog = normalizeStudyLog(JSON.parse(localStorage.getItem(STUDY_LOG_KEY) || 'null')); }
  catch { studyLog = normalizeStudyLog(null); }
  return studyLog;
}

function saveStudyLog() {
  try { localStorage.setItem(STUDY_LOG_KEY, JSON.stringify(studyLog)); } catch { /* 存储被禁用时仅本次会话生效 */ }
}

function ensureStudyLogSeeded() {
  if (!notes) return;
  studyLog = seedStudyLogFromNotes(studyLog, notes.notes || []);
  saveStudyLog();
}

function logStudyEvent(type, detail = {}) {
  studyLog = recordStudyEvent(studyLog, todayKey(), type, detail);
  saveStudyLog();
  studyCalendar?.setData(notes?.notes || [], studyLog);
}

function openStudyCalendar() {
  ensureStudyLogSeeded();
  studyCalendar?.setData(notes?.notes || [], studyLog);
  studyCalendar?.open(todayKey());
}

function closeStudyCalendar() {
  studyCalendar?.close();
}

// ============================================================
// 导入 Obsidian：方法 1 直写指定文件夹（桌面 FSA / 安卓 SAF）+ 方法 2 ZIP 导入包
// 默认仅笔记（轻量 Markdown）；可选 .assets 附件（批注图 / 原图 / 原声 / 结构化数据）；支持一键清理附件
// 所有导出 / 写入 / 清理均异步分片 + 进度百分比，避免批量操作卡住界面
// ============================================================
function isObsidianModalOpen() {
  return Boolean($('#modal-obsidian') && !$('#modal-obsidian').classList.contains('hidden'));
}

function loadObsidianPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_OBSIDIAN_PREFS) || '{}');
    obsidianWithAssets = Boolean(raw && raw.includeAssets);
  } catch { obsidianWithAssets = false; }
}

function saveObsidianPrefs() {
  try { localStorage.setItem(LS_OBSIDIAN_PREFS, JSON.stringify({ includeAssets: Boolean(obsidianWithAssets) })); } catch { /* noop */ }
}

function updateObsidianContentUI() {
  const cb = $('#obs-include-assets');
  if (cb) cb.checked = Boolean(obsidianWithAssets);
  const forceCb = $('#obs-force-full');
  if (forceCb) forceCb.checked = Boolean(obsidianForceFull);
  const hint = $('#obs-format-hint');
  if (hint) {
    hint.innerHTML = obsidianWithAssets
      ? '目录结构：笔记放在 <code>&lt;归类&gt;影视/</code>（未归类 → <code>未归类/</code>）；资产单独放在同级的 <code>&lt;归类&gt;影视资产.assets/</code>（批注图、原图、原声 WAV 与结构化数据），不与 <code>.md</code> 混放；已导入且未变化的笔记会自动跳过。'
      : '目录结构：<code>&lt;归类&gt;影视/</code>（未归类 → <code>未归类/</code>）平行排列；默认每篇只生成轻量 <code>.md</code> 笔记（frontmatter + 讲解 + 原声台词 + 批注），不写入图片 / 音频文件；已导入且未变化的笔记会自动跳过，勾选附件后资产单独放在同级资产文件夹。';
  }
}

function setObsidianButtonsDisabled(disabled) {
  for (const sel of ['#obs-pick-folder', '#obs-import-btn', '#obs-zip-btn', '#obs-clean-btn', '#obs-include-assets', '#obs-force-full']) {
    const b = $(sel);
    if (b) b.disabled = Boolean(disabled);
  }
}

function setObsidianProgress(percent = null, text = '', { busy = false, error = false } = {}) {
  const box = $('#obs-progress');
  if (!box) return;
  if (percent === null && !text) { box.classList.add('hidden'); return; }
  const pct = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
  box.classList.remove('hidden');
  box.classList.toggle('is-busy', Boolean(busy));
  box.classList.toggle('is-error', Boolean(error));
  const textEl = $('#obs-progress-text');
  const pctEl = $('#obs-progress-pct');
  const fill = $('#obs-progress-fill');
  const track = $('#obs-progress-track');
  if (textEl) textEl.textContent = text || '处理中…';
  if (pctEl) pctEl.textContent = `${pct}%`;
  if (fill) fill.style.width = `${pct}%`;
  if (track) track.setAttribute('aria-valuenow', String(pct));
}

function setObsidianResult(html = '', type = 'success') {
  const box = $('#obs-result');
  if (!box) return;
  if (!html) { box.className = 'obs-result hidden'; box.innerHTML = ''; return; }
  box.className = `obs-result is-${type === 'error' ? 'error' : 'success'}`;
  box.innerHTML = html;
}

function obsidianShortName(path) {
  return String(path || '').split('/').filter(Boolean).pop() || '';
}

let obsidianUiSeq = 0;
async function refreshObsidianUI() {
  const seq = ++obsidianUiSeq;
  updateObsidianContentUI();
  const nameEl = $('#obs-target-name');
  const hintEl = $('#obs-target-hint');
  const pickBtn = $('#obs-pick-folder');
  let name = '尚未选择';
  let hint = '选择 Obsidian 库里的目标文件夹；各个〈归类〉影视文件夹会直接平行放在它下面。';
  let pickLabel = '选择文件夹';
  if (isNative()) {
    const lib = state.native.library;
    if (lib.hasObsidianFolder && !lib.obsidianPermissionLost) {
      name = lib.obsidianFolderName || '已选择的文件夹';
      hint = `Android 已授权；点击「一键导入」直接写入「${name}」，各视频文件夹平行放在这里。`;
      pickLabel = '更换文件夹';
    } else if (lib.obsidianPermissionLost) {
      hint = '之前的 Obsidian 文件夹授权已失效，请重新选择。';
      pickLabel = '重新选择';
    } else {
      hint = '首次点击「一键导入」或「选择文件夹」会打开系统目录选择器；只需选择一次，之后可一键写入。';
    }
  } else if (obsidianFsHandle) {
    name = obsidianFsHandle.name || '已选择的文件夹';
    const perm = await queryFsPermission(obsidianFsHandle);
    if (seq !== obsidianUiSeq) return;
    if (perm === 'granted') {
      hint = `已授权写入「${name}」；再点「一键导入」即可直接更新，各视频文件夹平行放在该文件夹下。`;
      pickLabel = '更换文件夹';
    } else if (perm === 'denied') {
      hint = '这个文件夹的写入权限已被拒绝，请重新选择 Obsidian 文件夹。';
      pickLabel = '重新选择';
    } else {
      hint = '文件夹已记住；点击「一键导入」时浏览器会请求一次写入权限。';
      pickLabel = '更换文件夹';
    }
  } else if (!isFsAccessSupported()) {
    hint = '当前浏览器不支持直接写文件夹，请使用「导出 ZIP 导入包」（解压后放进 Obsidian 库）。';
  } else {
    hint = '首次点击「一键导入」或「选择文件夹」会弹出目录选择器；只需选择一次，之后可一键直写。';
  }
  if (seq !== obsidianUiSeq) return;
  if (nameEl) nameEl.textContent = name;
  if (hintEl) hintEl.textContent = hint;
  if (pickBtn) pickBtn.textContent = pickLabel;
}

async function pickObsidianTarget() {
  if (isNative()) {
    if (!chooseObsidianFolder()) {
      toast('当前版本不支持选择 Obsidian 文件夹，请更新 APK', { type: 'warn' });
      return false;
    }
    const picked = await new Promise((resolve) => {
      obsidianPickWaiter = resolve;
      setTimeout(() => { if (obsidianPickWaiter === resolve) { obsidianPickWaiter = null; resolve(false); } }, 90000);
    });
    await refreshObsidianUI();
    return picked;
  }
  if (!isFsAccessSupported()) {
    toast('当前浏览器不支持选择文件夹，请使用「导出 ZIP 导入包」', { type: 'warn', duration: 4200 });
    return false;
  }
  try {
    const handle = await pickObsidianFsHandle();
    if (!handle) return false;
    obsidianFsHandle = handle;
    await storeObsidianHandle(handle);
    toast(`已选择 Obsidian 文件夹：${handle.name || '目标文件夹'}`, { type: 'success', duration: 3000 });
    await refreshObsidianUI();
    return true;
  } catch (err) {
    toast(`选择文件夹失败：${err?.message || err || '未知错误'}`, { type: 'error', duration: 4800 });
    return false;
  }
}

async function ensureObsidianTarget() {
  if (isNative()) {
    const lib = state.native.library;
    if (lib.hasObsidianFolder && !lib.obsidianPermissionLost) return true;
    return pickObsidianTarget();
  }
  if (!isFsAccessSupported()) {
    toast('当前浏览器不支持直接写入文件夹，请使用「导出 ZIP 导入包」', { type: 'warn', duration: 4600 });
    return false;
  }
  if (!obsidianFsHandle) obsidianFsHandle = await loadObsidianHandle();
  if (!obsidianFsHandle) return pickObsidianTarget();
  const ok = await ensureFsPermission(obsidianFsHandle, { request: true });
  if (ok) { await refreshObsidianUI(); return true; }
  toast('Obsidian 文件夹授权已失效，请重新选择', { type: 'warn', duration: 4200 });
  return pickObsidianTarget();
}

async function buildObsidianPlanWithProgress(list, includeAssets, { previousManifest = null, force = false } = {}) {
  setObsidianProgress(0, previousManifest && !force ? '正在检查笔记变化…' : (includeAssets ? '正在整理笔记与附件…' : '正在整理笔记…'), { busy: true });
  await yieldToMain();
  return buildObsidianPlanAsync(list, {
    exportedAt: Date.now(),
    includeAssets,
    previousManifest,
    force,
    yieldFn: yieldToMain,
    onProgress: (done, total, title) => {
      const pct = 2 + Math.round((done / Math.max(1, total)) * 13);
      const label = String(title || '').slice(0, 22);
      setObsidianProgress(pct, `正在检查笔记 ${done} / ${total}${label ? ` · ${label}` : ''}`, { busy: true });
    },
  });
}

async function runObsidianImport() {
  if (obsidianBusy) return null;
  const list = notes?.notes || [];
  if (!list.length) {
    setObsidianResult('还没有可导入的笔记：先在视频模式解析并生成几条笔记。', 'error');
    toast('还没有可导入的笔记', { type: 'info', duration: 2800 });
    return { ok: false, error: 'empty' };
  }
  const includeAssets = Boolean(obsidianWithAssets);
  const forceFull = Boolean(obsidianForceFull);
  obsidianBusy = true;
  setObsidianButtonsDisabled(true);
  setObsidianResult('');
  setObsidianProgress(0, '准备导入…', { busy: true });
  try {
    const targetOk = await ensureObsidianTarget();
    if (!targetOk) { setObsidianProgress(); return null; }
    const targetName = isNative()
      ? (state.native.library.obsidianFolderName || 'Obsidian 文件夹')
      : (obsidianFsHandle?.name || '目标文件夹');
    // 增量导入：先读取目标文件夹里上次的清单（没有 / 损坏 / 旧版无指纹 → 按首次全量处理）
    const previousManifest = forceFull
      ? null
      : (isNative() ? readObsidianManifestNative() : await readObsidianManifestFs(obsidianFsHandle));
    const plan = await buildObsidianPlanWithProgress(list, includeAssets, { previousManifest, force: forceFull });
    await yieldToMain();
    const onWrite = (done, total, path) => {
      const pct = 15 + Math.round((done / Math.max(1, total)) * 83);
      setObsidianProgress(Math.min(98, pct), `正在写入 ${done} / ${total} · ${obsidianShortName(path)}`, { busy: true });
    };
    let res;
    if (isNative()) {
      res = await writePlanToNative(plan, { onProgress: onWrite, yieldFn: yieldToMain });
    } else {
      res = await writePlanToFs(obsidianFsHandle, plan, { onProgress: onWrite, yieldFn: yieldToMain });
    }
    if (!res?.ok) {
      const msg = res?.firstError?.error || '写入失败';
      throw Object.assign(new Error(msg), { code: res?.firstError?.code || '' });
    }
    const summary = {
      ok: true, kind: 'direct', targetName, mode: plan.mode, includeAssets, forceFull,
      noteCount: plan.noteCount, writtenNoteCount: plan.writtenNoteCount, skippedNoteCount: plan.skippedNoteCount,
      assetCount: plan.assetCount, writtenAssetCount: plan.writtenAssetCount,
      files: plan.files.length, folders: plan.folders, bytes: plan.totalBytes, exportedAt: plan.exportedAt,
    };
    obsidianLastResult = summary;
    obsidianForceFull = false; // 「全量重导」是一次性开关，成功后自动恢复增量模式
    setObsidianProgress(100, plan.skippedNoteCount === plan.noteCount && plan.noteCount > 0 ? '检查完成' : '导入完成', { busy: false });
    const folderText = plan.folders.slice(0, 4).map(esc).join('、') + (plan.folders.length > 4 ? ` 等 ${plan.folders.length} 个文件夹` : '');
    const written = plan.writtenNoteCount;
    const skipped = plan.skippedNoteCount;
    const wroteAssets = plan.writtenAssetCount;
    if (plan.noteCount > 0 && written === 0) {
      setObsidianResult(
        `<b>没有需要更新的笔记</b> 在 <code>${esc(targetName)}</code>` +
        `<small>全部 ${plan.noteCount} 篇笔记都没有变化，已跳过未重写（仅更新清单）；需要强制重导时勾选「本次全量重导（忽略已导入标记）」。</small>`,
        'success',
      );
      toast(`Obsidian 笔记全部未变化：跳过 ${plan.noteCount} 篇`, { type: 'success', duration: 3200 });
    } else if (includeAssets) {
      setObsidianResult(
        `<b>已导入 ${written} 篇笔记 · ${wroteAssets} 个附件</b> 到 <code>${esc(targetName)}</code>` +
        `<small>${skipped ? `跳过 ${skipped} 篇未变化；` : ''}本次写入 ${plan.files.length} 个文件 · ${folderText}；Markdown、批注图、原图、原声 WAV 与结构化数据均已保留${skipped ? '（仅写入新增 / 有变化的笔记）' : ''}。</small>`,
        'success',
      );
      toast(`已导入 Obsidian：${written} 篇笔记${skipped ? `（跳过 ${skipped} 篇未变化）` : ''}、${wroteAssets} 个附件`, { type: 'success', duration: 3800 });
    } else {
      setObsidianResult(
        `<b>已导入 ${written} 篇笔记 · 仅笔记</b> 到 <code>${esc(targetName)}</code>` +
        `<small>${skipped ? `跳过 ${skipped} 篇未变化；` : ''}本次写入 ${plan.files.length} 个轻量文件 · ${folderText}；未写入图片 / 原声附件，不占用额外空间${skipped ? '（仅写入新增 / 有变化的笔记）' : ''}。</small>`,
        'success',
      );
      toast(`已导入 Obsidian：${written} 篇笔记（仅笔记${skipped ? `，跳过 ${skipped} 篇未变化` : ''}）`, { type: 'success', duration: 3600 });
    }
    return summary;
  } catch (err) {
    const msg = String(err?.message || err || '导入失败');
    const summary = { ok: false, kind: 'direct', error: msg, mode: includeAssets ? 'full' : 'notes', includeAssets };
    obsidianLastResult = summary;
    setObsidianProgress();
    setObsidianResult(`导入失败：${esc(msg)}`, 'error');
    toast(`导入 Obsidian 失败：${msg}`, { type: 'error', duration: 5200 });
    return summary;
  } finally {
    obsidianBusy = false;
    setObsidianButtonsDisabled(false);
    refreshObsidianUI();
  }
}

async function runObsidianZip() {
  if (obsidianBusy) return null;
  const list = notes?.notes || [];
  if (!list.length) {
    setObsidianResult('还没有可导出的笔记：先在视频模式解析并生成几条笔记。', 'error');
    toast('还没有可导出的笔记', { type: 'info', duration: 2800 });
    return { ok: false, error: 'empty' };
  }
  const includeAssets = Boolean(obsidianWithAssets);
  obsidianBusy = true;
  setObsidianButtonsDisabled(true);
  setObsidianResult('');
  try {
    const plan = await buildObsidianPlanWithProgress(list, includeAssets, { previousManifest: null, force: true });
    const zipProgress = (done, total, path) => {
      const pct = 20 + Math.round((done / Math.max(1, total)) * 76);
      setObsidianProgress(Math.min(96, pct), `正在生成 ZIP ${done} / ${total} · ${obsidianShortName(path)}`, { busy: true });
    };
    if (isNative()) {
      const targetOk = await ensureObsidianTarget();
      if (!targetOk) { setObsidianProgress(); return null; }
      await yieldToMain();
      setObsidianProgress(16, '正在生成 ZIP…', { busy: true });
      const res = await writeZipToNative(plan, { onProgress: zipProgress, yieldFn: yieldToMain });
      if (!res?.ok) throw new Error(res?.error || '保存 ZIP 失败');
      const targetName = state.native.library.obsidianFolderName || 'Obsidian 文件夹';
      const summary = {
        ok: true, kind: 'zip', filename: res.filename, targetName, nativeSaved: true,
        mode: plan.mode, includeAssets, noteCount: plan.noteCount, assetCount: plan.assetCount,
        files: plan.files.length, bytes: res.bytes, folders: plan.folders, exportedAt: plan.exportedAt,
      };
      obsidianLastResult = summary;
      setObsidianProgress(100, 'ZIP 已保存', { busy: false });
      setObsidianResult(
        `<b>已生成 ZIP 导入包：<code>${esc(res.filename)}</code></b>` +
        `<small>已保存到 Obsidian 文件夹 <code>${esc(targetName)}</code>（${formatBytes(res.bytes)} · ${plan.noteCount} 篇笔记 · ${includeAssets ? `${plan.assetCount} 个附件` : '仅笔记（无附件）'}）；在文件管理器里解压到该文件夹即可。</small>`,
        'success',
      );
      toast(`ZIP 已保存到 Obsidian 文件夹：${res.filename}`, { type: 'success', duration: 4200 });
      return summary;
    }
    const { filename, bytes } = await makeObsidianZip(plan, { onProgress: zipProgress, yieldFn: yieldToMain });
    setObsidianProgress(98, '正在下载 ZIP…', { busy: true });
    await yieldToMain();
    downloadBlob(filename, new Blob([bytes], { type: 'application/zip' }));
    const summary = {
      ok: true, kind: 'zip', filename, nativeSaved: false,
      mode: plan.mode, includeAssets, noteCount: plan.noteCount, assetCount: plan.assetCount,
      files: plan.files.length, bytes: bytes.length, folders: plan.folders, exportedAt: plan.exportedAt,
    };
    obsidianLastResult = summary;
    setObsidianProgress(100, 'ZIP 已生成', { busy: false });
    setObsidianResult(
      `<b>已生成 ZIP 导入包：<code>${esc(filename)}</code></b>` +
      `<small>${plan.noteCount} 篇笔记 · ${includeAssets ? `${plan.assetCount} 个附件` : '仅笔记（无附件）'} · ${formatBytes(bytes.length)}；解压后把里面的〈归类〉影视文件夹直接放进 Obsidian 目标文件夹。</small>`,
      'success',
    );
    toast(`已生成 Obsidian ZIP 导入包：${filename}`, { type: 'success', duration: 4200 });
    return summary;
  } catch (err) {
    const msg = String(err?.message || err || '导出失败');
    const summary = { ok: false, kind: 'zip', error: msg, mode: includeAssets ? 'full' : 'notes', includeAssets };
    obsidianLastResult = summary;
    setObsidianProgress();
    setObsidianResult(`生成 ZIP 失败：${esc(msg)}`, 'error');
    toast(`生成 ZIP 失败：${msg}`, { type: 'error', duration: 5200 });
    return summary;
  } finally {
    obsidianBusy = false;
    setObsidianButtonsDisabled(false);
    refreshObsidianUI();
  }
}

async function runObsidianCleanup() {
  if (obsidianBusy) return null;
  const list = notes?.notes || [];
  if (!list.length) {
    setObsidianResult('还没有笔记：没有可清理的 Obsidian 资产文件夹。', 'error');
    toast('没有可清理的笔记', { type: 'info', duration: 2800 });
    return { ok: false, error: 'empty' };
  }
  const cleanupPlan = buildObsidianCleanupPlan(list);
  obsidianBusy = true;
  setObsidianButtonsDisabled(true);
  setObsidianResult('');
  setObsidianProgress(0, '准备清理附件…', { busy: true });
  try {
    const targetOk = await ensureObsidianTarget();
    if (!targetOk) { setObsidianProgress(); return null; }
    const targetName = isNative()
      ? (state.native.library.obsidianFolderName || 'Obsidian 文件夹')
      : (obsidianFsHandle?.name || '目标文件夹');
    const ok = await confirmDialog({
      title: '清理已导入附件？',
      message: `将删除「${targetName}」中帧语生成的 ${cleanupPlan.assetFolders.length} 个资产文件夹（批注图、原图、原声 WAV 与结构化数据；如有旧版笔记内 .assets 目录也会一并清理），并把笔记刷新为不含附件嵌入的轻量 Markdown。`,
      confirmText: '清理附件',
      danger: true,
    });
    if (!ok) { setObsidianProgress(); return null; }
    await yieldToMain();
    const onCleanProgress = (done, total, rel) => {
      const pct = 5 + Math.round((done / Math.max(1, total)) * 60);
      setObsidianProgress(Math.min(65, pct), `正在清理 ${done} / ${total} · ${obsidianShortName(rel)}`, { busy: true });
    };
    const res = isNative()
      ? await cleanupObsidianAssetsNative(cleanupPlan, { onProgress: onCleanProgress, yieldFn: yieldToMain })
      : await cleanupObsidianAssetsFs(obsidianFsHandle, cleanupPlan, { onProgress: onCleanProgress, yieldFn: yieldToMain });
    if (!res?.ok) throw new Error(res?.firstError?.error || '清理失败');

    // 清理后把 Markdown 刷新为「仅笔记」版本，避免残留指向已删除附件的嵌入
    const lightPlan = await buildObsidianPlanAsync(list, {
      exportedAt: Date.now(), includeAssets: false, yieldFn: yieldToMain,
      onProgress: (done, total, title) => {
        const pct = 68 + Math.round((done / Math.max(1, total)) * 10);
        setObsidianProgress(Math.min(78, pct), `正在刷新轻量笔记 ${done} / ${total} · ${String(title || '').slice(0, 22)}`, { busy: true });
      },
    });
    await yieldToMain();
    const onRefresh = (done, total, path) => {
      const pct = 78 + Math.round((done / Math.max(1, total)) * 21);
      setObsidianProgress(Math.min(99, pct), `正在刷新轻量笔记 ${done} / ${total} · ${obsidianShortName(path)}`, { busy: true });
    };
    const refreshRes = isNative()
      ? await writePlanToNative(lightPlan, { onProgress: onRefresh, yieldFn: yieldToMain })
      : await writePlanToFs(obsidianFsHandle, lightPlan, { onProgress: onRefresh, yieldFn: yieldToMain });
    if (!refreshRes?.ok) throw new Error(refreshRes?.firstError?.error || '刷新轻量笔记失败');

    const summary = {
      ok: true, kind: 'cleanup', targetName, mode: 'notes',
      noteCount: cleanupPlan.noteCount, assetFolders: cleanupPlan.assetFolders.length,
      legacyAssetDirs: cleanupPlan.legacyAssetDirs.length, targetCount: cleanupPlan.targets.length,
      removed: res.removed, missing: Math.max(0, cleanupPlan.targets.length - res.removed),
      refreshed: lightPlan.noteCount, files: lightPlan.files.length, assetCount: 0, bytes: lightPlan.totalBytes, exportedAt: lightPlan.exportedAt,
    };
    obsidianLastResult = summary;
    obsidianWithAssets = false; // 清理后回到「仅笔记」模式，避免下次导入又写回附件
    obsidianForceFull = false;
    saveObsidianPrefs();
    updateObsidianContentUI();
    setObsidianProgress(100, '清理完成', { busy: false });
    setObsidianResult(
      `<b>已清理 ${res.removed} 个资产文件夹 · 已刷新 ${lightPlan.noteCount} 篇轻量笔记</b> 在 <code>${esc(targetName)}</code>` +
      `<small>已删除帧语生成的 &lt;归类&gt;影视资产.assets 独立资产文件夹（批注图 / 原图 / 原声 / 结构化数据；旧版 .assets 目录如有也会清理）并移除笔记里的附件嵌入${res.removed === 0 ? '；没有找到可清理的资产文件夹' : ''}。</small>`,
      'success',
    );
    toast(res.removed > 0 ? `已清理 ${res.removed} 个资产文件夹，并刷新轻量笔记` : '没有找到可清理的资产文件夹，已刷新轻量笔记', { type: 'success', duration: 3600 });
    return summary;
  } catch (err) {
    const msg = String(err?.message || err || '清理失败');
    const summary = { ok: false, kind: 'cleanup', error: msg };
    obsidianLastResult = summary;
    setObsidianProgress();
    setObsidianResult(`清理附件失败：${esc(msg)}`, 'error');
    toast(`清理 Obsidian 附件失败：${msg}`, { type: 'error', duration: 5200 });
    return summary;
  } finally {
    obsidianBusy = false;
    setObsidianButtonsDisabled(false);
    refreshObsidianUI();
  }
}

function openObsidianModal() {
  const modal = $('#modal-obsidian');
  if (!modal) return;
  loadObsidianPrefs();
  obsidianForceFull = false;
  setObsidianProgress();
  setObsidianResult('');
  modal.classList.remove('hidden');
  refreshObsidianUI();
  if (!isNative() && !obsidianFsHandle) {
    loadObsidianHandle().then((h) => { if (h) { obsidianFsHandle = h; refreshObsidianUI(); } }).catch(() => {});
  }
  setTimeout(() => { try { modal.querySelector('[data-close="obsidian"]')?.focus({ preventScroll: true }); } catch { /* noop */ } }, 30);
}

function closeObsidianModal() {
  const modal = $('#modal-obsidian');
  if (!modal) return;
  if (obsidianPickWaiter) { const resolve = obsidianPickWaiter; obsidianPickWaiter = null; resolve(false); }
  modal.classList.add('hidden');
  const active = document.activeElement;
  if (active instanceof HTMLElement && modal.contains(active)) active.blur();
}

function setAppMode(mode) {
  const next = mode === 'lexicon' ? 'lexicon' : mode === 'notes' ? 'notes' : 'video';
  if (state.appMode === next) return;
  const lexScreen = $('#lexicon-screen');
  const notesScreen = $('#notes-screen');
  if (next !== 'video') {
    // 进入词表 / 笔记模式：暂停播放并记住进度、退出全屏 / 沉浸、收起菜单与浮层
    if (audioState.loop) stopAudioLoop();
    closeAudioPanel({ silent: true });
    closeAchievements();
    if (state.view === 'workspace' && player) {
      saveCurrentProgressNow();
      player.pause();
    }
    if (player?.isFullscreenLike?.()) {
      if (player.immersive) player.exitImmersive();
      else { try { const p = document.exitFullscreen?.(); p?.catch?.(() => {}); } catch { /* noop */ } }
    }
    closeMoreMenu();
    closeProfilePop();
    state.appMode = next;
    document.body.classList.toggle('in-lexicon', next === 'lexicon');
    document.body.classList.toggle('in-notes', next === 'notes');
    if (lexScreen) lexScreen.hidden = next !== 'lexicon';
    if (notesScreen) notesScreen.hidden = next !== 'notes';
    if (next === 'lexicon') {
      vocabListFilter = 'all'; // 每次进入词表模式默认展示全部词表
      notesView?.setActive(false);
      vocabView?.setActive(true);
      updateModeBar();
      refreshVocabScreen();
    } else {
      vocabView?.setActive(false);
      notesView?.setActive(true);
      updateModeBar();
      refreshNotesScreen();
    }
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  } else {
    state.appMode = 'video';
    document.body.classList.remove('in-lexicon', 'in-notes');
    if (lexScreen) lexScreen.hidden = true;
    if (notesScreen) notesScreen.hidden = true;
    vocabView?.setActive(false);
    notesView?.setActive(false);
    closeAchievements();
    updateModeBar();
    requestAnimationFrame(() => { try { player?.updateGeometry?.(); } catch { /* noop */ } });
  }
}

function switchTab(tab) {
  const valid = ['ai', 'subs', 'notes'];
  const next = valid.includes(tab) ? tab : 'ai';
  if (next !== 'ai' && audioState.loop) stopAudioLoop();
  state.tab = next;
  if (state.sheet === 2) setSheet(0);
  $$('.study-tab').forEach((b) => {
    const active = b.dataset.tab === next;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  $$('.dock-item').forEach((b) => {
    const on = b.dataset.dock === next;
    b.classList.toggle('is-active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  const analyzeBtn = $('#btn-analyze');
  if (analyzeBtn) analyzeBtn.classList.toggle('is-active', next === 'ai');
  $$('.tab-panel').forEach((p) => p.classList.toggle('hidden', p.id !== `tab-${next}`));
  const dot = $('#tab-ai-dot');
  if (dot) dot.hidden = !(next !== 'ai' && state.ai.status === 'done');
  if (next === 'notes') notes?.renderList();
  if (next === 'subs') updateCueActiveClasses();
  if (state.sheet === 2) updateSheetPeek();
}

// ============================================================
// 方案 A · 交互：液态玻璃 Dock、竖屏可拖拽面板（Sheet）、更多菜单
// ============================================================
const sheetMq = window.matchMedia('(orientation: portrait)');
function isSheetLayout() { return sheetMq.matches; }

function applySheetClasses() {
  const ws = $('#workspace');
  if (!ws) return;
  const n = state.sheet;
  ws.classList.toggle('sheet-0', n === 0);
  ws.classList.toggle('sheet-1', n === 1);
  ws.classList.toggle('sheet-2', n === 2);
  ws.dataset.sheet = String(n);
  const handle = $('#sheet-handle');
  if (handle) {
    handle.setAttribute('aria-valuenow', String(n));
    handle.setAttribute('aria-valuetext', ['视频优先', '内容优先', '已收起'][n]);
  }
}

function setSheet(next) {
  const num = Number(next);
  state.sheet = Number.isFinite(num) ? Math.max(0, Math.min(2, Math.round(num))) : 0;
  const ws = $('#workspace');
  if (ws) ws.classList.remove('is-ui-hidden');
  applySheetClasses();
  if (state.sheet === 2) updateSheetPeek();
  if (typeof player !== 'undefined' && player?.updateGeometry) requestAnimationFrame(() => player.updateGeometry());
}

// 收起档位时，一行当前句的文字
function updateSheetPeek() {
  const text = $('#sheet-peek-text');
  if (!text) return;
  const kicker = $('#sheet-peek-kicker');
  const names = { subs: '台词', ai: 'AI 解析', notes: '笔记' };
  if (kicker) kicker.textContent = names[state.tab] || '面板';
  const cue = state.activeCueIndex >= 0 ? state.cues[state.activeCueIndex] : null;
  const line = cue ? String(cue.lines?.[0] || cue.text || '').split('\n')[0].trim() : '';
  if (line) { text.textContent = line; return; }
  if (state.tab === 'ai') {
    text.textContent = state.ai.status === 'done' ? '讲解已生成 · 点按展开' : state.ai.status === 'loading' ? 'AI 正在解析这一帧…' : '点按展开面板';
  } else if (state.tab === 'notes') text.textContent = '点按展开笔记';
  else text.textContent = state.cues.length ? '点按展开台词' : '点按展开面板';
}

function setMoreMenu(open) {
  const menu = $('#more-menu');
  const btn = $('#btn-more');
  if (!menu || !btn) return;
  const next = Boolean(open) && state.view === 'workspace' && isSheetLayout();
  menu.classList.toggle('is-open', next);
  btn.setAttribute('aria-expanded', String(next));
}

function closeMoreMenu() { setMoreMenu(false); }

// 横竖屏切换：把 #btn-analyze、逐帧、倍速在 Dock / 更多菜单 / 控制条之间挪动，始终是同一份节点与事件
function syncLayoutMode() {
  const sheet = isSheetLayout();
  const analyzeBtn = $('#btn-analyze');
  const dockSlot = $('#dock-analyze-slot');
  const ctrlSlot = $('#ctrl-slot');
  const moreItems = $('#more-tools-items');
  const moreRate = $('#more-rate-host');
  const stepBack = $('#btn-step-back');
  const stepFwd = $('#btn-step-fwd');
  const jumpFwd = $('#btn-jump-fwd');
  const ratePick = $('.rate-pick');
  const ctrlRight = $('.ctrl-right');
  const toggleSubs = $('#btn-toggle-subs');
  if (analyzeBtn) {
    const slot = sheet ? dockSlot : ctrlSlot;
    if (slot && slot.parentNode && slot.previousSibling !== analyzeBtn) slot.parentNode.insertBefore(analyzeBtn, slot);
  }
  if (sheet) {
    if (moreItems && stepBack && stepFwd) {
      if (stepBack.parentNode !== moreItems) moreItems.appendChild(stepBack);
      if (stepFwd.parentNode !== moreItems) moreItems.appendChild(stepFwd);
    }
    if (moreRate && ratePick && ratePick.parentNode !== moreRate) moreRate.appendChild(ratePick);
  } else {
    if (stepBack && stepFwd && jumpFwd && stepBack.parentNode !== jumpFwd.parentNode) {
      jumpFwd.parentNode.insertBefore(stepBack, jumpFwd);
      jumpFwd.parentNode.insertBefore(stepFwd, jumpFwd);
    }
    if (ratePick && ctrlRight && toggleSubs && ratePick.parentNode !== ctrlRight) ctrlRight.insertBefore(ratePick, toggleSubs);
  }
  closeMoreMenu();
}

function onSheetMqChange() {
  state.sheet = 0;
  syncLayoutMode();
  $('#workspace')?.classList.remove('is-ui-hidden');
  applySheetClasses();
  if (typeof player !== 'undefined' && player?.updateGeometry) requestAnimationFrame(() => player.updateGeometry());
}

// Dock 中央的解析球：这一帧已解析过就直接展示结果（不重复花钱），否则解析当前帧
function handleDockAnalyze() {
  if (state.ai.status === 'loading') {
    toast('AI 正在解析这一帧，稍等片刻…', { type: 'info', duration: 2200 });
    return;
  }
  const sameVideo = Boolean(state.ai.videoKey) && state.ai.videoKey === state.video?.key;
  const sameFrame = sameVideo && Math.abs((Number(state.ai.time) || 0) - (player?.getTime?.() || 0)) < 0.8;
  const sameMode = (state.ai.mode || 'general') === normalizeStudyMode(state.settings?.mode);
  const sameProfile = state.ai.profileId === activeProfileId() && state.ai.signature === profileSignature(state.settings);
  const builtinNow = lexiconPrefs.builtinEnabled !== false;
  const sameLex = state.ai.lexSig === lexiconSignature(lexiconItems, builtinNow) && (state.ai.builtinEnabled !== false) === builtinNow;
  if (state.ai.status === 'done' && sameFrame && sameMode && sameProfile && sameLex) {
    if (state.tab === 'ai' && state.sheet !== 2) {
      toast('这一帧已经解析好了；想重新解析可点结果下方的「重新解析」', { type: 'info', duration: 2600 });
    } else {
      switchTab('ai');
    }
    return;
  }
  runAnalysis();
}

function bindSheetGestures() {
  const ws = $('#workspace');
  const handle = $('#sheet-handle');
  const peek = $('#sheet-peek');
  if (!ws || !handle) return;
  const studyEl = () => $('#study-panel') || ws.querySelector('.study');
  let drag = null;
  const beginDrag = (ev, el) => {
    if (!isSheetLayout() || state.view !== 'workspace') return;
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    drag = { id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, from: state.sheet, moved: false, dy: 0 };
    try { el.setPointerCapture(ev.pointerId); } catch { /* noop */ }
    el.classList.add('is-dragging');
  };
  const moveDrag = (ev, el) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const dy = ev.clientY - drag.y0;
    const dx = ev.clientX - drag.x0;
    if (!drag.moved) {
      if (Math.abs(dy) < 8 && Math.abs(dx) < 8) return;
      if (Math.abs(dx) > Math.abs(dy)) return;
      drag.moved = true;
    }
    drag.dy = dy;
    const sheetEl = studyEl();
    if (sheetEl) {
      sheetEl.style.transition = 'none';
      const min = drag.from === 2 ? -48 : -72;
      const max = drag.from === 2 ? 24 : 160;
      sheetEl.style.transform = `translateY(${clamp(dy, min, max)}px)`;
    }
    if (ev.cancelable) ev.preventDefault();
  };
  const endDrag = (ev, el) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const d = drag; drag = null;
    el.classList.remove('is-dragging');
    const sheetEl = studyEl();
    if (sheetEl) { sheetEl.style.transition = ''; sheetEl.style.transform = ''; }
    try { el.releasePointerCapture(ev.pointerId); } catch { /* noop */ }
    if (!d.moved) {
      // 轻点把手：视频优先 ↔ 内容优先；收起状态轻点把手 / 当前句条 → 展开回视频优先
      if (d.from === 0) setSheet(1); else setSheet(0);
      return;
    }
    const T = 44;
    if (d.from === 0) setSheet(d.dy <= -T ? 1 : d.dy >= T ? 2 : 0);
    else if (d.from === 1) setSheet(d.dy >= T ? 0 : 1);
    else setSheet(d.dy <= -T ? 0 : 2);
  };
  const cancelDrag = (ev, el) => {
    if (!drag || ev.pointerId !== drag.id) return;
    drag = null; el.classList.remove('is-dragging');
    const sheetEl = studyEl();
    if (sheetEl) { sheetEl.style.transition = ''; sheetEl.style.transform = ''; }
  };
  [handle, peek].filter(Boolean).forEach((el) => {
    el.addEventListener('pointerdown', (ev) => beginDrag(ev, el));
    el.addEventListener('pointermove', (ev) => moveDrag(ev, el));
    el.addEventListener('pointerup', (ev) => endDrag(ev, el));
    el.addEventListener('pointercancel', (ev) => cancelDrag(ev, el));
  });
  handle.addEventListener('keydown', (ev) => {
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', ' '].includes(ev.key)) return;
    ev.preventDefault(); ev.stopPropagation();
    const cur = state.sheet;
    let next = cur;
    if (ev.key === 'ArrowUp' || ev.key === 'ArrowLeft') next = cur === 2 ? 0 : 1;
    else if (ev.key === 'ArrowDown' || ev.key === 'ArrowRight') next = cur === 0 ? 2 : 0;
    else if (ev.key === 'Home') next = 0;
    else if (ev.key === 'End') next = 2;
    else next = cur === 0 ? 1 : 0;
    setSheet(next);
  });
  if (peek) peek.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    ev.preventDefault(); ev.stopPropagation();
    setSheet(0);
  });
  // 列表已经滚到最顶时再往下拉：收起面板（触屏）
  const body = ws.querySelector('.study-body');
  if (!body) return;
  let pull = null;
  body.addEventListener('touchstart', (ev) => {
    if (!isSheetLayout() || state.view !== 'workspace' || state.sheet === 2 || ev.touches.length !== 1) return;
    const scroller = ev.target instanceof Element ? ev.target.closest('.ai-scroll, .subs-list, .notes-list, .empty-state, .subs-bitmap') : null;
    if (!scroller || scroller.scrollTop > 0) return;
    pull = { y0: ev.touches[0].clientY, x0: ev.touches[0].clientX, dy: 0, active: false };
  }, { passive: true });
  body.addEventListener('touchmove', (ev) => {
    if (!pull) return;
    const t = ev.touches[0];
    const dy = t.clientY - pull.y0;
    const dx = t.clientX - pull.x0;
    if (!pull.active) {
      if (dy > 10 && dy > Math.abs(dx)) pull.active = true;
      else if (Math.abs(dx) > 14 || dy < -10) { pull = null; return; }
      else return;
    }
    pull.dy = dy;
    const sheetEl = studyEl();
    if (sheetEl) { sheetEl.style.transition = 'none'; sheetEl.style.transform = `translateY(${Math.min(dy * 0.8, 150)}px)`; }
    if (ev.cancelable) ev.preventDefault();
  }, { passive: false });
  const finishPull = () => {
    if (!pull) return;
    const p = pull; pull = null;
    const sheetEl = studyEl();
    if (sheetEl) { sheetEl.style.transition = ''; sheetEl.style.transform = ''; }
    if (p.active && p.dy > 64) setSheet(2);
  };
  body.addEventListener('touchend', finishPull, { passive: true });
  body.addEventListener('touchcancel', finishPull, { passive: true });
}

// ============================================================
// 字幕：叠加层、台词列表、偏移、点击跳转
// ============================================================
function formatOffset(v) {
  const n = Math.abs(v) < 0.01 ? 0 : v;
  return `${n > 0 ? '+' : n < 0 ? '-' : ''}${Math.abs(n).toFixed(1)}s`;
}

function updateVtState() {
  const el = $('#vt-sub-state');
  if (!el) return;
  let text = '无字幕';
  let cls = '';
  if (state.cues.length) {
    if (!state.subsEnabled) { text = '字幕已关'; cls = 'is-off'; }
    else if (state.activeCueIndex >= 0) { text = `字幕 ${state.activeCueIndex + 1} / ${state.cues.length}`; cls = 'is-on'; }
    else { text = '字幕已开'; cls = 'is-on'; }
  } else if (state.bitmapSub) {
    if (!state.subsEnabled) { text = '字幕已关'; cls = 'is-off'; }
    else { text = '图形字幕'; cls = 'is-on'; }
  }
  el.textContent = text;
  el.classList.toggle('is-on', cls === 'is-on');
  el.classList.toggle('is-off', cls === 'is-off');
}

function renderBitmapPanel() {
  const b = state.bitmapSub;
  if (!b) return;
  const title = $('#bitmap-title');
  if (title) title.textContent = b.label || '图形字幕（PGS）';
  const meta = $('#bitmap-meta');
  if (meta) meta.textContent = `PGS 图形字幕 · ${b.count || 0} 个显示集合${b.width && b.height ? ` · ${b.width}×${b.height}` : ''}`;
}

function clearBitmapSub() {
  if (bitmapOverlay) bitmapOverlay.unload();
  state.bitmapSub = null;
  if (state.subOrigin && state.subOrigin.kind === 'embedded' && state.subOrigin.bitmap) state.subOrigin = null;
}

function updateSubsUi() {
  const hasCues = state.cues.length > 0;
  const hasBitmap = Boolean(state.bitmapSub);
  const has = hasCues || hasBitmap;
  $('#subs-empty')?.classList.toggle('hidden', has);
  $('#subs-content')?.classList.toggle('hidden', !hasCues);
  $('#subs-bitmap')?.classList.toggle('hidden', !(hasBitmap && !hasCues));
  const tabCount = $('#tab-subs-count');
  if (tabCount) {
    if (hasCues) { tabCount.textContent = String(state.cues.length); tabCount.classList.toggle('is-zero', false); }
    else if (hasBitmap) { tabCount.textContent = 'PGS'; tabCount.classList.toggle('is-zero', false); }
    else { tabCount.textContent = '0'; tabCount.classList.toggle('is-zero', true); }
  }
  if (hasBitmap && !hasCues) renderBitmapPanel();
  const fname = $('#subs-filename');
  if (fname) { fname.textContent = state.subName || '未命名字幕'; fname.title = state.subName || ''; }
  const count = $('#subs-count');
  if (count) count.textContent = String(state.cues.length);
  const off = $('#subs-offset');
  if (off) {
    off.textContent = formatOffset(state.subOffset);
    off.title = `当前偏移 ${formatOffset(state.subOffset)}，点击归零`;
  }
  const previewBtn = $('#btn-toggle-subs');
  if (previewBtn) {
    previewBtn.classList.toggle('is-on', state.subsEnabled);
    previewBtn.setAttribute('aria-pressed', String(state.subsEnabled));
    previewBtn.title = `${state.subsEnabled ? '隐藏' : '显示'}画面字幕 (T)`;
  }
  const chipBtn = $('#btn-subs-enabled');
  if (chipBtn) {
    chipBtn.classList.toggle('is-on', state.subsEnabled);
    chipBtn.setAttribute('aria-pressed', String(state.subsEnabled));
  }
  if (player) player.setMarkerCues(state.cues, state.subOffset);
  updateVtState();
  renderSubtitleSources();
  if (state.sheet === 2) updateSheetPeek();
}

function renderSubtitleOverlay() {
  const ov = $('#subtitle-overlay');
  if (!ov) return;
  const cue = state.subsEnabled && state.activeCueIndex >= 0 ? state.cues[state.activeCueIndex] : null;
  if (!cue || !cue.lines?.length) {
    if (ov.childElementCount) ov.replaceChildren();
    return;
  }
  const primary = document.createElement('div');
  primary.className = 'sub-line sub-primary';
  primary.textContent = cue.lines[0];
  const children = [primary];
  if (cue.lines.length > 1) {
    const secondary = document.createElement('div');
    secondary.className = 'sub-line sub-secondary';
    secondary.textContent = cue.lines.slice(1).join(' ');
    children.push(secondary);
  }
  ov.replaceChildren(...children);
}

function updateCueActiveClasses() {
  const list = $('#subs-list');
  if (!list) return;
  let activeEl = null;
  $$('.cue-row', list).forEach((el) => {
    const on = Number(el.dataset.cueIndex) === state.activeCueIndex;
    el.classList.toggle('is-active', on);
    if (on) activeEl = el;
  });
  if (activeEl && state.tab === 'subs' && list.clientHeight > 0) {
    const hr = list.getBoundingClientRect();
    const ar = activeEl.getBoundingClientRect();
    if (ar.top < hr.top + 8 || ar.bottom > hr.bottom - 8) {
      list.scrollTop += (ar.top - hr.top) - (hr.height - ar.height) / 2;
    }
  }
}

function refreshActiveCue() {
  state.activeCueIndex = findActiveCueIndex(state.cues, player?.getTime?.() || 0, state.subOffset);
  renderSubtitleOverlay();
  updateCueActiveClasses();
  updateVtState();
  if (state.sheet === 2) updateSheetPeek();
}

function updateActiveCue(t) {
  const idx = findActiveCueIndex(state.cues, t, state.subOffset);
  if (idx === state.activeCueIndex) return;
  state.activeCueIndex = idx;
  renderSubtitleOverlay();
  updateCueActiveClasses();
  updateVtState();
  if (state.sheet === 2) updateSheetPeek();
}

function clearSubtitles() {
  clearBitmapSub();
  state.cues = [];
  state.subName = '';
  state.subOffset = 0;
  state.subsEnabled = true;
  state.subQuery = '';
  state.activeCueIndex = -1;
  state.externalSub = null;
  state.externalSubs = [];
  state.externalSubIndex = -1;
  state.subOrigin = null;
  const s = $('#subs-search');
  if (s) s.value = '';
  const host = $('#subs-list');
  if (host) host.replaceChildren();
  updateSubsUi();
  renderSubtitleOverlay();
}

function renderCueList() {
  const host = $('#subs-list');
  if (!host) return;
  if (!state.cues.length) { host.replaceChildren(); return; }
  const rawQ = state.subQuery.trim();
  const q = rawQ.toLowerCase();
  const matches = [];
  for (let i = 0; i < state.cues.length; i++) {
    const cue = state.cues[i];
    if (!q || cue.text.toLowerCase().includes(q)) matches.push([i, cue]);
  }
  if (!matches.length) {
    host.innerHTML = `<div class="subs-no-result">没有在台词里找到「${esc(truncate(rawQ, 18))}」</div>`;
    return;
  }
  const LIMIT = 800;
  const shown = matches.slice(0, LIMIT);
  const rows = shown.map(([i, cue]) => {
    const primary = cue.lines[0] || '';
    const rest = cue.lines.slice(1).join(' ');
    const active = i === state.activeCueIndex ? ' is-active' : '';
    return `<button class="cue-row${active}" type="button" data-cue-index="${i}" title="跳到 ${cueTimeLabel(cue.start)}">
      <span class="cue-time">${cueTimeLabel(cue.start)}</span>
      <span class="cue-lines">
        <span class="cue-orig">${highlightText(primary, rawQ)}</span>
        ${rest ? `<span class="cue-trans">${highlightText(rest, rawQ)}</span>` : ''}
      </span>
    </button>`;
  });
  if (matches.length > LIMIT) {
    rows.push(`<div class="subs-no-result">还有 ${matches.length - LIMIT} 条匹配结果，输入关键词可以更快定位。</div>`);
  }
  host.innerHTML = rows.join('');
}

function applySubtitleText(text, name, { silent = false, origin = null } = {}) {
  const cues = parseSubtitles(text);
  const label = name || '字幕文件';
  if (!cues.length) {
    if (!silent) toast(`「${label}」里没有找到有效的字幕段落（需要 SRT 或 WebVTT 格式）`, { type: 'warn', duration: 4600 });
    return false;
  }
  clearBitmapSub();
  const replaced = state.cues.length > 0;
  state.cues = cues;
  state.subName = label;
  state.subOffset = 0;
  state.subsEnabled = true;
  state.subQuery = '';
  state.activeCueIndex = -1;
  const org = origin && origin.kind === 'embedded'
    ? { kind: 'embedded', trackKey: String(origin.trackKey || '') }
    : { kind: 'external' };
  state.subOrigin = org;
  if (org.kind === 'external') {
    let idx = Number.isInteger(origin?.externalIndex) ? origin.externalIndex : -1;
    if (idx < 0 || idx >= state.externalSubs.length || !state.externalSubs[idx] || state.externalSubs[idx].name !== label) {
      idx = state.externalSubs.findIndex((s) => s && s.name === label && s.text === text);
    }
    if (idx < 0) {
      state.externalSubs.push({ name: label, text });
      idx = state.externalSubs.length - 1;
    } else {
      state.externalSubs[idx] = { name: label, text };
    }
    state.externalSub = { name: label, text };
    state.externalSubIndex = idx;
    state.embedded.trackKey = '';
  } else {
    state.embedded.trackKey = org.trackKey;
    state.externalSubIndex = -1;
  }
  const search = $('#subs-search');
  if (search) search.value = '';
  updateSubsUi();
  renderCueList();
  refreshActiveCue();
  if (!silent) toast(`已载入 ${cues.length} 条字幕${replaced ? '（替换了原字幕）' : '，播放时会自动叠加在画面上'}`, { type: 'success' });
  return true;
}

async function applySubtitleFile(file) {
  if (!file) return false;
  if (!isSubtitleFile(file)) {
    toast('字幕只支持 .srt 或 .vtt 文件', { type: 'warn' });
    return false;
  }
  return applySubtitleFiles([file]);
}

/** 把选中的外挂字幕文件加入当前视频的「字幕来源」候选，并应用排序最靠前的一份。
 *  自导入字幕按视频剧集编码（S01E03 等）筛选：只保留编码匹配的字幕，不匹配的剔除；内封字幕不经过这里。 */
async function applySubtitleFiles(files) {
  const videoName = state.video?.name || '';
  const incoming = Array.from(files || []).filter((f) => f && isSubtitleFile(f));
  if (!incoming.length) return false;
  const matched = matchEpisodeSubtitles(videoName, incoming.map((f) => ({ name: f.name, file: f })));
  if (matched.code && matched.dropped.length) {
    toast(matched.kept.length
      ? `已按 ${matched.code} 匹配 ${matched.kept.length} 份字幕，剔除 ${matched.dropped.length} 份不匹配字幕`
      : `已按 ${matched.code} 匹配外挂字幕：${matched.dropped.length} 份均不匹配，已剔除`, { type: matched.kept.length ? 'info' : 'warn', duration: 4200 });
  }
  if (!matched.kept.length) return false;
  const list = await readSubtitleFiles(videoName, matched.kept.map((k) => k.file));
  if (!list.length) return false;
  const targets = [];
  for (const item of list) {
    let idx = state.externalSubs.findIndex((s) => s && s.name === item.name);
    if (idx >= 0) state.externalSubs[idx] = { name: item.name, text: item.text };
    else { state.externalSubs.push({ name: item.name, text: item.text }); idx = state.externalSubs.length - 1; }
    targets.push({ idx, item });
  }
  cancelEmbeddedExtraction();
  for (const { idx, item } of targets) {
    if (applySubtitleText(item.text, item.name, { origin: { kind: 'external', externalIndex: idx } })) return true;
  }
  return false;
}

// ============================================================
// 内封字幕解封：探测 → 自动选轨 → 按需抽取 → 与现有字幕链路共用
// ============================================================
function createSourceForCurrentVideo(video, signal) {
  const src = state.mediaSource;
  if (!src) return null;
  if (src.kind === 'file' && src.file) return createFileSource(src.file);
  if (src.kind === 'url' && src.url) return createUrlSource(src.url, { size: Number(src.size) || 0, signal });
  return null;
}

function cancelEmbeddedExtraction() {
  const emb = state.embedded;
  if (emb.status !== 'extracting' && emb.status !== 'probing') return;
  emb.seq += 1;
  emb.controller?.abort();
  emb.controller = null;
  emb.extractingKey = '';
  emb.status = 'ready';
  renderSubtitleSources();
}

function resetEmbeddedState() {
  const emb = state.embedded;
  emb.seq += 1;
  emb.controller?.abort();
  emb.controller = null;
  emb.status = 'idle';
  emb.container = '';
  emb.tracks = [];
  emb.error = '';
  emb.extractingKey = '';
  emb.extractingProgress = 0;
  emb.trackKey = '';
  emb.extractedVideo = '';
  if (bitmapOverlay) bitmapOverlay.unload();
  state.bitmapSub = null;
  renderSubtitleSources();
}

function renderSubtitleSources() {
  const emb = state.embedded;
  const emptyHost = $('#subs-embedded');
  const pct = emb.status === 'extracting' && emb.extractingProgress ? ` ${emb.extractingProgress}%` : '';
  if (emptyHost) {
    let html = '';
    if (emb.status === 'probing') {
      html = `<div class="subs-embedded-status"><span class="spinner"></span><span>正在检查内封字幕轨…</span></div>`;
    } else if (emb.status === 'extracting') {
      const busy = emb.tracks.find((t) => t.key === emb.extractingKey);
      html = `<div class="subs-embedded-status"><span class="spinner"></span><span>正在读取内封字幕${busy ? `：${esc(busy.label)}` : ''}…${pct}</span></div>`;
    } else if (emb.tracks.length) {
      const usable = emb.tracks.some((t) => t.supported);
      const rows = emb.tracks.map((t) => {
        const sub = !t.supported
          ? (t.kind === 'bitmap' ? 'PGS · 暂不支持' : '暂不支持')
          : (t.format === 'pgs' ? 'PGS 图形字幕' : String(t.format || '').toUpperCase());
        return `<button class="subs-track-btn${t.supported ? '' : ' is-unsupported'}" type="button" data-embedded-track="${esc(t.key)}">
          ${icon('cc')}
          <span class="subs-track-text"><b>${esc(t.label)}</b><small>${esc(sub)}</small></span>
        </button>`;
      }).join('');
      html = `<div class="subs-embedded-title">${icon('cc')}<span>发现 ${emb.tracks.length} 条内封字幕轨${usable ? '' : '（均暂不支持）'}</span></div><div class="subs-embedded-list">${rows}</div>`;
    } else if (emb.status === 'ready' && emb.error) {
      html = `<div class="subs-embedded-status">内封字幕探测失败：${esc(emb.error)}</div>`;
    } else if (emb.status === 'ready' && emb.container) {
      const unknown = emb.container === 'unknown';
      html = `<div class="subs-embedded-status">${unknown ? '这种封装格式暂不支持内嵌字幕' : '没有发现可用的内封字幕轨'}</div>`;
    }
    if (html) { emptyHost.innerHTML = html; emptyHost.hidden = false; } else { emptyHost.replaceChildren(); emptyHost.hidden = true; }
  }

  const row = $('#subs-source-row');
  const select = $('#subs-source-select');
  if (row && select) {
    const extList = state.externalSubs.length
      ? state.externalSubs
      : (state.externalSub ? [state.externalSub] : []);
    const hasOptions = emb.tracks.length > 0 || extList.length > 0;
    const hasContent = state.cues.length > 0 || Boolean(state.bitmapSub);
    const show = hasOptions && hasContent;
    row.hidden = !show;
    if (show) {
      const opts = [];
      extList.forEach((sub, i) => {
        const val = i === 0 ? 'external' : `external:${i}`;
        opts.push(`<option value="${val}">外挂字幕：${esc(sub.name || '字幕文件')}</option>`);
      });
      for (const t of emb.tracks) {
        const suffix = t.supported ? '' : '（暂不支持）';
        opts.push(`<option value="embedded:${esc(t.key)}"${t.supported ? '' : ' disabled'}>内封：${esc(t.label)}${suffix}</option>`);
      }
      const html = opts.join('');
      if (select.dataset.html !== html) { select.innerHTML = html; select.dataset.html = html; }
      let value = '';
      if (state.subOrigin?.kind === 'embedded') value = `embedded:${state.subOrigin.trackKey}`;
      else if (state.subOrigin?.kind === 'external') {
        let idx = state.externalSubIndex;
        if (!(idx >= 0 && idx < extList.length)) {
          idx = extList.findIndex((s) => s && state.externalSub && s.name === state.externalSub.name);
        }
        if (idx < 0) idx = 0;
        value = idx === 0 ? 'external' : `external:${idx}`;
      }
      const found = value && Array.from(select.options).some((o) => o.value === value && !o.disabled);
      if (found) select.value = value;
      else select.selectedIndex = -1;
    } else {
      select.dataset.html = '';
    }
  }
  const stateEl = $('#subs-source-state');
  if (stateEl) {
    if (emb.status === 'extracting') {
      stateEl.innerHTML = `<span class="spinner"></span><span>读取中${pct}</span>`;
      stateEl.hidden = false;
    } else if (emb.status === 'probing') {
      stateEl.innerHTML = `<span class="spinner"></span><span>检查内封字幕…</span>`;
      stateEl.hidden = false;
    } else {
      stateEl.innerHTML = '';
      stateEl.hidden = true;
    }
  }
}

function estimateResultBytes(res) {
  if (!res) return 0;
  if (res.kind === 'pgs') {
    let n = 0;
    for (const d of res.displaySets || []) n += (d.data?.length || 0) + 48;
    return n;
  }
  return (res.text?.length || 0) * 2 + 160;
}

function cacheEmbeddedResult(cacheKey, res) {
  const emb = state.embedded;
  res._bytes = estimateResultBytes(res);
  emb.cache.delete(cacheKey);
  emb.cache.set(cacheKey, res);
  // 控制内存：最多 12 条缓存，PGS 原始显示集合总量不超过约 96MB；超出时淘汰最早的非当前项
  let total = 0;
  for (const v of emb.cache.values()) total += v._bytes || 0;
  while ((emb.cache.size > 12 || total > 96 * 1024 * 1024) && emb.cache.size > 1) {
    const firstKey = emb.cache.keys().next().value;
    if (firstKey === cacheKey) break;
    total -= emb.cache.get(firstKey)?._bytes || 0;
    emb.cache.delete(firstKey);
  }
}

function clearTextCuesForBitmap() {
  state.cues = [];
  state.activeCueIndex = -1;
  state.subOffset = 0;
  state.subsEnabled = true;
  state.subQuery = '';
  const s = $('#subs-search');
  if (s) s.value = '';
  const host = $('#subs-list');
  if (host) host.replaceChildren();
  renderSubtitleOverlay();
}

function activateEmbeddedResult(track, res, { auto = false } = {}) {
  const emb = state.embedded;
  if (res.kind === 'pgs') {
    // PGS 位图字幕：保留外挂字幕缓存以便切回；清空文本 cue 与台词列表，交给 PgsOverlay 按需解码
    clearTextCuesForBitmap();
    state.subName = track.label;
    state.subOrigin = { kind: 'embedded', trackKey: track.key, bitmap: true };
    emb.trackKey = track.key;
    const ds = res.displaySets || [];
    // 画布分辨率：优先取结果里的值，否则从第一个带 PCS 的显示集合读取（用于展示与调试）
    let canvasW = res.videoWidth || 0, canvasH = res.videoHeight || 0;
    if (!canvasW || !canvasH) {
      for (const d of ds) {
        const info = d?.data ? getPgsDisplayInfo(d.data) : null;
        if (info && info.width && info.height) { canvasW = info.width; canvasH = info.height; break; }
      }
    }
    state.bitmapSub = { trackKey: track.key, label: track.label, count: res.count || ds.length, width: canvasW, height: canvasH };
    if (bitmapOverlay) {
      bitmapOverlay.load({ displaySets: ds, trackKey: track.key, label: track.label });
      bitmapOverlay.setVisible(Boolean(state.subsEnabled));
      bitmapOverlay.update(player ? player.getTime() : 0, { force: true });
    }
    if (player) player.setMarkerCues([], 0);
    updateSubsUi();
    if (auto) toast(`已载入内封图形字幕：${track.label}（${state.bitmapSub.count} 段，已直接叠加在画面上）`, { type: 'info', duration: 3400 });
    else toast(`已切换到内封图形字幕：${track.label}（${state.bitmapSub.count} 段）`, { type: 'success', duration: 2800 });
    return;
  }
  // 文本轨
  if (bitmapOverlay) bitmapOverlay.unload();
  state.bitmapSub = null;
  emb.trackKey = track.key;
  applySubtitleText(res.text, track.label, { silent: true, origin: { kind: 'embedded', trackKey: track.key } });
  if (auto) toast(`已载入内封字幕：${track.label}（${res.cueCount} 条）`, { type: 'info', duration: 3200 });
  else toast(`已切换到内封字幕：${track.label}（${res.cueCount} 条）`, { type: 'success', duration: 2800 });
}

async function selectEmbeddedTrack(trackKey, { auto = false } = {}) {
  const emb = state.embedded;
  const video = state.video;
  const track = emb.tracks.find((t) => t.key === trackKey);
  if (!track || !video) return false;
  if (!track.supported) {
    toast(track.reason || '这条内嵌字幕暂不支持处理', { type: 'info', duration: 4400 });
    return false;
  }
  const cacheKey = `${video.key}|${track.key}`;
  const cached = emb.cache.get(cacheKey);
  const emptyMsg = (t, hit) => {
    if (hit?.error) return `读取内封字幕失败：${hit.error}`;
    return t.kind === 'bitmap' ? `内封图形字幕轨「${t.label}」里没有可用的显示内容` : `内封字幕轨「${t.label}」里没有可用的文字台词`;
  };
  if (cached) {
    if (!cached._empty) {
      emb.status = 'ready'; emb.extractingKey = ''; emb.error = '';
      emb.trackKey = track.key;
      activateEmbeddedResult(track, cached, { auto });
      return true;
    }
    if (emb.extractedVideo === video.key) {
      toast(emptyMsg(track, cached), { type: cached.error ? 'error' : 'warn', duration: 3600 });
      return false;
    }
  }
  const ctrl = new AbortController();
  emb.controller?.abort();
  emb.controller = ctrl;
  const seq = ++emb.seq;
  emb.status = 'extracting';
  emb.extractingKey = track.key;
  emb.extractingProgress = 0;
  emb.error = '';
  renderSubtitleSources();
  try {
    const source = createSourceForCurrentVideo(video, ctrl.signal);
    if (!source) throw new Error('无法读取视频文件');
    if (emb.extractedVideo !== video.key) {
      // 一次顺序扫描拿到所有可处理轨道（文本轨 + PGS），后续切轨直接命中缓存，不重复读整部视频
      const all = await extractAllSubtitles(source, {
        signal: ctrl.signal,
        onProgress: (p) => {
          if (seq !== emb.seq) return;
          const pct = Math.round(clamp(Number(p) || 0, 0, 1) * 100);
          if (pct >= (emb.extractingProgress || 0) + 4 || (pct === 100 && emb.extractingProgress !== 100)) {
            emb.extractingProgress = pct;
            renderSubtitleSources();
          }
        },
      });
      if (seq !== emb.seq || state.video !== video) return false;
      if (Array.isArray(all.tracks) && all.tracks.length && !emb.tracks.length) emb.tracks = all.tracks;
      for (const r of all.results || []) {
        const entry = r.kind === 'pgs'
          ? {
              kind: 'pgs', trackKey: r.trackKey, label: r.label, displaySets: r.displaySets || [], count: r.count || 0,
              videoWidth: r.videoWidth || 0, videoHeight: r.videoHeight || 0,
              _empty: !(r.count > 0) || Boolean(r.error), error: r.error || '',
            }
          : {
              kind: 'text', trackKey: r.trackKey, label: r.label, text: r.text || '', cueCount: r.cueCount || 0,
              _empty: !(r.cueCount > 0), error: r.error || '',
            };
        cacheEmbeddedResult(`${video.key}|${r.trackKey}`, entry);
      }
      emb.extractedVideo = video.key;
    }
    emb.controller = null;
    emb.status = 'ready';
    emb.extractingKey = '';
    emb.extractingProgress = 0;
    renderSubtitleSources();
    const hit = emb.cache.get(cacheKey);
    if (!hit || hit._empty) {
      toast(emptyMsg(track, hit || {}), { type: hit?.error ? 'error' : 'warn', duration: 3600 });
      return false;
    }
    emb.trackKey = track.key;
    activateEmbeddedResult(track, hit, { auto });
    return true;
  } catch (err) {
    if (seq !== emb.seq || state.video !== video) return false;
    emb.controller = null;
    emb.status = 'ready';
    emb.extractingKey = '';
    emb.extractingProgress = 0;
    if (err?.name === 'AbortError') { renderSubtitleSources(); return false; }
    emb.error = String(err?.message || err || '读取失败');
    renderSubtitleSources();
    toast(`读取内封字幕失败：${emb.error}`, { type: 'error', duration: 4600 });
    return false;
  }
}

async function startEmbeddedProbe(video, loadSeqAtStart) {
  if (!video || !state.mediaSource) { renderSubtitleSources(); return; }
  const emb = state.embedded;
  emb.controller?.abort();
  const ctrl = new AbortController();
  emb.controller = ctrl;
  const seq = ++emb.seq;
  emb.status = 'probing';
  emb.container = '';
  emb.tracks = [];
  emb.error = '';
  emb.extractingKey = '';
  emb.extractingProgress = 0;
  emb.trackKey = '';
  emb.extractedVideo = '';
  renderSubtitleSources();
  let probed;
  try {
    const source = createSourceForCurrentVideo(video, ctrl.signal);
    if (!source) throw new Error('无法读取视频文件');
    probed = await probeSubtitleTracks(source, { signal: ctrl.signal });
  } catch (err) {
    if (seq !== emb.seq || state.video !== video) return;
    emb.controller = null;
    emb.status = 'ready';
    emb.error = err?.name === 'AbortError' ? '' : String(err?.message || err || '');
    renderSubtitleSources();
    return;
  }
  if (seq !== emb.seq || state.video !== video || loadSeqAtStart !== loadSeq) return;
  emb.controller = null;
  emb.status = 'ready';
  emb.container = probed.container || '';
  emb.tracks = Array.isArray(probed.tracks) ? probed.tracks : [];
  renderSubtitleSources();
  if (state.cues.length > 0 || state.bitmapSub) return; // 已有外挂或示例字幕：只提供切换，不自动覆盖
  const ranked = rankPreferredTracks(emb.tracks, { lang: state.settings.lang });
  if (!ranked.length) {
    if (emb.tracks.some((t) => !t.supported)) {
      toast('发现内封字幕轨，但当前格式暂不支持（VobSub / DVB 等）；可继续用 AI 读取画面字幕', { type: 'info', duration: 4200 });
    }
    return;
  }
  // 自动选轨：首选轨抽取为空/失败时，按顺序尝试下一条可处理轨道（文本轨优先于 PGS）
  for (const t of ranked) {
    if (state.video !== video) return;
    const ok = await selectEmbeddedTrack(t.key, { auto: true });
    if (ok) break;
    if (emb.error) break;
  }
}

function jumpToCue(index) {
  const cue = state.cues[index];
  if (!cue || !state.video) return;
  const t = clamp(cue.start + state.subOffset + 0.02, 0, Math.max(0, state.duration - 0.05));
  player.seekTo(t);
}

function toggleSubtitles() {
  if (!state.cues.length && !state.bitmapSub) {
    toast('还没有字幕文件。可在「台词」面板载入 SRT / VTT', { type: 'info' });
    switchTab('subs');
    return;
  }
  state.subsEnabled = !state.subsEnabled;
  if (bitmapOverlay) bitmapOverlay.setVisible(state.subsEnabled);
  updateSubsUi();
  renderSubtitleOverlay();
  if (state.bitmapSub) toast(state.subsEnabled ? '已显示画面字幕' : '已隐藏画面字幕', { type: 'info', duration: 2200 });
  else toast(state.subsEnabled ? '已显示画面字幕' : '已隐藏画面字幕（仍会作为 AI 解析参考）', { type: 'info', duration: 2200 });
}

function shiftSubOffset(delta) {
  if (!state.cues.length) return;
  state.subOffset = clamp(Math.round((state.subOffset + delta) * 10) / 10, -30, 30);
  updateSubsUi();
  refreshActiveCue();
}

function resetSubOffset() {
  if (!state.cues.length || state.subOffset === 0) return;
  state.subOffset = 0;
  updateSubsUi();
  refreshActiveCue();
  toast('字幕偏移已归零', { type: 'info', duration: 1800 });
}

// ============================================================
// 播放器回调
// ============================================================
function handleTime(t) {
  if (!state.video) return;
  updateActiveCue(t);
  if (state.bitmapSub && bitmapOverlay) bitmapOverlay.update(t);
  const pos = $('#vt-pos');
  if (pos) pos.textContent = `${formatTime(t)} / ${formatTime(state.duration)}`;
  if (state.view === 'workspace' && !player.video.paused && Date.now() - state.lastProgressAt > 1500) {
    state.lastProgressAt = Date.now();
    saveProgressValue(t);
  }
}

function handlePlayState(playing) {
  if (!playing && state.video) saveCurrentProgressNow();
  if (playing) state.lastProgressAt = Date.now();
}

function handleEnded() {
  if (!state.video) return;
  saveProgressValue(0);
}

function handlePlayerError(err) {
  if (state.view === 'workspace') toast(err?.message || '播放出现了一点问题', { type: 'error' });
}

function seekToNoteTime(time) {
  if (!state.video) return;
  if (state.view !== 'workspace') showWorkspace();
  if (!player.video.paused) player.pause();
  player.seekTo(Number(time) || 0);
  switchTab('ai');
  toast(`已跳回视频 ${formatTime(Number(time) || 0)}`, { type: 'info', duration: 2200 });
}

// ============================================================
// 打开视频 / 示例 / 文件选择 / 拖拽
// ============================================================
const MAX_LOCAL_SUB_BYTES = 2 * 1024 * 1024;

function fileFolderPath(file) {
  const rel = String(file?.webkitRelativePath || '');
  const i = rel.lastIndexOf('/');
  return i >= 0 ? rel.slice(0, i) : '';
}

/** 字幕优先级：与视频同名（srt 优先）→ 以「视频名.」/「视频名_」等开头的同系列字幕 → 其它字幕（srt 优先）。 */
function subtitlePriority(videoName, subName) {
  const stem = baseName(String(videoName || '')).toLowerCase();
  const name = String(subName || '').toLowerCase();
  const base = baseName(name);
  let group = 2;
  if (stem && base === stem) group = 0;
  else if (stem && (name.startsWith(`${stem}.`) || name.startsWith(`${stem}_`) || name.startsWith(`${stem}-`) || name.startsWith(`${stem} `))) group = 1;
  return group * 2 + (getExt(name) === 'srt' ? 0 : 1);
}

function compareSubtitleNames(videoName, a, b) {
  const d = subtitlePriority(videoName, a) - subtitlePriority(videoName, b);
  if (d !== 0) return d;
  return String(a).localeCompare(String(b), 'zh-CN', { numeric: true, sensitivity: 'base' });
}

function sortSubtitleFiles(videoName, files) {
  return (Array.isArray(files) ? files : [])
    .filter((f) => f && isSubtitleFile(f) && f.name)
    .slice()
    .sort((a, b) => compareSubtitleNames(videoName, a.name, b.name));
}

/** 读取一组本地字幕文件（按同名优先排序）；跳过超过 2MB / 空 / 读取失败的文件。 */
async function readSubtitleFiles(videoName, files) {
  const out = [];
  const seen = new Set();
  for (const f of sortSubtitleFiles(videoName, files)) {
    if (seen.has(f.name)) continue;
    seen.add(f.name);
    if (Number(f.size) > MAX_LOCAL_SUB_BYTES) {
      toast(`字幕「${f.name}」超过 2MB，已跳过`, { type: 'info', duration: 3000 });
      continue;
    }
    try {
      const text = await f.text();
      if (text && text.trim()) out.push({ name: f.name, text });
    } catch {
      toast(`读取字幕「${f.name}」失败，已跳过`, { type: 'warn' });
    }
  }
  return out;
}

function pickVideoFiles() {
  const input = $('#input-video');
  if (input) { input.value = ''; input.click(); }
}

function pickVideoFolder() {
  const input = $('#input-video-folder');
  if (input) { input.value = ''; input.click(); }
}

function handleFileList(files, { fromFolder = false } = {}) {
  const arr = Array.from(files || []);
  if (!arr.length) return;
  let videos = arr.filter(isVideoFile);
  let subs = arr.filter(isSubtitleFile);
  if (!videos.length) {
    if (subs.length && state.video) { applySubtitleFiles(subs); return; }
    if (subs.length) { toast('请把视频和字幕一起选中，或先打开视频再载入字幕', { type: 'warn' }); return; }
    toast(fromFolder ? '选择的文件夹里没有找到可播放的视频文件（支持 MP4 / WebM / MOV / MKV 等）' : '没有找到可播放的视频文件（支持 MP4 / WebM / MOV / MKV 等）', { type: 'warn' });
    return;
  }
  if (fromFolder) {
    // 选择文件夹：按路径取第一个视频，并自动读取「这个视频所在文件夹」里的全部 SRT / VTT 字幕
    videos = videos.slice().sort((a, b) => String(a.webkitRelativePath || a.name).localeCompare(String(b.webkitRelativePath || b.name), 'zh-CN', { numeric: true, sensitivity: 'base' }));
    const dir = fileFolderPath(videos[0]);
    subs = subs.filter((s) => fileFolderPath(s) === dir);
  }
  if (videos.length > 1) toast('一次播放一个视频，已选择列表里的第一个', { type: 'info' });
  const video = videos[0];
  // 归类标签 = 视频所在文件夹的名字（文件夹选择时从 webkitRelativePath 取直接父目录；单文件选择拿不到目录时为空）
  const folderName = folderNameFromRelativePath(video.webkitRelativePath || '');
  openLocalFile(video, { subtitleFiles: subs, folderName });
}

function handleDroppedFiles(files) {
  const arr = Array.from(files || []);
  if (!arr.length) return;
  const videos = arr.filter(isVideoFile);
  const subs = arr.filter(isSubtitleFile);
  if (videos.length) {
    openLocalFile(videos[0], { subtitleFiles: subs });
    return;
  }
  if (subs.length) {
    if (state.video) applySubtitleFiles(subs);
    else toast('请把视频和字幕一起拖进来，或先打开视频再拖入字幕', { type: 'info' });
    return;
  }
  toast('拖入的文件里没有可播放的视频或 SRT / VTT 字幕', { type: 'warn' });
}

async function openLocalFile(file, { subtitleFiles = [], autoplay = false, folderName = '' } = {}) {
  if (!file) return;
  if (!isVideoFile(file)) {
    toast('这个文件看起来不是视频格式（支持 MP4 / WebM / MOV / MKV 等）', { type: 'warn' });
    return;
  }
  const key = `file:${file.name}:${file.size}:${file.lastModified}`;
  state.fileCache.set(key, file);
  let url;
  try { url = URL.createObjectURL(file); } catch (err) { toast(`无法读取视频文件：${err.message}`, { type: 'error' }); return; }
  const seq = ++loadSeq;
  const subtitles = await readSubtitleFiles(file.name, subtitleFiles);
  if (seq !== loadSeq) { try { URL.revokeObjectURL(url); } catch { /* noop */ } return; }
  await startVideo({
    seq, key, name: file.name, url, revokeUrl: true, isDemo: false, autoplay, subtitles, folderName,
    source: { kind: 'file', file },
  });
}

async function openDemo({ autoplay = true } = {}) {
  const seq = ++loadSeq;
  let srt = null;
  try {
    const res = await fetch('demo/demo.srt', { cache: 'no-store' });
    if (res.ok) {
      const text = await res.text();
      if (text.trim()) srt = { text, name: DEMO_SRT_NAME };
    }
  } catch { /* 没有示例字幕也能播放 */ }
  if (seq !== loadSeq) return;
  await startVideo({ seq, key: DEMO_KEY, name: DEMO_NAME, url: 'demo/demo.webm', revokeUrl: false, isDemo: true, autoplay, subtitles: srt ? [srt] : [], source: null, folderName: '' });
}

async function startVideo({ seq, key, name, url, revokeUrl, isDemo, autoplay, subtitle = null, subtitles = null, source = null, folderName = '' }) {
  if (state.video && state.duration) saveCurrentProgressNow();
  player.pause();
  cancelAnalysis({ silent: true });
  resetAudioFrame();
  state.duration = 0;
  const prevUrl = state.objectUrl;
  const category = sanitizeCategory(folderName);
  state.video = { key, name, isDemo: Boolean(isDemo), folderName: category };
  state.mediaSource = source || null;
  state.objectUrl = revokeUrl ? url : null;
  state.lastProgressAt = 0;
  clearSubtitles();
  resetEmbeddedState();
  const rawSubList = (Array.isArray(subtitles) ? subtitles : (subtitle && subtitle.text ? [subtitle] : []))
    .filter((s) => s && typeof s.text === 'string' && s.text.trim() && typeof s.name === 'string')
    .map((s) => ({ name: s.name, text: s.text }));
  // 自导入外挂字幕按视频剧集编码自动匹配：只留 S01E03 等编码一致的字幕，不匹配的剔除；内封字幕轨不受影响
  const epMatch = matchEpisodeSubtitles(name, rawSubList);
  const subList = epMatch.kept;
  subList.sort((a, b) => compareSubtitleNames(name, a.name, b.name));
  state.externalSubs = subList;
  if (epMatch.code && (epMatch.kept.length || epMatch.dropped.length)) {
    const msg = epMatch.kept.length
      ? `已按 ${epMatch.code} 匹配 ${epMatch.kept.length} 份字幕${epMatch.dropped.length ? `，剔除 ${epMatch.dropped.length} 份不匹配字幕` : ''}`
      : `已按 ${epMatch.code} 匹配外挂字幕：${epMatch.dropped.length} 份均不匹配，已剔除`;
    toast(msg, { type: epMatch.kept.length ? 'info' : 'warn', duration: 4200 });
  }
  $('#vt-file').textContent = name;
  $('#vt-pos').textContent = '';
  showWorkspace();
  player.unload();
  if (prevUrl) { try { URL.revokeObjectURL(prevUrl); } catch { /* noop */ } }

  let info;
  try {
    info = await player.load(url);
  } catch (err) {
    if (seq !== loadSeq) return;
    toast(err?.message || '视频加载失败，请换一个文件试试', { type: 'error', duration: 5600 });
    state.video = null;
    state.mediaSource = null;
    state.duration = 0;
    state.objectUrl = null;
    resetEmbeddedState();
    if (revokeUrl) { try { URL.revokeObjectURL(url); } catch { /* noop */ } }
    player.unload();
    showLanding();
    return;
  }
  if (seq !== loadSeq) return;
  state.duration = info.duration || player.duration || 0;

  if (state.externalSubs.length) {
    if (seq !== loadSeq) return;
    const first = state.externalSubs[0];
    applySubtitleText(first.text, first.name, { silent: true, origin: { kind: 'external', externalIndex: 0 } });
  }

  // 竖屏（Dock 布局）：有字幕时默认把台词列表放进抽屉面板（像 A 稿的「观看 · 台词」默认态），没有字幕时才停在 AI 解析
  if (isSheetLayout()) switchTab(state.cues.length ? 'subs' : 'ai');

  const saved = state.progress[key];
  const resumeAt = saved && Number.isFinite(saved.time) && saved.time > 5 && saved.time < state.duration - 5 ? saved.time : 0;
  recordRecentOpen(key, name, isDemo, state.duration, resumeAt, category);
  state.lastProgressAt = Date.now();
  if (resumeAt > 0) {
    await player.seekTo(resumeAt);
    if (seq !== loadSeq) return;
    toast(`已从 ${formatTime(resumeAt)} 继续播放`, {
      duration: 4400,
      action: {
        label: '从头播放',
        onClick: () => {
          if (seq !== loadSeq) return;
          player.seekTo(0);
          saveProgressValue(0);
          toast('已回到开头', { type: 'info', duration: 1800 });
        },
      },
    });
  }
  handleTime(player.getTime());
  if (source && !isDemo) startEmbeddedProbe(state.video, seq).catch(() => {});
  if (autoplay) {
    try { await player.play(); } catch { /* 自动播放被拦截时保持暂停 */ }
  }
}

function resumeRecentEntry(key) {
  const entry = state.recent.find((r) => r.key === key);
  if (!entry) return;
  if (entry.isDemo) { openDemo({ autoplay: true }); return; }
  const cached = state.fileCache.get(key);
  if (cached) { openLocalFile(cached, { autoplay: true, folderName: entry.folderName || '' }); return; }
  if (key.startsWith('saf:')) {
    const item = state.native.library.videos.find((v) => `saf:${v.id}` === key) || state.safCache.get(key);
    if (item && state.native.library.hasVideoFolder) { openLibraryVideo(item.id, { autoplay: true }); return; }
    if (!state.native.library.hasVideoFolder) {
      toast('视频文件夹当前不可用，请先重新选择视频文件夹', { type: 'info', duration: 4200 });
      chooseVideoFolder();
      return;
    }
    toast('这个视频已不在视频文件夹里，可能被移动或删除了。点「重新扫描」更新视频库', { type: 'info', duration: 4600 });
    return;
  }
  toast('浏览器需要你重新选择同一个视频文件，刷新前的观看进度会自动续上', { type: 'info', duration: 4600 });
  pickVideoFiles();
}

// ============================================================
// AI 面板：空闲 / 解析中 / 结果 / 出错
// ============================================================
let speakTimer = 0;

function idlePanelHTML() {
  const s = state.settings;
  const ready = isSettingsReady(s);
  const art = `<div class="ai-idle-art"><div class="ai-orb"></div><span class="ai-frame-ic">${icon('frame')}</span><span class="sp a">✦</span><span class="sp b">✦</span></div>`;
  if (!ready) {
    return `<div class="ai-scroll"><div class="ai-idle">
      ${art}
      <button class="btn btn-primary" type="button" data-action="open-settings">${icon('settings')}<span>配置模型与 API Key</span></button>
    </div></div>`;
  }
  return `<div class="ai-scroll"><div class="ai-idle">
    ${art}
    <button class="btn btn-primary" type="button" data-action="analyze">${icon('sparkles')}<span>AI 解析当前画面</span><kbd>A</kbd></button>
    <button class="ai-model-chip" type="button" data-action="open-profile-pop" title="切换或管理模型档案">
      <i class="status-dot is-ok"></i>
      <span class="chip-label">${esc(providerLabel(s))} · ${esc(s.model)}</span>
      ${icon('chevronDown')}
    </button>
  </div></div>`;
}

// 只读标签：告诉用户这一帧实际发送给 AI 的内容形态（标准截图不额外显示标签）
function sentLabelFor(ai) {
  const m = ai?.inputMode || 'standard';
  if (m === 'text') return '仅文字 · 未上传截图';
  if (m === '720p' || m === '480p') return `${m} 截图`;
  return '';
}

function frameCardHTML({ image, time, lang = '', model = '', loading = false, failed = false, send = '' }) {
  const meta = loading
    ? `${icon('sparkles')} AI 正在看这一帧`
    : (failed ? `${icon('frame')} 当前画面` : `${icon('check')} 已解析`);
  return `<div class="frame-card${loading ? ' is-loading' : ''}">
    <div class="frame-card-img">
      <img src="${esc(image || '')}" alt="当前视频帧截图" draggable="false">
      <span class="frame-time">${icon('clock')}${formatTime(time)}</span>
      ${lang ? `<span class="frame-lang">${esc(lang)}</span>` : ''}
    </div>
    <div class="frame-card-meta">
      <span class="fm-left"><span class="fm-label">${meta}</span>${send ? `<span class="fm-send">${esc(send)}</span>` : ''}</span>
      ${model ? `<button class="frame-model" type="button" data-action="open-profile-pop" title="切换模型档案（当前：${esc(model)}）"><span class="frame-model-name">${esc(model)}</span>${icon('chevronDown')}</button>` : ''}
    </div>
  </div>`;
}

function loadingPanelHTML(ai) {
  return `<div class="ai-scroll">
    ${frameCardHTML({ image: ai.image, time: ai.time, lang: ai.subtitle ? '已附字幕参考' : '画面识别', model: ai.model, loading: true, send: sentLabelFor(ai) })}
    <div class="ai-thinking">
      <div class="thinking-head"><span class="thinking-dots"><i></i><i></i><i></i></span><b>AI 正在读这一帧…</b></div>
      <div class="skeleton-block">
        <div class="sk-line w40"></div>
        <div class="sk-line tall"></div>
        <div class="sk-line w86"></div><div class="sk-line w74"></div><div class="sk-line w62"></div>
      </div>
    </div>
  </div>
  <div class="ai-dock"><button class="btn btn-ghost btn-block" type="button" data-action="cancel-analysis"><span>取消解析</span></button></div>`;
}

function errorPanelHTML(ai) {
  const err = ai.error || {};
  const needsSetup = !isSettingsReady(state.settings);
  const raw = err.raw ? `<details><summary>查看错误详情</summary><code>${esc(String(err.raw).slice(0, 1200))}</code></details>` : '';
  return `<div class="ai-scroll">
    ${ai.image ? frameCardHTML({ image: ai.image, time: ai.time, lang: ai.subtitle ? '已附字幕参考' : '画面识别', model: ai.model, failed: true, send: sentLabelFor(ai) }) : ''}
    <div class="error-card">
      <div class="error-head"><span class="error-ic">${icon('alert')}</span><b>这一帧没能解析成功</b></div>
      <p>${esc(err.message || '解析失败，请稍后重试。')}</p>
      ${raw}
      <div class="error-actions">
        <button class="btn btn-primary sm" type="button" data-action="retry">${icon('refresh')}<span>重新解析这一帧</span></button>
        <button class="btn btn-ghost sm" type="button" data-action="open-settings">${icon('settings')}<span>${needsSetup ? '检查模型设置' : '换个模型试试'}</span></button>
      </div>
    </div>
  </div>`;
}

function examLevelClass(level) {
  const t = String(level || '');
  if (/N2|四级/.test(t)) return 'is-a';
  if (/N1|六级/.test(t)) return 'is-b';
  return 'is-c';
}

// 考级模式下的词汇卡（Word + 读音/音标 + 级别 + 词性 + 本句含义 + 考级详解 + 搭配/辨析/例句 + 考点）
function examCardHTML(v, i, languageCode) {
  const lang = languageCode ? ` lang="${esc(languageCode)}"` : '';
  const collocations = Array.isArray(v.collocations) ? v.collocations.filter(Boolean) : [];
  const confusables = Array.isArray(v.confusables) ? v.confusables.filter(Boolean) : [];
  const rows = [];
  if (collocations.length) rows.push(`<div><dt>常用搭配</dt><dd>${collocations.map((x) => esc(x)).join('；')}</dd></div>`);
  if (confusables.length) rows.push(`<div><dt>近义 / 易混</dt><dd>${confusables.map((x) => esc(x)).join('；')}</dd></div>`);
  if (v.example) rows.push(`<div><dt>例句</dt><dd><span${lang}>${esc(v.example)}</span>${v.exampleTranslation ? `<small>${esc(v.exampleTranslation)}</small>` : ''}</dd></div>`);
  const detail = v.detail || v.note || '';
  return `<article class="exam-card">
    <div class="exam-top">
      <div class="exam-head">
        <b class="exam-word"${lang}>${esc(v.word)}</b>
        ${v.reading ? `<span class="exam-reading">${esc(v.reading)}</span>` : ''}
        ${v.level ? `<span class="exam-level ${examLevelClass(v.level)}">${esc(v.level)}</span>` : ''}
        ${v.pos ? `<span class="exam-pos">${esc(v.pos)}</span>` : ''}
      </div>
      <button class="say-btn" type="button" data-say-vocab="${i}" title="朗读这个词" aria-label="朗读 ${esc(v.word)}">${icon('speaker')}</button>
    </div>
    ${v.meaning ? `<p class="exam-meaning">${esc(v.meaning)}</p>` : ''}
    ${detail ? `<p class="exam-detail"><b>考级详解</b>${esc(detail)}</p>` : ''}
    ${rows.length ? `<dl class="exam-meta">${rows.join('')}</dl>` : ''}
    ${v.examTip ? `<p class="exam-tip"><b>考点</b><span>${esc(v.examTip)}</span></p>` : ''}
  </article>`;
}

function renderResultHTML(ai) {
  const a = ai.analysis || normalizeAnalysis(ai.result, state.settings);
  const image = ai.image;
  const langChip = a.language || (a.isFallback ? 'AI 原文' : '画面精读');
  const card = frameCardHTML({ image, time: ai.time, lang: langChip, model: a.model || ai.model, send: sentLabelFor(ai) });
  if (a.isFallback) {
    return `<div class="ai-scroll"><div class="ai-result">
      ${card}
      ${audioBarHTML()}
      <div class="raw-result-note">${icon('info')}<span>模型没有按结构化格式回复，以下是原文：</span></div>
      <div class="raw-result">${esc(a.rawText || '（模型返回了空内容）')}</div>
    </div></div>
    <div class="ai-dock">
      <button class="btn btn-primary" type="button" data-action="generate-note">${icon('noteAdd')}<span>生成笔记</span></button>
      <button class="btn btn-ghost" type="button" data-action="analyze" title="把当前画面重新发给 AI">${icon('refresh')}<span>重试</span></button>
    </div>`;
  }

  const parts = [];
  const examMode = a.study && (a.study.mode === 'n2' || a.study.mode === 'cet') ? a.study.mode : '';
  if (a.scene) {
    parts.push(`<div class="ai-summary"><span class="sum-label">SCENE · 画面情境</span><p>${esc(a.scene)}</p></div>`);
  }

  if (a.dialogue.length) {
    const lines = a.dialogue.map((d, i) => {
      const speaker = d.speaker || `台词 ${String(i + 1).padStart(2, '0')}`;
      return `<article class="line-card">
        <div class="line-top">
          <span class="speaker">${esc(speaker)}</span>
          ${d.original ? `<button class="say-btn" type="button" data-say="${i}" title="朗读原句" aria-label="朗读台词 ${i + 1}">${icon('speaker')}</button>` : ''}
        </div>
        ${d.original ? `<div class="line-orig"${a.languageCode ? ` lang="${esc(a.languageCode)}"` : ''}>${esc(d.original)}</div>` : ''}
        ${d.reading ? `<div class="line-reading">${esc(d.reading)}</div>` : ''}
        ${d.translation ? `<div class="line-trans"><span class="tag">译</span><span>${esc(d.translation)}</span></div>` : ''}
        ${d.note ? `<div class="line-note"><b>语感</b><span>${esc(d.note)}</span></div>` : ''}
      </article>`;
    }).join('');
    parts.push(`<section class="res-section">
      <div class="res-head"><h3>${icon('chat')}台词精读</h3><span class="en">DIALOGUE</span><span class="rule"></span><span class="count">${a.dialogue.length} 句</span></div>
      ${lines}
    </section>`);
  } else {
    const reason = a.noDialogueReason || '画面里没有清晰可读的台词或文字。';
    parts.push(`<div class="no-dialogue" style="margin-top:16px">${icon('frame')}<div><b>画面里没有可读的台词</b><p>${esc(reason)}</p></div></div>`);
  }

  if (a.vocabulary.length) {
    if (examMode) {
      const items = a.vocabulary.map((v, i) => examCardHTML(v, i, a.languageCode)).join('');
      const metaEn = examMode === 'n2' ? 'JLPT N2' : 'CET 4 · 6';
      parts.push(`<section class="res-section exam-section">
        <div class="res-head"><h3>${icon('pen')}考级词汇</h3><span class="en">${metaEn}</span><span class="rule"></span><span class="count">${a.vocabulary.length} 个</span></div>
        ${a.study.summary ? `<p class="exam-summary">${esc(a.study.summary)}</p>` : ''}
        <div class="exam-list">${items}</div>
      </section>`);
    } else {
      const items = a.vocabulary.map((v, i) => `<div class="vocab-item">
        <div class="vocab-top">
          <span class="vocab-word"${a.languageCode ? ` lang="${esc(a.languageCode)}"` : ''}>${esc(v.word)}</span>
          ${v.reading ? `<span class="vocab-reading">${esc(v.reading)}</span>` : ''}
          ${v.pos ? `<span class="vocab-pos">${esc(v.pos)}</span>` : ''}
        </div>
        <button class="say-btn" type="button" data-say-vocab="${i}" title="朗读这个词" aria-label="朗读 ${esc(v.word)}">${icon('speaker')}</button>
        <div class="vocab-meaning">${esc(v.meaning || '（暂无释义）')}</div>
        ${v.note ? `<div class="vocab-note">${esc(v.note)}</div>` : ''}
      </div>`).join('');
      parts.push(`<section class="res-section">
        <div class="res-head"><h3>${icon('pen')}生词与表达</h3><span class="en">VOCABULARY</span><span class="rule"></span><span class="count">${a.vocabulary.length} 个</span></div>
        <div class="vocab-list">${items}</div>
      </section>`);
    }
  }

  if (a.grammar.length) {
    const items = a.grammar.map((g, i) => `<div class="grammar-item">
      <div class="grammar-point"><i>${String(i + 1).padStart(2, '0')}</i><span>${esc(g.point)}</span></div>
      ${g.explanation ? `<div class="grammar-exp">${esc(g.explanation)}</div>` : ''}
    </div>`).join('');
    parts.push(`<section class="res-section">
      <div class="res-head"><h3>${icon('book')}语法与语感</h3><span class="en">GRAMMAR</span><span class="rule"></span><span class="count">${a.grammar.length} 点</span></div>
      <div class="grammar-list">${items}</div>
    </section>`);
  }

  if (a.culture) {
    parts.push(`<section class="res-section">
      <div class="res-head"><h3>${icon('book')}语境与文化</h3><span class="en">CULTURE</span><span class="rule"></span></div>
      <div class="culture-card">${icon('info')}<p>${esc(a.culture)}</p></div>
    </section>`);
  }

  if (a.takeaway) {
    parts.push(`<div class="takeaway">${icon('spark')}<div><b>记住这一句</b><p>${esc(a.takeaway)}</p></div></div>`);
  }

  return `<div class="ai-scroll"><div class="ai-result">${card}${audioBarHTML()}${parts.join('')}</div></div>
  <div class="ai-dock">
    <button class="btn btn-primary" type="button" data-action="generate-note" title="把截图与 AI 讲解一起收进笔记">${icon('noteAdd')}<span>生成笔记</span></button>
    <button class="btn btn-ghost" type="button" data-action="analyze" title="把当前画面重新发给 AI">${icon('refresh')}<span>重新解析</span></button>
  </div>`;
}

function updateAnalyzeButton() {
  const btn = $('#btn-analyze');
  if (!btn) return;
  const loading = state.ai.status === 'loading';
  btn.disabled = loading;
  btn.classList.toggle('is-busy', loading);
  btn.classList.toggle('is-done', state.ai.status === 'done');
  btn.classList.toggle('is-active', state.tab === 'ai');
  // Dock 解析球：解析中把当前帧缩略图铺进圆球，外周是环形进度
  if (loading && state.ai.image) btn.style.setProperty('--frame', `url("${state.ai.image}")`);
  else btn.style.removeProperty('--frame');
  const label = $('#btn-analyze-label');
  if (label) label.textContent = loading ? '解析中…' : 'AI 解析本帧';
}

function renderAIPanel() {
  const host = $('#ai-panel');
  if (!host) return;
  const ai = state.ai;
  let html;
  if (ai.status === 'loading') html = loadingPanelHTML(ai);
  else if (ai.status === 'error') html = errorPanelHTML(ai);
  else if (ai.status === 'done') html = renderResultHTML(ai);
  else html = idlePanelHTML();
  host.innerHTML = html;
  const tabBtn = $('#tab-btn-ai');
  if (tabBtn) tabBtn.classList.toggle('is-loading', ai.status === 'loading');
  const dot = $('#tab-ai-dot');
  if (dot) dot.hidden = !(ai.status === 'done' && state.tab !== 'ai');
  updateAnalyzeButton();
}

function cancelAnalysis({ silent = false } = {}) {
  resetAudioFrame();
  const wasLoading = state.ai.status === 'loading';
  state.ai.seq += 1;
  state.ai.controller?.abort();
  state.ai = {
    status: 'idle', seq: state.ai.seq, controller: null, image: '', time: 0, subtitle: '', cueIndex: -1, mode: 'general',
    inputMode: 'standard', fellBack: false, result: null, analysis: null, error: null, model: '', provider: '', videoKey: '', videoName: '',
    profileId: '', signature: '', lexSig: '', builtinEnabled: true,
  };
  renderAIPanel();
  if (wasLoading && !silent) toast('已取消解析', { type: 'info', duration: 2000 });
}

// 纯文字模式附带的前后各 1 句上下文（只帮助理解语境，不当作当前帧台词）
function buildNeighborCueContext(cues, idx) {
  if (!Array.isArray(cues) || idx < 0 || !cues[idx]) return '';
  const lines = [];
  if (cues[idx - 1]?.text) lines.push(`上一句：${cues[idx - 1].text}`);
  if (cues[idx + 1]?.text) lines.push(`下一句：${cues[idx + 1].text}`);
  return lines.join('\n');
}

function decodeImageDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片解码失败'));
    img.src = dataUrl;
  });
}

// 把标准截图缩小成要发送的省流截图（本地截图与笔记附图不经过这里）
async function downscaleFrameDataUrl(dataUrl, width, height) {
  const img = await decodeImageDataUrl(dataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', 0.9);
}

async function runAnalysis() {
  if (state.view !== 'workspace' || !state.video) {
    toast('先打开一个视频，停在想看懂的画面', { type: 'info' });
    return;
  }
  if (!isSettingsReady(state.settings)) {
    switchTab('ai');
    renderAIPanel();
    toast('先完成模型设置（API Key 与视觉模型），再让 AI 解析画面', { type: 'info', duration: 3800 });
    openSettings();
    return;
  }
  if (state.ai.status === 'loading') {
    toast('AI 正在解析这一帧，稍等片刻…', { type: 'info', duration: 2200 });
    return;
  }

  resetAudioFrame();

  player.pause();
  let frame;
  try {
    await player.nextFrame();
    // 如果当前是 PGS 等位图字幕且处于显示状态，把它一起合成进截图，视觉模型就能读到字幕
    const overlay = (state.bitmapSub && state.subsEnabled && bitmapOverlay)
      ? (ctx, w, h) => {
          bitmapOverlay.update(player.getTime());
          bitmapOverlay.drawInto(ctx, w, h);
        }
      : null;
    // 本地截图、界面预览与笔记附图始终用标准 1600 截图；省 Token 只影响发给 AI 的那一份（sendImage）
    frame = await player.captureFrame({ maxWidth: FRAME_MAX_EDGE, overlay });
  } catch (err) {
    const seq = ++state.ai.seq;
    switchTab('ai');
    state.ai = {
      status: 'error', seq, controller: null, image: '', time: player.getTime() || 0, subtitle: '', cueIndex: -1, mode: normalizeStudyMode(state.settings.mode),
      inputMode: 'standard', fellBack: false, result: null, analysis: null, error: { message: err?.message || '截图失败，请稍后重试', raw: '', status: 0 },
      model: state.settings.model, provider: state.settings.provider, videoKey: state.video.key, videoName: state.video.name,
      profileId: activeProfileId(), signature: profileSignature(state.settings),
    };
    renderAIPanel();
    return;
  }

  const cueIdx = findActiveCueIndex(state.cues, frame.time, state.subOffset);
  const cue = cueIdx >= 0 ? state.cues[cueIdx] : null;
  const subtitleText = cue ? cue.text : '';
  const requestedTokenMode = normalizeTokenMode(state.settings.tokenMode);
  let inputMode = requestedTokenMode;
  let sendImage = frame.dataUrl;
  let sendContext = '';
  let fellBack = false;
  if (inputMode === 'text') {
    if (subtitleText) {
      // 纯文字：不上传截图，只发当前台词文本 + 前后各 1 句上下文
      sendImage = '';
      sendContext = buildNeighborCueContext(state.cues, cueIdx);
    } else {
      // 纯文字仅限已有文本字幕；烧录字幕 / PGS 位图字幕 / 没有台词 → 自动回退标准截图
      inputMode = 'standard';
      fellBack = true;
    }
  } else if (inputMode === '720p' || inputMode === '480p') {
    try {
      const size = computeShotSize(frame.width, frame.height, inputMode, FRAME_MAX_EDGE);
      if (size.scaled) sendImage = await downscaleFrameDataUrl(frame.dataUrl, size.width, size.height);
    } catch {
      sendImage = frame.dataUrl;
      inputMode = 'standard';
    }
  }
  // 请求快照：加载中切换模型档案不会打断本次请求，本次请求仍使用发起时的档案与偏好
  const reqSettings = state.settings;
  const seq = ++state.ai.seq;
  const ctrl = new AbortController();
  const model = reqSettings.model;
  const reqProfileId = activeProfileId();
  const reqSignature = profileSignature(reqSettings);
  state.ai = {
    status: 'loading', seq, controller: ctrl, image: frame.dataUrl, time: frame.time || player.getTime(), subtitle: subtitleText,
    cueIndex: cueIdx, mode: normalizeStudyMode(reqSettings.mode), inputMode, fellBack, result: null, analysis: null, error: null, model, provider: reqSettings.provider,
    videoKey: state.video.key, videoName: state.video.name, profileId: reqProfileId, signature: reqSignature,
    lexSig: '', builtinEnabled: true,
  };
  switchTab('ai');
  renderAIPanel();
  if (fellBack) toast('当前帧没有文本字幕，不符合规则，已改用标准截图', { type: 'info', duration: 3600 });

  // 自定义词库命中：只读取绑定到当前学习模式的词库，语言不匹配时也按用户请求的模式收集（客户端负责）
  let customHits = [];
  const reqBuiltinEnabled = lexiconPrefs.builtinEnabled !== false;
  let lexSig = lexiconSignature([], reqBuiltinEnabled);
  try {
    const rawList = await dbGetAllLexicons();
    const lexicons = (Array.isArray(rawList) ? rawList : []).map(normalizeLexiconRecord).filter(Boolean)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    lexiconItems = lexicons;
    customHits = sanitizeCustomHits(collectCustomHits(lexicons, reqSettings.mode, subtitleText));
    lexSig = lexiconSignature(lexicons, reqBuiltinEnabled);
  } catch {
    customHits = [];
  }
  if (seq !== state.ai.seq) return;
  // 词库 / 内置开关签名记到本次加载状态上：改词库绑定或屏蔽内置词表后，Dock 解析球的同帧缓存会失效
  state.ai.lexSig = lexSig;
  state.ai.builtinEnabled = reqBuiltinEnabled;

  try {
    const resp = await requestAnalysis(reqSettings, {
      image: sendImage, subtitle: subtitleText, context: sendContext, customHits, builtinEnabled: reqBuiltinEnabled,
    }, ctrl.signal);
    if (seq !== state.ai.seq) return;
    const analysis = normalizeAnalysis(resp, reqSettings);
    state.ai = {
      ...state.ai, status: 'done', controller: null, result: resp, analysis, error: null,
      model: resp.model || model,
    };
    renderAIPanel();
    toast(resp.parsedOk ? 'AI 解析完成，可以生成笔记了' : '模型返回了原文，仍可生成笔记后整理', {
      type: resp.parsedOk ? 'success' : 'info',
      action: { label: '生成笔记', onClick: () => generateNoteFromAI() },
    });
  } catch (err) {
    if (seq !== state.ai.seq) return;
    if (err?.name === 'AbortError') return;
    const message = friendlyAIError(err, reqSettings);
    const raw = [err?.detail ? String(err.detail) : '', err?.status ? `HTTP ${err.status}` : ''].filter(Boolean).join('\n');
    state.ai = {
      ...state.ai, status: 'error', controller: null,
      error: { message, raw, status: Number(err?.status) || 0 },
    };
    renderAIPanel();
  }
}

function speakWithFeedback(text, languageCode, btn) {
  if (!text) return;
  const ok = speakText(text, languageCode || '');
  if (!ok) { toast('当前浏览器没有可用的语音朗读', { type: 'info' }); return; }
  $$('.say-btn.is-speaking').forEach((b) => b.classList.remove('is-speaking'));
  if (btn) {
    btn.classList.add('is-speaking');
    clearTimeout(speakTimer);
    speakTimer = setTimeout(() => btn.classList.remove('is-speaking'), 3800);
  }
}

async function generateNoteFromAI() {
  if (state.ai.status !== 'done' || !state.ai.analysis) {
    toast('先让 AI 解析当前画面，再生成笔记', { type: 'info' });
    return;
  }
  if (state.creatingNote) return;
  if (!state.ai.image) {
    toast('找不到这一帧的截图，请重新解析后再试', { type: 'error' });
    return;
  }
  state.creatingNote = true;
  try {
    const a = state.ai.analysis;
    const time = Number(state.ai.time) || 0;
    const videoKey = state.ai.videoKey || state.video?.key || '';
    const videoName = state.ai.videoName || state.video?.name || '本地视频';
    const content = analysisToMarkdown(a, { videoName, time });
    const title = deriveNoteTitle(a, formatTime(time));
    const tags = buildInitialTags(a);
    // 角色原声：按设置自动截取并随笔记保存；关闭自动保存时，只有手动「存入笔记 / 记下原声」的片段才会带上
    let audioClips = [];
    try {
      const st = ensureAudioState();
      if (audioPrefs.autoSaveToNotes) {
        if (!st.clip && isAudioCaptureSupported()) toast('正在截取本帧原声，请稍候…', { type: 'info', duration: 2200 });
        const clip = await ensureFrameClip();
        if (clip) audioClips = [toNoteClip(clip)];
        st.attachNext = false;
      } else if (st.attachNext && st.clip) {
        audioClips = [toNoteClip(st.clip)];
        st.attachNext = false;
      }
    } catch (err) {
      toast(`本帧原声未能保存：${err?.message || err}`, { type: 'warn', duration: 3800 });
    }
    await notes.createFromAnalysis({
      title, content, tags, baseImage: state.ai.image, time, videoKey, videoName, analysis: a, audioClips,
      category: state.video?.folderName || '',
    });
    switchTab('notes');
    toast(audioClips.length ? '已生成图影笔记（含本帧角色原声）' : '已生成图影笔记，截图、讲解和批注都可以继续改', { type: 'success' });
  } catch (err) {
    toast(`生成笔记失败：${err.message}`, { type: 'error' });
  } finally {
    state.creatingNote = false;
  }
}

// ============================================================
// 事件绑定
// ============================================================
function updateNoteCount() {
  const n = notes?.notes?.length || 0;
  const el = $('#tab-notes-count');
  if (el) {
    el.textContent = String(n);
    el.classList.toggle('is-zero', n === 0);
  }
  const badge = $('#dock-notes-count');
  if (badge) {
    badge.textContent = String(n);
    badge.hidden = n === 0;
  }
  // 词表模式（知识库）下：笔记新增 / 保存 / 删除 / 导入后重算橙色命中词与「相关笔记」列表
  if (state.appMode === 'lexicon' && vocabView) {
    vocabView.setData({
      entries: vocabView.entries, sections: vocabView.sections,
      hitIndex: buildNoteHitIndex(notes?.notes || []), builtinEnabled: vocabView.builtinEnabled,
    });
  }
  if (notesLoaded) {
    ensureStudyLogSeeded();
    studyCalendar?.setData(notes?.notes || [], studyLog);
    if (state.appMode === 'notes' && notesView) refreshNotesScreen();
    syncAchievements({ toastNew: achievementsReady });
  }
}

function isAnyModalOpen() {
  if (state.appMode === 'lexicon' || state.appMode === 'notes') return true; // 词表 / 笔记模式下不接受拖拽上传视频 / 字幕
  return ['#modal-confirm', '#modal-note', '#modal-settings', '#modal-help', '#modal-audio', '#modal-calendar', '#modal-obsidian', '#modal-achievements', '#profile-pop', '#modal-lexicon'].some((sel) => {
    const el = $(sel);
    return el && !el.classList.contains('hidden');
  });
}

function bindDragAndDrop() {
  let depth = 0;
  const hasFiles = (ev) => Array.from(ev.dataTransfer?.types || []).includes('Files');
  const hide = () => { depth = 0; document.body.classList.remove('is-dragging'); };
  window.addEventListener('dragenter', (ev) => {
    if (!hasFiles(ev) || isAnyModalOpen()) return;
    ev.preventDefault();
    depth += 1;
    document.body.classList.add('is-dragging');
  });
  window.addEventListener('dragover', (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = isAnyModalOpen() ? 'none' : 'copy';
  });
  window.addEventListener('dragleave', (ev) => {
    if (!hasFiles(ev)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) document.body.classList.remove('is-dragging');
  });
  window.addEventListener('drop', (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    hide();
    if (isAnyModalOpen()) return;
    const files = ev.dataTransfer?.files;
    if (files?.length) handleDroppedFiles(files);
  });
}

function bindEvents() {
  // 鼠标点过按钮后释放焦点：之后按空格仍是播放/暂停，而不是再次触发刚才那个按钮。
  // 用键盘（Tab + Enter/Space）激活按钮时 click 的 detail 为 0，焦点会保留，不影响键盘操作。
  document.addEventListener('click', (ev) => {
    if (ev.detail > 0 && ev.target instanceof Element) {
      const btn = ev.target.closest('button');
      if (btn && btn === document.activeElement) btn.blur();
    }
  });

  // ---- 顶栏 / 首页 ----
  $('#brand-home')?.addEventListener('click', () => {
    if (state.view === 'workspace') goHome();
    else $('#landing')?.scrollTo({ top: 0, behavior: 'smooth' });
  });
  $('#btn-ws-back')?.addEventListener('click', () => goHome());
  $('#rail-library')?.addEventListener('click', () => goHome());
  $('#rail-help')?.addEventListener('click', openHelp);
  $('#rail-settings')?.addEventListener('click', openSettings);
  $('#btn-more')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const menu = $('#more-menu');
    setMoreMenu(!menu?.classList.contains('is-open'));
  });
  $('#btn-help')?.addEventListener('click', () => { closeMoreMenu(); openHelp(); });
  $('#btn-settings-top')?.addEventListener('click', () => { closeMoreMenu(); openSettings(); });
  $('#btn-open-video-top')?.addEventListener('click', () => { closeMoreMenu(); handleOpenVideoAction(); });
  $('#btn-open-video')?.addEventListener('click', handleOpenVideoAction);
  $('#dropzone')?.addEventListener('click', pickVideoFiles);
  // 点「更多」面板以外的地方收起菜单
  document.addEventListener('click', (ev) => {
    if (!$('#more-menu')?.classList.contains('is-open')) return;
    if (ev.target instanceof Element && (ev.target.closest('#more-menu') || ev.target.closest('#btn-more'))) return;
    closeMoreMenu();
  });

  // ---- Android 文件夹库 ----
  $('#btn-choose-video-folder')?.addEventListener('click', () => chooseVideoFolder());
  $('#btn-choose-notes-folder')?.addEventListener('click', () => chooseNotesFolder());
  $('#btn-rescan-folder')?.addEventListener('click', () => {
    if (!state.native.library.hasVideoFolder) { chooseVideoFolder(); return; }
    if (!state.native.library.scanning) { handleLibraryScanning(); rescanVideoFolder(); }
  });
  $('#native-library')?.addEventListener('click', (ev) => {
    const act = ev.target.closest('[data-lib-action]')?.dataset.libAction;
    if (act === 'choose-video') { chooseVideoFolder(); return; }
    if (act === 'choose-notes') { chooseNotesFolder(); return; }
    if (act === 'rescan') { handleLibraryScanning(); rescanVideoFolder(); return; }
    const row = ev.target.closest('[data-lib-video]');
    if (row) openLibraryVideo(row.dataset.libVideo);
  });
  $('#notes-folder-bar')?.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-lib-action="choose-notes"]')) chooseNotesFolder();
  });
  $('#btn-demo')?.addEventListener('click', () => openDemo({ autoplay: true }));
  $('#input-video')?.addEventListener('change', (ev) => {
    const files = Array.from(ev.target.files || []);
    ev.target.value = '';
    handleFileList(files);
  });
  $('#btn-open-folder')?.addEventListener('click', pickVideoFolder);
  $('#input-video-folder')?.addEventListener('change', (ev) => {
    const files = Array.from(ev.target.files || []);
    ev.target.value = '';
    handleFileList(files, { fromFolder: true });
  });
  $('#input-subs')?.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (file) await applySubtitleFile(file);
  });

  // ---- 最近观看 ----
  $('#recent-list')?.addEventListener('click', (ev) => {
    const card = ev.target.closest('[data-recent-key]');
    if (!card) return;
    const key = card.dataset.recentKey;
    if (ev.target.closest('[data-action="remove-recent"]')) { removeRecent(key); return; }
    if (ev.target.closest('[data-action="open-recent"]')) resumeRecentEntry(key);
  });
  $('#btn-clear-recent')?.addEventListener('click', async () => {
    if (!state.recent.length) return;
    const ok = await confirmDialog({
      title: '清空最近观看？',
      message: '会移除所有最近观看记录和续播进度，不会影响你的笔记和模型设置。',
      confirmText: '清空记录', cancelText: '保留', danger: true,
    });
    if (!ok) return;
    clearRecent();
    toast('已清空最近观看记录', { type: 'info', duration: 2200 });
  });

  // ---- 标签页 ----
  $$('.study-tab').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  $('.study-tabs')?.addEventListener('keydown', (ev) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) return;
    const tabs = $$('.study-tab');
    const cur = tabs.findIndex((b) => b.classList.contains('active'));
    if (cur < 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    let next = cur;
    if (ev.key === 'ArrowLeft') next = (cur - 1 + tabs.length) % tabs.length;
    else if (ev.key === 'ArrowRight') next = (cur + 1) % tabs.length;
    else if (ev.key === 'Home') next = 0;
    else if (ev.key === 'End') next = tabs.length - 1;
    switchTab(tabs[next].dataset.tab);
    tabs[next].focus();
  });

  // ---- 字幕面板 ----
  $('#btn-pick-subs-empty')?.addEventListener('click', () => { const i = $('#input-subs'); if (i) { i.value = ''; i.click(); } });
  $('#btn-change-subs')?.addEventListener('click', () => { const i = $('#input-subs'); if (i) { i.value = ''; i.click(); } });
  $('#subs-source-select')?.addEventListener('change', (ev) => {
    const val = String(ev.target.value || '');
    if (val === 'external' || val.startsWith('external:')) {
      const idx = val === 'external' ? 0 : Number(val.slice('external:'.length));
      const list = state.externalSubs.length ? state.externalSubs : (state.externalSub ? [state.externalSub] : []);
      const sub = list[idx];
      if (!sub) return;
      cancelEmbeddedExtraction();
      if (applySubtitleText(sub.text, sub.name, { silent: true, origin: { kind: 'external', externalIndex: idx } })) {
        toast(`已切换到外挂字幕：${sub.name}`, { type: 'info', duration: 2400 });
      }
    } else if (val.startsWith('embedded:')) {
      selectEmbeddedTrack(val.slice('embedded:'.length));
    }
  });
  $('#subs-embedded')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-embedded-track]');
    if (btn) selectEmbeddedTrack(btn.dataset.embeddedTrack);
  });
  $('#btn-subs-enabled')?.addEventListener('click', toggleSubtitles);
  $('#btn-toggle-subs')?.addEventListener('click', toggleSubtitles);
  $('#subs-offset-minus')?.addEventListener('click', () => shiftSubOffset(-0.5));
  $('#subs-offset-plus')?.addEventListener('click', () => shiftSubOffset(0.5));
  $('#subs-offset')?.addEventListener('click', resetSubOffset);
  const subSearch = $('#subs-search');
  subSearch?.addEventListener('input', () => {
    state.subQuery = subSearch.value;
    renderCueList();
    const host = $('#subs-list');
    if (host) host.scrollTop = 0;
    updateCueActiveClasses();
  });
  $('#subs-list')?.addEventListener('click', (ev) => {
    const row = ev.target.closest('[data-cue-index]');
    if (row) jumpToCue(Number(row.dataset.cueIndex));
  });

  // ---- 播放器主按钮 / Dock / AI 面板 ----
  $('#btn-analyze')?.addEventListener('click', () => {
    if (isSheetLayout()) handleDockAnalyze();
    else runAnalysis();
  });
  $('#dock-subs')?.addEventListener('click', () => switchTab('subs'));
  $('#dock-notes')?.addEventListener('click', () => switchTab('notes'));
  $('#dock-library')?.addEventListener('click', () => goHome());
  $('#dock-settings')?.addEventListener('click', () => openSettings());
  $('#btn-mini-expand')?.addEventListener('click', () => setSheet(0));
  bindSheetGestures();
  // 软键盘弹出（视觉视口明显变矮）时收起 Dock
  const vv = window.visualViewport;
  if (vv) {
    const onVv = () => document.documentElement.classList.toggle('kb-open', vv.height < window.innerHeight * 0.72);
    vv.addEventListener('resize', onVv);
    onVv();
  }
  $('#ai-panel')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-action], [data-say], [data-say-vocab]');
    if (!btn) return;
    if (btn.hasAttribute('data-say')) {
      const d = state.ai.analysis?.dialogue?.[Number(btn.dataset.say)];
      if (d) speakWithFeedback(d.original || d.translation, state.ai.analysis?.languageCode, btn);
      return;
    }
    if (btn.hasAttribute('data-say-vocab')) {
      const v = state.ai.analysis?.vocabulary?.[Number(btn.dataset.sayVocab)];
      if (v) speakWithFeedback(v.word, state.ai.analysis?.languageCode, btn);
      return;
    }
    const action = btn.dataset.action;
    if (action === 'open-settings') openSettings();
    else if (action === 'open-profile-pop') openProfilePop();
    else if (action === 'analyze' || action === 'retry') { if (state.ai.status !== 'loading') runAnalysis(); }
    else if (action === 'cancel-analysis') cancelAnalysis();
    else if (action === 'generate-note') generateNoteFromAI();
    else if (action === 'audio-loop') toggleAudioLoopForBar();
    else if (action === 'audio-range') openAudioPanel();
    else if (action === 'audio-save') saveAudioToNoteManual();
    else if (action === 'close-note') return;
  });

  // ---- 原声偏好（设置弹窗） ----
  $('#audio-pref-autosave')?.addEventListener('click', () => toggleAudioPref('autosave'));
  $('#audio-pref-autotrim')?.addEventListener('click', () => toggleAudioPref('autotrim'));
  $('#audio-pref-quality')?.addEventListener('change', (ev) => setAudioQuality(ev.target.value));
  $('#classify-pref-autofolder')?.addEventListener('click', () => toggleClassifyAutoFolder());

  // ---- 原声选区 / 截取面板 ----
  $('#modal-audio')?.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-close="audio"]')) { closeAudioPanel(); return; }
    const act = ev.target.closest('[data-audio-action]')?.dataset.audioAction;
    if (act === 'clip-preview') toggleClipPreview();
    else if (act === 'recapture') runAudioCapture();
  });
  $('#modal-audio')?.addEventListener('mousedown', (ev) => { if (ev.target === ev.currentTarget) closeAudioPanel(); });
  $('#audio-start')?.addEventListener('input', (ev) => setAudioPanelRange('start', ev.target.value));
  $('#audio-end')?.addEventListener('input', (ev) => setAudioPanelRange('end', ev.target.value));
  $('#audio-reset-range')?.addEventListener('click', resetAudioPanelRange);
  $('#audio-preview')?.addEventListener('click', toggleAudioPanelPreview);
  $('#audio-capture')?.addEventListener('click', runAudioCapture);

  // ---- 设置弹窗 ----
  $('#set-provider')?.addEventListener('change', (ev) => {
    applyProviderPreset(ev.target.value, { clearKey: true });
    resetTestUI();
  });
  $('#set-protocol')?.addEventListener('change', () => { updateSettingsMeta(); resetTestUI(); });
  $('#set-mode')?.addEventListener('change', renderLexiconEntryMeta);
  $('#builtin-lexicon-toggle')?.addEventListener('click', toggleBuiltinLexicons);
  $('#btn-open-lexicon')?.addEventListener('click', () => { openLexiconModal(); });
  // 底部任务栏：视频模式 / 词表模式（纯图标）
  $('#task-bar')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-app-mode]');
    if (btn) setAppMode(btn.dataset.appMode);
  });
  // 模型档案条：切换 / 新建 / 重命名 / 复制 / 删除
  $('#profile-strip')?.addEventListener('click', (ev) => {
    const actEl = ev.target.closest('[data-profile-action]');
    if (actEl) {
      const act = actEl.dataset.profileAction;
      if (act === 'new') createProfileDraft();
      else if (act === 'rename') startProfileRename();
      else if (act === 'duplicate') duplicateProfileDraft();
      else if (act === 'delete') deleteProfileDraft();
      return;
    }
    const pill = ev.target.closest('[data-profile-id]');
    if (pill) switchDraftProfile(pill.dataset.profileId);
  });
  $('#profile-rename-form')?.addEventListener('submit', (ev) => { ev.preventDefault(); submitProfileRename(); });
  $('#profile-rename-cancel')?.addEventListener('click', (ev) => { ev.preventDefault(); hideProfileRename(); });
  $('#profile-rename-input')?.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    ev.preventDefault();
    ev.stopPropagation();
    hideProfileRename();
  });
  $('#btn-toggle-key')?.addEventListener('click', () => {
    const input = $('#set-apikey');
    const btn = $('#btn-toggle-key');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.innerHTML = icon(show ? 'eyeOff' : 'eye');
    btn.setAttribute('aria-pressed', String(show));
    input.focus({ preventScroll: true });
  });
  $('#btn-test-ai')?.addEventListener('click', handleTestConnection);
  $('#btn-save-settings')?.addEventListener('click', saveSettingsFromForm);
  $$('[data-close="settings"]').forEach((el) => el.addEventListener('click', closeSettings));
  $('#modal-settings')?.addEventListener('mousedown', (ev) => { if (ev.target === ev.currentTarget) closeSettings(); });
  $('#modal-settings')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); saveSettingsFromForm(); }
  });

  // ---- 快速切换模型档案浮层 ----
  $('#profile-pop')?.addEventListener('click', (ev) => {
    const item = ev.target.closest('[data-pop-profile]');
    if (item) { quickSwitchProfile(item.dataset.popProfile); return; }
    if (ev.target.closest('[data-pop-action="manage"]')) { closeProfilePop(); openSettings(); return; }
    if (ev.target.closest('[data-close="profile-pop"]')) closeProfilePop();
  });
  $('#profile-pop')?.addEventListener('mousedown', (ev) => { if (ev.target === ev.currentTarget) closeProfilePop(); });

  // ---- 自定义词库管理 ----
  $('#btn-lexicon-import')?.addEventListener('click', () => {
    const input = $('#input-lexicon-file');
    if (!input) return;
    input.value = '';
    input.click();
  });
  $('#input-lexicon-file')?.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (file) await importLexiconFile(file);
  });
  $('#modal-lexicon')?.addEventListener('click', (ev) => {
    const tplBtn = ev.target.closest('[data-lexicon-template]');
    if (tplBtn) {
      const format = String(tplBtn.dataset.lexiconTemplate || '');
      const mime = LEXICON_TEMPLATE_MIME[format];
      if (!mime) return;
      const filename = `framelingo-lexicon-template.${format}`;
      if (downloadText(filename, lexiconTemplate(format), mime)) {
        toast(`已下载 ${format.toUpperCase()} 模板：${filename}`, { type: 'success', duration: 2800 });
      }
      return;
    }
    if (ev.target.closest('[data-close="lexicon"]')) closeLexiconModal();
  });
  $('#modal-lexicon')?.addEventListener('mousedown', (ev) => { if (ev.target === ev.currentTarget) closeLexiconModal(); });
  $('#lexicon-list')?.addEventListener('click', async (ev) => {
    const card = ev.target.closest('[data-lexicon-id]');
    if (!card) return;
    const id = card.dataset.lexiconId;
    const actEl = ev.target.closest('[data-lexicon-action]');
    const act = actEl?.dataset.lexiconAction || '';
    if (act === 'rename') { lexiconRenameId = id; renderLexiconList(); return; }
    if (act === 'rename-cancel') { lexiconRenameId = ''; renderLexiconList(); return; }
    if (act === 'delete') await deleteLexiconById(id);
  });
  $('#lexicon-list')?.addEventListener('change', (ev) => {
    const cb = ev.target.closest('input[data-lexicon-mode]');
    if (!cb) return;
    const card = cb.closest('[data-lexicon-id]');
    if (!card) return;
    toggleLexiconMode(card.dataset.lexiconId, cb.dataset.lexiconMode, cb.checked);
  });
  $('#lexicon-list')?.addEventListener('submit', async (ev) => {
    const form = ev.target.closest('[data-lexicon-rename-form]');
    if (!form) return;
    ev.preventDefault();
    const card = form.closest('[data-lexicon-id]');
    if (!card) return;
    await submitLexiconRename(card.dataset.lexiconId, form.querySelector('.lexicon-rename-input'));
  });
  $('#lexicon-list')?.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    if (!(ev.target instanceof Element) || !ev.target.closest('.lexicon-rename-input')) return;
    ev.preventDefault();
    ev.stopPropagation();
    lexiconRenameId = '';
    renderLexiconList();
  });

  // ---- 指南弹窗 ----
  $$('[data-close="help"]').forEach((el) => el.addEventListener('click', closeHelp));
  $('#modal-help')?.addEventListener('mousedown', (ev) => { if (ev.target === ev.currentTarget) closeHelp(); });
  // ---- 成就面板 ----
  $('#btn-notes-calendar')?.addEventListener('click', () => openStudyCalendar());
  $('#nv-calendar-btn')?.addEventListener('click', () => openStudyCalendar());
  $('#btn-notes-obsidian')?.addEventListener('click', () => openObsidianModal());
  $('#nv-obsidian-btn')?.addEventListener('click', () => openObsidianModal());
  $('#modal-obsidian')?.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-close="obsidian"]') && !obsidianBusy) closeObsidianModal();
  });
  $('#modal-obsidian')?.addEventListener('mousedown', (ev) => { if (ev.target === ev.currentTarget && !obsidianBusy) closeObsidianModal(); });
  $('#obs-pick-folder')?.addEventListener('click', () => pickObsidianTarget());
  $('#obs-import-btn')?.addEventListener('click', () => runObsidianImport());
  $('#obs-zip-btn')?.addEventListener('click', () => runObsidianZip());
  $('#obs-clean-btn')?.addEventListener('click', () => runObsidianCleanup());
  $('#obs-include-assets')?.addEventListener('change', (ev) => {
    obsidianWithAssets = Boolean(ev.target.checked);
    saveObsidianPrefs();
    updateObsidianContentUI();
  });
  $('#obs-force-full')?.addEventListener('change', (ev) => {
    obsidianForceFull = Boolean(ev.target.checked);
    updateObsidianContentUI();
  });

  $('#modal-achievements')?.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-close="achievements"]')) closeAchievements();
  });
  $('#modal-achievements')?.addEventListener('mousedown', (ev) => { if (ev.target === ev.currentTarget) closeAchievements(); });

  // ---- 拖拽 & 页面生命周期 ----
  bindDragAndDrop();
  window.addEventListener('pagehide', saveCurrentProgressNow);
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveCurrentProgressNow(); });

  // ---- 全局快捷键 ----
  document.addEventListener('keydown', onGlobalKeydown);
}

function onGlobalKeydown(ev) {
  const confirmOpen = !$('#modal-confirm')?.classList.contains('hidden');
  if (confirmOpen) return;

  if (notes.isEditorOpen()) {
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && ev.key.toLowerCase() === 's') {
      ev.preventDefault();
      notes.saveEditor();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      notes.requestCloseEditor();
    }
    return;
  }

  if (ev.key === 'Escape' && player?.isVolumePopOpen?.()) {
    ev.preventDefault();
    player.closeVolumePop();
    return;
  }

  const audioModalOpen = $('#modal-audio') && !$('#modal-audio').classList.contains('hidden');
  if (audioModalOpen) {
    if (ev.key === 'Escape') { ev.preventDefault(); closeAudioPanel(); }
    return;
  }
  const obsidianOpen = isObsidianModalOpen();
  if (obsidianOpen) {
    if (ev.key === 'Escape') { ev.preventDefault(); if (!obsidianBusy) closeObsidianModal(); }
    return;
  }
  const calendarModalOpen = $('#modal-calendar') && !$('#modal-calendar').classList.contains('hidden');
  if (calendarModalOpen) {
    if (ev.key === 'Escape') { ev.preventDefault(); closeStudyCalendar(); }
    return;
  }
  const achModalOpen = $('#modal-achievements') && !$('#modal-achievements').classList.contains('hidden');
  if (achModalOpen) {
    if (ev.key === 'Escape') { ev.preventDefault(); closeAchievements(); }
    return;
  }
  const lexiconOpen = $('#modal-lexicon') && !$('#modal-lexicon').classList.contains('hidden');
  if (lexiconOpen) {
    if (ev.key === 'Escape') { ev.preventDefault(); closeLexiconModal(); }
    return;
  }
  const profilePopOpen = $('#profile-pop') && !$('#profile-pop').classList.contains('hidden');
  if (profilePopOpen) {
    if (ev.key === 'Escape') { ev.preventDefault(); closeProfilePop(); }
    return;
  }
  // 词表模式 / 笔记模式：Esc 先关内部浮层；其余视频快捷键一律不穿透（必须在通用 Esc 处理之前）
  if (state.appMode === 'lexicon') {
    if (ev.key === 'Escape') {
      if (vocabView?.isSearchOpen()) { ev.preventDefault(); vocabView.closeSearch(); }
      else if (vocabView?.isNotesOpen()) { ev.preventDefault(); vocabView.closeNotes(); }
    }
    return;
  }
  if (state.appMode === 'notes') return;
  const settingsOpen = !$('#modal-settings')?.classList.contains('hidden');
  const helpOpen = !$('#modal-help')?.classList.contains('hidden');
  if (ev.key === 'Escape') {
    if (settingsOpen) {
      ev.preventDefault();
      if (!$('#profile-rename-form')?.classList.contains('hidden')) hideProfileRename();
      else closeSettings();
    }
    else if (helpOpen) { ev.preventDefault(); closeHelp(); }
    else if ($('#more-menu')?.classList.contains('is-open')) { ev.preventDefault(); closeMoreMenu(); }
    return;
  }
  if (settingsOpen || helpOpen) return;

  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
  if (ev.key === 'F1' || ev.key === '?') {
    ev.preventDefault();
    if (helpOpen) closeHelp(); else openHelp();
    return;
  }
  if (state.view !== 'workspace' || !state.video) return;

  const t = ev.target;
  if (t instanceof Element && t.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) return;
  const onControl = t instanceof Element && t.closest('button, a, [role="button"], [role="tab"], [role="slider"]');
  if (onControl && (ev.key === ' ' || ev.key === 'Enter')) return;

  const k = ev.key;
  if (k === ' ' || k === 'k' || k === 'K') {
    ev.preventDefault();
    if (ev.repeat) return;
    player.toggle();
  } else if (k === 'ArrowLeft' || k === 'ArrowRight') {
    ev.preventDefault();
    player.seekBy(k === 'ArrowLeft' ? -5 : 5);
  } else if (k === ',') {
    ev.preventDefault();
    player.stepFrame(-1);
  } else if (k === '.') {
    ev.preventDefault();
    player.stepFrame(1);
  } else if (k === 'a' || k === 'A') {
    ev.preventDefault();
    if (!ev.repeat) runAnalysis();
  } else if (k === 'f' || k === 'F') {
    ev.preventDefault();
    if (!ev.repeat) player.toggleFullscreen();
  } else if (k === 'm' || k === 'M') {
    ev.preventDefault();
    if (ev.repeat) return;
    const v = player.video;
    v.muted = !v.muted;
    if (!v.muted && v.volume === 0) v.volume = 0.6;
  } else if (k === 't' || k === 'T') {
    ev.preventDefault();
    if (!ev.repeat) toggleSubtitles();
  }
}

// ============================================================
// 启动
// ============================================================
async function init() {
  loadPersisted();
  profileStore = loadProfilesStore();
  loadLexiconPrefs();
  loadAudioPrefs();
  renderAudioPrefsUI();
  loadClassifyPrefs();
  renderClassifyPrefsUI();
  loadStudyLog();
  if (!isNative()) {
    loadObsidianHandle().then((handle) => {
      obsidianFsHandle = handle;
      if (isObsidianModalOpen()) refreshObsidianUI();
    }).catch(() => {});
  }
  await loadLexiconItems();
  $('#set-provider').innerHTML = Object.entries(PROVIDERS)
    .map(([id, p]) => `<option value="${esc(id)}">${esc(p.label)}</option>`).join('');
  $('#set-lang').innerHTML = EXPLAIN_LANGS
    .map((l) => `<option value="${esc(l.value)}">${esc(l.label)}</option>`).join('');

  player = new Player({
    onTime: handleTime,
    onPlayState: handlePlayState,
    onEnded: handleEnded,
    onError: handlePlayerError,
    onExpandSheet: () => setSheet(0),
    getCueAt: (time) => {
      const i = findActiveCueIndex(state.cues, time, state.subOffset);
      if (i < 0) return null;
      const c = state.cues[i];
      return { text: c.text, start: c.start, end: c.end };
    },
  });

  bitmapOverlay = new PgsOverlay({ canvas: $('#pgs-overlay'), video: $('#video'), stage: $('#video-stage') });
  notes = new NotesController({
    getVideo: () => state.video,
    seekTo: seekToNoteTime,
    onChange: updateNoteCount,
    onSave: () => { if (state.view === 'workspace') switchTab('notes'); },
    goTab: switchTab,
    classifyFolder: (note) => noteClassifyFolder(note),
    onStudyEvent: (type, detail) => logStudyEvent(type, detail),
  });
  vocabView = new VocabView({
    onOpenNote: (id) => { notes?.openEditor(id); },
    onGoVideo: () => setAppMode('video'),
    onSelectList: (id) => {
      vocabListFilter = String(id || 'all');
      refreshVocabScreen();
    },
  });
  notesView = new NotesView({
    onOpenNote: (id) => { notes?.openEditor(id); },
    onGoVideo: () => setAppMode('video'),
    onShowAchievements: () => openAchievements(),
  });
  studyCalendar = new StudyCalendar({
    onOpenNote: (id) => { notes?.openEditor(id); },
  });

  bindEvents();
  syncLayoutMode();
  applySheetClasses();
  if (typeof sheetMq.addEventListener === 'function') sheetMq.addEventListener('change', onSheetMqChange);
  else if (typeof sheetMq.addListener === 'function') sheetMq.addListener(onSheetMqChange);
  installNative();
  updateStatusUI();
  clearSubtitles();
  renderRecent();
  renderNativeLibrary();
  renderNotesFolderBar();
  updateOpenButtons();
  renderAIPanel();
  updateNoteCount();
  updateAnalyzeButton();
  window.__frameLingo = {
    state, get player() { return player; }, get notes() { return notes; }, version: APP_VERSION,
    get bitmapOverlay() { return bitmapOverlay; }, get vocab() { return vocabView; }, get lexiconPrefs() { return lexiconPrefs; },
    get notesView() { return notesView; },
    get studyLog() { return studyLog; },
    get calendar() { return studyCalendar; },
    openCalendar: openStudyCalendar, closeCalendar: closeStudyCalendar,
    obsidian: {
      open: openObsidianModal, close: closeObsidianModal, importAll: runObsidianImport, exportZip: runObsidianZip, cleanup: runObsidianCleanup,
      status: () => ({
        busy: obsidianBusy, lastResult: obsidianLastResult, includeAssets: Boolean(obsidianWithAssets), forceFull: Boolean(obsidianForceFull),
        targetName: isNative() ? (state.native.library.obsidianFolderName || '') : (obsidianFsHandle?.name || ''),
        targetKind: isNative() ? 'native' : (obsidianFsHandle ? 'fs' : ''),
      }),
    },
    get classifyPrefs() { return { ...classifyPrefs }; },
    toggleClassifyAutoFolder,
    get achievements() { return achievementSummary(notes?.notes || []); },
    openAchievements, closeAchievements,
    setSheet, setAppMode, handleBack: handleNativeBack,
    getAudioClipData: () => audioState.clip?.dataUrl || '',
    getAudioState: () => {
      const st = audioState;
      const panelOpen = Boolean($('#modal-audio') && !$('#modal-audio').classList.contains('hidden'));
      return {
        key: st.key, range: st.range ? { ...st.range } : null, source: st.source, attachNext: Boolean(st.attachNext),
        loop: st.loop ? { start: st.loop.start, end: st.loop.end, owner: st.loop.owner } : null,
        clip: st.clip ? { id: st.clip.id, duration: st.clip.duration, start: st.clip.start, end: st.clip.end, trimmed: Boolean(st.clip.trimmed), autoTrimmed: Boolean(st.clip.autoTrimmed), mime: st.clip.mime, text: st.clip.text, bytes: st.clip.bytes, quality: st.clip.quality || 'standard', sampleRate: st.clip.sampleRate || 16000, channels: st.clip.channels || 1, captureSpeed: st.clip.captureSpeed || 1, dataUrlLength: (st.clip.dataUrl || '').length, requested: st.clip.requested || null } : null,
        panel: audioPanel ? {
          open: panelOpen, anchor: audioPanel.anchor, winMin: audioPanel.winMin, winMax: audioPanel.winMax,
          sel: { ...audioPanel.sel }, defaultSel: { ...audioPanel.defaultSel }, previewing: Boolean(audioPanel.previewing), capturing: Boolean(audioPanel.capturing),
          clip: audioPanel.clip ? { duration: audioPanel.clip.duration, start: audioPanel.clip.start, end: audioPanel.clip.end, trimmed: Boolean(audioPanel.clip.trimmed), autoTrimmed: Boolean(audioPanel.clip.autoTrimmed), quality: audioPanel.clip.quality || 'standard', sampleRate: audioPanel.clip.sampleRate || 16000, channels: audioPanel.clip.channels || 1, captureSpeed: audioPanel.clip.captureSpeed || 1, requested: audioPanel.clip.requested || null } : null,
          error: audioPanel.error || '',
        } : null,
        prefs: { ...audioPrefs },
      };
    },
  };

  await notes.init();
  notesLoaded = true;
  ensureStudyLogSeeded();
  studyCalendar?.setData(notes.notes, studyLog);
  achievementsReady = false;
  syncAchievements({ toastNew: false });
  refreshNotesScreen();
}

init().catch((err) => {
  console.error('[FrameLingo] 初始化失败', err);
  toast(`帧语启动失败：${err?.message || err}`, { type: 'error', duration: 8000 });
});

# 帧语 FrameLingo · 架构与数据说明

## 1. 总体形态

帧语只有一份前端代码（`public/`），同时以两种形态运行：

```text
┌──────────────────────── 桌面 / 手机浏览器 ────────────────────────┐
│  public/index.html + styles.css + ES Modules (public/js/*.js)    │
│  IndexedDB(framelingo-db)  localStorage  Canvas  Web Audio       │
└───────────────┬──────────────────────────────────────────────────┘
                │ fetch /api/analyze · /api/test（同一套前端请求）
┌───────────────▼───────────────┐
│ server.mjs（Node，零依赖）    │──► 你配置的模型 Base URL
│ 静态文件 + 本机代理 + 提示词  │
└───────────────────────────────┘

┌──────────────────────── Android APK ──────────────────────────────┐
│ MainActivity（WebView + edge-to-edge + 安全区 + 沉浸 + SAF 选择） │
│   │ 加载 http://127.0.0.1:<随机回环端口>/（LocalServer 静态资源）  │
│   ├─ LibraryStore：SharedPreferences(fl_library) + SAF 读写（扫描视频与同文件夹全部字幕）│
│   ├─ LocalServer：/saf-video/<id> 支持 Range 流式读 SAF 文件       │
│   └─ NativeBridge（@JavascriptInterface）：原生 HTTP、读取视频文件夹全部字幕、文件夹选择、│
│      写盘 / 同步笔记 Markdown 与原声 WAV、沉浸与系统栏            │
└───────────────────────────────────────────────────────────────────┘
```

浏览器与 Android 共用 `public/js/ai.js` 中的提示词与解析规整逻辑；`server.mjs` 有一份等价的提示词实现，用于 `/api/analyze`、`/api/test` 代理。所有测试均在随机空闲端口启动本机服务，不占用固定端口。

## 2. 核心模块

| 模块 | 职责 |
| --- | --- |
| `public/js/app.js` | 全局状态、设置草稿与模型档案、快速切换浮层、自定义词库弹窗、词表模式切换、角色原声（结果区原声条 / 选区面板 / 循环 / 截取 / 随笔记保存）、最近观看与进度、本地视频 / 文件夹与多外挂字幕来源、AI 解析流程、快捷键、全部事件绑定 |
| `public/js/ai.js` | 厂商预设（OpenAI 兼容 / DeepSeek / Anthropic / Gemini / OpenCode Go）、多模型档案存取与旧设置迁移、全局偏好、`profileSignature`、OpenCode Go 会话 ID、代理 / 原生 HTTP 两套调用、结果 JSON 规整、Markdown 生成、`speakText` |
| `public/js/study-modes.js` | 学习模式（通用 / 日语 N2 / 英语四六级）：提示词片段、内置高频词表命中、自定义词库命中合并（自定义优先 + 内置补足 ≤ 8）、语言回退 |
| `public/js/exam-wordlists.js` | 内置考级词表纯数据：日语 N2 1565 条；英语四级 1200 条 + 六级 800 条（去重后 3565 个词形） |
| `public/js/word-match.js` | 自定义词库 CSV / TSV / TXT / JSON 解析（BOM、引号、表头别名、去重、5MB / 30,000 条限制）、语言识别、模板 `lexiconTemplate`、文本命中（英语词边界与常见屈折变化）、`sanitizeCustomHits` |
| `public/js/vocab-list.js` | 词表纯数据：`buildVocabEntries({builtinEnabled, lexicons, listFilter})` 合并内置与自定义词库，同一个词只出现一次（自定义优先，覆盖时保留在内置分组位置）；`listFilter` 可按 `builtin:*` 或 `lex:*` 只看一份单词表；返回 `lists`（选择栏选项与条数）与 `activeList`；搜索定位、笔记词汇命中索引、`lexiconSignature` |
| `public/js/vocab-view.js` | 词表模式视图：顶部单词表选择栏（横向胶囊 + 条数）、多列网格虚拟滚动、分组标题、搜索展开 / 定位 / 报错、相关笔记面板、笔记跳转 |
| `public/js/note-growth.js` | 笔记成长纯数据：段位阈值（青铜 5 / 白银 15 / 黄金 30 / 非凡 50，含边界）、浏览次数与读音次数规整、`fl.notesView.v1` 偏好规整、段位范围筛选、16 项成就（735 点）、`noteExcerpt` |
| `public/js/notes-view.js` | 笔记模式视图：1–6 列密度网格、段位范围筛选、五档「熔金余烬」段位方框卡片（装饰层 `.nv-frame` 的 `.g1` 熔光条 / `.g2` 火焰徽记、徽章 / 统计 / 摘要）、成就入口、空状态、偏好读写 |
| `public/js/audio-clip.js` | 角色原声：偏好、选区规整、25ms RMS 能量包络、有声段检测、自动纠错、混单声道、重采样、8ms 淡入淡出、16-bit PCM WAV 编码 / 读取、波形条、`sanitizeAudioClip(s)`；浏览器端 `captureVideoAudio`（Web Audio + MediaRecorder 实时截取） |
| `public/js/notes.js` | 笔记列表 / 编辑器、Canvas 画面批注、文字批注、Markdown 预览与导出、JSON 备份导出 / 导入、原声片段播放 / 循环洗脑 / 卡片快捷播放、Android 笔记文件夹同步（含原声旁路 WAV） |
| `public/js/player.js` | 自定义控制条、逐帧、截图（可叠加 PGS）、字幕叠加、全屏 / 原生沉浸、进度拖动、倍速、音量记忆 |
| `public/js/embedded-subs.js` | 内封字幕解封器：MKV / WebM（EBML）与 MP4 / MOV（ISO BMFF）字幕轨探测与抽取，支持文本轨（SRT / ASS / WebVTT / mov_text）与 PGS 图形轨、zlib / header-stripping 解压、一次扫描多轨缓存 |
| `public/js/pgs.js`、`pgs-overlay.js` | PGS 图形字幕解码器（段解析、RLE、YCrCb 调色板、状态机、RGBA 合成）与画布叠加层（对齐视频显示区域、按需解码、`drawInto` 供 AI 截帧合成） |
| `public/js/bridge.js` | Android 原生桥封装：回环回调注册、安全区注入、原生 HTTP、读取视频文件夹全部字幕、写盘、笔记 Markdown / 原声 WAV 同步、沉浸与浅色系统栏 |
| `public/js/subtitles.js` | SRT / VTT 解析、当前 cue 查找、偏移计算 |
| `public/js/db.js` | IndexedDB `framelingo-db`（版本 2）：`notes`、`kv`、`lexicons`；自动从 v1 升级并保留旧数据 |
| `public/js/util.js` | 图标、toast、确认框、下载、文本转义、时间格式化、原生写盘回退、Markdown 渲染辅助 |

## 3. 数据与存储

### 浏览器 / WebView `localStorage`

| Key | 内容 |
| --- | --- |
| `fl.profiles.v1` | `{ activeId, profiles: [{ id, name, provider, protocol, baseUrl, apiKey, model, createdAt, updatedAt, lastTest }] }` |
| `fl.activeProfile.v1` | 当前激活的档案 id |
| `fl.prefs.v1` | 全局偏好：`lang` / `mode` / `tokenMode` / `extraPrompt` |
| `fl.settings.v1` | 当前档案 + 全局偏好的合并结果（兼容旧版与迁移来源） |
| `fl.lexiconPrefs.v1` | `{ builtinEnabled }`（是否启用内置词表） |
| `fl.audioPrefs.v1` | `{ autoSaveToNotes, autoTrim }`（原声自动保存 / 自动纠错） |
| `fl.notesView.v1` | `{ cols, tierMin, tierMax }`（笔记模式每行 1–6 篇、段位范围 0–4：普通 / 青铜 / 白银 / 黄金 / 非凡） |
| `fl.go.session.v1` | OpenCode Go `ses_` + 32 位十六进制会话 ID |
| `fl.recent.v1` / `fl.progress.v1` | 最近观看与续播进度 |
| `fl.volume.v1` / `fl.rate.v1` | 音量与倍速偏好 |

### IndexedDB `framelingo-db`（版本 2）

- `notes`（keyPath `id`）：笔记记录，主要字段：
  - `id, title, content, tags[], time, videoKey, videoName, analysis, createdAt, updatedAt`
  - `baseImage`（原始截图 data URL）、`annotatedImage`（合成批注后的截图）
  - `strokes[]`、`comments[]`
  - `audioClips[]`：`{ id, text, start, end, duration, mime: 'audio/wav', dataUrl, source: 'cue' | 'manual', createdAt }`（最多 6 段，单段 data URL ≤ 12MB，时长 ≤ 30 秒）
  - `viewCount` / `listenCount`：生成后回看 / 回听次数（首次自动打开的编辑会话不计）；段位由 `viewCount` 实时推导，不单独落盘
- `kv`：其他键值数据。
- `lexicons`（keyPath `id`）：自定义词库 `{ id, name, language, modes[], entries[], count, createdAt, updatedAt }`，每个词条统一规整为 `{ w, r, m, pos, level }`。

### Android 原生端（`SharedPreferences` `fl_library`）

- 视频 / 笔记 SAF 文件夹授权 Uri 与名称、视频扫描缓存（id、name、size、mime、modified、subName 等）。
- 笔记同步映射：`noteId → 文档 Uri`；原声旁路映射：`<noteId>#aN → 文档 Uri`。
- 通过 `ContentResolver.openOutputStream` 真正写入字节：Markdown 为 UTF-8 文本；`syncNoteAudio` 对 base64 解码后写入 WAV 字节，改名时先 `DocumentsContract.renameDocument` 复用 / 重命名原文件，删除笔记时清理 `id` 与全部 `id#…` 映射及文件。

## 4. AI 解析请求链路

1. **截图**：`player.captureFrame({ maxWidth: 1600, overlay })` 用 Canvas 截取当前帧；如当前显示的是 PGS 图形字幕，则通过 `bitmapOverlay.drawInto(ctx, w, h)` 合成进截图。
2. **省 Token**（`tokenMode`）：
   - `standard`：发送本地标准截图（长边 ≤ 1600）。
   - `720p` / `480p`：从标准截图再缩为长边 ≤ 720 / 480（`computeShotSize` + `downscaleFrameDataUrl`）。
   - `text`：仅在当前帧有文本字幕时不上传截图，只发当前台词文本 + 前后各一句上下文；无文本字幕（字幕空隙 / 关闭 / PGS / 硬字幕）自动回退 `standard` 并提示，不修改用户设置。
3. **提示词**：`study-modes.js` 按当前学习模式组装考级提示词、内置词表命中、自定义词库命中（自定义优先、内置补足 ≤ 8 个候选）；屏蔽内置后不收集内置命中、不输出内置块与占位说明，措辞改为按考纲自行挑选；没有自定义命中时提示词与旧版基线逐字一致（26 组基线 hash 校验）。
4. **传输**：
   - 浏览器：`POST /api/analyze`（本机 `server.mjs`）→ 转发到当前档案配置的模型 Base URL。
   - Android：`window.FrameLingoNative.httpRequest(id, url, method, headersJson, body, timeoutMs)` → 原生 `HttpURLConnection` 直接请求，回调 `__frameLingoNativeResolve / Reject`。
   - 厂商协议：OpenAI 兼容 / DeepSeek / OpenCode Go 走 Chat Completions；Anthropic 走 Messages；Gemini 走 `generateContent`。DeepSeek 附带 `thinking: { type: "disabled" }`；OpenCode Go 附带 `x-opencode-session`、`user-agent: framelingo/1.6`（浏览器代理）或 `framelingo-android/1.6`（原生桥），Hy4 / Hy4-flash 附带 `reasoning_effort: "none"` 与 `max_tokens`（测试 32 / 通用 2600 / 考级 3600）。
5. **结果规整**：`normalizeAnalysis` 宽松解析 JSON / 代码块 / 原文回退，输出场景、台词逐句（原文、读音、译文、语感）、生词、语法、文化、记忆句、`language` / `languageCode` / `vocabulary` 等。
6. **缓存**：同帧同模式同模型档案 / 偏好（含词库签名 `lexSig`、内置开关、模型档案签名）时，竖屏 Dock 解析球不会重复请求。切换模型档案不会打断进行中的请求。

## 5. 角色原声截取管线

```text
video (HTMLVideoElement)
  └─ MediaElementAudioSourceNode ─► monitorGain(1 正常 / 0 截取时静音监听) ─► AudioContext.destination
         └─ (截取时) connect ─► MediaStreamAudioDestinationNode ─► MediaRecorder(audio/webm;codecs=opus)

截取时：video.muted=false; video.volume=1（元素音量在 MediaElementSource 之前生效）
        seek 到 start - 0.9s → 录制 → 到 end + 0.9s 停 → 恢复音量 / 位置 / 播放状态
解码：decodeAudioData → mixToMono
纠错（autoTrim）：25ms RMS 包络 → detectVoiceRuns（阈值 = max(峰值×0.12, 0.005)，合并 <420ms 停顿，丢弃 <90ms 段）
        → chooseVoiceSpan（容差 0.4s，前后气口 0.08 / 0.10s，可向真实发声扩展；无命中报错）
输出：切片 → 重采样 16kHz → 8ms 淡入淡出 → 16-bit PCM WAV → data:audio/wav;base64,…
```

- 默认选区：有字幕 cue → `[cue.start - 0.1, cue.end + 0.2]`；无字幕 → `[t - 3.3, t + 3.3]`；收进视频范围且不超过 30 秒。
- 选区面板：以打开时播放位置为锚点，窗口 `[max(0, anchor-30), min(duration, anchor+30)]`；滑条至少保留 0.3 秒、最长 30 秒；结果区展示 44 根归一化波形条。
- 笔记内播放：单例 `HTMLAudioElement`；「循环洗脑」在 `ended` 时把 `currentTime` 归零并继续播放，直到再次点击、播放其他片段、关闭编辑器或删除笔记。

## 6. 字幕与 PGS

- 外挂字幕：
  - 桌面选择本地视频时可同时选中或多选多个 `.srt` / `.vtt`；点「打开视频文件夹」会取第一个视频，并读取该视频所在同一目录的全部字幕；拖入多个字幕或在已有视频上追加字幕同样进入候选列表。单个文件限制 2MB，按 `subtitlePriority` 排序（同名 srt → 同名 vtt → 同系列前缀 → 其它 srt / vtt），第一项默认应用，其余加入「字幕来源」下拉（`external`、`external:1`…）。
  - Android 扫描时按目录分组字幕，每个视频对应同目录全部字幕（最多 24 个，同名 srt 优先）；打开视频时经 `FrameLingoNative.getVideoSubtitles(videoId)` 读取全部字幕文本并加入「字幕来源」；旧壳没有该方法时回退 `subName / subText`。
  - 状态：`state.externalSubs: [{ name, text }]`、`state.externalSub: { name, text }`（当前激活）、`state.externalSubIndex`；`state.subOrigin` 为 `{ kind:'external', externalIndex }` 或 `{ kind:'embedded', trackKey }`。切换来源会同步画面字幕、台词列表、搜索、偏移与 AI 引用字幕。
- 内封字幕：打开视频时通过 Blob / `Range` 流式读取容器头部与必要数据，探测所有可处理轨并抽取入内存缓存（最多 12 条；PGS 原始数据总量超约 96MB 时淘汰最早未使用项）。
- 自动选轨：有文本轨时优先文本轨（按讲解语言 → 默认轨 → 强制轨降权 → 轨道顺序），只有 PGS 时选 PGS；已有外挂 / 同名 / 示例字幕时不被内封轨覆盖，只在「字幕来源」中提供切换。
- PGS：不预渲染整片；只解码当前时刻生效的显示集合，只在显示集合切换时重绘；透明 / 裁剪 / 调色板更新 / Acquisition Point 等由 `pgs.js` 状态机处理。

## 7. 原生桥接口（`window.FrameLingoNative`）

| 方法 | 说明 |
| --- | --- |
| `getLibrary()` | 返回视频库 / 文件夹授权 JSON |
| `chooseVideoFolder()` / `chooseNotesFolder()` / `rescanFolder()` | SAF 文件夹选择与重新扫描 |
| `finishApp()` | 首页返回键再次按下时退出 |
| `setImmersive(on)` / `setLightBars(on)` | 沉浸模式 / 系统栏深浅色 |
| `saveTextFile(filename, mime, text)` | 导出单篇 Markdown / JSON 到笔记文件夹 |
| `syncNoteFile(id, filename, markdown)` | 新建 / 改名 / 覆盖笔记 Markdown |
| `syncNoteAudio(id, filename, mime, base64)` | 写入 / 重命名原声旁路 WAV（`<noteId>#aN`） |
| `removeNoteFile(id)` | 删除笔记 Markdown 及该笔记全部原声旁路文件 |
| `getVideoSubtitles(id)` | 读取该视频同文件夹全部字幕 `{ ok, subs:[{name,text}] }`（每份 ≤384KB） |
| `httpRequest(id, url, method, headersJson, body, timeoutMs)` / `cancelHttp(id)` | 原生网络请求与取消 |

回调：`__frameLingoNativeReady`、`__frameLingoOnLibraryScanning`、`__frameLingoOnVideoFolderPicked`、`__frameLingoOnNotesFolderPicked`、`__frameLingoNativeResolve / Reject`、`__frameLingoSetInsets` 等。

## 8. 笔记模式（快速浏览 / 段位 / 成就）

- `setAppMode('video' | 'lexicon' | 'notes')` 控制底部三模式任务栏；进入笔记模式暂停视频并记住进度、退出全屏 / 沉浸；`#notes-screen` 为 `body.in-notes` 下的深色画廊。
- `note-growth.js` 负责纯数据：`NOTE_TIER_THRESHOLDS = { bronze: 5, silver: 15, gold: 30, legendary: 50 }`、`NOTE_TIER_DEFS`（普通 0 / 青铜 1 / 白银 2 / 黄金 3 / 非凡 4，含 `spark` 等图标）、`NOTE_TIER_MAX_RANK = 4`、`noteTier(viewCount)`（0–4 普通、5–14 青铜、15–29 白银、30–49 黄金、50+ 非凡）、`filterNotesByTierRange`（闭区间、上下限自动交换）、`normalizeNotesViewPrefs`（每行 1–6 篇、范围 0–4）、`buildAchievements / achievementSummary`（16 项 / 735 成就点；新增白银启程 / 白银收藏家 / 白银方阵）。
- `notes-view.js` 读取 `fl.notesView.v1`，渲染 `--nv-cols` 网格；卡片带段位徽章、缩略图、摘要、标签、浏览 / 读音统计；非普通档额外输出 `<span class="nv-frame" aria-hidden="true"><b class="g1"></b><b class="g2"></b></span>` 装饰层（底部熔光条 + 右上火焰徽记）。五档「熔金余烬」方框通过 `data-tier` 选择不同 CSS 层：普通炭底无装饰；青铜熔铜橙内炽热线 + 火星 + 熔光；白银冷银渐变边 + 银蓝火星 + 银焰（`nvFlame` / `nvFlicker`）；黄金金橙渐变边 + 密集火星 + 熔光闪烁；非凡 `conic-gradient` 多彩熔边 + 极光内辉 + 多彩火星 + `nvAuraPulse` 脉冲 + `nvFlameHaze` 热浪 + 彩虹凤凰火焰。
- 计数在 `NotesController`：`createFromAnalysis` 以 `openEditor(id, { count: false })` 自动打开并标记 `ed.fresh`，该会话不计浏览 / 读音；后续 `openEditor` 浏览 +1 并写 IndexedDB；`playClip` / `toggleClipLoop` / 循环 `ended` 回卷调用 `countListen` +1（`fresh` 会话跳过）。
- 成就解锁由 `app.js syncAchievements` 在笔记变化时比较解锁集合（首次载入静默建立基线）；`#modal-achievements` 展示摘要与 16 项进度（白银项用 `spark` 图标与银白着色）。

## 9. 隐私与安全

- API Key 只写入本机 `localStorage`（Android 应用私有目录 WebView 存储）；不写入笔记、导出文件或代码仓库。
- 只有按下解析时为当前帧截图与当前字幕文本发起模型请求；视频文件本身从不上传。
- 自定义词库、笔记、原声片段都只保存在本机 IndexedDB（Android 可选同步到用户指定的 SAF 笔记文件夹）。
- 本机回环服务（Android）绑定 `127.0.0.1`；桌面 `server.mjs` 用于本机使用，默认监听所有网卡以方便局域网访问，请只在可信网络运行。

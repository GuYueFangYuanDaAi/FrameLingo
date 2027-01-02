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
| `public/js/note-growth.js` | 笔记成长纯数据：段位阈值（青铜 5 / 白银 15 / 黄金 30 / 非凡 50，含边界）、浏览次数与读音次数 / 归类 / 密度 / 段位范围偏好规整、20 项成就（1735 定义分 + 每篇笔记 +1 不限分）、`noteExcerpt` |
| `public/js/notes-view.js` | 笔记模式视图：1–6 列密度网格、段位范围与归类筛选、五档「熔金余烬」段位方框卡片（装饰层 `.nv-frame` 的 `.g1` 熔光条 / `.g2` 火焰徽记、归类胶囊、徽章 / 统计 / 摘要）、成就入口、空状态、偏好读写 |
| `public/js/episode-match.js` | 剧集编码识别（S01E03 / s1e3 / 1x03 / 第X季第Y集 / EP03 / E03）与外部字幕匹配（不符合剔除；内封不参与） |
| `public/js/note-category.js` | 自动归类纯数据：归类标签规整、`<归类>影视` 子文件夹名、`fl.classifyPrefs.v1`、归类列表与筛选 |
| `public/js/study-log.js` | 学习日志纯数据：`fl.studyLog.v1` 规整、旧笔记按 `createdAt` 补登、新建 / 回看 / 读音事件、周一起始 42 格月历、周 / 月范围、日 / 周 / 月五档评价、当天记录 / 回看笔记查询 |
| `public/js/study-calendar.js` | 学习日历弹窗控制器：月历切换与方向键选日、当日 / 本周 / 本月评价卡、当天记录与回看列表、点击笔记打开编辑器、关闭与聚焦管理 |
| `public/js/obsidian-export.js` | Obsidian 导出纯逻辑：`buildObsidianPlan` / `buildObsidianPlanAsync`（按归类平行笔记文件夹 + 同级独立资产文件夹 `obsidianAssetFolderFor`、同名去重、清理非法字符；默认仅笔记，可选附件；`obsidianNoteFingerprint` 内容指纹与 `previousManifest` / `force` 增量跳过）、YAML frontmatter Markdown、`placeAudioUnderDialogue`（原声段落插在台词原文小节下方）、批注图 / 原图 / 原声 / `<标题> - 结构化数据.json` 侧车、`buildObsidianCleanupPlan`（`assetFolders` + `legacyAssetDirs` + `targets`）、根 `.framelingo-export.json`（`notes` 指纹映射）、异步分片 store ZIP（UTF-8 / CRC32 / 目录项） |
| `public/js/obsidian-sync.js` | Obsidian 写入适配：桌面 `showDirectoryPicker` 句柄持久化（IndexedDB `kv` `obsidian.dir.v1`）/ 递归写入 / 清理 / `readObsidianManifestFs` 读取清单、Android 原生逐文件写入 / `readObsidianManifestNative` 读清单 / `deleteObsidianPath` 递归清理、`yieldToMain` 异步分片、ZIP 生成 / 下载 / 原生保存 |
| `public/js/audio-clip.js` | 角色原声：偏好（含 `quality`）、选区规整、25ms RMS 能量包络、有声段检测、自动纠错、重采样、8ms 淡入淡出、单 / 多声道 16-bit PCM WAV 编码 / 读取、波形条、`sanitizeAudioClip(s)`（含 `quality / sampleRate / channels`）；浏览器端 `captureVideoAudio`（`ScriptProcessor` 直接抓 PCM；标准 3× 加速，高音质原速立体声） |
| `public/js/notes.js` | 笔记列表 / 编辑器（默认先呈现预览模式，可切编辑）、Canvas 画面批注、文字批注、Markdown 预览与导出、JSON 备份导出 / 导入、原声片段播放 / 循环洗脑 / 卡片快捷播放、Android 笔记文件夹同步（含原声旁路 WAV）、浏览 / 读音计数与学习事件上报（`created` / `reviewed` / `listens`） |
| `public/js/player.js` | 自定义控制条、逐帧、截图（可叠加 PGS）、字幕叠加、全屏 / 原生沉浸、进度拖动、倍速、音量偏好与紧凑音量浮层（容器 771–900px 单喇叭 + 竖直滑条，`ResizeObserver` 跨断点同步）、音量记忆 |
| `public/js/embedded-subs.js` | 内封字幕解封器：MKV / WebM（EBML）与 MP4 / MOV（ISO BMFF）字幕轨探测与抽取，支持文本轨（SRT / ASS / WebVTT / mov_text）与 PGS 图形轨、zlib / header-stripping 解压、一次扫描多轨缓存 |
| `public/js/pgs.js`、`pgs-overlay.js` | PGS 图形字幕解码器（段解析、RLE、YCrCb 调色板、状态机、RGBA 合成）与画布叠加层（对齐视频显示区域、按需解码、`drawInto` 供 AI 截帧合成） |
| `public/js/bridge.js` | Android 原生桥封装：回环回调注册、安全区注入、原生 HTTP、读取视频文件夹全部字幕、写盘、笔记 Markdown / 原声 WAV 同步、Obsidian 目录选择 `chooseObsidianFolder` / `writeObsidianFile`、沉浸与浅色系统栏 |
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
| `fl.audioPrefs.v1` | `{ autoSaveToNotes, autoTrim, quality }`（原声自动保存 / 自动纠错 / 音质 `standard`（默认）或 `high`；旧偏好自动补默认） |
| `fl.obsidianPrefs.v1` | `{ includeAssets }`（Obsidian 导入是否同时写入 `.assets` 附件；默认 `false` 仅笔记；清理附件成功后自动置回 `false`） |
| `fl.notesView.v1` | `{ cols, tierMin, tierMax, category }`（笔记模式每行 1–6 篇、段位范围 0–4、归类筛选：空串 / 归类名 / `__none__` 未归类） |
| `fl.classifyPrefs.v1` | `{ autoFolder }`（自归类：开启后 Android 笔记文件夹同步按 `<视频文件夹名>影视` 建子文件夹；默认关闭） |
| `fl.studyLog.v1` | `{ version: 1, days: { 'YYYY-MM-DD': { created, reviewed, listens, createdIds, reviewedIds } } }`（学习日志：按本地日期记录新建 / 回看 / 读音；旧笔记加载时按 `createdAt` 补登） |
| `fl.go.session.v1` | OpenCode Go `ses_` + 32 位十六进制会话 ID |
| `fl.recent.v1` / `fl.progress.v1` | 最近观看与续播进度 |
| `fl.volume.v1` / `fl.rate.v1` | 音量与倍速偏好 |

### IndexedDB `framelingo-db`（版本 2）

- `notes`（keyPath `id`）：笔记记录，主要字段：
  - `id, title, content, tags[], time, videoKey, videoName, analysis, createdAt, updatedAt`
  - `baseImage`（原始截图 data URL）、`annotatedImage`（合成批注后的截图）
  - `strokes[]`、`comments[]`
  - `audioClips[]`：`{ id, text, start, end, duration, mime: 'audio/wav', dataUrl, source: 'cue' | 'manual', createdAt, quality: 'standard' | 'high', sampleRate, channels }`（最多 6 段，单段 data URL ≤ 12MB，时长 ≤ 30 秒；旧片段默认 standard / 16000 / 1）
  - `viewCount` / `listenCount`：生成后回看 / 回听次数（首次自动打开的编辑会话不计）；段位由 `viewCount` 实时推导，不单独落盘
  - `category`：归类标签 = 视频所在文件夹的直接父目录名（旧笔记 / 无目录信息为空；随 JSON 导出 / 导入，Markdown 元信息带 `归类：`）
- `kv`：其他键值数据；其中 `obsidian.dir.v1` 保存桌面端已选 Obsidian 目标文件夹的 File System Access 目录句柄。
- `lexicons`（keyPath `id`）：自定义词库 `{ id, name, language, modes[], entries[], count, createdAt, updatedAt }`，每个词条统一规整为 `{ w, r, m, pos, level }`。

### Android 原生端（`SharedPreferences` `fl_library`）

- 视频 / 笔记 / Obsidian SAF 文件夹授权 Uri 与名称（`obsidian_tree` / `obsidian_name`）、视频扫描缓存（id、name、size、mime、modified、subName 等）。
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
   - 厂商协议：OpenAI 兼容 / DeepSeek / OpenCode Go 走 Chat Completions；Anthropic 走 Messages；Gemini 走 `generateContent`。DeepSeek 附带 `thinking: { type: "disabled" }`；OpenCode Go 附带 `x-opencode-session`、`user-agent: framelingo/2.4`（浏览器代理）或 `framelingo-android/2.4`（原生桥），Hy4 / Hy4-flash 附带 `reasoning_effort: "none"` 与 `max_tokens`（测试 32 / 通用 2600 / 考级 3600）。
5. **结果规整**：`normalizeAnalysis` 宽松解析 JSON / 代码块 / 原文回退，输出场景、台词逐句（原文、读音、译文、语感）、生词、语法、文化、记忆句、`language` / `languageCode` / `vocabulary` 等。
6. **缓存**：同帧同模式同模型档案 / 偏好（含词库签名 `lexSig`、内置开关、模型档案签名）时，竖屏 Dock 解析球不会重复请求。切换模型档案不会打断进行中的请求。

## 5. 角色原声截取管线

```text
video (HTMLVideoElement)
  └─ MediaElementAudioSourceNode ─► monitorGain(1 正常 / 0 截取时静音监听) ─► AudioContext.destination
         └─ (截取时) connect ─► ScriptProcessorNode(2048, 2, 2) ─► 静音增益 ─► destination
                               （onaudioprocess 直接收集左右声道 PCM Float32 样本）

截取时：video.muted=false; video.volume=1（元素音量在 MediaElementSource 之前生效）
        标准音质：playbackRate=3、preservesPitch=false（不支持则退回 1×）
        高音质：playbackRate=1 原速
        seek 到 start - 0.9s → 播放抓取 → 到 end + 0.9s + AUDIO_CAPTURE_LATENCY(0.16s) 停
        → 恢复倍速 / 音高 / 音量 / 位置 / 播放状态
还原：标准音质按有效采样率 ctx.sampleRate / 倍速 映射时间轴并 resample 到 16kHz 单声道
      高音质保留 ctx.sampleRate（通常 44.1 / 48kHz）与双声道
纠错（autoTrim）：25ms RMS 包络 → detectVoiceRuns（阈值 = max(峰值×0.12, 0.005)，合并 <420ms 停顿，丢弃 <90ms 段）
        → chooseVoiceSpan（容差 0.4s，前后气口 0.08 / 0.10s，可向真实发声扩展；无命中报错）
输出：切片 → 8ms 淡入淡出 → 16-bit PCM WAV（标准约 32KB/s / 高音质约 176–192KB/s）→ data:audio/wav;base64,…
```

- 延迟补偿：`AUDIO_CAPTURE_LATENCY = 0.16` 用于抵消 Web Audio / MediaElementSource 输出管线延迟，抓取时多录尾段再在时间轴换算中扣除，保证自动纠错能取回真实尾音且片段起止时间准确。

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
| `chooseVideoFolder()` / `chooseNotesFolder()` / `chooseObsidianFolder()` / `rescanFolder()` | SAF 文件夹选择（`REQ_OBSIDIAN=1004`）与重新扫描 |
| `writeObsidianFile(relativePath, mime, base64)` | 按相对路径在已选 Obsidian 文件夹递归建目录并覆盖写入文件 |
| `readObsidianFile(relativePath, maxBytes)` | 读取已选 Obsidian 文件夹内文本文件（增量导入读取 `.framelingo-export.json` 清单），上限 2MB，返回 `{ ok, path, bytes, text }`；找不到返回 `code: "not-found"`，超限返回 `too-large` |
| `deleteObsidianPath(relativePath, recursive)` | 删除已选 Obsidian 文件夹内相对路径对应的文件 / 目录；`recursive=true` 时递归删除整个资产文件夹 / 旧 `.assets` 目录（找不到返回 `code: "not-found"`） |
| `finishApp()` | 首页返回键再次按下时退出 |
| `setImmersive(on)` / `setLightBars(on)` | 沉浸模式 / 系统栏深浅色 |
| `saveTextFile(filename, mime, text)` | 导出单篇 Markdown / JSON 到笔记文件夹 |
| `syncNoteFile(id, filename, markdown, subfolder)` | 新建 / 改名 / 覆盖 / 移动到「`<归类>影视`」子文件夹的笔记 Markdown（subfolder 为空写根目录） |
| `syncNoteAudio(id, filename, mime, base64, subfolder)` | 写入 / 重命名 / 移动原声旁路 WAV（`<noteId>#aN`），与 Markdown 同子文件夹 |
| `removeNoteFile(id)` | 删除笔记 Markdown 及该笔记全部原声旁路文件 |
| `getVideoSubtitles(id)` | 读取该视频同文件夹全部字幕 `{ ok, subs:[{name,text}] }`（每份 ≤384KB；JS 侧再按剧集编码过滤） |
| `httpRequest(id, url, method, headersJson, body, timeoutMs)` / `cancelHttp(id)` | 原生网络请求与取消 |

回调：`__frameLingoNativeReady`、`__frameLingoOnLibraryScanning`、`__frameLingoOnVideoFolderPicked`、`__frameLingoOnNotesFolderPicked`、`__frameLingoOnObsidianFolderPicked`（结果同时经 `__frameLingoNativeLibrary` 同步 `hasObsidianFolder / obsidianFolderName / obsidianPermissionLost`）、`__frameLingoNativeResolve / Reject`、`__frameLingoSetInsets` 等。

## 8. 笔记模式（快速浏览 / 段位 / 成就）

- `setAppMode('video' | 'lexicon' | 'notes')` 控制底部三模式任务栏；进入笔记模式暂停视频并记住进度、退出全屏 / 沉浸；`#notes-screen` 为 `body.in-notes` 下的深色画廊。
- `note-growth.js` 负责纯数据：`NOTE_TIER_THRESHOLDS = { bronze: 5, silver: 15, gold: 30, legendary: 50 }`、`NOTE_TIER_DEFS`（普通 0 / 青铜 1 / 白银 2 / 黄金 3 / 非凡 4，含 `spark` 等图标）、`NOTE_TIER_MAX_RANK = 4`、`noteTier(viewCount)`、`filterNotesByTierRange`、`normalizeNotesViewPrefs`（每行 1–6 篇、范围 0–4、`category`）、`buildAchievements / achievementSummary`（**20 项 / 1735 定义分**；`points = definitionPoints + notePoints`，`notePoints = 笔记数 × 1` 不设上限；笔记数量成就 1 / 5 / 20 / 50 / 100 / 200 / 500 / 1000 篇，青铜 / 白银 / 黄金 / 非凡各 1 / 3 / 10 篇）。
- `notes-view.js` 读取 `fl.notesView.v1`，渲染 `--nv-cols` 网格；卡片带段位徽章、缩略图、归类胶囊（`.nv-cat`）、摘要、标签、浏览 / 读音统计；`render` 按 `tierMin..tierMax` 与 `category` 叠加筛选，空态分别给出查看全部段位 / 查看全部归类；非普通档额外输出 `<span class="nv-frame" aria-hidden="true"><b class="g1"></b><b class="g2"></b></span>` 装饰层（底部熔光条 + 右上火焰徽记）。五档「熔金余烬」方框通过 `data-tier` 选择不同 CSS 层：普通炭底无装饰；青铜熔铜橙内炽热线 + 火星 + 熔光；白银冷银渐变边 + 银蓝火星 + 银焰（`nvFlame` / `nvFlicker`）；黄金金橙渐变边 + 密集火星 + 熔光闪烁；非凡 `conic-gradient` 多彩熔边 + 极光内辉 + 多彩火星 + `nvAuraPulse` 脉冲 + `nvFlameHaze` 热浪 + 彩虹凤凰火焰。
- 计数在 `NotesController`：`createFromAnalysis` 以 `openEditor(id, { count: false })` 自动打开并标记 `ed.fresh`，该会话不计浏览 / 读音；后续 `openEditor` 浏览 +1 并写 IndexedDB；`playClip` / `toggleClipLoop` / 循环 `ended` 回卷调用 `countListen` +1（`fresh` 会话跳过）。
- 成就解锁由 `app.js syncAchievements` 在笔记变化时比较解锁集合（首次载入静默建立基线）；`#modal-achievements` 展示摘要与 20 项进度（新笔记档位、每篇 +1 笔记分与白银 `spark` 着色），顶部按钮分数随笔记增删即时变化。

## 8.5 剧集字幕匹配与自动归类（v2.2）

- **剧集编码**：`episode-match.js` 的 `extractEpisodeCode(name)` 识别 `S01E03` / `s1e3` / `S01.E03` / `Season 1 Episode 3` / `1x03` / `S2 08` / `S2 - 08` / `S02.08` / `Season 2 08` / `第1季第3集` / `第3集` / `EP03` / `E03` 并规范化为 `S01E03` / `S02E08` / `E03`（v2.2.1 补充「季 + 集号省略 E」写法，`S2 1080p` / `S2 2024` / 仅 `S2` 不误判）；`matchEpisodeSubtitles` 在视频名带编码时只保留匹配外部字幕（`E03` 可匹配 `S??E03`），其余剔除；无编码不筛选。`startVideo` 在写入 `state.externalSubs` 前统一过滤（桌面文件夹 / 多选 / 拖入 / Android `getVideoSubtitles`），`applySubtitleFiles` 对追加字幕同样过滤；内封字幕轨道（`embedded-subs.js`）不参与。
- **归类来源**：桌面 `folderNameFromRelativePath(file.webkitRelativePath)` 取直接父目录；Android `LibraryStore.collect` 记录每个文件的直接父目录名 → `VideoItem.folderName` → 视频 JSON `folderName`，`openLibraryVideo` 传入 `startVideo({folderName})`；`state.video.folderName`、`recordRecentOpen.folderName` 与 `resumeRecentEntry` 贯通；单文件 / 拖入无目录信息时为空（未归类）。
- **笔记归类**：`createFromAnalysis({category})` 写入 `note.category`（`sanitizeCategory`），`saveEditor` 保留、`importFile` 规整、`notes.init` 给旧笔记补空串；`buildNoteMarkdown` 元信息带 `归类：`；编辑器显示只读归类胶囊，笔记列表卡片 `.note-tag.is-cat` + 归类筛选栏 `#notes-category-bar`（`NotesController.categoryFilter`），搜索 haystack 含 `category`。
- **自归类同步**：`noteClassifyFolder(note)` 在 `fl.classifyPrefs.v1.autoFolder` 为真时返回 `categoryFolderName(note.category)`（`<归类>影视`，已带「影视」不叠加），否则空串；`NotesController.syncNoteToFolder` 将子文件夹名传给 `syncNoteFile / syncNoteAudio` → `NativeBridge` → `LibraryStore`；`LibraryStore` 用 `note_folders` 映射记录每个 key 所在子文件夹，`ensureChildFolder` 查找 / 创建目录，旧文件归类变化时 `DocumentsContract.moveDocument` 移动（失败回退新建 + 删除旧文件），删除笔记时清理 folder 映射；切换开关调用 `notes.syncAllToFolder()` 立即重排。

## 8.6 学习日志与学习日历（v2.3）

- **存储与事件**：`study-log.js` 维护 `fl.studyLog.v1`。`recordStudyEvent(log, dateKey, type, detail)` 支持 `created`（新建 +1，记录 `createdIds`）、`reviewed`（回看 +1，记录 `reviewedIds`）、`listens`（读音 +amount）；单日列表去重并限制长度，计数规整为非负整数。`seedStudyLogFromNotes(log, notes)` 在加载笔记 / 刷新 / 打开日历时按 `createdAt` 把旧笔记补入当天 `createdIds` 并保持 `created = max(created, createdIds.length)`，不修改已有 `reviewed` / `listens`。
- **日期与范围**：日期键按本地时区生成（`YYYY-MM-DD`）；`parseDateKey` 拒绝非法日期；`buildMonthGrid(year, month)` 以周一为第一列输出固定 42 格（含前后月补齐与 `inMonth` 标记）；`weekRangeOf` 返回周一 → 周日，`monthRangeOf` 返回 1 号 → 月末。
- **评价**：`dayScore = created × 10 + reviewed × 3 + listens × 1`；`evaluateDay / Week / Month` 分别按当天、所在周、所在月累计，输出 `{ kind, level, grade, label, text, score, metrics, range }`。等级五档：`0 未开始 / 1 轻量 / 2 稳定 / 3 高效 / 4 沉浸`；阈值日 `[10,30,60]`、周 `[30,100,240]`、月 `[120,400,1000]`。`metrics` 含 `created / reviewed / listens / activeDays / days`（日指标 `days=1`）。
- **界面**：`#modal-calendar` 由 `StudyCalendar` 控制。左侧 `#cal-grid` 渲染 42 格，格子带 `data-date / data-level / data-created / data-reviewed / data-listens`，内部显示新建数徽标与等级圆点；右侧三张评价卡 `#cal-eval-day / #cal-eval-week / #cal-eval-month` 与 `#cal-notes-list / #cal-reviewed-list`。点击日期调用 `selectDate`；点击工具有 `data-note-id` 的笔记会先 `close()` 再 `onOpenNote(id)` → `notes.openEditor(id)`。
- **接线**：`NotesController` 的 `ctx.onStudyEvent(type, detail)` → `app.js logStudyEvent`：`createFromAnalysis` 上报 `created`；`openEditor` 在 `count=true` 时上报 `reviewed`；`countListen` 在非 fresh 会话上报 `listens`（`fresh` 早期返回）。`app.js` 在 `notes.init()` 及笔记变动时补登并刷新日历；`handleNativeBack`、`isAnyModalOpen`、全局 Esc 分支优先处理日历；`window.__frameLingo` 暴露 `studyLog`、`calendar`、`openCalendar`、`closeCalendar`。

## 8.7 控制条音量与笔记默认预览（v2.3.1）

- **容器断点**：`.theater` 设 `container-type: inline-size; container-name: player`。`@container player (max-width: 770px)` 时控制条折两行、`.ctrl-center` 隐藏（手机竖屏 / 窄分栏 / 1300×900 触控平板）；`(min-width: 771px) and (max-width: 900px)` 时保持单行紧凑音量；`>900px` 保持横向滑条。
- **紧凑音量**：`index.html` 的 `#vol-control.ctrl-center` 内含 `#btn-mute` 与 `#vol-pop`（`#vol-pop-val` 百分比、`#volume` 滑条、`#btn-mute-pop` 静音 / 取消静音）。紧凑查询下 `.vol-pop` 绝对定位在按钮上方且默认 `display:none`，滑条使用 `writing-mode: vertical-lr; direction: rtl`。`Player.isCompactVolume()` 以 `getComputedStyle(#vol-pop).position === 'absolute'` 判定；紧凑时 `#btn-mute` 点击开关 `.is-vol-open` 与 `aria-expanded`（不直接静音），`#btn-mute-pop` 与 `M` 键执行 `toggleMute()`；`onVolumeChange()` 同步图标、标题、滑条值、`--vol`、百分比与 `fl.volume.v1`。文档 `pointerdown` 在 `.vol-control` 之外时收起，全局 Esc 在 `app.js onGlobalKeydown` 中优先收浮层；`ResizeObserver` 监听 `#vol-control` 跨断点时调用 `syncVolumeMode()`。
- **默认预览**：`NotesController.openEditor(id, { count = true, mode = 'preview' })` 把 `ed.mode` 设为 `startMode`（非 `'edit'` 时即 `'preview'`）并调用 `setContentMode(startMode)`；`createFromAnalysis` 仍以 `{ count: false }` 打开（`fresh=true`）。`setContentMode('preview')` 渲染 `renderMarkdown(content)` 到 `#ne-content-preview` 并隐藏 `#ne-content`；编辑输入时若处于预览会实时 `updatePreview()`。

## 8.8 笔记模式顶部学习日历入口（v2.3.2）

- `#notes-screen > .nv-head` 现有三个直接子项：`.nv-title`、`#nv-calendar-btn.nv-cal-btn`、`.nv-controls`。`.nv-head` 仍为 `display:flex; flex-wrap:wrap; justify-content:space-between`；`.nv-cal-btn { margin-left:auto; flex:none }` 使桌面单行时按钮贴近右侧控制条左侧并落在顶部中部（1440px 下按钮约 650–746px，接近视口中心 720px），空间不足时控制条自动换行、日历按钮随第一行右对齐；≤480px 隐藏 `.nv-cal-label`、按钮宽 36px。
- 事件：`app.js` 绑定 `#nv-calendar-btn` → `openStudyCalendar()`（与笔记栏 `#btn-notes-calendar` 同一函数、同一 `#modal-calendar`）。`handleNativeBack()` 与 `onGlobalKeydown()` 中日历关闭分支在 `state.appMode === 'notes'` 退出判断之前，因此关闭日历不会离开笔记模式；日历内点击笔记走 `StudyCalendar.onOpenNote` → `notes.openEditor(id)`，关闭编辑器回到笔记模式。
- 视觉：高 38px 深色描边胶囊（`--line` / 白色 4.5% 底），图标 16px，悬停杏橙柔光；≤700px 高 34px。

## 8.9 Obsidian 一键导入（v2.4）

- **纯导出计划**：`obsidian-export.js` 的 `buildObsidianPlan(notes, { exportedAt })` 返回内存文件列表。目标目录根直接平行放 `<归类>影视/`（`categoryFolderName(category)`；未归类 `未归类/`），不额外套 `FrameLingo/`。每篇笔记输出 `<标题>.md` 与 `<标题>.assets/`：`<标题> - 批注.<ext>`、`<标题> - 原图.<ext>`、`<标题> - 原声N.<ext>`、`结构化数据.json`；根目录 `.framelingo-export.json` 为清单。同名笔记追加短 id（`标题 (ab12cd)`），文件名非法字符清理。
- **Markdown**：YAML frontmatter 写 `title / tags / category / video / time / timeSeconds / tier / views / listens / noteId / source / created / updated`；正文依次为 `![[批注图]]`、`> [!info] 来源` callout（视频、归类、时间、`[[原图]]`）、原 AI 讲解 Markdown、`## 原声`（`![[...wav]]` + 台词）、`## 我的批注`；不内嵌 base64。
- **侧车数据**：`结构化数据.json` 保留 `strokes`、`analysis`、`comments` 与全部元数据、附件映射，去掉二进制 data URL；批注图 / 原图 / 原声按原字节写出（WAV 从 data URL 解码）。
- **ZIP**：`buildZipStore` 纯 JS 实现 store（不压缩）ZIP：UTF-8 文件名标志、CRC32、显式目录项；ZIP 解压后与方法 1 目录结构一致。
- **桌面写入**：`obsidian-sync.js` 通过 `showDirectoryPicker({ id:'framelingo-obsidian', mode:'readwrite' })` 让用户选目录，目录句柄写入 IndexedDB `kv` `obsidian.dir.v1`；`queryPermission / requestPermission` 处理授权；`writePlanToFs` 递归 `getDirectoryHandle(..., { create:true })` 建目录并用 `createWritable()` 写每个文件；ZIP 通过 Blob 下载。
- **Android 写入**：`MainActivity` 新增 `REQ_OBSIDIAN = 1004`，`ACTION_OPEN_DOCUMENT_TREE` 选择目录并持久授权，回调 `library.setObsidianTree(uri)` → `__frameLingoOnObsidianFolderPicked`；`LibraryStore.writeObsidianFile(relativePath, mime, base64)` 按 `/` 拆分、`ensureChildFolder` 递归建多级目录、同名覆盖写，拒绝 `..` 与非法路径段（`cleanObsidianSegment`）；ZIP 经 `writeObsidianFile` 写到已选文件夹根目录。
- **界面**：`#modal-obsidian`；入口 `#btn-notes-obsidian`（笔记列表工具条）与 `#nv-obsidian-btn`（笔记模式顶部 `.nv-quick`，与 `#nv-calendar-btn` 并排）。显示目标文件夹、进度 `#obs-progress`、结果 `#obs-result`；`isAnyModalOpen` 与返回键 / Esc / 遮罩只关模态框。`window.__frameLingo.obsidian` 暴露测试钩子。
- **边界**：全量覆盖导入（同路径覆盖，不做 manifest 增量、冲突跳过或旧文件删除）；无头 Chromium 将 OPFS 句柄存入 IndexedDB 后刷新会崩溃，自动化测试不覆盖刷新持久化。

### 8.9.1 默认仅笔记、异步进度与一键清理（v2.4.1）

- **导出计划**：`buildObsidianPlan` / `buildObsidianPlanAsync` 默认 `includeAssets=false`（`OBSIDIAN_EXPORT_VERSION = 3`，v2.4.3 起）：只生成 Markdown 与根清单，清单 `mode: "notes"` / `includeAssets: false` / `assetCount: 0` / `assetFolders: []`，frontmatter `attachments: false`，不输出 `![[批注图]]` / `[[原图]]` / `![[...wav]]`；原声段落仍输出 `### 原声 N（时长）` + 台词。`includeAssets: true`（弹窗 `#obs-include-assets`，偏好 `localStorage['fl.obsidianPrefs.v1']`）时才解析 base64 并写入与笔记文件夹同级的独立资产文件夹（见 8.9.3），frontmatter `attachments: true`、`mode: "full"`、清单带 `assetFolders`。`buildObsidianCleanupPlan(notes)` 复用同一套 `resolveNoteEntries` 命名 / 去重规则输出 `assetFolders` + `legacyAssetDirs` + `targets`。
- **异步分片**：`buildNoteFileSteps` generator 在附件 / 音频解析处 yield；`buildObsidianPlanAsync` 在每条笔记与每个附件之间 `await yieldFn()` 并回调 `onProgress(done, total, title)`；同步 `buildObsidianPlan` 直接驱动同一 generator。`planToZipList` / `buildZipStoreAsync` / `buildObsidianZipAsync` 逐条目让出并回调进度，字节与同步 ZIP 一致。`obsidian-sync.js` 的 `yieldToMain()`（`setTimeout 0`）驱动 `writePlanToFs` / `writePlanToNative` / `makeObsidianZip` / `writeZipToNative` / 清理函数逐文件逐目录让出主线程。`#obs-progress` 含 `#obs-progress-text`、`#obs-progress-pct`、`#obs-progress-track`（`role="progressbar"` / `aria-valuenow`）、`#obs-progress-fill`；成功后停在 100%。
- **清理附件**：`#obs-clean-btn` → `confirmDialog` → `cleanupObsidianAssetsFs`（FSA 逐段 `getDirectoryHandle(create:false)` + `removeEntry(leaf, { recursive:true })`，NotFound 跳过）或 `cleanupObsidianAssetsNative`（`bridge.deleteObsidianPath(path, true)` → `NativeBridge.deleteObsidianPath` → `LibraryStore.deleteObsidianPath`；`deleteDocRecursive` 用 `buildChildDocumentsUriUsingTree` 枚举子文档并递归 `DocumentsContract.deleteDocument`）。删除后以仅笔记计划异步重写 `.md` 与清单（移除附件嵌入），自动取消 `obsidianWithAssets` 并保存偏好。`window.__frameLingo.obsidian` 暴露 `cleanup` / `status().includeAssets`。

### 8.9.2 原声段落放在台词原文下方（v2.4.2）

- `obsidian-export.js` 导出 `placeAudioUnderDialogue(body, audioLines)`：按行查找 `^##\s+台词原文\s*$`，以之后第一个 `^##\s+` 或 `^-{3,}$` 作为小节结束位置，把原声段落（`## 原声` + `### 原声 N（时长）` + 可选 `![[...wav]]` + 台词）插到该位置；没有 `## 台词原文` 时追加到正文末尾；空正文直接返回原声段。`buildObsidianMarkdown` 先生成原声段落再与正文合并，之后仍追加 `## 我的批注`（保持在最后）。
- `notes.js` 的 `buildNoteMarkdown` 内置同一 `placeAudioUnderDialogue` 规则：导出 Markdown / Android `syncNoteFile` 同步的 `.md` 中，`## 原声`（`- 原声 N（时长）：台词` 或旁路 WAV 链接）位于 `## 台词原文` 下方，无该小节时仍在正文末尾；`## 我的批注` 保持最后。Obsidian 仅笔记 / 含附件、方法 1 / ZIP 与笔记导出 / 同步共用此版式。

### 8.9.3 独立资产文件夹（v2.4.3）

- **目录**：目标目录下 `<归类>影视/`（未归类 `未归类/`）只放 `<标题>.md`；含附件时资产写入同级独立文件夹 `obsidianAssetFolderFor(notesFolder)` = `<归类>影视资产.assets/`（未归类 → `未归类资产.assets/`），不再在笔记文件夹内部建 `<标题>.assets/`。资产文件名为 `<标题> - 批注.<ext>`、`<标题> - 原图.<ext>`、`<标题> - 原声N.<ext>`、`<标题> - 结构化数据.json`（侧车前加 `<标题> - ` 防止同归类多篇笔记重名）。仅笔记模式不创建资产文件夹。
- **计划与清单**：`OBSIDIAN_EXPORT_VERSION = 3`；`finalizePlan` 用 `assetFolders`（按归类去重）替代 `assetDirs`，`folders` 含附件时包含笔记文件夹与资产文件夹；`buildNoteFileSteps` 的 `assetPath` 指向独立资产文件夹，Markdown 内 `![[...]]` 仍为文件名引用（Obsidian 在库内解析到资产文件夹）。
- **清理**：`buildObsidianCleanupPlan(notes)` 返回 `{ noteCount, assetFolders, legacyAssetDirs, targets }`；`legacyAssetDirs` 按当前笔记生成旧版 `<归类>影视/<标题>.assets` 路径（含重名短 id）；`targets = [...assetFolders, ...legacyAssetDirs]`。`obsidian-sync.js` 的 `cleanupTargets` 读取 `targets`（兼容旧 `assetDirs`），桌面 `removeEntry(recursive)` / Android `deleteObsidianPath(path, true)` 逐项删除，旧版目录不存在时 NotFound / `not-found` 跳过；清理后仍以仅笔记计划刷新 `.md` 与清单。状态摘要字段为 `assetFolders / legacyAssetDirs / targetCount / removed / missing / refreshed`。

### 8.9.4 增量导入（v2.4.4）

- **清单**：`OBSIDIAN_EXPORT_VERSION = 4`，`.framelingo-export.json` 新增 `notes` 映射（键 `note.id || mdPath`）→ `{ path, mode, fingerprint, assetCount, exportedAt }`；`buildObsidianPlan` / `buildObsidianPlanAsync` 返回 `writtenNoteCount / skippedNoteCount / assetCount / writtenAssetCount / skippedNotePaths`。
- **指纹**：`obsidianNoteFingerprint(note, { includeAssets })`（cyrb53 变体 `hashText`，输出 11 位 base36）覆盖 `OBSIDIAN_EXPORT_VERSION`、`mode`、id、title、sanitized category、tags、content、videoName、time、viewCount、listenCount、createdAt、updatedAt、comments[].text、strokes、analysis、baseImage / annotatedImage 的 data URL 长度与头尾 48 字符、audioClips 元数据 + data URL 长度与头尾 48 字符；不扫描整段 base64。
- **计划**：`createPlanCtx` 接收 `previousManifest` / `force`，`manifestNotes` 复制旧 `notes` 条目；`notePlanDecision` 判断 `!force && prev && prev.fingerprint === fp && prev.mode === mode && prev.path === mdPath` 时 `recordSkipped`（不进入 `buildNoteFileSteps`，计入 `assetCount` 旧 `assetCount`），否则 `recordWritten`（只生成该篇文件并更新清单条目）。`finalizePlan` 始终写清单（`exportedAt` 更新），`folders / assetFolders` 按当前全部笔记计算；旧版无 `notes` 清单视为无标记全量。
- **读取清单**：桌面 `obsidian-sync.js` 的 `readObsidianManifestFs(handle)`（`getFileHandle(OBSIDIAN_MANIFEST_NAME, {create:false})` + `getFile()` ≤2MB + JSON 校验 `kind === 'obsidian-export'` 且 `notes` 为对象）；Android `LibraryStore.readObsidianFile(relativePath, maxBytes)`（SAF 逐段 `findChild`、`cleanObsidianSegment` 与写入一致、`openInputStream` 读至 2MB，返回 `{ ok, path, bytes, text }`，NotFound → `not-found`，超限 → `too-large`）→ `NativeBridge.readObsidianFile` → `bridge.js readObsidianFile` → `readObsidianManifestNative()`。失败 / 旧清单均返回 null 回退全量。
- **流程**：`runObsidianImport` 默认读取清单并传 `{ previousManifest, force: obsidianForceFull }`；ZIP 始终 `{ previousManifest: null, force: true }`；清理重写仅笔记计划得到仅笔记指纹清单。`#obs-force-full` 一次性开关成功后复位；`status()` 增加 `forceFull`，`lastResult` 含 `writtenNoteCount / skippedNoteCount / writtenAssetCount / forceFull`。进度阶段文案「正在检查笔记 x / y」，结果区分全部跳过与部分更新。

## 9. 隐私与安全

- API Key 只写入本机 `localStorage`（Android 应用私有目录 WebView 存储）；不写入笔记、导出文件或代码仓库。
- 只有按下解析时为当前帧截图与当前字幕文本发起模型请求；视频文件本身从不上传。
- 自定义词库、笔记、原声片段都只保存在本机 IndexedDB（Android 可选同步到用户指定的 SAF 笔记文件夹）。
- 本机回环服务（Android）绑定 `127.0.0.1`；桌面 `server.mjs` 用于本机使用，默认监听所有网卡以方便局域网访问，请只在可信网络运行。

# 更新日志

本项目遵循按版本号递增的迭代记录。当前版本 **v2.4.4**。

## v2.4.4（2027-01-02）— Obsidian 增量导入：内容指纹跳过未变化笔记

- **清单与指纹**：`OBSIDIAN_EXPORT_VERSION = 4`，`.framelingo-export.json` 新增 `notes` 映射（id → `{ path, mode, fingerprint, assetCount, exportedAt }`）；`obsidianNoteFingerprint(note, { includeAssets })` 用 cyrb53 哈希覆盖导出相关字段（标题 / 归类 / 标签 / 正文 / 视频 / 时间 / 浏览读音 / 时间戳 / 批注 / 笔画 / `analysis` / 图片与原声 data URL 长度与头尾片段）与模式 / 版本，不扫描整段 base64。
- **增量计划**：`buildObsidianPlan` / `buildObsidianPlanAsync` 支持 `previousManifest` / `force`；指纹、模式、路径相同则跳过（不解析、不写 `.md` / 资产，仅重写更新后的清单并保留旧条目）；变化笔记只写自身文件；返回 `writtenNoteCount / skippedNoteCount / assetCount / writtenAssetCount / skippedNotePaths`；旧版无 `notes` 清单 / 缺失 / 损坏自动全量。ZIP 导入包始终完整导出；清理后写入仅笔记指纹。
- **读取清单**：桌面 `readObsidianManifestFs`（FSA `getFile()`）；Android 新增 `LibraryStore.readObsidianFile(relativePath, maxBytes)` → `NativeBridge.readObsidianFile` → `bridge.js` → `readObsidianManifestNative`（SAF 读 UTF-8，上限 2MB，NotFound → `not-found`）。
- **界面**：弹窗新增 `#obs-force-full`「本次全量重导（忽略已导入标记）」（一次性，成功后 / 打开弹窗 / 清理后自动复位）；进度阶段显示「正在检查笔记 x / y」；全部跳过显示「没有需要更新的笔记（全部 N 篇都没有变化，已跳过未重写，仅更新清单）」；部分更新显示「已导入 X 篇笔记 · …」+「跳过 S 篇未变化；本次写入 F 个文件」；截图 `v244-obsidian-modal.png`、`v244-obsidian-imported.png`、`v244-obsidian-cleaned.png`、`v244-obsidian-native-notes-mode.png`。
- **测试**：`tests/obsidian-sync.mjs` 5 步扩充（O1 指纹 / 全跳过 / 单篇更新 / 含附件增量 / `force` / 旧清单回退；O2 桌面再次导入全跳过、清理后跳过、新增 1 篇只写 1 篇、全量重导 4 篇后复位；O4 Android 假桥补 `readObsidianFile` 并验证增量跳过）；`npm test` 共 **14 套 139 步全部通过**。
- **版本 / APK**：`2.4.4` / `versionCode 20`；UA 保持 `framelingo/2.4`、`framelingo-android/2.4`；APK 7,083,239 字节，构建时间 2027-01-02 18:15:27，SHA-256 `068a3f67216ba935dc95e8ae936db3afef4d6205ee5587672d3efd011963b882`；`public/` 30 个文件经 `syncWebAssets` 同步并逐文件一致。

## v2.4.3（2026-12-29）— 笔记与资产分开：独立资产文件夹

- **目录结构**：含附件导入时，笔记仍写 `<归类>影视/<标题>.md`（未归类 → `未归类/`），资产改为写入同级的独立文件夹 `<归类>影视资产.assets/`（未归类 → `未归类资产.assets/`）：`<标题> - 批注.<ext>`、`<标题> - 原图.<ext>`、`<标题> - 原声N.<ext>`、`<标题> - 结构化数据.json`；笔记文件夹内部不再出现 `.assets/` 子目录，只保留 `.md`。`OBSIDIAN_EXPORT_VERSION = 3`，计划与清单用 `assetFolders` 列出独立资产文件夹；Markdown 的 `![[...]]` 嵌入保持文件名引用（Obsidian 解析到独立资产文件夹），仍位于 `## 台词原文` 下方；仅笔记模式不创建资产文件夹。
- **清理兼容**：`buildObsidianCleanupPlan` 返回 `assetFolders`（新结构独立资产文件夹，按归类去重）+ `legacyAssetDirs`（v2.4.1 及更早的 `<归类>影视/<标题>.assets/` 目录）+ `targets`；`cleanupObsidianAssetsFs` / `cleanupObsidianAssetsNative` 按 `targets` 递归删除（不存在跳过）。「清理已导入附件」删除独立资产文件夹并顺手清理旧版目录（如有），再刷新轻量 Markdown 并回到仅笔记模式；结果卡片显示「已清理 N 个资产文件夹 · 已刷新 M 篇轻量笔记」。
- **界面**：弹窗复选框说明、`#obs-format-hint`、清理按钮说明与确认框均更新为「笔记文件夹 / 同级独立资产文件夹」；截图 `v243-obsidian-modal.png`、`v243-obsidian-imported.png`、`v243-obsidian-cleaned.png`、`v243-obsidian-native-notes-mode.png`。
- **测试**：`tests/obsidian-sync.mjs` O1 校验独立资产文件夹路径、笔记文件夹内无资产、清单 `assetFolders`、清理计划（3 个资产文件夹 + 4 个旧版目录）；O2/O3/O4 校验 OPFS / ZIP / Android 假桥均将资产写入 `<归类>影视资产.assets/`、清理实际移除 3 个独立资产文件夹（Android 6 次 `deleteObsidianPath`，旧版目录返回 `not-found` 跳过）；`npm test` 共 **14 套 139 步全部通过**。
- **版本 / APK**：`2.4.3` / `versionCode 19`；UA 保持 `framelingo/2.4`、`framelingo-android/2.4`；APK 7,079,043 字节，构建时间 2026-12-29 09:12:14，SHA-256 `bc9300925a8795ec6b782228f7027a26a01efb34d06fae79748963ce14577583`；`public/` 30 个文件经 `syncWebAssets` 同步并逐文件一致。

## v2.4.2（2026-12-28）— 输出笔记语音放到台词原文下方

- **语音位置调整**：`obsidian-export.js` 新增纯函数 `placeAudioUnderDialogue(body, audioLines)`，把原声段落（`## 原声` / `### 原声 N（时长）` / 可选 `![[...wav]]` 嵌入 / 台词）插在正文 `## 台词原文` 小节之后、下一个 `##` 小节（生词 / 语法等）或 `---` 分隔线之前；正文没有 `## 台词原文` 时退回追加到正文末尾；`## 我的批注` 仍保持在最后。仅笔记与含附件两种 Obsidian 模式、方法 1 直写与 ZIP 顺序一致。
- **普通 Markdown 同步**：`notes.js` 的 `buildNoteMarkdown` 采用相同插入规则，Android 笔记文件夹同步的 `.md` 与“导出 Markdown”同样把 `## 原声` 放在 `## 台词原文` 下方（旁路 WAV 链接与其它内容不变）。
- **测试**：`tests/obsidian-sync.mjs` O1 扩充样例正文并断言仅笔记 / 含附件模式 `## 原声` 位于 `## 台词原文` 下方且早于 `## 生词与表达` / `## 语法与语感`，`## 我的批注` 在最后；补充无台词小节回退、遇到 `---` 分隔线、空正文边界；`tests/audio.mjs` A9 增加 `buildNoteMarkdown` 语音位置断言；`npm test` 共 **14 套 139 步全部通过**。
- **版本 / APK**：`2.4.2` / `versionCode 18`；UA 保持 `framelingo/2.4`、`framelingo-android/2.4`；APK 7,078,395 字节，构建时间 2026-12-28 19:49:12，SHA-256 `b2d260e65313ecfdef642d4fbcb38b86afb0e30af3999e2ca45017ba6835367c`；`public/` 30 个文件经 `syncWebAssets` 同步并逐文件一致。

## v2.4.1（2026-12-28）— Obsidian 默认仅笔记 + 异步进度 + 一键清理附件

- **默认仅笔记（轻量）**：`obsidian-export.js` 的 `buildObsidianPlan` / `buildObsidianPlanAsync` 默认 `includeAssets=false`，只写 `<归类>影视/<标题>.md` + 根 `.framelingo-export.json`，跳过 base64 解析与 `.assets/`；Markdown 保留 YAML frontmatter（新增 `attachments: false`）、来源 callout、AI 讲解、`## 原声` 台词与 `## 我的批注`，不含附件嵌入。`#modal-obsidian` 新增 `#obs-include-assets`「同时导入附件」（默认关，偏好 `fl.obsidianPrefs.v1`），勾选后恢复完整 `.assets/`（批注图、原图、原声 WAV、`结构化数据.json`，`attachments: true`）；方法 1 直写与 ZIP 均遵循该选择。
- **异步分片 + 进度百分比**：`obsidian-export.js` 改为 generator 分步 + `buildObsidianPlanAsync` / `buildZipStoreAsync` / `buildObsidianZipAsync`；`obsidian-sync.js` 新增 `yieldToMain()`，写入 / ZIP / 清理全部 async 并在笔记、附件、文件之间让出主线程。`#obs-progress` 改为进度卡片（阶段文案 + 百分比 + `role="progressbar"` / `aria-valuenow` 进度条），完成后停在 100%；任务进行中禁用按钮与复选框、Esc / 返回 / 关闭不打断。
- **一键清理已导入附件**：新增 `#obs-clean-btn`「清理已导入附件」与 `buildObsidianCleanupPlan`；确认后桌面 `removeEntry(..., { recursive:true })`、Android 原生 `LibraryStore.deleteObsidianPath(relativePath, true)`（`deleteDocRecursive` 递归 SAF 文档 + `NativeBridge.deleteObsidianPath` + `bridge.js` 封装）删除 `.assets` 目录，并用仅笔记计划刷新 `.md` 与清单（移除附件嵌入）、自动取消附件勾选回到仅笔记模式；结果与进度显示清理数量与刷新篇数。
- **测试**：`tests/obsidian-sync.mjs` 仍 5 步并扩充（默认仅笔记计划 / 清理计划 / 可选附件 / 异步计划与 ZIP 字节一致、桌面仅笔记导入 + 进度中间值 + 附件 + 清理后刷新、ZIP 两种模式、Android 假桥 `deleteObsidianPath` 清理）；`npm test` 共 **14 套 139 步全部通过**。截图 `v241-obsidian-modal.png`、`v241-obsidian-imported.png`、`v241-obsidian-cleaned.png`、`v241-obsidian-native-notes-mode.png`。
- **版本 / APK**：`2.4.1` / `versionCode 17`；UA 保持 `framelingo/2.4`、`framelingo-android/2.4`；APK 7,150,967 字节，构建时间 2026-12-28 19:36:18，SHA-256 `8aaa79695cedf6cc30341cff3e63321b358fc634c6001ec912013a3d907fc151`；`public/` 30 个文件经 `syncWebAssets` 同步并逐文件一致。

## v2.4.0（2026-12-27）— Obsidian 一键导入 + 原声加速与高音质

- **Obsidian 一键导入（方法 1 直写 + 方法 2 ZIP）**：新增 `public/js/obsidian-export.js`（纯导出计划 / Markdown / 侧车 / store ZIP）与 `public/js/obsidian-sync.js`（FSA 目录句柄持久化与写入、Android 原生写入、ZIP），及 `#modal-obsidian`（入口：笔记列表 `#btn-notes-obsidian`、笔记模式顶部 `#nv-obsidian-btn`）。目标文件夹根目录直接平行放 `<归类>影视/`（未归类 → `未归类/`），每篇 `<标题>.md` + `<标题>.assets/`（批注图、原图、原声 WAV、`结构化数据.json`）+ 根 `.framelingo-export.json`；YAML frontmatter + `![[...]]` + `> [!info] 来源` + `## 原声` + `## 我的批注`，不再内嵌 base64。桌面 `showDirectoryPicker` 句柄存 IndexedDB `obsidian.dir.v1`，Android 新增 SAF `REQ_OBSIDIAN` 与 `LibraryStore.writeObsidianFile` 递归建目录覆盖写入；ZIP 桌面下载 / Android 写入已选文件夹。
- **原声截取加速**：`audio-clip.js` 改用 `createScriptProcessor(2048, 2, 2)` 直接抓 PCM，移除 MediaRecorder + decodeAudioData；标准音质以 3× 倍速（`preservesPitch=false`）抓取后按 `ctx.sampleRate/3` 还原并重采样到 16kHz 单声道；新增 `AUDIO_CAPTURE_LATENCY=0.16` 管线延迟补偿并多录尾巴。
- **原声音质模式**：`fl.audioPrefs.v1` 新增 `quality`（`standard` / `high`），设置 `#audio-pref-quality`；高音质 1× 原速保留采样率（44.1/48kHz）与立体声 16-bit PCM WAV；`encodeWavPcm16Multi`、`sanitizeAudioClip` 的 `quality / sampleRate / channels`、结果区 / 原声条 / 提示文案同步更新。
- **测试**：新增 `tests/obsidian-sync.mjs`（5 步：O1 纯模块 / 计划 / ZIP；O2 桌面 FSA + OPFS 直写；O3 桌面 ZIP 下载；O4 Android 假原生桥；O5 无错误）；`tests/audio.mjs` 增至 9 步（A1 立体声 WAV 与音质字段、A4 标准 3× 加速与耗时断言、A8 高音质模式并恢复标准、A9 原导出 / 导入）；`npm test` 共 **14 套 139 步全部通过**。截图 `v240-obsidian-modal.png`、`v240-obsidian-imported.png`、`v240-obsidian-native-notes-mode.png`、`audio-04-quality-pref.png`、`audio-05-high-quality-result.png`。
- **版本 / APK**：`2.4.0` / `versionCode 16`；UA 更新为 `framelingo/2.4`、`framelingo-android/2.4`；APK 7,070,499 字节，构建时间 2026-12-27 18:38:19，SHA-256 `71f5d87ef21c291280b84ed24db91977b04831aa6c28d1978f871fa81f0f229f`；`public/` 30 个文件经 `syncWebAssets` 同步并逐文件一致。

## v2.3.2（2026-12-27）— 笔记模式顶部新增学习日历入口

- **入口**：`#notes-screen > .nv-head` 的标题区与右侧控制条之间新增 `#nv-calendar-btn`（日历图标 +「学习日历」深色描边胶囊，`aria-label="打开学习日历"`）；桌面宽屏位于右侧控制条左侧、约居中于顶部空白区，点击调用 `openStudyCalendar()` 打开同一份 `#modal-calendar` 学习日历。
- **交互**：`Esc`、Android 返回键、关闭按钮与遮罩都只关日历，仍留在笔记模式；从日历点击当天记录打开编辑器，关闭编辑器后回到笔记模式并刷新卡片浏览计数。
- **手机适配**：≤700px 按钮高 34px；≤480px 隐藏文字、缩为 36px 日历图标按钮，位于第一行标题右侧、控制条上方，390×844 无横向溢出。
- **测试**：`tests/study-calendar.mjs` 增至 **6 步**（新增 K5：桌面入口位置 / 不重叠 / 中心接近视口中心 / 打开日历 / Esc 与返回键留笔记模式 / 从日历点笔记再返回；手机 390×844 图标按钮在屏内、无溢出、可打开日历且返回键留笔记模式；原无脚本错误顺延为 K6）；截图 `v232-notes-mode-calendar-entry.png`、`v232-notes-mode-calendar-open.png`、`v232-notes-mode-calendar-mobile.png`。`npm test` 共 **13 套 133 步全部通过**。
- **版本 / APK**：`2.3.2` / `versionCode 15`；UA 保持 `framelingo/2.3`、`framelingo-android/2.3`；APK 7,050,989 字节，构建时间 2026-12-27 10:53:34，SHA-256 `25f7ed5744136ff47a7c5e9d0594aa51e44ef3ec6652a701d37b0275a91ec2e2`；`public/` 28 个文件经 `syncWebAssets` 同步并逐文件一致。

## v2.3.1（2026-12-27）— 平板缩小音量浮层 + 笔记默认预览

- **平板缩小状态音量折叠**：控制条窄容器折行断点由 660px 提高到 **770px**（≤770px 折两行并隐藏 `.ctrl-center`，如 1300×900 触控平板容器约 674px）；**771–900px** 保持单行但音量区默认只显示一个喇叭按钮 `#btn-mute`，点按后在按钮上方展开竖直音量浮层 `#vol-pop`（`writing-mode: vertical-lr; direction: rtl` 竖直滑条 + 百分比 + 静音 / 取消静音按钮）；再次点喇叭、点浮层外或 `Esc` 收起；>900px 全宽保持横向滑条与喇叭直接静音；`M` 快捷键始终可直接静音。`ResizeObserver` 跨断点同步，`prefers-reduced-motion` 下关闭入场动画。
- **打开笔记默认预览**：`NotesController.openEditor(id, { count = true, mode = 'preview' })` 默认把正文区切到预览模式（渲染后的 Markdown）；生成后自动打开、列表 / 笔记模式 / 学习日历 / 相关笔记打开都先呈现预览，需要修改再点「编辑」，切回预览实时更新；`fresh` 免计规则与保存 / 导出逻辑不变。
- **测试**：新增 `tests/tablet-ui.mjs`（5 步：T1 1400×1000 触控平板紧凑音量 / 竖直浮层 / 滑条同步 / 静音 / 点外与 Esc / `M`；T2 1300×900 两行控制条不溢出；T3 1696×1200 全宽横向音量条回归；T4 打开已有 / 新生成笔记默认预览、切编辑实时预览、放弃修改不改原笔记；T5 无脚本错误）；既有 `tests/smoke.mjs`、`tests/study-modes.mjs`、`tests/study-calendar.mjs` 补默认预览断言。`npm test` 共 **13 套 132 步全部通过**。截图 `v231-tablet-compact-volume.png`、`v231-tablet-volume-popover.png`、`v231-tablet-two-row.png`、`v231-tablet-full-volume.png`、`v231-note-preview-default.png`。
- **版本 / APK**：`2.3.1` / `versionCode 14`；UA 保持 `framelingo/2.3`、`framelingo-android/2.3`；APK 7,104,115 字节，构建时间 2026-12-27 10:37:59，SHA-256 `01b3b7c71ee21c33a10b4e60537f7f3fbddee2a12d3331aa25850b8a6258c408`；`public/` 28 个文件经 `syncWebAssets` 同步并逐文件一致。

## v2.3.0（2026-12-27）— 学习日志 / 学习日历 + 文案精简

- **学习日志（`public/js/study-log.js`）**：`localStorage['fl.studyLog.v1'] = { version: 1, days: { 'YYYY-MM-DD': { created, reviewed, listens, createdIds, reviewedIds } } }`；按本地日期记录新建笔记、回看笔记、读音次数（ID 去重）；旧笔记 / 导入备份按 `createdAt` 补登到当天新建，不覆盖既有回看 / 读音。每日得分 = 新建 ×10 + 回看 ×3 + 读音 ×1；日 / 周 / 月五档 **未开始 / 轻量 / 稳定 / 高效 / 沉浸**，阈值 `[10,30,60]` / `[30,100,240]` / `[120,400,1000]`；周一周起始、固定 42 格月历。
- **学习日历（`public/js/study-calendar.js` + `#modal-calendar`）**：笔记栏右上角日历图标按钮 `#btn-notes-calendar` 打开；左侧月历支持上 / 下月、今天、方向键选日，格子显示新建数徽标与按等级着色的圆点；右侧为选中日的当日 / 本周 / 本月评价卡与当天记录 / 回看的笔记列表，点击笔记打开编辑器；关闭按钮 / Esc / 遮罩 / Android 返回键均可关闭且不离开当前页面；手机端改为底部弹层上下单列并适配安全区。
- **行为接入**：`notes.js` 经 `ctx.onStudyEvent` 上报 `created`（`createFromAnalysis`）、`reviewed`（`openEditor` 且 `count=true`）、`listens`（非 fresh 会话的 `countListen`，与 `listenCount` 同规则）；`app.js` 管理日志加载 / 保存 / 补登 / 实时刷新并暴露 `window.__frameLingo.studyLog / calendar / openCalendar / closeCalendar`。
- **文案精简**：设置弹窗的自归类 / 原声说明、指南三步说明、词库规则与模板提示、成就摘要、原声提示、笔记编辑器占位符与笔记模式空态收紧；测试断言的既有文案保持不变。
- **测试**：新增 `tests/study-calendar.mjs`（5 步：K1 日志 / 网格 / 补登 / 评价纯模块；K2 桌面空日历与入口 / 关闭链路；K3 种子笔记 + 日周月评价 + 点日期与笔记 + 真实行为记录 + 刷新持久化；K4 手机 390×844 单列；K5 无脚本错误）；截图 `v23-calendar-empty.png`、`v23-calendar-activity.png`、`v23-calendar-mobile.png`。`npm test` 共 **12 套 127 步全部通过**。
- **版本 / APK**：`2.3.0` / `versionCode 13`；UA `framelingo/2.3`、`framelingo-android/2.3`；APK 7,048,681 字节，构建时间 2026-12-27 09:21:43，SHA-256 `f44356851cb2c8b4baa1a71f2c4c2eb6d9f7880990777fda1162bd4107cfdf19`；`public/` 28 个文件经 `syncWebAssets` 同步并逐文件一致。

## v2.2.1（2026-12-26）— 外部字幕匹配修复：`S2 08` 季 + 集号写法

- **问题**：`Sousou no Frieren S2 08.mkv` 这类「季标记 `S2` + 空格 + 集号 `08`（省略 `E`）」命名此前被当作无编码，文件夹内 `S02E01`–`S02E10` 全部进入「字幕来源」。
- **修复**：`public/js/episode-match.js` 新增「季号 + 分隔符 + 集号」识别（`S2 08` / `S2 - 08` / `S02.08` / `S02_08` / `Season 2 08` / `S1_3` → `S02E08` 等），并排除 `S2 1080p` / `S2 2024` / 仅 `S2` 的误判。10 份字幕只保留同集 `S02E08`，来源下拉仅 1 项外挂字幕，toast「已按 S02E08 匹配 1 份字幕，剔除 9 份不匹配字幕」；追加其他集字幕仍被剔除；内封字幕轨仍不参与过滤。
- **测试**：`tests/auto-classify.mjs` 增至 5 步（C1 新增命名与不误判断言；新增 C4 端到端回归，截图 `v221-frieren-s2-08-subtitle-match.png`；原无脚本错误改为 C5）；`npm test` 共 **11 套 122 步全部通过**。
- **版本 / APK**：`2.2.1` / `versionCode 12`；UA 保持 `framelingo/2.2`、`framelingo-android/2.2`；APK 7,037,792 字节，构建时间 2026-12-26 19:58:08，SHA-256 `189eda4c204e419f24ae364001008420e9c1f74866f9041492482b17752ab3a0`。

## v2.2.0（2026-12-26）— 剧集字幕自动匹配 / 成就笔记分不设上限 / 自动归类与自归类

- **外部字幕按剧集编码自动匹配（内封不检测）**：新增 `public/js/episode-match.js`（`extractEpisodeCode` 识别 `S01E03` / `s1e3` / `S01.E03` / `Season 1 Episode 3` / `1x03` / `第1季第3集` / `第3集` / `EP03` / `E03`；`matchEpisodeSubtitles` 在视频有编码时只保留编码一致的外部字幕，不匹配的剔除，视频无编码保持原样）。所有外部字幕入口（桌面文件夹 / 多选 / 拖入 / 追加字幕 / Android `getVideoSubtitles`）统一过滤并 toast 提示；内封文本 / PGS 字幕轨不受影响。
- **成就点不设上限 + 新增 100 / 200 / 500 / 1000 篇成就**：`NOTE_POINTS_PER_NOTE = 1`，每篇笔记额外 +1 成就点（`points = definitionPoints + notePoints`，删除笔记相应减少，旧笔记计入）；新增 `notes_100` 笔记达人（+100）、`notes_200` 笔记学者（+150）、`notes_500` 笔记大师（+250）、`notes_1000` 千篇宗师（+500），共 **20 项 / 1735 定义分**；顶部按钮、成就面板分数区与元信息显示「不设上限 · 每篇笔记 +1」和「成就 a / 1735 + 笔记分 b」。
- **自动归类 + 自归类设置**：新增 `public/js/note-category.js`；归类标签 = 视频所在文件夹名（桌面 `webkitRelativePath` 父目录 / Android 扫描视频记录 `folderName`），笔记新增 `category` 字段并在笔记编辑器 / 列表 / 笔记模式卡片显示归类胶囊，Markdown 元信息带 `归类：`；笔记模式新增「归类」筛选（全部归类 / 各归类 / 未归类，保存于 `fl.notesView.v1.category`），工作区笔记列表新增归类筛选栏与含归类的搜索。设置新增「自归类笔记到文件夹」开关（`fl.classifyPrefs.v1 = { autoFolder }`，默认关）：开启后 Android 笔记文件夹同步自动创建 `<视频文件夹名>影视` 子文件夹并把该作品笔记 Markdown 与原声写入；切换开关会 `syncAllToFolder()` 重排已有笔记；关闭移回根目录；未归类笔记始终在根目录。`NativeBridge.syncNoteFile / syncNoteAudio` 增加 subfolder 参数，`LibraryStore` 支持创建 / 查找子文件夹、`DocumentsContract.moveDocument` 移动（失败回退新建 + 删除）、folder map 与视频 `folderName` 扫描。
- **测试**：新增 `tests/auto-classify.mjs`（4 步，C1–C4，截图 `v22-notes-category.png`）；`tests/notes-mode.mjs` 更新为 20 项 / 1735 定义分 + 笔记分（100 / 200 / 500 / 1000 / 1234 篇校验）；`tests/native-sim.mjs` 假桥支持 folder 并新增 M19（自归类子文件夹同步 / 关闭移回 / 刷新保留）；UA 断言更新为 2.2。`npm test` 共 **11 套 121 步全部通过**。
- **版本 / APK**：`2.2.0` / `versionCode 11`；UA `framelingo/2.2`、`framelingo-android/2.2`；APK 7,037,628 字节，构建时间 2026-12-26 19:21:41，SHA-256 `6656ef28ddfc0c19807264173d1314686145a20f99f5839dbab679e5db0d67fb`。

## v2.1.0（2026-12-25）— 熔金余烬边框 + 新增白银段位

- **边框换装：从 6 版候选（`design-proposals/tier-frames/`：鎏金浮雕 / 星轨仪 / 棱镜玻璃 / 东云朱印 / 霓虹仪表 / 熔金余烬）中选定「方案 F · 熔金余烬（Ember Forge）」并正式落地**。每张非普通笔记卡片新增右上角火焰徽记（`.g2`）与底边熔光条（`.g1`，装饰层 `<span class="nv-frame" aria-hidden="true">`）；卡片底色、内层炽热线、上升火星、缩略图底部热浪 / 熔光闪烁、卡片熔光脉冲逐级增强；全部动效遵守 `prefers-reduced-motion`。
- **新增「白银」段位，五档阈值 5 / 15 / 30 / 50**：0–4 普通 → 5–14 青铜 → **15–29 白银** → 30–49 黄金 → 50+ 非凡（`NOTE_TIER_THRESHOLDS = { bronze: 5, silver: 15, gold: 30, legendary: 50 }`，含边界）。白银为「淬火银光」：冷银渐变熔边 + 银白内层炽热线 + 银蓝底光 / 银蓝火星 + 银白熔光条 + 银焰徽记，徽章用星芒图标 `spark`；各档熔光条 2 → 2.5 → 3 → 3px、火焰徽记 11 → 12.5 → 14 → 17px。
- **筛选与汇总扩到五档**：顶部汇总「共 N 篇 · 普通 / 青铜 / 白银 / 黄金 / 非凡」；段位范围下拉为 0 普通 / 1 青铜 / 2 白银 / 3 黄金 / 4 非凡（`NOTE_TIER_MAX_RANK = 4`），默认 普通–非凡，上下限互约与 `fl.notesView.v1` 持久化不变（旧偏好自动兼容）；晋升提示覆盖五档。
- **成就扩为 16 项 / 735 成就点**：新增白银 3 项——白银启程（1 篇，+20）、白银收藏家（3 篇，+35）、白银方阵（10 篇，+60）；原 13 项保留。成就按钮初始 `0/16`，面板元信息与图标映射（`silver → spark`，银白着色）同步更新，各档描述阈值改为 5 / 15 / 30 / 50。
- **测试**：`tests/notes-mode.mjs`（7 步）改写为五档 / 16 项 / 735 分 / 五档计算样式（含白银冷银边、银蓝火星 `nvEmbers`、银焰 `nvFlame`、2.5px 熔光条、徽章配色互异、五档签名互不相同）；N4 用 10 篇种子（五档各 2），N5 解锁 6/16 130 分并晋升 7/16 155 分。`npm test` 仍为 10 套 116 步全部通过。
- **版本 / APK**：`2.1.0` / `versionCode 10`；UA 保持 `framelingo/2.0`、`framelingo-android/2.0`；APK 7,027,308 字节，构建时间 2026-12-25 13:34:03，SHA-256 `2d118754e53c078d65e6719eee8ed4739bafbac2a797bbcb70c0746091393e4d`。

## v2.0.0（2026-12-25）— 笔记模式 / 段位方框 / 成就系统

- 底部任务栏新增第三个纯图标入口 **「笔记模式」**（视频 / 词表 / 笔记三模式），整屏深色复习画廊，用于快速浏览笔记；点击卡片进入编辑器回看，关闭后回到画廊并实时更新。
- **自定义密度**：顶部「每行」可选 1–6 列（默认桌面 4 / 平板 3 / 手机 2），高密度自动收起摘要 / 标签 / 来源行；偏好保存在 `localStorage['fl.notesView.v1']`。
- **浏览与读音计数**：笔记新增 `viewCount`、`listenCount`。生成笔记后首次自动打开的编辑会话不计浏览，也不计该会话内试听 / 循环的读音次数；之后每次回看 +1 浏览；每次播放读音 +1、开启循环洗脑 +1、循环每自动回卷一轮 +1。卡片显示「浏览 N / 读音 N」，持久化到 IndexedDB 并保留在 JSON 导出 / 导入中。
- **段位与方框**：5 次以上青铜、10 次以上黄金、30 次以上非凡（0–4 为普通无段位）。方框逐级增加层次与色彩：普通细边 → 青铜铜边 + 内线 + 暖铜渐变 → 黄金金边渐变 + 内环 + ✦ 星饰 + 光晕 → 非凡多彩流光边 + 双内线 + 极光阴影 + 星饰 + 扫光动画；徽章分别为普通 / 青铜（奖牌）/ 黄金（奖杯）/ 非凡（皇冠）；晋升时 toast 提示。
- **段位范围筛选**：顶部两个下拉（普通 / 青铜 / 黄金 / 非凡）选择闭区间，自动约束上下限；无结果时显示空状态并可一键查看全部段位。
- **成就系统**：13 项成就共 620 成就点，依据笔记数量（1 / 5 / 20 / 50 篇）与青铜 / 黄金 / 非凡段位笔记数量（各 1 / 3 / 10 篇）解锁；成就弹窗展示成就点进度、已解锁 / 总数、各段位数量与每项进度 / 状态；新解锁时 toast 提示，首次载入旧笔记静默建立基线。
- 测试：新增 `tests/notes-mode.mjs`（7 步）；`tests/vocab.mjs` 任务栏断言更新为 3 个纯图标入口；`npm test` 共 10 套 116 步全部通过。
- 版本 / APK：`2.0.0` / `versionCode 9`；UA `framelingo/2.0`、`framelingo-android/2.0`；APK 7,024,248 字节，构建时间 2026-12-25 11:40:07，SHA-256 `5cbdae0b42c91761f23dbc78cdbb942a0686861390de75a0bf605b8ca82c8b03`。

## v1.7.0（2026-12-25）— 自动读取视频所在文件夹的字幕

- **桌面端**：首页新增「打开视频文件夹」，选择后取文件夹内第一个视频，并自动读取**该视频所在同一目录**的全部 `.srt` / `.vtt`；同时多选 / 拖入多个字幕或在已有视频上追加字幕也会全部读入。排序为同名 `.srt` → 同名 `.vtt` → 同系列前缀字幕 → 其它字幕，第一项默认选中，其余全部加入台词面板「字幕来源」下拉（`外挂字幕：文件名`），切换后画面字幕 / 台词列表 / 搜索 / 偏移 / AI 引用字幕同步更新。
- **Android 端**：扫描视频文件夹时按目录分组字幕，每个视频对应同目录全部字幕（同名优先，最多 24 个）；打开视频通过原生桥新增 `getVideoSubtitles(videoId)` 按需读取全部字幕文本（每份最多 384KB）并加入「字幕来源」；视频库摘要显示「字幕 主字幕 等 N 条」。旧壳无该方法时回退 `subName / subText`。
- **限制与保护**：不跨目录混用字幕；桌面单份字幕 ≤ 2MB；`scan_videos` 只保存字幕文件名列表，不重复存全文。
- **测试**：`tests/smoke.mjs` 第 14 步增加临时文件夹上传与三份字幕切换断言（截图 `14-folder-subtitles.png`）；`tests/native-sim.mjs` 假原生壳实现 `getVideoSubtitles`，M2/M3 增加 3 个来源选项与切换断言。`npm test` 9 套 109 步全部通过。
- **版本 / APK**：`1.7.0` / `versionCode 8`；UA `framelingo/1.7`、`framelingo-android/1.7`；APK 7,007,961 字节，SHA-256 `0b4e1f67e7e14028d4a9b82d9d83fdaee01e5a91cd56c7b69154187b4c2237f1`。

## v1.6.0（2026-12-23）— 单词表选择栏 + CSV 格式提示

- 词表模式顶部新增**单词表选择栏**：`全部`、`日语 N2`、`英语四级`、`英语六级`（内置词表未屏蔽时）以及每个自定义词库（带词数；空词库不出现在选择栏）。选中的选项为浅色胶囊，横向可滚动，不与右上角搜索按钮重叠。
- 选中某个单词表后列表只展示该词表的词汇：内置词表按原顺序展示并沿用自定义同名覆盖；自定义词库展示其自身全部词条（含与内置同名的词，按词库顺序）。切换时回到列表顶部并清掉旧的搜索定位 / 报错 / 相关笔记面板；知识库橙色命中与笔记数照常生效。
- 屏蔽内置词表后三个内置选项自动隐藏；当前选中的自定义词库被删除时回退到「全部」；每次重新进入词表模式默认选中「全部」。
- 搜索只在当前所选词表内查找；找不到且当前不是「全部」时提示可切回「全部」。搜索展开期间暂时隐藏选择栏，Esc 关闭后恢复。
- 自定义词库导入区新增**标准 CSV 格式提示**（UTF-8、第一行表头，示例 `word,reading,meaning,pos,level` 与 `夕日,ゆうひ,夕阳,名词,N2 核心`；说明最少只需 `word` 列、中文表头别名也可识别）。
- 测试：`tests/vocab.mjs` 增加选择栏模块 / 界面 / 平板与手机布局断言；`tests/lexicons.mjs` 增加 CSV 格式提示断言。`npm test` 9 套 109 步全部通过。
- 版本 / APK：`1.6.0` / `versionCode 7`；OpenCode Go UA `framelingo/1.6`、`framelingo-android/1.6`；APK 7,004,069 字节，SHA-256 `113f7e37e37447f0f2321af8469340d7d613220b9605d733b139e8cbac5820fb`。

## v1.5.0（2026-12-23）— 角色原声 / 原声截取

- 解析结果下方新增**原声条**：只用视频里角色的真实原声，不使用机器音 / TTS 合成。
  - 有字幕时间轴默认选区 `[cue.start - 0.1s, cue.end + 0.2s]`；无字幕时间轴默认当前时间前后各 3.3 秒。
  - 「原声循环」按选区反复播放视频真实原声，再次点击停止；换帧 / 换标签 / 回首页 / 进词表 / 新解析 / 打开设置时自动停止。
- **原声选区 / 截取面板**：以打开时播放位置为锚点、前后各 30 秒为窗口，单条最长 30 秒；滑条互约、恢复默认、试听选区；实时录制并显示进度；自动纠错按 25ms RMS 能量收紧静音并向真实发声扩展（修正字幕偏早结束 / 偏晚开始）；输出 16 kHz 单声道 16-bit PCM WAV（约 32KB / 秒）；结果区显示 44 根波形条、原选区 → 实际保留范围、试听片段与重新截取；全静音选区提示没有检测到人声。
- 设置新增两个开关：**生成笔记时自动保存本帧原声**、**原声自动纠错（自动收紧静音）**（默认开启，存 `fl.audioPrefs.v1`）。
- 笔记新增 `audioClips`：编辑器「原声 · 角色发音」区块可播放每段原声，并有**循环洗脑**按钮（一直循环直到再次点击 / 播别的片段 / 关闭编辑器 / 删除）；笔记卡片显示「原声」胶囊可直接播放；刷新后仍可播放；JSON 导出 / 导入保留音频。
- 关闭自动保存后结果区出现「存入笔记」：本帧已有笔记则追加原声，否则记下并随下次生成该帧笔记一起保存。
- Markdown 增加 `## 原声` 段落；Android 笔记文件夹同步写出 `标题.原声N.wav` 旁路文件，改名同步重命名、删除同步清理（原生桥新增 `syncNoteAudio`）。
- 测试：新增 `tests/audio.mjs`（8 步）与 `tests/native-sim.mjs` M18（共 18 步）；`npm test` 9 套 109 步全部通过。
- 版本 / APK：`1.5.0` / `versionCode 6`；UA `framelingo/1.5`、`framelingo-android/1.5`。

## v1.4.0（2026-12-22）— 词表一行多个词

- 词表模式改为**多列网格**：桌面宽屏 5 列、小屏桌面 / 横屏平板 4 列、平板竖屏 3 列、手机 2 列；每行并排多个词格，虚拟滚动改为按网格行重排。
- 列数 / 行高 / 分组标题高度由 CSS 变量控制（`--lx-cols` / `--lx-row-h` / `--lx-sec-h`），桌面 76px、平板 68px、手机 58px；手机词格只保留词形 + 读音并隐藏释义 / 右侧列；不同词库 / 分组仍另起一行。
- 测试：`tests/vocab.mjs` 更新列数与首行词序断言；`npm test` 8 套 100 步全部通过。
- 版本 / APK：`1.4.0` / `versionCode 5`。

## v1.3.0（2026-12-22）— 屏蔽内置词表 + 词表模式 / 知识库命中

- 设置 → 自定义词库新增「内置词表」开关（`fl.lexiconPrefs.v1`）：关闭后解析提示词不再收集 / 输出内置词表命中块与占位说明，词表模式也不再显示内置词条；同帧缓存按词库 + 内置开关签名失效。
- 新增与视频播放并列的**词表模式**（底部任务栏纯图标切换，黑纸白字长清单 + 虚拟滚动）：内置考级词表 + 自定义词库合并，同一个词只出现一次。
- 右上角搜索：词形（精确 / 前缀 / 子串）与读音（平假名 / 片假名）定位、滚动与闪烁高亮；找不到时报错 + toast（被屏蔽的内置词给出重新启用提示）。
- **知识库橙色命中**：AI 笔记记录过的词汇显示主题橙色 + 圆点 + 「笔记 · N」；点击进入相关笔记列表并可打开笔记浏览。
- 返回键 / Esc 逐级关闭：笔记编辑器 → 相关笔记 → 搜索 → 词表模式 → 工作区 → 首页。
- 测试：新增 `tests/vocab.mjs`（10 步）；`tests/lexicons.mjs` 与 `tests/native-sim.mjs` M17 增加屏蔽内置词表校验；`npm test` 8 套 100 步全部通过。
- 版本 / APK：`1.3.0` / `versionCode 4`。

## v1.2.0（2026-12-22）— 多模型档案 + 自定义词库

- **多模型档案**：设置弹窗顶部模型档案胶囊条，支持新建、重命名、复制、删除；每个档案独立保存厂商 / 协议 / Base URL / API Key / 模型与上次测试结果；讲解语言、学习模式、省 Token、附加要求为全局偏好；草稿制（保存才落盘）；空闲面板模型胶囊与帧卡模型名可打开快速切换浮层。
- 存储：`fl.profiles.v1`、`fl.activeProfile.v1`、`fl.prefs.v1`；旧 `fl.settings.v1` 自动迁移为首个档案。
- **自定义词库**：导入 CSV / TSV / TXT / JSON（≤5MB、去重后 ≤30,000 条；中英文表头别名、自动识别语言、模板下载）；词库绑定通用 / 日语 N2 / 英语四六级（每模式最多 3 个）；解析时自定义命中优先、内置词表补足，合计最多 8 个候选；无命中时提示词与 v1.1 基线逐字一致；词库存入 IndexedDB `framelingo-db` v2 的 `lexicons`。
- 测试：新增 `tests/profiles.mjs`（9 步）、`tests/lexicons.mjs`（7 步）、26 组提示词基线；`tests/native-sim.mjs` 增至 17 步；`npm test` 7 套 90 步全部通过。
- 版本 / APK：`1.2.0` / `versionCode 3`。

## v1.1.0（2026-12-21）— 内封字幕 + PGS 图形字幕

- 新增内封字幕解封器：MKV / WebM（EBML）与 MP4 / MOV（ISO BMFF）文本轨（SRT / ASS / WebVTT / mov_text）探测与抽取，zlib / header-stripping 解压，打开视频自动载入首选轨，可在「字幕来源」切换。
- 支持 **PGS 图形字幕轨**：纯 JS 解码器（RLE、YCrCb 调色板 + Alpha、状态机、裁剪）与画布叠加层，按视频显示区域叠加显示，并可在 AI 解析截帧时合成进截图；不提供台词文字列表 / 搜索 / 偏移。
- 其它：字幕来源下拉、内封多轨缓存、PGS 按需解码与资源回收；移动端 / 平板适配与安全区。
- 测试：新增 `tests/embedded-subs.mjs`（15 步）、`tests/pgs.mjs`（12 步）与内封字幕样本。
- 版本 / APK：`1.1.0` / `versionCode 2`。

## v1.0.0 — 初始版本

- 本机视频播放器（播放 / 暂停 / 逐帧 / ±5 秒 / 倍速 / 全屏与沉浸）、外挂 SRT / VTT 字幕与台词列表。
- AI 帧解析：按帧截图交给视觉模型，输出场景、台词原文 / 读音 / 译文 / 语感、生词、语法、文化与记忆句；支持取消、错误重试与原文回退。
- 图影笔记：截图、Canvas 圈画批注（画笔 / 荧光笔 / 橡皮擦 / 撤销 / 清空）、文字批注、Markdown 预览与导出、JSON 备份 / 导入。
- 设置与连接测试（OpenAI 兼容 / Anthropic 等）、本机 `server.mjs` 代理、Android WebView 壳工程（SAF 文件夹、Markdown 同步、沉浸模式）。

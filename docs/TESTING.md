# 帧语 FrameLingo · 测试说明

## 运行

```bash
npm install       # 仅安装开发依赖 playwright-core（运行应用不需要）
npm test          # 14 套离线端到端测试，共 139 步
```

- 测试在随机空闲端口启动临时 `server.mjs`，并启动本机 Mock AI 上游（`tests/mock-ai.mjs`，OpenAI 兼容，不访问外网）。
- 使用真实无头 Chromium（`playwright-core` + 本机 Chromium）驱动完整界面与 Canvas / AudioContext / ScriptProcessor / IndexedDB。
- 查找顺序：环境变量 `PLAYWRIGHT_CORE` / `CHROMIUM_PATH` / `FFMPEG_PATH` / `PLAYWRIGHT_BROWSERS_PATH` → 项目 `node_modules` → 全局安装位置。
- 截图输出到 `tests/screenshots/`（已在 `.gitignore` 中忽略）；失败时会额外输出 `_*failure*.png`。
- 单独运行：

| 命令 | 文件 | 步数 |
| --- | --- | --- |
| `npm run test:smoke` | `tests/smoke.mjs` | 18 |
| `npm run test:modes` | `tests/study-modes.mjs` | 12 |
| `npm run test:profiles` | `tests/profiles.mjs` | 9 |
| `npm run test:lexicons` | `tests/lexicons.mjs` | 7 |
| `npm run test:vocab` | `tests/vocab.mjs` | 10 |
| `npm run test:notes` | `tests/notes-mode.mjs` | 7 |
| `npm run test:calendar` | `tests/study-calendar.mjs` | 6 |
| `npm run test:obsidian` | `tests/obsidian-sync.mjs` | 5 |
| `npm run test:tablet` | `tests/tablet-ui.mjs` | 5 |
| `npm run test:classify` | `tests/auto-classify.mjs` | 5 |
| `npm run test:audio` | `tests/audio.mjs` | 9 |
| `npm run test:mobile` | `tests/native-sim.mjs` | 19 |
| `npm run test:embedded` | `tests/embedded-subs.mjs` | 15 |
| `npm run test:pgs` | `tests/pgs.mjs` | 12 |

最近一次全量结果（v2.4.4）：**14 套 139 步全部通过**。

## 各套覆盖范围

### 1. `tests/smoke.mjs`（18 步）

桌面 1440×900 全流程：首次引导（含「打开视频文件夹」入口）→ 示例片段播放 / 字幕 → 未配置提示 → 模型设置与测试连接 → DeepSeek 官方协议（Key 校验、`thinking: {type:"disabled"}`、Bearer）→ 台词搜索 / 跳转 / 偏移 / 字幕开关 → AI 解析 → 生成笔记 → 编辑标题 / 标签 / Markdown 预览 / 文字批注 → Canvas 画笔 / 荧光笔 / 撤销 / 橡皮擦 → `Ctrl+S` 保存 → 最近观看与续播 / 从头播放 → 刷新持久化 → 回到视频时间点 / 导出 Markdown 与 JSON / 删除 / 导入恢复 → 本地视频 + 同名字幕与「仅本片」筛选 → **打开视频文件夹（临时目录内 `demo.webm`、`demo.srt`、`demo.en.srt`、`other-notes.vtt`）：自动读取同文件夹全部字幕并作为来源选项，切换英文字幕后画面字幕 / 提示同步，再切回默认** → 401 错误与重试 / 非 JSON 原文回退 → 取消解析 / 逐帧与快退快捷键 / 帮助弹窗 → 全程无未捕获脚本错误（截图含 `14-folder-subtitles.png`）。

### 2. `tests/study-modes.mjs`（12 步）

学习模式提示词与解析结构（通用 / 日语 N2 / 英语四六级）、考级词汇卡、语言不匹配与模型回退、OpenCode Go 预设与协议（Chat Completions、`x-opencode-session`、自有 UA、`reasoning_effort: "none"`、`max_tokens`）、省 Token 各档位与纯文字回退、切换模式与缓存行为。

### 3. `tests/profiles.mjs`（9 步）

多模型档案存储与旧设置迁移、草稿不落盘（关闭 / 取消不写本地存储）、胶囊条与测试连接、新建 / 重命名 / 复制 / 删除校验、快速切换浮层、缓存签名与加载中切换、原生桥配合、导出文件不含 API Key。

### 4. `tests/lexicons.mjs`（7 步）

- L1：CSV / TSV / TXT / JSON 解析、BOM 与引号、中英文表头别名、去重与上限、模板回读、语言识别、文本匹配（英语词边界与屈折变化）、`sanitizeCustomHits`、自定义命中合并与 26 组提示词基线逐字校验、屏蔽内置词表。
- L2：IndexedDB v1 → v2 升级保留旧数据并新增 `lexicons`。
- L3：词库入口、空状态、CSV 标准格式提示、四种模板下载与文件导入、错误文件报错。
- L4：重命名、绑定上限（每模式 3 个）、解绑、删除释放名额、刷新保留。
- L5：解析时自定义优先 + 内置补足、未绑定模式不泄漏、屏蔽内置词表。
- L6 / L7：手机竖屏不溢出与无脚本错误。

### 5. `tests/vocab.mjs`（10 步）

词表合并与搜索定位（精确 / 前缀 / 子串 / 读音）、选择栏选项与按单词表过滤（全部 / 内置 / 自定义词库 / 回退 / 空词库忽略）、黑纸白字多列网格虚拟滚动（桌面 5 列 / 平板 3 列 / 手机 2 列）、顶部选择栏布局、搜索与报错、两篇 AI 笔记的橙色知识库命中、相关笔记面板与笔记浏览、返回键 / Esc 链路、屏蔽内置词表后的选择栏与适配、删除笔记后的实时同步。

### 6. `tests/notes-mode.mjs`（7 步，v2.2 成就笔记分 / 归类偏好）

- N1 模块：五档 `NOTE_TIER_DEFS`（普通 0 / 青铜 1 / 白银 2 / 黄金 3 / 非凡 4）与阈值 5 / 15 / 30 / 50 边界、`viewsToNextTier`；密度 / 段位范围 0–4 / 归类偏好规整（40 字、非法字符、`__none__`）；`tierCounts`、`filterNotesByTierRange`；**20 项成就 / 1735 定义分 + 每篇笔记 +1 不限分**（6 篇样本 136 = 130 + 6；3 篇青铜 53；3 篇白银 68；50 篇 200；100 篇 350、200 篇 600、500 篇 1150、1000 篇 2150、1234 篇 2384）；`noteExcerpt`。
- N2 入口与空状态：三模式任务栏、笔记模式空态、密度 1–6 列（桌面默认 4）、五档段位下拉（值 0–4，默认普通–非凡）、初始汇总含白银与成就 `0/20`、密度改 2 刷新保留、返回键退出、去视频模式。
- N3 计数规则：真实 `createFromAnalysis` 带 0.45s 原声笔记（首次会话 `fresh=true` 不计浏览 / 读音）；笔记模式普通框 浏览 0 / 读音 0、成就 1/20、11 分（10 成就 + 1 笔记分）；点卡片回看浏览 +1、播放读音 +1、循环洗脑 +1、等一次回卷后 ≥3；刷新持久化；段位筛选空态与恢复。
- N4 段位方框 / 密度 / 范围：10 篇种子（五档各 2：普通 0·4 / 青铜 5·14 / 白银 15·29 / 黄金 30·49 / 非凡 50·65 浏览）；汇总「共 10 篇 · 普通 2 · 青铜 2 · 白银 2 · 黄金 2 · 非凡 2」、成就 6/20 140 分；**五档熔金余烬计算样式**（普通无装饰；青铜 / 白银 / 黄金 / 非凡 1px 内线 + `nvEmbers` 火星 + `.g1` 熔光条 + `.g2` 火焰 `nvFlame`；白银冷银渐变边 + `nvFlicker` + 2.5px / 12.5px + 独立徽章；黄金 3px / 14px；非凡 `conic-gradient` + 极光内辉 + 多层外发光 + `nvAuraPulse` + `nvFlameHaze` + 3px / 17px；五档签名互不相同、四非普通档徽章文字色互异）；密度 6 / 2 列与高密度收摘要；密度 5 + 范围 1–2（青铜–白银）刷新保留 4 篇；范围 0–4 / 0–0 / 4–4 / 4–1 交换与上下限互约；恢复。
- N5 成就面板：20 项、10 篇 → 140（130 + 10 笔记分）/ 1735，解锁 6 项（`notes_1, notes_5, bronze_1, silver_1, gold_1, legendary_1`），摘要含「不设上限」「笔记分 10」；白银 3 项独立 `spark` 着色；未解锁进度青铜收藏家 2/3、白银收藏家 2/3、知识收藏家 10/20；Esc / 返回键 / 关闭按钮；4 次浏览笔记打开后晋升青铜并 toast 解锁「青铜收藏家」+ 晋升提示；汇总 普通 1 / 青铜 3 / 白银 2 / 黄金 2 / 非凡 2、成就 7/20、165 分并刷新持久化（`{cols:4,tierMin:0,tierMax:4,category:""}`）。
- N6 手机 390×844：4 张卡片（普通 / 青铜 / 白银 / 黄金）默认 2 列、第一行 2 篇、三按钮任务栏与标题控制栏在屏内、无横向溢出；密度 1 列与 3 列；返回键退出。
- N7：所有上下文无脚本 / 控制台错误。截图 `v20-notes-01-single-card.png` … `v20-notes-06-mobile-dense.png`。

### 7. `tests/study-calendar.mjs`（6 步）

- K1 纯模块：`dateKeyOf` / `addDays`（跨年）/ `parseDateKey` 非法日期；`weekRangeOf` 周一起始、`monthRangeOf` 月末与闰年、`buildMonthGrid` 42 格；`normalizeStudyLog` 规整与非法键丢弃；`recordStudyEvent` 新建 / 回看 / 读音计数与同日回看去重；`seedStudyLogFromNotes` 按 `createdAt` 补登且不覆盖既有计数；五档日 / 周 / 月评价与得分（新建 ×10 + 回看 ×3 + 读音 ×1）；`notesRecordedOnDay` / `notesReviewedOnDay`。
- K2 桌面空日历：笔记栏 `#btn-notes-calendar` 打开 `#modal-calendar`；42 格、今天默认选中、三张「未开始」评价卡与空态文案、当天记录 0 篇且回看区隐藏；上 / 下月与今天切换；Esc、返回键、关闭按钮关闭且停留在工作区。
- K3 学习记录与评价：4 篇种子笔记（今天 / 前两天 / 本周早先 / 八天前；较早日期优先从当前月历 42 格内挑选，避免月初「-8 天」落到上月补格之外导致偶发失败）+ 已有日志 → 补登后当天计数保留既有回看与读音；日历格子与三张评价卡和纯模块结果一致；点击日期切换当天详情，点击今天恢复回看列表；点击笔记打开编辑器并记回看 +1；`countListen`、新建笔记（fresh 会话不计读音）、再回看与读音后日志、评价等级实时更新并写入 `fl.studyLog.v1`；刷新后保留。
- K4 手机 390×844：日历入口与弹层在屏内，月历在上、评价 / 笔记在下单列，42 格可点，无横向溢出；点日期后返回键关闭并停留工作区。截图 `v23-calendar-mobile.png`。
- K5 笔记模式顶部「学习日历」入口：桌面 1440×900 生成笔记后切到笔记模式，断言 `#nv-calendar-btn` 文字 / 图标 / `aria-label`、不压标题区与右侧控制条、在视口与头部内、中心在视口中心 ±60px 内且与右侧控制条同排垂直居中、无横向溢出；点击打开 `#modal-calendar` 且 `appMode` 仍为 `notes`、今天 `created=1`、评价「稳定」、当天记录列出测试笔记；Esc 与 `handleBack()` 只关日历并留在笔记模式；从日历点当天笔记打开编辑器、关闭后回到笔记模式且卡片 `data-views=1`；手机 390×844 笔记模式中按钮为 36×34 图标（文字隐藏）、在屏内、控制条上方、无横向溢出，打开日历后返回键只关日历。截图 `v232-notes-mode-calendar-entry.png`、`v232-notes-mode-calendar-open.png`、`v232-notes-mode-calendar-mobile.png`。
- K6 运行期无脚本 / 控制台错误。另截图 `v23-calendar-empty.png`、`v23-calendar-activity.png`、`v23-calendar-mobile.png`。

### 8. `tests/tablet-ui.mjs`（5 步）

- T1 1400×1000 触控平板：播放器容器约 774px → 紧凑音量模式；默认仅显示喇叭按钮（横向滑条隐藏）；控制条可见控件无重叠 / 溢出；点喇叭展开 `#vol-pop`（按钮上方、视口内、竖直滑条 `writing-mode` 含 `vertical` 且 `direction: rtl`）；滑到 40% 同步 `video.volume`、`fl.volume.v1` 与百分比标签；浮层内静音 / 取消静音；点外、Esc 收起且不离开工作区；`M` 快捷键仍可静音 / 取消静音。
- T2 1300×900 触控平板：容器约 674px → 折两行并隐藏 `.ctrl-center`；两行各自 `scrollWidth ≤ clientWidth`、无重叠与横向溢出。
- T3 1696×1200 触控全宽平板：保持横向音量条与喇叭直接静音，不展开浮层；横向滑条调到 64% 同步音量与偏好。
- T4 笔记默认预览：打开已有笔记 → 预览页签激活、Markdown 预览可见、正文编辑框隐藏，渲染标题 / 引用 / 加粗；切编辑修改后切回预览实时更新；放弃修改原笔记不变；新生成笔记（`fresh=true`）同样默认预览，未修改关闭不弹确认。
- T5 运行期无脚本 / 控制台错误。截图 `v231-tablet-compact-volume.png`、`v231-tablet-volume-popover.png`、`v231-tablet-two-row.png`、`v231-tablet-full-volume.png`、`v231-note-preview-default.png`。

### 9. `tests/obsidian-sync.mjs`（5 步）

- O1 纯模块：默认 `buildObsidianPlan`（`OBSIDIAN_EXPORT_VERSION = 4`）仅笔记（仅 `.md` + 清单、无资产文件夹、无 `![[`、frontmatter `attachments: false`、保留原声台词与批注、清单 `mode: "notes"` / `assetFolders: []` / `notes` 映射包含 4 篇的 `path / mode / fingerprint / assetCount / exportedAt`）；**语音位置**——仅笔记与含附件模式下 `## 原声` 都位于 `## 台词原文` 之后、`## 生词与表达` / `## 语法与语感` 之前且 `## 我的批注` 在最后；`placeAudioUnderDialogue` 覆盖无 `## 台词原文` 回退正文末尾、遇到 `---` 分隔线、空正文边界；`buildObsidianCleanupPlan` 给出 3 个独立资产文件夹 + 4 个旧版每篇 `.assets` 目录作为 `targets`；`includeAssets: true` 时独立资产文件夹 / 侧车 `<标题> - 结构化数据.json` / 附件字节断言保持；**增量**——`obsidianNoteFingerprint` 稳定且对正文 / 标签 / 图片 / 批注 / 原声 / 模式变化敏感；传入 `previousManifest` 全部未变化只写清单（`writtenNoteCount=0 / skippedNoteCount=4`）、改一篇只写该篇 `.md` + 清单且未变化条目保留原指纹；含附件全跳过仅清单且 `assetCount=10`、改一篇只写该篇 md + 批注图 + 原图 + 原声 + 侧车 + 清单（`writtenAssetCount=3`）；`force: true` 4 篇全写；旧版无 `notes` 清单自动全量；`buildObsidianPlanAsync` 同步一致（含增量）；ZIP 同步 / 异步字节一致。
- O2 桌面直写（OPFS 模拟 FSA）：`#modal-obsidian` 默认复选框未勾选（含 `#obs-force-full` 全量重导开关）；首次一键导入只写 3 篇 `.md` + 清单；`#obs-progress` 进度日志含中间百分比并停在 100%；再次导入全部跳过（`writtenNoteCount=0 / skippedNoteCount=3 / files=1`，结果「没有需要更新的笔记」，Markdown 原样）；勾选附件后因模式变化写入全部文件（WAV 原字节）到同级独立资产文件夹；点清理确认后删除 3 个独立资产文件夹（旧版目录跳过）、刷新轻量笔记、自动取消勾选，状态 `assetFolders=3 / legacyAssetDirs=3 / targetCount=6`；清理后再次导入全部跳过；内存新增 1 篇笔记再导入 → 只写新增 `.md` + 清单（`writtenNoteCount=1 / skippedNoteCount=3 / files=2`，结果含「已导入 1 篇笔记」「跳过 3 篇未变化」，旧 md 不变，清单出现新条目）；勾选 `#obs-force-full` 全量重导 → 4 篇 `.md` + 清单（`files=5 / skipped=0`），成功后开关自动取消且 `status.forceFull=false`；不再弹选择器。
- O3 桌面 ZIP：仍完整导出——默认仅笔记 ZIP（无资产文件夹、结果「仅笔记」、进度含中间值）；勾选附件后 ZIP 含独立资产文件夹内批注图 / 原图 / WAV 原字节 / `<标题> - 结构化数据.json`；Esc 关闭。
- O4 Android 假原生桥：笔记模式入口打开；默认仅笔记导入只写 `.md` + 清单（进度含中间值）；再次导入经假桥 `readObsidianFile` 读清单后全部跳过（`written=0 / skipped=3`，文件集合不变，结果「没有需要更新的笔记」）；勾选附件后写入 `<归类>影视资产.assets/`（含 WAV 原字节）；清理调用 6 次 `deleteObsidianPath(path, true)`（3 个独立资产文件夹 + 3 个旧版目录，旧版返回 `not-found` 跳过）实际删除 3 个资产文件夹并刷新轻量笔记、自动回仅笔记；仅笔记 ZIP 写入已选文件夹（`application/zip` / PK 头 / 解包无资产）；返回键只关模态框并留在笔记模式。
- O5 运行期无脚本错误。截图 `v244-obsidian-modal.png`、`v244-obsidian-imported.png`、`v244-obsidian-cleaned.png`、`v244-obsidian-native-notes-mode.png`。

### 10. `tests/auto-classify.mjs`（5 步）

- C1 剧集编码模块：`extractEpisodeCode`（S01E03 / s1e3 / S01.E03 / Season 1 Episode 12 / 1x03 / 01X3 / `S2 08` / `S2 - 08` / `S02.08` / `Season 2 08` / `S1_3` / 第1季第3集 / 第3集 / EP03 / E3；无编码及 `S2 1080p` / `S2 2024` / 仅 `S2` 返回 null）；`episodeCodesMatch`（E03 可匹配同集 S??E03）；`matchEpisodeSubtitles`（S01E03 从 6 份字幕保留 4 剔除 2；`Sousou no Frieren S2 08.mkv` 从 `S02E01`–`S02E10` 只保留 `S02E08`；无编码视频全部保留；有编码全部不匹配时全部剔除）。
- C2 归类模块：`normalizeClassifyPrefs`、`CLASSIFY_PREFS_KEY`、`sanitizeCategory`、`categoryLabel`、`categoryFolderName`（老友记 → 老友记影视；已带影视不叠加；空归类不建子文件夹）、`folderNameFromRelativePath`、`categoriesFromNotes`、`filterNotesByCategory`。
- C3 桌面端：临时文件夹「老友记」+ `老友记.S01E03.webm` + 5 份外挂字幕 → 只留 3 份 S01E03、剔除 2 份并 toast；`video.folderName = 老友记`、最近观看带归类；追加 `later.S01E05.srt` 被剔除、追加 `later.S01E03.srt` 成功；`createFromAnalysis` 生成 `category=老友记` 笔记且编辑器显示归类；工作区笔记列表归类栏筛选 / 未归类 / 搜索；设置 `#classify-pref-autofolder` 默认关、点击后写入 `fl.classifyPrefs.v1={autoFolder:true}`；笔记模式归类胶囊、`#nv-category` 筛选（全部 / 各归类 / 未归类）、偏好 `fl.notesView.v1.category` 刷新保留、组合筛选空态「这个归类下还没有笔记」与「查看全部归类」重置；截图 `v22-notes-category.png`。
- C4 真实命名回归：临时文件夹「Sousou no Frieren S2 08」+ `Sousou no Frieren S2 08.webm` + `Sousou_no_Frieren_S02E01_JP.srt` … `S02E10_JP.srt`（10 份）→ `externalSubs` 仅 `S02E08`、`subName`/来源下拉仅 1 项外挂、cues 为「第 8 集 JP 字幕」、toast「已按 S02E08 匹配 1 份字幕，剔除 9 份不匹配字幕」；追加 `Sousou_no_Frieren_S02E05_JP.srt` 被拒（toast 含「均不匹配」，来源仍 1 项）；截图 `v221-frieren-s2-08-subtitle-match.png`。
- C5：所有上下文运行期无脚本 / 控制台错误。

### 11. `tests/audio.mjs`（9 步）

- A1：原声模块纯函数（偏好含 `quality`、选区规整、能量包络、有声段检测、自动纠错、重采样、淡入淡出、单声道与立体声 48kHz 16-bit PCM WAV 编解码与 `readWavInfo`、`sanitizeAudioClip(s)` 含 `quality / sampleRate / channels` 回退、波形条）。
- A2：带音轨样本 `tests/fixtures/audio/voice-sample.webm` + 同名 SRT 加载；对 `speechSynthesis.speak` / `SpeechSynthesisUtterance` 打桩计数。
- A3：字幕时间轴默认选区与原声循环（视频真实声音、循环回跳、再次点击停止，全程 0 次机器音）。
- A4：选区面板（±30 秒窗口、滑条互约、恢复默认、试听）；标准音质 3× 加速 PCM 抓取（进度显示「加速抓取中」、选区含余量约 3.1 秒耗时 < 3 秒）；自动纠错补回字幕提前结束的尾音；`quality=standard / captureSpeed=3 / 16kHz / 单声道` WAV 校验；44 根波形条；试听片段；关闭复位。
- A5：生成笔记自动保存原声、编辑器播放 / 循环洗脑 / 再点停止、列表快捷播放胶囊、刷新后仍可播放。
- A6：设置开关持久化（`{autoSaveToNotes:false, autoTrim:false, quality:'standard'}`）、关闭自动保存后的手动「存入笔记」（已有笔记追加 / 新帧待附带）、关闭自动纠错按选区原样截取。
- A7：无字幕时间轴默认前后 3.3 秒、±30 秒窗口随视频时长收敛、滑条互约与恢复默认、试听、静音选区报错。
- A8：设置切「高音质」并持久化 `quality:'high'`；提示与结果区显示「高音质 / 立体声」；原速 1× 抓取，`sampleRate≥44100 / channels=2 / bytes>120KB`，WAV 头与 PCM 双声道 / 原采样率一致；最后恢复标准音质。截图 `audio-04-quality-pref.png`、`audio-05-high-quality-result.png`。
- A9：JSON 备份含 `audioClips`（含 quality / sampleRate / channels），Markdown 含 `## 原声` 段（本机导出 / 文件夹链接）且位于 `## 台词原文` 下方，清空后导入还原并播放。

样本说明：`voice-sample.webm` 为 320×180、12.035 秒 VP8 + Opus，仅 1.0–2.5s（440Hz）、4.0–6.0s（660Hz）、8.0–9.5s（550Hz）三段有声；`voice-sample.srt` 第 2 句字幕 `4.0–5.0s` 故意早于真实发声结束 `6.0s`，用于验证自动纠错。样本由 `scripts/make-audio-fixture.mjs` 生成（Canvas + Oscillator + MediaRecorder，再用 ffmpeg `-c copy` 重封装为有限时长）。

### 12. `tests/native-sim.mjs`（19 步）

在 Chromium 中注入与 `NativeBridge.java` 契约一致的 `window.FrameLingoNative` 假实现，按真实回调顺序驱动移动端流程：首启视频库与安全区、选择文件夹与扫描、从 SAF 打开视频（**`getVideoSubtitles` 返回视频所在文件夹的 demo.srt / demo.en.srt / other.vtt，断言来源选项三项并切换英文字幕后切回默认**）、DeepSeek 协议、原生 HTTP 解析、笔记生成与文件夹同步（M1–M9）；非原生手机浏览器首页 / 横屏 / 320px 小屏 / Dock 抽屉 / 返回键链路（M10–M13）；学习模式、OpenCode Go、省 Token、原生桥自定义词库与屏蔽内置（M14–M17）；**M18 笔记文件夹原声旁路**（`syncNoteAudio` 写入 `.原声1.wav`、RIFF 头校验、Markdown `## 原声` 链接、改名同步重命名、删除清理）；**M19 自归类同步**（假原生视频 `folderName=测试剧集`；默认写入根目录；开启自归类后笔记与原声移动至「测试剧集影视」；刷新保留设置；新建同类笔记直接进入子文件夹；关闭后移回根目录）。

### 13. `tests/embedded-subs.mjs`（15 步）

内封字幕解封器纯 Node 单元（E1–E8）：MKV / MP4 多轨探测、ASS 清理、SRT / mov_text 抽取、自动选轨偏好、Range 流式源、合成 EBML 边界、Matroska zlib 压缩、PGS 样本抽取、文本工具；以及 Chromium 端到端（E9–E13）：自动载入内封轨、字幕来源切换与缓存、外挂字幕共存、AI 请求携带当前选中轨台词。

样本：`tests/fixtures/embedded/sample-mkv.mkv`（ASS + SRT 多轨）、`sample-mp4.mp4`（mov_text 双轨）、`sample-pgs.mkv`（H.264/AAC + PGS 中文默认轨）。

### 14. `tests/pgs.mjs`（12 步）

PGS 解码器纯 Node 单元（P1–P5）：RLE 各分支、调色板 / 透明度 / 合成、状态机、SUP 头与 Matroska 裸段、真实样本 `sample-pgs.mkv` 三个显示集合；Chromium 端到端（P6–P10）：叠加显示、时间轴同步、`T` 键与控制条字幕开关、AI 截帧合成 PGS、无脚本错误；大平板竖屏 / 横屏视口布局（P11–P12）。

## 样本生成脚本

- `scripts/make-demo.mjs`：生成 `public/demo/demo.webm`（Canvas + MediaRecorder + ffmpeg 重封装）。
- `scripts/make-audio-fixture.mjs`：生成 `tests/fixtures/audio/voice-sample.webm`（12 秒 VP8 + Opus 三段有声）。
- `scripts/make-pgs-fixture.mjs`：生成 `tests/fixtures/embedded/sample-pgs.mkv`（向无字幕 MKV 注入合成 PGS 轨）。
- `scripts/browser-env.mjs`：解析 `playwright-core`、Chromium 与 ffmpeg 路径。

测试 fixtures 已随仓库提供，正常跑测试不需要重新生成样本。

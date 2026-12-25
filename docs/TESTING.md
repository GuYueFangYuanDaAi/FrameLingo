# 帧语 FrameLingo · 测试说明

## 运行

```bash
npm install       # 仅安装开发依赖 playwright-core（运行应用不需要）
npm test          # 10 套离线端到端测试，共 116 步
```

- 测试在随机空闲端口启动临时 `server.mjs`，并启动本机 Mock AI 上游（`tests/mock-ai.mjs`，OpenAI 兼容，不访问外网）。
- 使用真实无头 Chromium（`playwright-core` + 本机 Chromium）驱动完整界面与 Canvas / AudioContext / MediaRecorder / IndexedDB。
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
| `npm run test:audio` | `tests/audio.mjs` | 8 |
| `npm run test:mobile` | `tests/native-sim.mjs` | 18 |
| `npm run test:embedded` | `tests/embedded-subs.mjs` | 15 |
| `npm run test:pgs` | `tests/pgs.mjs` | 12 |

最近一次全量结果（v2.1.0）：**10 套 116 步全部通过**。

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

### 6. `tests/notes-mode.mjs`（7 步，v2.1 五档版）

- N1 模块：五档 `NOTE_TIER_DEFS`（普通 0 / 青铜 1 / 白银 2 / 黄金 3 / 非凡 4）与阈值 **5 / 15 / 30 / 50**（含边界与非法值：0–4 普通、5–14 青铜、15–29 白银、30–49 黄金、50+ 非凡）；`viewsToNextTier`（0→5、5→10、14→1、15→15、29→1、30→20、49→1、50→0）；密度偏好规整（1–6 列 / 段位范围 0–4 / 倒置交换 / 越界夹到 4）；`tierCounts` 含白银；`filterNotesByTierRange`（青铜 + 白银、只看白银、青铜–黄金、倒置交换为青铜–非凡、两端）；16 项成就与成就点（6 篇样本解锁 6 项 130/735；3 篇青铜 50 分；3 篇白银解锁 `silver_1`/`silver_3` 65 分；50 篇 150 分）；`noteExcerpt`。
- N2 入口与空状态：三模式任务栏、笔记模式空态、密度 1–6 列（桌面默认 4）、五档段位下拉（值 0–4，默认普通–非凡）、初始汇总含白银与成就 `0/16`、密度改 2 刷新保留、返回键退出、去视频模式。
- N3 计数规则：真实 `createFromAnalysis` 带 0.45s 原声笔记（首次会话 `fresh=true` 不计浏览 / 读音）；笔记模式普通框 浏览 0 / 读音 0、成就 1/16 10 分；点卡片回看浏览 +1、播放读音 +1、循环洗脑 +1、等一次回卷后 ≥3；刷新持久化；段位筛选空态与恢复。
- N4 段位方框 / 密度 / 范围：10 篇种子（五档各 2：普通 0·4 / 青铜 5·14 / 白银 15·29 / 黄金 30·49 / 非凡 50·65 浏览）；汇总「共 10 篇 · 普通 2 · 青铜 2 · 白银 2 · 黄金 2 · 非凡 2」、成就 6/16 130 分；**五档熔金余烬计算样式**逐级不同（普通无装饰层 / 伪元素；青铜 `::before` 1px 内线 + `::after` `nvEmbers` 火星 + `.g1` 2px 熔光条 + `.g2` 11px 铜焰；白银冷银渐变边 + `nvFlicker` + `.g1` 2.5px 银白条 + `.g2` 12.5px 银焰 + 独立徽章配色；黄金金橙渐变边 + `nvFlicker` + `.g1` 3px / `.g2` 14px 金焰；非凡 `conic-gradient` 多彩熔边 + 极光内辉 + 多层外发光 + `nvAuraPulse` 脉冲 + `nvFlameHaze` 热浪 + `.g1` 3px 多彩条 / `.g2` 17px 彩焰；五档签名互不相同、四非普通档徽章文字色 4 种互异）；密度 6 / 2 列与高密度收摘要；密度 5 + 范围 1–2（青铜–白银）刷新保留 4 篇；范围 0–4 全部 10 篇、0–0、4–4、4–1 交换与上下限互约；恢复。
- N5 成就面板：10 篇 → 130/735、解锁 6 项（`notes_1, notes_5, bronze_1, silver_1, gold_1, legendary_1`）；16 项含 3 项白银成就与独立 `spark` 图标着色；未解锁进度青铜收藏家 2/3、白银收藏家 2/3、知识收藏家 10/20；Esc / 返回键 / 关闭按钮；4 次浏览笔记打开后晋升青铜并 toast 解锁「青铜收藏家」+ 晋升提示；汇总 普通 1 / 青铜 3 / 白银 2 / 黄金 2 / 非凡 2、成就 7/16、155 分并刷新持久化（`{cols:4,tierMin:0,tierMax:4}`）。
- N6 手机 390×844：4 张卡片（普通 / 青铜 / 白银 / 黄金）默认 2 列、第一行 2 篇、三按钮任务栏与标题控制栏在屏内、无横向溢出；密度 1 列与 3 列；返回键退出。
- N7：所有上下文无脚本 / 控制台错误。截图 `v20-notes-01-single-card.png` … `v20-notes-06-mobile-dense.png`。

### 7. `tests/audio.mjs`（8 步）

- A1：原声模块纯函数（偏好、选区规整、能量包络、有声段检测、自动纠错、重采样、淡入淡出、WAV 编解码与 `readWavInfo`、`sanitizeAudioClip(s)`、波形条）。
- A2：带音轨样本 `tests/fixtures/audio/voice-sample.webm` + 同名 SRT 加载；对 `speechSynthesis.speak` / `SpeechSynthesisUtterance` 打桩计数。
- A3：字幕时间轴默认选区与原声循环（视频真实声音、循环回跳、再次点击停止，全程 0 次机器音）。
- A4：选区面板（±30 秒窗口、滑条互约、恢复默认、试听、实时截取进度、自动纠错补回字幕提前结束的尾音、16k 单声道 16-bit WAV 校验、44 根波形条、试听片段、关闭复位）。
- A5：生成笔记自动保存原声、编辑器播放 / 循环洗脑 / 再点停止、列表快捷播放胶囊、刷新后仍可播放。
- A6：设置开关持久化、关闭自动保存后的手动「存入笔记」（已有笔记追加 / 新帧待附带）、关闭自动纠错按选区原样截取。
- A7：无字幕时间轴默认前后 3.3 秒、±30 秒窗口随视频时长收敛、滑条互约与恢复默认、试听、静音选区报错。
- A8：JSON 备份含 `audioClips`、Markdown 含 `## 原声` 段（本机导出 / 文件夹链接）、清空后导入还原并播放。

样本说明：`voice-sample.webm` 为 320×180、12.035 秒 VP8 + Opus，仅 1.0–2.5s（440Hz）、4.0–6.0s（660Hz）、8.0–9.5s（550Hz）三段有声；`voice-sample.srt` 第 2 句字幕 `4.0–5.0s` 故意早于真实发声结束 `6.0s`，用于验证自动纠错。样本由 `scripts/make-audio-fixture.mjs` 生成（Canvas + Oscillator + MediaRecorder，再用 ffmpeg `-c copy` 重封装为有限时长）。

### 8. `tests/native-sim.mjs`（18 步）

在 Chromium 中注入与 `NativeBridge.java` 契约一致的 `window.FrameLingoNative` 假实现，按真实回调顺序驱动移动端流程：首启视频库与安全区、选择文件夹与扫描、从 SAF 打开视频（**`getVideoSubtitles` 返回视频所在文件夹的 demo.srt / demo.en.srt / other.vtt，断言来源选项三项并切换英文字幕后切回默认**）、DeepSeek 协议、原生 HTTP 解析、笔记生成与文件夹同步（M1–M9）；非原生手机浏览器首页 / 横屏 / 320px 小屏 / Dock 抽屉 / 返回键链路（M10–M13）；学习模式、OpenCode Go、省 Token、原生桥自定义词库与屏蔽内置（M14–M17）；**M18 笔记文件夹原声旁路**（`syncNoteAudio` 写入 `.原声1.wav`、RIFF 头校验、Markdown `## 原声` 链接、改名同步重命名、删除清理）。

### 9. `tests/embedded-subs.mjs`（15 步）

内封字幕解封器纯 Node 单元（E1–E8）：MKV / MP4 多轨探测、ASS 清理、SRT / mov_text 抽取、自动选轨偏好、Range 流式源、合成 EBML 边界、Matroska zlib 压缩、PGS 样本抽取、文本工具；以及 Chromium 端到端（E9–E13）：自动载入内封轨、字幕来源切换与缓存、外挂字幕共存、AI 请求携带当前选中轨台词。

样本：`tests/fixtures/embedded/sample-mkv.mkv`（ASS + SRT 多轨）、`sample-mp4.mp4`（mov_text 双轨）、`sample-pgs.mkv`（H.264/AAC + PGS 中文默认轨）。

### 10. `tests/pgs.mjs`（12 步）

PGS 解码器纯 Node 单元（P1–P5）：RLE 各分支、调色板 / 透明度 / 合成、状态机、SUP 头与 Matroska 裸段、真实样本 `sample-pgs.mkv` 三个显示集合；Chromium 端到端（P6–P10）：叠加显示、时间轴同步、`T` 键与控制条字幕开关、AI 截帧合成 PGS、无脚本错误；大平板竖屏 / 横屏视口布局（P11–P12）。

## 样本生成脚本

- `scripts/make-demo.mjs`：生成 `public/demo/demo.webm`（Canvas + MediaRecorder + ffmpeg 重封装）。
- `scripts/make-audio-fixture.mjs`：生成 `tests/fixtures/audio/voice-sample.webm`（12 秒 VP8 + Opus 三段有声）。
- `scripts/make-pgs-fixture.mjs`：生成 `tests/fixtures/embedded/sample-pgs.mkv`（向无字幕 MKV 注入合成 PGS 轨）。
- `scripts/browser-env.mjs`：解析 `playwright-core`、Chromium 与 ffmpeg 路径。

测试 fixtures 已随仓库提供，正常跑测试不需要重新生成样本。

# 帧语 FrameLingo

**看剧学语言：把不懂的那一帧留给 AI，连同截图一起收进可圈可点的图影笔记。**

帧语是一个跑在本机的本地视频学习播放器：看日剧、美剧或任何外语视频时，遇到生词、没听清的台词或读不懂的字幕，按一下按钮（或快捷键 `A`），它会把**当前这一帧画面**发给你自己的 AI 视觉模型，解析画面中的台词、生词、语法与语境；再点「生成笔记」，就能把截图、讲解、圈画批注一并收进笔记。它还支持**自动读取视频所在文件夹的全部字幕**、**只截取视频里角色的真实原声**来反复听、按**单词表选择栏**过滤的词表模式，以及 Android 原生安装包。

- **桌面版**：原生 ES Modules + CSS + Canvas + IndexedDB，零运行时依赖；`node server.mjs` 即可使用。
- **Android 版**：Java + WebView 壳工程，内置本机回环 HTTP 服务与原生桥，适配 SAF 文件夹、安全区、竖屏 / 横屏与大平板。
- **当前版本**：v1.7.0（APK `versionCode 8`）

![首页](docs/screenshots/landing.png)

## 功能亮点

### 本地视频与字幕

- 浏览器能解码的视频（MP4 / WebM / MOV 等）与 Android SAF 文件夹里的视频；打开后可播放、暂停、逐帧、±5 秒、倍速、全屏 / 原生沉浸。
- **外挂字幕**：`SRT / VTT`。桌面可随视频一起选择（多选全部生效）、拖入，或点「**打开视频文件夹**」自动读取视频所在文件夹里的全部 `.srt` / `.vtt`；Android 扫描视频文件夹时按目录收集每个视频所在文件夹的全部字幕，打开视频时通过原生桥读取并全部加入「字幕来源」选项。排序：同名 `.srt` 优先 → 同名 `.vtt` → 同系列前缀（`视频名.xx.srt` 等）→ 其它字幕（`.srt` 先于 `.vtt`），默认选中第一项，其余可在台词面板顶部「字幕来源」下拉随时切换；切换后画面字幕、台词列表、搜索、偏移与 AI 引用的当前字幕同步更新。
- **内封字幕**：纯 JS 解封器支持 MKV / WebM（EBML）与 MP4 / MOV（ISO BMFF）里的文本轨（SRT / ASS / WebVTT / mov_text），以及 **PGS 图形字幕轨**——PGS 由内置解码器直接解码并按视频显示区域叠加渲染，不依赖系统播放器字幕能力，AI 解析截帧时也会把当前 PGS 合成进截图。
- 台词面板支持当前句高亮、列表跳转、时间轴标记、字幕偏移校准与字幕来源切换（外挂多字幕 + 内封多轨共存）。

### AI 帧解析

- 视觉模型读取当前帧截图 + 当前字幕文本，输出结构化精读卡片：场景、台词原文 / 读音 / 译文 / 语感、生词与表达、语法与文化、记住这一句。
- 支持 **OpenAI 兼容**、**DeepSeek 官方协议**（自动关闭思考）、**Anthropic**、**Google Gemini**、**OpenCode Go**（Chat Completions，带 `x-opencode-session` 与自有 User-Agent）。
- **多模型档案**：保存多套厂商 / 协议 / Base URL / API Key / 模型配置，胶囊条一键切换与快速切换浮层；设置改动先进入草稿，保存才落盘。
- **省 Token**：标准截图 1600px、省流 720p、省流 480p、纯文字（不上传截图，仅当帧字幕文本 + 前后各一句上下文；无字幕时自动回退标准截图）。
- 解析结果支持「生成笔记」、重新解析、取消解析，以及模型返回非 JSON 时的原文回退。

### 图影笔记

- 每条笔记保存截图、AI 讲解 Markdown、标题、标签、画面涂画与文字批注。
- 画面批注：画笔、荧光笔、橡皮擦，五种颜色，可撤销、可清空；保存时把笔画合成进 `annotatedImage`，同时保留无涂画的 `baseImage` 与笔画数据。
- 笔记列表支持搜索、仅本片筛选、导出全部 JSON 备份与导入。
- Android 版在生成、保存、改名、删除时把笔记同步为指定文件夹里的 `标题.md`（内嵌截图）；带原声的笔记还会写出 `标题.原声N.wav` 旁路文件，并在 Markdown 的 `## 原声` 段里链接。

### 角色原声（v1.5）

- **只用视频里角色的真实原声，不用机器音 / TTS 合成**。
- 解析结果下方多出原声条：
  - 有字幕时间轴：默认选区为该句字幕 `[start - 0.1s, end + 0.2s]`；无字幕：默认当前时间前后各 **3.3 秒**。
  - **原声循环**：按选区在视频上反复播放真实原声，再点停止；切帧 / 切标签 / 回首页 / 进词表 / 新解析 / 开设置时自动停止。
  - **选区**：打开原声选区面板，以打开时播放位置为锚点、前后各 **30 秒**为窗口，单条最长 **30 秒**；起止滑条互约、恢复默认、试听选区。
  - **截取原声**：实时录制该区间（约等于选区时长 + 1.8 秒余量），自动纠错按音量能量收紧首尾静音并向真实发声扩展（修正字幕起点偏晚 / 终点偏早），编码为 **16kHz 单声道 16-bit PCM WAV**（约 32KB / 秒）存进笔记；结果区展示 44 根波形条与原选区 / 实际保留范围。
  - 选区全为静音或纯音乐时提示「没有检测到人声，请调整选区再截取」；自动纠错可在设置里关闭。
  - 设置开关：**生成笔记时自动保存本帧原声**、**原声自动纠错（自动收紧静音）**，均默认开启，偏好保存在 `fl.audioPrefs.v1`。
  - 关闭自动保存时结果区出现「存入笔记」：本帧已有笔记则追加原声，否则记下并随下次生成的该帧笔记一起保存。
- 笔记编辑器「原声 · 角色发音」区块：每段可播放，带「**循环洗脑**」按钮（点一下一直循环，直到再次点击 / 播别的片段 / 关闭编辑器 / 删除笔记）；列表卡片左上角「原声」胶囊可直接播放，不打开编辑器；刷新后仍可播放。

### 词表模式（v1.3 – v1.6）

- 底部任务栏两个纯图标选项：视频模式 / 词表模式。进入词表后整屏黑纸白字长单词清单，带虚拟滚动与多列网格（桌面 5 列 / 小屏桌面与横屏平板 4 列 / 平板竖屏 3 列 / 手机 2 列）。
- **单词表选择栏（v1.6）**：清单顶部中央、搜索按钮左侧的横向胶囊栏，包含 **全部**（默认）、**日语 N2 / 英语四级 / 英语六级**（内置词表未屏蔽时）、以及**每个自定义词库**，每项带词数。
  - 选中某个词表后，下方**只展示该词表的词汇**：内置词表按原顺序展示（同名词仍用自定义释义覆盖）；自定义词库展示该词库自己的全部词条（含与内置同名的词）。
  - 切换词表回到列表顶部并清掉旧的定位 / 报错 / 相关笔记面板；屏蔽内置词表后三个内置选项自动隐藏；当前选中的词库被删除时自动回到「全部」；每次重新进入词表默认选中「全部」。
  - **搜索只在当前所选词表内查找**，找不到时提示可切回「全部」；搜索展开期间暂时隐藏选择栏，Esc 关闭后恢复。
- **知识库橙色命中**：AI 笔记里记录过的词汇以主题橙色 + 圆点 + 「笔记 · N」标出；点击词汇进入「相关笔记」列表（缩略图、标题、来源视频、时间、标签），可打开任意一篇笔记浏览，关闭后回到列表。笔记新增 / 删除 / 导入后实时更新。
- 返回键 / Esc 逐级关闭：笔记编辑器 → 相关笔记 → 搜索 → 词表模式 → 视频工作区 → 首页。

### 自定义词库与 CSV 导入

- 设置 → 自定义词库：内置考级词表（日语 N2 1565 条、英语四级 1200 条、英语六级 800 条）默认启用，可用开关整体屏蔽；每个自定义词库可绑定「通用 / 日语 N2 / 英语四六级」，同一模式最多 3 个自定义词库、最多 8 个候选，解析时自定义命中优先、内置补足。
- 导入支持 **CSV / TSV / TXT（`|` 或空白分隔、`#` 注释）/ JSON**；单个文件 ≤ 5MB、去重后 ≤ 30,000 条；自动去重并识别语言；未填词库名时使用文件名。
- 导入区下方内置**标准 CSV 格式提示**，推荐模板如下（UTF-8，第一行表头，最少只需 `word` 一列）：

```csv
word,reading,meaning,pos,level
夕日,ゆうひ,夕阳,名词,N2 核心
放課後,ほうかご,放学后,名词,N2 常见
cherish,/ˈtʃerɪʃ/,珍惜；珍爱,动词,四级核心
```

- 中文表头「`单词,读音,释义,词性,级别`」（以及 `词汇 / 发音 / 假名 / 含义 / 翻译 / 等级 / 标签` 等别名）也能识别；字段中有逗号、引号或换行时用双引号包住。弹窗内可直接下载 CSV / TSV / TXT / JSON 模板。

### Android 版

- 首次启动优先让你选择**视频文件夹**与**笔记文件夹**（SAF），自动扫描视频并按目录收集同文件夹的字幕（`.srt` / `.vtt`）；打开视频时自动读取该文件所在文件夹的全部字幕加入「字幕来源」选项，默认同名 `.srt` 优先；打开带内封字幕轨的视频时自动探测并载入首选轨。视频库摘要会显示「字幕 主字幕 等 N 条」。
- 所有页面与弹窗使用安全区变量，适配刘海、圆角与手势导航；竖屏播放器在上、学习面板在下，横屏左播放器 / 右学习面板；对 12.7:9 大平板（如 OPPO Pad 4 Pro）触控热区 42–46px 并支持竖屏上下布局。
- 原生桥提供原生 HTTP 请求（不发往其它地方）、文件夹读写、沉浸模式、浅色 / 深色系统栏，以及笔记 Markdown / 原声 WAV 旁路文件同步。

## 界面预览

| 首页 | 手机 · AI 精读结果 |
| --- | --- |
| ![首页](docs/screenshots/landing.png) | ![手机 AI 精读结果](docs/screenshots/mobile-ai-result.png) |

| 角色原声 · 选区截取与自动纠错 | 笔记里「循环洗脑」 |
| --- | --- |
| ![原声选区面板](docs/screenshots/audio-capture-panel.png) | ![笔记原声循环](docs/screenshots/note-audio-loop.png) |

| 词表模式 · 单词表选择栏 | 只看「我的N2生词」 |
| --- | --- |
| ![单词表选择栏](docs/screenshots/wordlist-filter-bar.png) | ![只看自定义词库](docs/screenshots/wordlist-filter-custom.png) |

| 自定义词库 · CSV 格式提示 | 单词表过滤（英语六级） |
| --- | --- |
| ![CSV 格式提示](docs/screenshots/csv-format-hint.png) | ![英语六级词表](docs/screenshots/wordlist-filter-cet6.png) |

| 手机 · 单词表选择栏 | 手机 · 笔记原声胶囊 |
| --- | --- |
| ![手机词表选择栏](docs/screenshots/wordlist-phone-filter.png) | ![手机笔记原声](docs/screenshots/mobile-note-audio.png) |

| 无字幕原声选区（±30 秒窗口） | 平板横屏双栏 |
| --- | --- |
| ![无字幕原声选区](docs/screenshots/audio-no-subtitle-panel.png) | ![平板横屏](docs/screenshots/tablet-landscape.png) |

| 打开视频文件夹 · 自动读取全部字幕 | 字幕来源切换（外挂多字幕 + 内封轨） |
| --- | --- |
| ![首页 · 打开视频文件夹](docs/screenshots/landing.png) | ![视频文件夹字幕来源](docs/screenshots/folder-subtitles.png) |

更多截图（测试运行时生成）位于 `tests/screenshots/`，完整说明见 [docs/](docs/)。

## 快速开始

### 桌面版（Windows / macOS / Linux）

需要 Node.js 18 或更新版本；应用本身零运行时依赖，无需安装依赖即可启动：

```bash
git clone <本仓库地址> FrameLingo
cd FrameLingo
node server.mjs
# 打开终端提示的地址，默认 http://localhost:5173 （可用 PORT 环境变量改端口）
```

打开首页后点「打开本地视频」或「播放示例片段」；想把视频所在文件夹里的多份字幕（如 `demo.srt`、`demo.en.srt`、`other.vtt`）一起读入，点「**打开视频文件夹**」。再点右上角「模型设置」配置你的模型档案（厂商、Base URL、API Key、模型名），保存后即可按 `A` 或「AI 解析本帧」。

### Android 版

- 直接安装：下载仓库里的 [`release/FrameLingo-v1.7.0.apk`](release/FrameLingo-v1.7.0.apk) 拷到手机安装（需在系统中允许安装未知来源应用）。应用 ID `com.framelingo.app`，最低 Android 8.0（API 26），目标与编译 SDK 36。APK 为 debug 签名，适合直接安装体验；正式分发请用 Android Studio 生成签名 release 包。
- 校验：`release/SHA256SUMS.txt`（SHA-256 `0b4e1f67e7e14028d4a9b82d9d83fdaee01e5a91cd56c7b69154187b4c2237f1`，7,007,961 字节）。
- 从源码构建：

```powershell
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'   # 按本机 JDK 路径调整
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"              # 按本机 Android SDK 路径调整
cd android
.\gradlew.bat assembleDebug
# 产物：android\app\build\outputs\apk\debug\app-debug.apk
```

`syncWebAssets` 会在每次构建前把 `public/` 同步到 `android/app/src/main/assets/web/`。工程只使用 Android 平台 API，无第三方运行时依赖。

## 使用说明

1. **打开视频 / 字幕**：桌面选择本地视频（可同时选中多个 SRT / VTT），或点「**打开视频文件夹**」自动读取视频所在文件夹里的全部 `.srt` / `.vtt` 并加入「字幕来源」；Android 在首页选视频文件夹后自动扫描，打开视频时同样自动带出该文件夹里的全部字幕。带内封字幕轨的视频自动载入首选轨，可在台词面板顶部「字幕来源」切换全部外挂 / 内封字幕。
2. **停在想理解的那一帧**：时间轴、`, .` 逐帧、`−5s / +5s` 或台词跳转。
3. **AI 解析**：按 `A` 或「AI 解析本帧」；等待时可取消。模型未按 JSON 回复时仍可回退原文并生成笔记。
4. **生成与批注笔记**：点「生成笔记」进入编辑器，改标题 / 标签 / 正文，在截图上画笔、荧光笔、橡皮擦，添加文字批注，`Ctrl+S` 保存；支持「回到视频」、「导出」Markdown 与 JSON 备份。
5. **听角色原声**：解析结果下方的原声条点「原声循环」反复听；点「选区」手动微调 / 试听 / 重新截取；生成笔记时默认自动保存本帧原声；在笔记编辑器里每段原声可播放或开启「循环洗脑」。
6. **切到词表模式**：点底部任务栏右侧词表图标；用顶部单词表选择栏只看某个内置词表或自定义词库；右上角放大镜在当前词表中搜索；点橙色命中词查看相关笔记。
7. **导入自己的词库**：设置 → 自定义词库 →「导入自定义词库」，按上方 CSV 格式准备文件（可先下载模板），导入后勾选要绑定的学习模式。

### 快捷键（桌面）

| 按键 | 作用 |
| --- | --- |
| `Space` / `K` | 播放 / 暂停 |
| `←` / `→` | 快退 / 快进 5 秒 |
| `,` / `.` | 逐帧后退 / 前进 |
| `A` | AI 解析当前画面 |
| `F` | 全屏（放大播放区） |
| `M` | 静音切换 |
| `T` | 显示 / 隐藏画面字幕 |
| `?` / `F1` | 快捷键与指南 |
| `Esc` | 关闭弹窗 / 取消 / 关闭编辑器（未保存改动先询问） |
| `Ctrl+S` | 在笔记编辑器中保存 |

## 支持的模型协议

| 协议 | 上游接口 | 备注 |
| --- | --- | --- |
| OpenAI 兼容 | `POST {baseUrl}/chat/completions` | 适用于多数厂商与中转站（OneAPI / NewAPI / LiteLLM 等） |
| DeepSeek 官方 | `POST {baseUrl}/chat/completions` | 默认 `https://api.deepseek.com`，自动附带 `thinking: {type:"disabled"}` 与 `max_tokens` |
| OpenCode Go | `POST {baseUrl}/chat/completions` | 默认 Base URL `https://opencode.ai/inference/go/openai/v1`；带 `x-opencode-session` 与自有 UA；Hy4 / Hy4-flash 发 `reasoning_effort: "none"` |
| Anthropic | `POST {baseUrl}/messages` | `x-api-key` + `anthropic-version`，图片走 `image` 内容块 |
| Google Gemini | `POST {baseUrl}/models/{model}:generateContent` | `x-goog-api-key` + `inline_data` |

- 模型需要支持**图片理解（视觉）**；纯文本模型不适合截图解析。纯文字省 Token 模式在有字幕时也会发送结构化文本，但仍建议配置视觉模型。
- 模型档案与全局偏好：`fl.profiles.v1`、`fl.activeProfile.v1`、`fl.prefs.v1`；旧版 `fl.settings.v1` 会自动迁移。
- 浏览器版请求经本机 `server.mjs` 代理转发到你所配置的 Base URL；Android 版经原生 `HttpURLConnection` 直接请求。**仓库内不包含任何 API Key**，请使用你自己的密钥并在设置界面填写。

## 项目结构

```text
FrameLingo/
├─ README.md
├─ package.json                 仅测试需要 devDependency（playwright-core），运行时零依赖
├─ server.mjs                   本机静态服务 + /api/analyze、/api/test 代理
├─ public/
│  ├─ index.html                单页结构：首页、工作区、词表模式、原声面板、各弹窗
│  ├─ styles.css                深墨 / 杏橙 / 青绿设计令牌与全部响应式样式
│  ├─ favicon.svg
│  ├─ demo/                     示例视频 demo.webm（约 12 秒）与 4 句中文字幕
│  └─ js/
│     ├─ app.js                 主控制器、状态、设置草稿、档案、词表模式、原声条 / 截取面板、本地文件夹与多外挂字幕来源
│     ├─ ai.js                  厂商预设、模型档案、全局偏好、提示词与两套 HTTP 调用、speakText
│     ├─ study-modes.js         学习模式与提示词、内置词表 / 自定义词库命中合并
│     ├─ exam-wordlists.js      内置考级词表（日语 N2、英语四六级）
│     ├─ word-match.js          CSV/TSV/TXT/JSON 词库解析、匹配、模板、sanitize
│     ├─ vocab-list.js          词表合并 / 过滤（选择栏）、搜索定位、知识库命中索引
│     ├─ vocab-view.js          词表模式视图：选择栏 + 多列虚拟滚动、搜索、相关笔记
│     ├─ audio-clip.js          角色原声：能量包络 / 自动纠错 / 16k WAV 编码 / 实时截取
│     ├─ notes.js               笔记列表、编辑器、批注、原声播放 / 循环洗脑、同步
│     ├─ player.js              播放器、逐帧、截图、字幕叠加、全屏 / 沉浸
│     ├─ embedded-subs.js       内封字幕解封器（MKV / WebM / MP4 / MOV 文本 + PGS）
│     ├─ pgs.js / pgs-overlay.js PGS 图形字幕解码与画布叠加
│     ├─ bridge.js              Android 原生桥封装（含读取视频文件夹全部字幕）
│     ├─ subtitles.js           SRT / VTT 解析、cue 查找与偏移
│     ├─ db.js                  IndexedDB（notes / kv / lexicons）
│     └─ util.js                图标、toast、确认框、下载、格式工具
├─ android/                     Android 工程（Java + WebView + 本机回环 + 原生桥；Gradle wrapper）
├─ scripts/                     示例视频 / 音轨样本 / PGS 样本生成脚本
├─ tests/                       9 套自动化测试（109 步）与 fixtures / helpers / mock-ai
├─ release/                     Android APK 与 SHA256SUMS.txt
└─ docs/                        截图、架构、测试、设计、更新日志
```

更多技术细节见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 开发与测试

测试需要开发依赖 `playwright-core` 与本机 Chromium（仅用于自动化测试与样本生成，应用运行不需要）：

```bash
npm install
npm test
```

`npm test` 依次运行 **9 套 109 步**离线端到端测试（随机空闲端口 + 本机 Mock AI，不访问外网）：

| 套件 | 步数 | 覆盖 |
| --- | --- | --- |
| `tests/smoke.mjs` | 18 | 桌面端全流程：设置 / DeepSeek / 解析 / 笔记 / 批注 / 导入导出 / 本地视频与字幕 / 打开视频文件夹读取同文件夹全部字幕并切换 / 错误处理 |
| `tests/study-modes.mjs` | 12 | 学习模式、OpenCode Go、省 Token 与回退 |
| `tests/profiles.mjs` | 9 | 多模型档案存取、草稿不落盘、快速切换、缓存签名 |
| `tests/lexicons.mjs` | 7 | 自定义词库解析、IndexedDB v1→v2 升级、CSV 格式提示、模板导入、绑定、屏蔽内置 |
| `tests/vocab.mjs` | 10 | 词表合并、选择栏过滤、搜索、知识库橙色命中、相关笔记、平板 / 手机适配 |
| `tests/audio.mjs` | 8 | 原声模块纯函数、带音轨样本、原声循环、截取 + 自动纠错 + WAV、笔记播放 / 循环洗脑 |
| `tests/native-sim.mjs` | 18 | 移动端 / 原生桥回归（假原生壳 + 真实 Chromium；含同文件夹全部字幕读取与切换、M18 原声旁路同步） |
| `tests/embedded-subs.mjs` | 15 | 内封字幕解封器单元 + Chromium 端到端 |
| `tests/pgs.mjs` | 12 | PGS 解码器单元 + 叠加显示 / 截帧合成 / 平板触控 |

当前结果：**109 步全部通过**。单独运行可用 `npm run test:smoke`、`test:modes`、`test:profiles`、`test:lexicons`、`test:vocab`、`test:audio`、`test:mobile`、`test:embedded`、`test:pgs`。详见 [docs/TESTING.md](docs/TESTING.md)。

## 版本与文档

- 当前版本：**v1.7.0**（`package.json`、`APP_VERSION`、Android `versionName '1.7.0'` / `versionCode 8`）
- OpenCode Go 自有 User-Agent：`framelingo/1.7`（浏览器代理）与 `framelingo-android/1.7`（Android 原生桥）
- APK：`release/FrameLingo-v1.7.0.apk`，7,007,961 字节，构建时间 2026-12-25 09:47:24，SHA-256 `0b4e1f67e7e14028d4a9b82d9d83fdaee01e5a91cd56c7b69154187b4c2237f1`
- 更新日志：[docs/CHANGELOG.md](docs/CHANGELOG.md)（v1.0 → v1.7）
- 架构与数据说明：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 测试说明：[docs/TESTING.md](docs/TESTING.md)
- 交互与视觉设计：[docs/DESIGN.md](docs/DESIGN.md)

## 隐私与数据

- **视频文件不上传**：视频只在浏览器 / WebView 里播放与截帧；只有你点解析时，当前帧截图与当前字幕文本才会发给你自己配置的模型服务。
- **API Key 只保存在本机**：浏览器版保存在 `localStorage`，Android 版保存在应用私有目录的 WebView `localStorage`；不会写入代码仓库，也不会发往除你所配置的模型接口之外的任何地方。仓库中不含任何真实 Key、个人设置、词库或笔记数据。
- **笔记与本机数据**：笔记、原声片段、自定义词库保存在本机 IndexedDB；Android 版可另同步到你指定的 SAF 笔记文件夹（Markdown / 原声 WAV）。删除笔记 / 卸载应用前请自行导出 JSON 备份。
- 桌面版 `server.mjs` 默认监听所有网卡以方便局域网访问（`http://localhost:5173`）；请只在可信网络运行，不要把端口映射到公网。Android 版回环服务只绑定 `127.0.0.1`。

## 已知限制

- 模型需要视觉（多模态）能力；模型偶尔不按 JSON 输出时回退原文展示。
- 视频格式与编码取决于系统解码器：桌面取决于浏览器，Android 取决于系统 WebView / MediaCodec；推荐 MP4（H.264 / AAC）或 WebM。桌面 Chrome 通常无法解码 MKV 里的 H.264 / HEVC；内封字幕支持范围见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。
- PGS 为位图字幕，不提供台词文字列表 / 搜索 / 偏移 / 朗读，但会直接叠加显示并合成进 AI 截图；VobSub / DVB 等其它图形字幕与 TTML / CEA-608 等暂不支持。
- 原声截取需要视频有可解码音轨且环境支持 Web Audio / `MediaRecorder`；实时录制耗时约等于选区长度 + 1.8 秒余量；全静音或纯音乐选区会提示没有检测到人声；受 DRM 保护的音轨可能录不到；单条原声最长 30 秒，16kHz WAV 约 32KB / 秒，会保存在 IndexedDB 并使 JSON 备份相应增大。
- 原有 AI 解析结果与考级词卡上的小喇叭朗读按钮使用系统 `speechSynthesis`（是否支持取决于系统 TTS 引擎）；**角色原声截取、循环播放与「循环洗脑」完全不使用它**。
- 应用没有后台播放、画中画或投屏；APK 为 debug 签名构建，正式分发请生成签名 release 包。
- Android 文件夹选择受系统 `ACTION_OPEN_DOCUMENT_TREE` 限制，不能直接选内部存储根目录或 `Download` 根目录，请选择子文件夹；授权被回收或文件夹移动后需要重新选择。
- 打开视频文件夹 / 扫描 Android 视频文件夹时，只收集**视频所在同一文件夹**的字幕，不跨目录混用；一个文件夹内有多个视频时，桌面先打开按路径排序的第一个（可回到首页选择其它视频或再次选择文件夹）；桌面对单个字幕限制 2MB，Android 每个文件夹最多读取 24 条、单条最多 384KB。

## 许可

本仓库目前未附带开源许可证（默认保留所有权利）。如需以特定开源许可证使用、修改或分发，请先添加 `LICENSE` 或联系仓库维护者。

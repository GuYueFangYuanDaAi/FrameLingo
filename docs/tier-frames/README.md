# 笔记段位边框 · 风格候选（v2.0 视觉升级提案）

> **已选定：方案 F · 熔金余烬（Ember Forge）**，并于 **v2.1.0** 正式落地到 `public/styles.css` / `public/js/notes-view.js`；同时按新要求在青铜与黄金之间新增 **白银** 段位（阈值 **5 / 15 / 30 / 50**，五档：普通 / 青铜 / 白银 / 黄金 / 非凡），白银沿用熔金余烬语言做「淬火银光」冷银变体。最终五档实机截图见 `out/final-v2.1-five-tiers.png`。
> 本目录保留当时的 6 版候选（4 档）作为设计过程记录，不再代表线上最终样式；线上样式以 `public/styles.css` 与 `public/js/note-growth.js` 为准。实现细节与测试见仓库根目录 `改动日志-2026-12-25-v2.1.md` / `README.md`。

## 怎么查看

- 直接双击打开 `preview.html`（无需服务器）：一页看完 6 版；地址后加 `?v=a` … `?v=f` 只看某一版（`file:///…/preview.html?v=b`）。
- 或看现成截图（`out/`，1440 宽，1.5x 像素密度）：
  - `out/all-variants.png` — 六版总览
  - `out/a-metalwork.png` · `out/b-astrolabe.png` · `out/c-prism-glass.png` · `out/d-ink-seal.png` · `out/e-neon-hud.png` · `out/f-ember-forge.png`

## 六版风格

| 版 | 名称 | 核心语汇 | 普通 | 青铜 | 黄金 | 非凡 |
| --- | --- | --- | --- | --- | --- | --- |
| A | 鎏金浮雕 Metalwork Plaque | 金属牌匾、倒角、包角铆钉、宝石镶嵌 | 哑光黑铁 + 拉丝细纹 | 铜边 + 内层倒角线 + 三个铜包角铆钉 + 顶部铜钉 | 金色渐变描边 + 双层金线 + 铆钉金包角 + 金宝石 + 金属扫光 | 黑曜石底 + 多彩流光边框 + 五彩宝石包角 + 发光菱形宝石 + 霓虹扫光 |
| B | 星轨仪 Astrolabe Orbit | 轨道环、圆弧、星点、月牙、星芒 | 深空底 + 星点 | 单层细环 + 右上 / 左下 / 右下圆弧轨道 + 星芒 + 星点 | 金色渐变边 + 内外双环（内虚线环）+ 月牙星芒 + 星座点 | 星云底 + 多彩星盘边 + 双环 + 色相流动圆弧与星芒 + 彗星扫光 + 呼吸光晕 |
| C | 棱镜玻璃 Prism Cut Glass | 玻璃切面、斜向高光、全息镭射 | 烟灰玻璃 | 琥珀玻璃 + 斜向反光 + 铜色三角切面 | 香槟金玻璃 + 双反光带 + 四角金切面 + 顶部棱镜菱形 | 全息玻璃 + 四角虹彩切面 + 流动棱镜光带 + 虹彩边框 + 彩色折射阴影 |
| D | 东云朱印 Ink Scroll & Seal | 双线画框、回纹角、装订线、段位印章 | 素笺墨底 | 铜色画框 + 回纹角 + 左装订线 + 铜印「铜」 | 金色画框 + 双线（外实内虚）+ 金粉碎点 + 金印「金」 | 多彩描金边 + 三线画框 + 金粉洒落 + 朱印「非凡」呼吸辉光 + 彩线装订 |
| E | 霓虹仪表 Neon HUD | 切角面板、角括号、指示灯、扫描光条 | 石墨网格 | 琥珀单层 HUD + 角括号 + 顶部标签 + 状态灯 + 刻度 | 金色双层 HUD + 双线角括号 + 三连 LED + 切角金徽章 + 顶部光束 + 纵向激光 | 旋转彩虹能量环 + 多彩 HUD 边框 + 色相流动四角括号 / 标签 / LED + 彩色光束与激光 |
| F | 熔金余烬 Ember Forge | 底部熔光、火星、内层炽热线、火焰徽记 | 冷却炭黑（零散余烬） | 底边熔铜光 + 内层炽热线 + 底部熔光条 + 右上火焰 + 稀疏火星 | 金橙熔边 + 呼吸熔光 + 火焰徽记 + 密集上升火星 + 金线扫光 | 多彩熔边 + 等离子底边 + 凤凰火焰 + 蓝紫金火星 + 熔光脉冲 |

## 实现说明（供落地参考）

- 预览页加载正式 `public/styles.css` 的卡片基础样式（`.nv-card` / `.nv-open` / `.nv-thumb` / `.nv-body` / `.nv-tier-badge` …），6 版差异全部写在 `variants.css`，按 `[data-variant="a"…"f"]` 作用域隔离，普通档统一回到「无装饰」。
- 候选稿给卡片加了一层可选装饰节点（`notes-view.js` 的 `cardHTML` 目前没有）：
  ```html
  <span class="nv-frame" aria-hidden="true">
    <i class="c1"></i><i class="c2"></i><i class="c3"></i><i class="c4"></i>
    <b class="g1" data-glyph="铜"></b><b class="g2" data-glyph="铜"></b>
  </span>
  ```
  `c1–c4` 为角饰 / 顶部饰件，`g1–g2` 为宝石、星芒、朱印、火焰等中心徽饰；普通档全部隐藏。落地时只需在 `cardHTML` 加这一层并按选定方案把 CSS 迁入 `public/styles.css`（并同步 `android/app/src/main/assets/web/`），原有段位逻辑、计数、筛选、成就都不受影响。
- 动效（均遵守 `prefers-reduced-motion`）：金属 / 棱镜扫光、星轨彗星、HUD 光束 / 旋转能量环、余烬火星 / 熔光闪烁、朱印呼吸。截图使用 `animations: 'disabled'` 取静态首帧，动效细节在 `preview.html` 中实时可见。
- 重新渲染截图：`node design-proposals/tier-frames/render.mjs`。

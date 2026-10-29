# ADR 0015: 卡片渲染改由浏览器渲染插件截取 HTML 片段

日期: 2026-10-29
状态: 已采纳 (取代 ADR 0001、ADR 0008)

## 背景

卡片一直靠「拼 SVG 字符串 + 外部 SVG 渲染插件转图」实现。该路线有两处结构性
代价:

1. **宽度要靠远端度量猜**: SVG 不会自己算文本宽度, 卡片宽度得先用渲染插件的
   `/char/width` 量出标题宽度, 再按 `min(1000, max(700, 380 + 标题宽))` 反推,
   宽度不足时还要做三轮「截断-重量」校准。度量与渲染两端字体但凡不一致 (思源
   黑体未装、别名不同), 尺寸就会偏差并导致错行溢出 (ADR 0008 整篇都在收拾这
   个问题)。
2. **版式只能手算坐标**: 圆角、渐变遮罩、省略号、flex 对齐全部得用 `<rect>` /
   `<text>` 的绝对坐标表达, 改一像素要重算一串数字, 与设计稿对照极难。

宿主已接入 `napcat-plugin-browser-center`, 提供 `/render/fragment`: 给一段
`html` + `css`, 服务端套上固定外壳、进 Chromium 渲染、等字体与图片就绪, 再把
`selector` 命中元素的边框盒截图返回。这意味着版式可以直接用 HTML + CSS 表达。

## 决策

1. **卸载 SVG 渲染插件, 只保留 browser-center 一个渲染后端。** 删除
   `svgRenderService.ts` 与 `/char/width` 宽度度量; 新增
   `fragmentRenderService.ts` (路径 `/plugin/napcat-plugin-browser-center/api/render/fragment`)。
   不保留双后端与自动探测, 失败仍按既有回退链降级纯文本。
2. **卡片与图表改为「纯函数产出 `{ html, css, selector }`」。** `buildCardMarkup`
   与 `generateOnlineChartMarkup` 只拼字符串, 不碰 IO, 因此可单测 (转义、缺席元
   素、宽度约束)。同接折线仍以 `<svg>` 作 HTML 主体 —— 折线依赖比例尺计算,
   用 CSS 重画没有收益。
3. **宽度交给 CSS 自适应, 不再远端度量。** 根元素 `width:fit-content;
   min-width:702px; max-width:1002px`, 标题 `white-space:nowrap` +
   `text-overflow:ellipsis`。这与此前「先量宽再截断」是同一约束的另一种表达:
   卡片宽 = 382 + 标题宽, 上限 1000 即标题可用 620。于是 `truncateTitle` 的三轮
   校准与 `calculateTextWidth` 一并删除。
4. **图片走绝对 URL, 不内联 data URI。** 封面/头像本是 B 站 CDN 地址, 宿主
   (about:blank 原点) 取远程图正常工作; 已实测无 Referer 请求返回 200 (防盗链
   未作用)。内联需插件自己下载 + base64, 白白胀大请求体 (上限 1MB)。
5. **图片失败要显式兜底。** 宿主只等 `document.images` 的 `complete`, 而加载失
   败的元素 `complete` 同样为 true, 故每个 `<img>` 带 `onerror` 隐藏自身, 底下
   铺一层占位渐变, 保证最坏情况是「占位块」而不是破图图标。
6. **渲染视口比卡片上限更宽 (1100×298) 并显式传入。** `width:fit-content` 以视
   口为上限, 视口若窄于卡片最大宽度, 长标题会被提前省略成短卡片。

## 理由

- 度量与渲染合一: 宽度由浏览器自己排版决定, 不再存在「量出来的宽」与「画出来
  的宽」不一致这一整类故障, ADR 0008 的字体对齐约束随之消解。
- 版式可读可改: 圆角边框、遮罩渐变、省略号、flex 间距都是 CSS 原生语义, 与
  `BilibiliPushCardUI` 的 HTML 原型同构, 调样式不必重算坐标。
- 依赖面不变: 仍是一个外部插件 + HTTP 调用, 仍未引入 canvas/字体/浏览器等本地
  重依赖 (ADR 0001 的核心取舍保留)。

## 后果

- **思源黑体从硬故障降级为审美建议**: 缺字体只会让字形不如预期, 不再错行溢出。
  README / AGENTS / CONTEXT 的措辞相应软化, 但仍建议安装。
- **像素级差异**: HTML 基线对齐与 SVG 绝对坐标存在 ±1–2px 差异, 视觉 1:1 复刻
  但不承诺逐像素相同。
- **图片加载失败仍静默**: 宿主不判成败, 兜底只能靠 `onerror` 与占位底, 无法
  在插件侧得知「封面没取到」。
- **本地调试需自备宿主**: 仓库新增 `pnpm render:preview` —— 起一个本地
  `/render/fragment` 模拟宿主 (playwright-core 驱动系统 Chrome), 把卡片/图表
  矩阵渲染成 `.scratch/render-preview/` 下的 `{name}.html` + `{name}.png` +
  `{name}.request.json` 三件套, 便于对着产物调样式。该脚本只进 devDependencies,
  不进 `src/`, 也不进 vitest (CI 无浏览器)。
- 相关决策: ADR 0001 (外部渲染插件, 已取代)、ADR 0008 (渲染字体, 已取代)、
  ADR 0013 (渲染健康快照, 探测改用片段渲染)。

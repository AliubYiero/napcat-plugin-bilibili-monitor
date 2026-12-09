# ADR 0016: 动态推送卡片化

日期: 2026-10-29
状态: 已采纳

## 背景

动态推送 (见 `.scratch/dynamic-monitor/监听主播动态PRD.md`) 原定形态是「纯文本 + 图片消息段」, 明确把卡片渲染列为 Out of Scope。实际使用中这个形态有三个问题:

1. **信息密度低**: 一条图文动态要发一大段带 `标题: ` / `简介: ` 前缀的文本, 转发动态还要再叠一段分隔线后的原动态, 阅读成本高。
2. **形态与直播卡割裂**: 同一次推送里, 开播是卡片图, 动态是纯文本, 视觉上不像同一个插件。
3. **字段被浪费**: 接口已经给出大会员昵称色、粉丝牌、封面、时长、播放/弹幕数, 纯文本只能丢掉或平铺成 `字段: 值`。

直播卡片已经跑通 HTML 片段渲染链路 (ADR 0015), 动态卡可以复用同一条链路, 不需要新的渲染后端。

## 决策

### 1. 新增 `dynCard` 开关, 回退路径必须存在

配置新增 `dynCard: boolean`, 默认 `true`, 落在「动态监听配置」分区。它只切换**推送形态**, 不改变推送时机与范围。关闭、或本次渲染失败时, 一律回退到原有纯文本消息, 推送不中断。

本项按 ADR 0010 的准入标准新增 `dynCard` 一项 (§5 又新增 `dynSeparateImages`); 该 ADR 已取消「固定 N 项」的说法, 清单以 `FIELDS` 为准, 此处不再记字段数量。

### 2. 分两层: 模型纯函数 + 片段纯函数

| 模块 | 职责 |
| --- | --- |
| `services/dyn/dynCardModel.ts` | `BiliDynamic` → `DynCardModel` 纯数据 (作者/装饰/时间/正文/图集/媒体卡/转发子卡) |
| `services/dyn/dynCardService.ts` | `DynCardModel` → `FragmentMarkup` 纯字符串, 外加 `renderDynCard()` 走 `fragmentRenderService` |

模型与 `parserService` 各读各的原始数据, 但类型判断与跳转链接必须一致, 由 `dynCardParity.test.ts` 用同一份语料锁住。这样文本回退与卡片不会各说各话。

### 3. 版式与直播卡同族, 但不圆角、固定宽

- 外框 `width: 702px` (内容 700 + 两侧 1px 边框), `border: 1px solid #E3E5E7`, 白底, **不画圆角**。
- 内边距 16px (四边由外框统一承担); 不渲染 B 站原版的 `bili-dyn-item__footer` (转发/评论/点赞按钮), 底部留白直接由外框的 16px 内边距收尾, body 不再单独加底边距。
- 直播卡是 fit-content 的 702–1002 自适应, 动态卡固定 702: 动态正文与图集需要稳定的换行位置, 宽度抖动会让网格列宽跳变。
- 卡头: 48px 头像 (合成作者用 4px 圆角方块, 真实 UP 用圆形)、昵称、右侧 110×33 粉丝牌 (背景图 + 渐变数字), 第二行 `YYYY/MM/DD HH:mm:ss · 动作`。
- 大会员判定用 `module_author.vip.status === 1`, 昵称色取 `vip.nickname_color`, 空则回退主题粉 `#FB7299`。

### 4. 正文、图集、转发、载体卡

- 正文按 `rich_text_nodes` 渲染: AT / 话题 / 网页链接统一染 `#00AEEC`, 表情内联成图并按 `emoji.size` 分档 (`1` 为 22px 行内小表情, `2` 加 `large` 类变成 46px 大字表情), 表情加载失败回退原文, `has_more` 时补省略号。
- 图集最多 9 格: 1 张保比例单图, 2/4 张两列, 其余三列 `cover` 裁切; 超出 9 张时第 9 格右下角 `+N`。
- 转发动态内嵌子卡 (灰底 `#F6F7F8` + 6px 圆角, 不画边框, 与不圆角的主卡刻意区分); 原动态已被删除时子卡只留一行「原动态已删除」, 不整条降级。
- 视频 / 课程 / 番剧 / 合集 / 直播统一用「封面左 236×134 + 标题/副标题/数据行右」的横卡, 差异只在类型标签、时长与数据行; 音频是例外, 用 64×64 灰底小封面配曲名与 UP 名, 不做 236×134 横卡 (见 GLOSSARY.md「载体卡」)。无封面或加载失败画 `#cecece` 灰块, 不塌陷 (直播卡同逻辑)。
- 封面右上角是类型标签 `dyn-media-badge` (粉底 `#ff6699`、19px 高、2px 圆角): 视频 / 直播 / 番剧 / 合集 / 课堂各自一个词, 音频与专栏不画标签。封面右下角是时长 `dyn-media-duration-time` (视频与合集才有), 叠在 `dyn-cover-shadow` 渐变遮罩上保证白字可读。
- 数据行用图标而非中文标签: 播放/弹幕各占一个 80px 定宽槽位, 槽位间 8px, 图标与数字间 4px; 音频用 UP 图标带 UP 主名称, 课程用课堂图标带 `courses.desc` 状态栏 (如「已完结 | 共67课时」), 直播用纯文本项写「分区 · 人气」(如「网游 - 三角洲行动 · 420人看过」), 综艺式番剧不再显示「纪录片」这类 badge 文案。计数为 `0` 时照样展示 (与 B 站一致), 缺失才省略。
- 专栏不画载体卡: 正文之后直接跟通栏封面与配图, 避免「正文 + 小横卡」重复表达同一篇文章。
- 课程有两种形态: `DYNAMIC_TYPE_COURSES_SEASON`(发布了课程) 与 `DYNAMIC_TYPE_COURSES_BATCH`(更新了课程), 两者都是 `title` 标题、`sub_title` 简介(可能为空)、`desc` 状态栏, 版式一致, 靠 `pub_action` 区分动作文案。
- 直播推荐 (`MAJOR_TYPE_LIVE_RCMD`) 的 `major.live_rcmd` 是 `{reserve_type, content}` 双层结构, `content` 本身是 JSON 字符串, 必须二次 `JSON.parse` 才能取到 `live_play_info`。卡片画直播载体卡 (封面、标题、空副标题、`直播` 标签、`分区 · 人气` 数据行), 跳转直播间; 解析失败时只留卡头, 不抛异常。
- 话题 (`module_dynamic.topic`) 画在标题之后、正文之前: 话题图标 + 话题名, 统一染 `#00699D`, 图标与文字 `gap: 4px`; 转发动态的原动态话题同样画在子卡内的同一位置。
- 直播预约 (`module_dynamic.additional` 的 `ADDITIONAL_TYPE_RESERVE`) 画在附图之后: 100% 宽、6px 圆角、80px 高, 底色与所处容器反色 (主卡 `#F6F7F8`, 转发子卡内 `#ffffff`); 名称用正文色, `desc1` / `desc2` / `desc3` 中的非空文案横向排在名称下方 (忽略接口的 `visible` 标记), 右侧按钮取自 `button.uncheck` (72×30, `#00AEEC`, 白字), `disable === 1` 时置灰。

### 5. 一条动态最多两条消息

第一条是「首行摘要 + 链接」文本段加卡片图 (与直播卡同构, 摘要在前保证图片加载失败时仍有信息); 存在附图时追加第二条纯图片段消息 (原始 URL, 不转 base64), 张数不设上限。转发动态只发外层附图。第二条受 `dynSeparateImages` 开关控制 (默认发送): 关掉后附图只出现在卡片图集里, 不再单独成消息。该开关只在 `dynCard` 开启时有意义, 故用描述符的 `showWhen` 声明为从属项 (只影响呈现, 不影响清洗与落盘)。

卡片每轮只渲染一次, base64 复用给该轮所有推送目标。

`LIVE_RCMD` 仍优先沿用直播开播卡 (需要 `BiliLiveRoomStore` 的房间基线); 目标已在直播监听时跳过, 拿不到房间基线时退回动态卡的直播载体卡, 不再静默丢弃。

### 6. 时间格式统一, 删掉动态专用的相对/补零两套

`formatDynTime` 的 `[YYYY/MM/DD hh:mm:ss]` 与 `formatTime` 的 `YYYY/M/D` 并存属于历史包袱。本次改 `formatTime` 为月日补零 (`YYYY/MM/DD HH:mm:ss`), 全项目统一, 并删除 `formatDynTime`。影响面: 动态卡、直播卡、`#bili status`、`format.test.ts`。

### 7. 真数据生图预览

新增 `pnpm render:preview:dyn` (与直播的 `render:preview` 并列, 端口 6100, 产物落 `.scratch/render-preview-dyn/`)。首次联网抓 `feed/all` 首页 + 7 条固定 id (专栏/番剧/音频/课程 BATCH/课程 SEASON/合集/带话题与直播预约的转发) 存快照 `feed.json`, 之后默认离线重渲, `--refresh` 重新抓取。每次运行产物落在按启动时间命名的子目录 (`yyyyMMdd-HHmmss`), 不清除历史目录, 便于新旧形态对比; 离线重渲时把最近一次目录的 `feed.json` 抄进本次目录, 使每个目录自包含。截图按 1.25 倍设备像素比输出, 便于核对正文小字与图标。每个样本产出 `.html` / `.request.json` / `.png` / `.messages.txt` (实际消息列表) / `.fallback.txt` (纯文本回退内容), 便于同时确认图片与文本两条路径。

## 理由

- **复用而非新建**: 渲染后端只保留 `fragmentRenderService` (ADR 0015), 动态卡只贡献 HTML/CSS, 不引入第二套截图实现。
- **模型与片段分开**: 版式微调只改 `dynCardService`, 字段取值改动只改 `dynCardModel`; 两者都能脱离浏览器单测, 只有 RGB 与排版需要人眼确认。
- **回退必须是一等公民**: 渲染宿主是外部插件 (默认 6099), 可能没装、可能超时。纯文本路径继续存在, 且与卡片共用同一次解析结果。
- **固定 702 而非自适应**: 图集网格与媒体卡都是定宽版式, 宽度自适应只会让同一张动态在不同场景下排版不同。

## 后果

- `parserService` 的 kind 集合扩为 `forward` / `opus` / `text` / `video` / `article` / `music` / `courses` / `pgc` / `ugc_season` / `live` / `fallback`, 与卡片对齐; 课程 / 番剧 / 合集 / 音频此前一律落到 fallback (只推 headline + 链接), 现在有标题、封面与数据行。
- 转发类型但 `orig` 为空时, 文本路径由「降级兜底」改为「转发 + 原动态已删除」, 与卡片一致。
- 新增 4 个载体类型 (`MusicContent` / `CoursesContent` / `PgcContent` / `ArticleContent`) 到 `BiliDynamic.type.ts`, 只在 `MajorContent` 上按需出现。
- 合成作者 (合集 / 番剧: `module_author.mid` 是 aid / season_id, `face` 是封面, `vip` 为空) 照常渲染, 但头像用圆角方块标识"这不是 UP 本人", 且不可拿 `module_author.jump_url` 当 UP 主页。
- `#bili dyn <uid>` 查询路径与轮询推送共用 `buildDynDelivery`, 同样受 `dynCard` 控制。
- 新增测试 3 个文件 (`dynCardModel` / `dynCardService` / `dynCardParity`), 并对 `parser.test.ts`、`config.test.ts`、`format.test.ts` 做了随行为变更的修正。

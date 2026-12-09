# Bilibili 监测者

一个 NapCat 插件，监听 Bilibili 直播间状态、主播动态与 UP 的合集/系列新投稿并推送到指定会话：开播/下播、直播中与未直播时的标题/分区变化、动态发布（含图文/转发/视频/文章/表情包等类型），推送内容为卡片图片（HTML + CSS 片段经外部渲染插件截图，失败时回退纯文本）。

## 功能

- **直播间状态轮询**：按配置间隔批量拉取监听中主播的直播间状态（B 站 `getStatusInfoByUids` 批量接口）
- **变化检测与推送**：
  - `start_stream` 开始直播（附带直播间封面图）
  - `end_stream` 结束直播
  - `restart_stream` 重新开播（直播中检测到 `live_time` 变化且在 5 分钟窗口内：先推送一次上一场结束信息，再推送重新开播卡片；超过窗口视为未观测到的完整直播，静默清理旧场数据不推送）
  - `title_changed` / `area_changed` 直播中修改标题/分区
  - `offline_title_changed` / `offline_area_changed` 未直播时修改标题/分区（独立推送类型，可单独关闭）
- **动态监听（双模式）**：轮询监听主播的动态，支持图文/转发/视频/转发视频/文章/直播开播等动态类型解析；表情包以图片内嵌文本原位置替换。两种模式各有取舍，见[动态监听模式](#动态监听模式)
- **全量动态订阅**：以会话为单位订阅插件账号的整个关注列表，任何关注对象的新动态都推给该会话（超管指令 `#bili dyn all on`，仅关注流模式下可用）
- **合集监听**：监听指定 UP 的系列或合集（投稿列表），发现新稿件即以动态卡片推送到会话；首次添加只建立监听基线，不补推历史稿件。轮询复用动态监听的检测间隔，需要先登录 B 站
- **同接数监听**：采集开播期间的同接数快照（时间加权平均），支持输出同接变化图表
- **B 站账号登录**：私聊扫码登录（二维码自动刷新），登录后可使用动态监听与合集监听；原生配置面板展示登录状态
- **卡片推送**：直播/动态变化以图片卡片形式推送（把 HTML + CSS 片段交给外部渲染插件截图），封面右上角带直播/未直播状态角标，时间显示为事件发生时间（开播推送为开播时间）；渲染失败自动回退纯文本
- **开播 @ 提醒**：可按主播订阅开播 @ 提醒（`live mention`），也可为整个群开启开播 @全体成员（`live mention all`）；两者都跟随该会话的「开播」推送类型，关掉开播就不会发
- **监听上限管理**：每个会话有监听数量上限（直播/同接/动态/合集独立计数），超级管理员可查看/调整
- **推送类型可按会话配置**：七种变化类型逐项开关，配置面板里的勾选是未单独设置的会话的默认值（不是上限），会话页可逐群/好友改写
- **WebUI**：内置四个页面（仪表盘 / 监听状态 / 会话管理 / 帮助文档），监听状态页展示直播、动态、合集三类监听与轮询健康，会话管理页可批量启停群与好友、逐会话改写推送类型

## 指令

指令前缀固定为 `#bili`（插件内部常量，不可配置）。触发方式在配置项「指令触发方式」中多选：`指令 参数` 与 `@机器人 指令 参数` 相互独立，全不勾选则不触发任何指令。

### 直播监听

| 指令 | 说明 |
|------|------|
| `#bili live add <主播uid>` | 添加主播监听（仅管理员） |
| `#bili live remove <主播uid>` | 移除主播监听（仅管理员） |
| `#bili live list` | 查看当前监听的主播列表 |
| `#bili live mention <主播uid>` | 订阅主播开播 @ 提醒（仅群聊） |
| `#bili live unmention <主播uid>` | 取消订阅开播 @ 提醒（仅群聊） |
| `#bili live help` | 查看指令帮助 |

### 开播 @全体成员

| 指令 | 说明 |
|------|------|
| `#bili live mention all` | 开启本群开播 @全体成员提醒（仅群聊，管理员） |
| `#bili live unmention all` | 关闭本群开播 @全体成员提醒（仅群聊，管理员） |

### 同接监听

| 指令 | 说明 |
|------|------|
| `#bili live online add <主播uid>` | 添加主播到同接数监听列表（仅管理员） |
| `#bili live online remove <主播uid>` | 从同接数监听列表移除主播（仅管理员） |
| `#bili live online list` | 查看当前正在监听同接数的主播列表 |
| `#bili live online show <主播uid>` | 查看主播本场直播的同接数变化图表 |
| `#bili live online max` | 查看/设置同接监听上限（形态同 `live max`） |

### 动态监听

| 指令 | 说明 |
|------|------|
| `#bili dyn add <主播uid>` | 添加主播到动态监听列表（仅管理员） |
| `#bili dyn remove <主播uid>` | 从动态监听列表移除主播（仅管理员） |
| `#bili dyn latest <主播uid>` | 查看主播最新一条动态 |
| `#bili dyn list` | 查看当前监听动态的主播列表 |
| `#bili dyn help` | 查看动态监听指令帮助 |

### 全量动态订阅（仅超级管理员）

仅在配置项「动态监听模式」选择**关注流监听（V2）**时有效。开关是**会话级**的：开启后该会话接收插件 B 站账号关注列表里**所有**对象的新动态（包括从未 `dyn add` 过的主播），并暂时跳过该会话原有的逐主播推送（监听记录与 B 站关注关系保留，关闭后恢复）。每会话每轮有两条独立配额：普通动态 20 条、视频与合集动态 20 条，各自按发布时间取最新的，合计至多 40 条；超出配额的条目逐条写日志，状态页的「关注流」块与 `#bili dyn all` 显示丢弃数与「已达单轮上限」。

| 指令 | 说明 |
|------|------|
| `#bili dyn all` | 查看当前模式与本会话的全量订阅状态 |
| `#bili dyn all on` | 开启本会话的全量动态订阅 |
| `#bili dyn all off` | 关闭本会话的全量动态订阅 |

### 合集监听

监听某个 UP 的系列或合集（两者统称投稿列表）的新稿件，推送到本会话。首次添加只建立监听基线，之前的稿件不补推。

| 指令 | 说明 |
|------|------|
| `#bili collection add <系列/合集链接>` | 添加合集监听并推送到当前会话（仅管理员） |
| `#bili collection add <uid> <列表id>` | 按 UP 的 uid 与列表 id 添加，类型自动识别（仅管理员） |
| `#bili collection add <uid> <列表id> <series\|season>` | 显式指定列表类型，`series` 为系列、`season` 为合集（仅管理员） |
| `#bili collection remove <列表id> [series\|season]` | 取消当前会话对某个列表的监听（仅管理员）；同一 id 同时命中系列与合集时需补类型 |
| `#bili collection list` | 查看当前会话监听的列表、UP 与最近检查时间 |
| `#bili collection max` | 查看当前会话的合集监听上限（群管理员也可用） |
| `#bili collection max <监听数>` | 设置当前群的合集监听上限（群聊，超管） |
| `#bili collection max <监听数> <group\|private> <id>` | 修改指定会话的合集监听上限（私聊，超管） |
| `#bili collection help` | 查看合集监听指令帮助（与动态监听共用帮助面板） |

三种添加形态都要求先登录 B 站（`#bili user login`），未登录时直接返回登录提示。链接支持 B 站空间页的列表地址：新版统一入口 `space.bilibili.com/{mid}/lists/{id}`（可带 `?type=series|season` 指定类型）、系列页 `/channel/seriesdetail?sid=`、合集页 `/channel/collectiondetail?sid=`，以及 `www.bilibili.com/medialist/play/{mid}?sid={id}`（无类型信息，添加时自动探测）；列表 id 除 `sid` 外也认 `series_id` 与 `season_id` 参数。也可以直接给 UP 的 uid 与列表 id。

合集监听与动态监听共用检测间隔：逐主播模式取 `dynPollIntervalSeconds`，关注流模式取 `dynFeedCheckIntervalSeconds`。未登录或 Cookie 失效时整轮跳过；单个列表连续失败 3 次后进入指数冷却（2 分钟起，封顶 30 分钟），其它列表照常检查。

新稿件按动态卡片推送（受 `dynCard` 开关控制，作者位为 UP 名与头像），与视频动态共用按会话去重：稿件落在受监听的列表里时，只由合集侧推给监听了该列表的会话。默认上限为群聊 1、私聊 0（超管本人私聊无上限），可设置范围为 0~50。

### 账号管理（仅私聊，超级管理员）

| 指令 | 说明 |
|------|------|
| `#bili user login` | 扫码登录 Bilibili 账号 |
| `#bili user logout` | 登出 Bilibili 账号 |
| `#bili user status` | 查询当前登录状态 |
| `#bili user help` | 查看账号管理指令帮助 |

### 监听上限（`live` / `online` / `dyn` / `collection` 四套形态一致）

超级管理员在配置项 `adminUsers` 中配置（WebUI 为标签输入，运行期为数组）。`live max`：

| 指令 | 说明 |
|------|------|
| `#bili live max` | 查看当前会话监听上限（群管理员也可用） |
| `#bili live max <监听数>` | 设置当前群监听上限（群聊，超管） |
| `#bili live max <监听数> <group\|private> <id>` | 修改指定会话监听上限（私聊，超管） |

## 动态监听模式

配置项「动态监听模式」在两种实现之间切换，**默认逐主播监听**。两者的推送内容、卡片样式与指令完全一致，区别只在「怎么发现新动态」：

| | 逐主播监听（V1，默认） | 关注流监听（V2） |
|---|---|---|
| 发现方式 | 每个主播各发一次空间动态请求 | 每轮取一次关注流，按插件记下的已推动态 id 判新：id 没推过才算新 |
| 请求开销 | 随监听人数线性增长（每人 1 次） | 首页必取，仅当这页还有没推过的 id 才续翻，最多 5 页；没有新动态的轮次只有 1 次请求 |
| 可用的检测频率 | 受人数限制，默认 300 秒 | 可很高频，默认 60 秒（最小 5 秒） |
| 对 B 站账号的影响 | 无 | `dyn add` 会把主播关注到当前登录的账号，并放进 `Monitor` 分组 |
| 全量动态订阅 | 不支持 | 支持 |

关注流接口顺带返回的更新数量只用于状态页展示，不参与「取几条」或「有没有新动态」的判断：判新只看动态 id 有没有被插件推过。

### 关注归属与自动取关

V2 需要「关注」与「读流」是同一个账号，因此插件会改动当前登录账号的关注列表。为避免误伤，每条监听记录带一个关注归属：

- **插件关注**：这条关注是插件建的，且该主播只在插件的 `Monitor` 分组里 —— `dyn remove` 时取消关注。
- **已有 B 站关注**：用户本来就关注了，或用户自己也把该主播放进了 `Monitor` 分组 —— 插件**只删本地监听记录**，绝不取关、也不把它移出其它分组。

`dyn remove` 是唯一的自动取关入口，且每次都现场查询分组，不依赖缓存快照。因此**从 V2 切回 V1 不会自动取关**：之前被插件关注的主播会留在 `Monitor` 分组里，需要时用 `dyn remove` 或手动清理。

> 建议用一个专门的小号登录（`#bili user login`）来跑 V2，避免污染常用账号的关注列表。

### 切换时发生什么

模式切换只写入配置，真正的对账在下一轮轮询里幂等执行：切到 V2 时创建 `Monitor` 分组、逐个确保关注并入组、取一次关注流基线（首次对账成功会私聊超级管理员说明代价）；切回 V1 时清空基线、保留关注归属标记——标记描述的是「这条关注边是谁建的」，与当前模式无关，清掉它会让 `dyn remove` 再也无法回收插件建立的关注边。首次进入 V2 与切回 V1 都会清空两套判重记录：逐主播模式的 id 缓存与关注流模式的已推 id 集合。两边判新都靠「记下来的 id」，模式之间的记录不兼容，残留会让新模式的动态被误判成已推过而静默丢弃；代价是清空后首轮没有判重基准——切到 V2 后首轮只登记不推送、静默一个检测间隔，切回 V1 后每个主播静默一轮。基线保存在数据目录的 `bilibiliDynRuntimeData.json`，并绑定账号 UID，换号后自动作废重建。对账失败的主播按 uid 隔离并进入 5 分钟退避窗口，窗口内跳过、其它主播照常推送。

## 配置

配置字段的唯一声明源是 `packages/shared/src/config.ts` 的 `FIELDS`（类型、默认值、清洗、原生面板、WebUI 表单均由它派生）。当前字段集如下（新增字段遵循 [ADR 0010](docs/adr/0010-config-field-set-convergence.md) 的准入标准）：

| 配置项 | 说明 | 默认值 |
|--------|------|--------|
| `adminUsers` | 超级管理员 QQ 号（WebUI 标签输入，运行期为数组） | 空 |
| `triggerModes` | 指令触发方式（`prefix` / `atBot`，可多选） | 两者都开 |
| `pollIntervalSeconds` | 直播状态轮询间隔（秒，最小 1） | `60` |
| `pushTypes` | 推送变化类型（多选），作为未单独设置的会话沿用的**全局默认值**；会话页可逐会话改写，空选 = 这些会话不推送 | 全部类型 |
| `mentionGroupSize` | 开播 @全体成员时每组 @ 的人数（最小 1） | `10` |
| `dynMonitorMode` | 动态监听模式（`perUid` 逐主播 V1 / `followFeed` 关注流 V2） | `perUid` |
| `dynPollIntervalSeconds` | 逐主播模式的动态轮询间隔（秒，最小 1，仅 V1 时显示） | `300` |
| `dynFeedCheckIntervalSeconds` | 关注流模式的检测间隔（秒，最小 5，仅 V2 时显示） | `60` |
| `dynCard` | 动态以卡片图片推送（关闭或渲染失败时回退纯文本） | 开 |
| `dynSeparateImages` | 卡片推送时，附图额外单独发一条纯图片消息（仅卡片开启时显示） | 开 |

> 插件级全局启停由 NapCat 宿主负责（配置中不含 `enabled`）。群/好友级的启停、「全量动态订阅」开关与「推送类型」清单是**会话级配置**，存储在数据目录的 `bilibiliSessionConfig.json`，不写进配置文件：启停默认开启，全量订阅默认关闭，推送类型缺省时跟随上面的 `pushTypes`。三者都在 WebUI 的「会话管理」页按会话修改：启停是行内开关，推送类型点该行的「推送类型」列展开逐项勾选，可「跟随全局」「全选」或「清空」。

配置可在 NapCat 原生插件配置面板或插件自带的 WebUI「仪表盘」页中修改。

## 项目结构

```
napcat-plugin-bilibili-monitor/
├── packages/
│   ├── plugin/                            # 插件后端（发布物）
│   │   ├── src/
│   │   │   ├── index.ts                   # 生命周期入口
│   │   │   ├── config.ts                  # 原生配置 Schema（由 shared FIELDS 派生）
│   │   │   ├── types.ts                   # 仅重导出 shared 类型
│   │   │   ├── onebotEvent.ts             # 自持的 EventType 枚举
│   │   │   ├── core/                      # state（全局单例）/ admin（角色）/ atAll（@全体成员）
│   │   │   ├── api/                       # B 站 HTTP 封装（baseRequest / authRequest + 动态流、关注关系等接口）
│   │   │   ├── handlers/                  # 接收层 / 注册表 / 分发层 / 各模块 handler
│   │   │   ├── services/                  # 轮询、解析、推送卡片、登录、会话配置、WebUI API
│   │   │   │   ├── collection/            # 合集监听（系列/合集新稿检测、归属让位、推送）
│   │   │   │   ├── dyn/                   # 动态监听（逐主播 / 关注流双模式、关注归属、分发）
│   │   │   │   └── health/                # 轮询与渲染的健康快照
│   │   │   ├── store/                     # 持久化（BaseStore / BaseRecordStore + 各数据文件）
│   │   │   │   └── migration/             # 旧数据与旧配置迁移
│   │   │   ├── utils/                     # messageSend（唯一发送出口）/ atBotPrefix / format
│   │   │   └── assets/                    # 帮助图片（生成物，入库）
│   │   ├── scripts/generateHelp/          # 帮助生成脚本（cmds/ 为权威源）
│   │   ├── scripts/renderPreview/         # 生图预览（本地 mock /render/fragment + 样本矩阵）
│   │   ├── types/napcat-types/            # 上游类型垫片（手工抄录）
│   │   └── test/                          # vitest 单测
│   ├── shared/                            # 跨包共享（配置/展示占位符/UI 骨架/帮助类型）
│   └── webui/                             # React SPA（单文件 HTML）
└── docs/                                  # 范式文档与 ADR
```

## 快速开始

### 依赖

本插件依赖外部渲染插件 [napcat-plugin-browser-center](https://github.com/AliubYiero/napcat-plugin-browser-center)（用于把卡片的 HTML + CSS 片段截图成图片，默认端口 `6099`，须提供 `/render/fragment` 接口），需先安装并启用。渲染插件不可用或渲染失败时，推送会自动回退纯文本。

卡片与同接图表的字体栈首选思源黑体（Noto Sans CJK SC）。**未安装时只是字形不如预期，不会错行溢出**（宽度由浏览器排版决定，不再靠远端度量）；仍建议安装以获得与设计稿一致的字形：

```bash
# Linux
sudo apt install fonts-noto-cjk

# macOS
brew install --cask font-source-han-sans
```

Windows 需手动下载并安装思源黑体（Noto Sans CJK SC / Source Han Sans）字体文件。

### 安装

从 GitHub Release 下载 zip 包，解压到 NapCat 的 `plugins` 目录（包内含 `index.mjs` / `package.json` / `webui/` / `assets/`）。

### 开发

```bash
pnpm install

pnpm build          # 构建 WebUI + 插件后端（输出 packages/plugin/dist）
pnpm dev:webui      # WebUI 前端开发服务器（实时预览）
pnpm help:generate  # 重建帮助产物（图片 / 文本 / 结构化数据，产物入库）
pnpm render:preview # 生图预览：卡片/图表样本矩阵渲染到 .scratch/render-preview/（不连 NapCat）
pnpm render:preview:dyn # 动态与合集卡片生图预览（含一条合集稿件样本；首次联网抓快照，--refresh 重抓）

pnpm lint           # biome check（含格式化检查）
pnpm check          # typecheck + test（提 PR / 发版前的判定命令）

# 验收一律以 lint + check + build 全绿为准
```

### 调试 & 热重载

通过 Vite 插件 `napcatHmrPlugin` 集成热重载（已在 `packages/plugin/vite.config.ts` 配置），需要在 NapCat 端安装 `napcat-plugin-debug` 插件并启用，通过 `.env` 中的 `WS_URL` 与 `TOKEN` 连接远程 NapCat 实例：

```bash
pnpm deploy         # 构建 + 部署 + 热重载（正式 id）
pnpm deploy:dev     # 以 <name>-dev 新 id 部署，不覆盖远程正式插件
```

### 生图预览

卡片与同接图表的版式改动不必连 NapCat 验收：

```bash
pnpm render:preview
```

脚本会起一个本地模拟宿主（`127.0.0.1:6099`，用 playwright-core 驱动系统 Chrome 复刻 `/render/fragment` 的渲染与截图流程），插件侧照常发 HTTP，把样本矩阵渲染到 `.scratch/render-preview/`，每张样本三件套：

- `{name}.html` —— 自包含页面（外壳 + CSS + 片段），双击即可看排版
- `{name}.png` —— 实际渲染结果
- `{name}.request.json` —— 发给宿主的请求体

另有一份 `.scratch/render-preview/index.html` 汇总页，把全部样本的图片与 html 链接并排列出，直接用它逐个对照最快。

样本矩阵在 `packages/plugin/scripts/renderPreview/fixtures.ts`（13 张卡片：开播/改标题/改分区/重开播/下播 5 种事件形态 + 重新开播合成的结束信息 + 超长·极短标题·缺封面·缺头像等变体；另 3 张同接图表，共 16 个样本），增减样本直接编辑该文件。系统 Chrome 不在默认路径时用 `CHROME_PATH` 指定，端口冲突用 `RENDER_PREVIEW_PORT` 覆盖。

## 架构说明

### 分层架构

```mermaid
graph TD
    Entry["index.ts (入口)<br/>生命周期钩子 + 轮询启动"]
    Entry --> Handler["messageHandler (接收层)<br/>会话门控 → 触发判定 → 切词"]
    Handler --> Dispatch["instructionDispatch (分发层)<br/>权限 / 作用域校验"]
    Dispatch --> Exec["handlers/&lt;模块&gt; (执行层)"]
    Exec --> Service["services<br/>监听数据业务逻辑"]
    Entry --> Polling["services/*/pollingService<br/>直播 / 动态 / 合集轮询"]
    Polling --> Service
    Service --> Store["store<br/>持久化"]
    Polling --> Push["pushCardService / pushService<br/>卡片片段生成与推送"]
```

### 核心设计

| 设计 | 实现位置 | 说明 |
|------|----------|------|
| 单例状态 | `packages/plugin/src/core/state.ts` | `pluginState` 全局单例，持有 ctx、config、logger、stats |
| 配置单源 | `packages/shared/src/config.ts` | `FIELDS` 派生类型/默认值/清洗/原生面板/WebUI 表单 |
| 会话配置 | `packages/plugin/src/services/sessionConfigService.ts` | 群/好友启停、开播 @全体成员与推送类型清单，唯一读写入口，默认开启 |
| 持久化分层 | `packages/plugin/src/store/storeFile.ts` | `BaseStore` / `BaseRecordStore` + `{version, data}` 包裹 |
| 数据迁移 | `packages/plugin/src/store/migration/` | 启动时先迁数据再迁配置，迁移早于配置清洗 |
| 指令三层链路 | `packages/plugin/src/handlers/` | 接收层 → 注册表（装配）→ 分发层（统一校验）→ handler |
| 变化检测 | `packages/plugin/src/store/biliLiveRoomStore.ts` | 轮询比对直播间状态，产出 `ChangeType` 事件 |
| 动态解析 | `packages/plugin/src/services/dyn/parserService.ts` | 纯函数模块，解析各类动态为渲染所需结构 |
| 动态监听模式 | `packages/plugin/src/services/dyn/pollingService.ts` | 按模式分派：逐主播拉取（`fetchUidDynamicService`）/ 关注流检测（`feedService`：拉流、按已推 id 集合判新、分发） |
| 视频归属与去重 | `packages/plugin/src/services/collection/ownershipService.ts`、`packages/plugin/src/services/videoDedupe.ts` | 稿件落在受监听的合集/系列里时动态侧让位，只由合集侧推给该会话；同一条视频按会话去重 |
| 关注归属对账 | `packages/plugin/src/services/dyn/followService.ts` | `Monitor` 分组维护、关注/取关、模式切换的幂等对账 |
| 推送渲染 | `packages/plugin/src/services/fragmentRenderService.ts` | 只产出 HTML + CSS 片段交宿主截图，失败回退纯文本 |
| 帮助产物 | `packages/plugin/scripts/generateHelp/` | cmds 权威源 → 图片 / 文本 / 结构化数据，`GET /help` 原样返回 |

架构决策记录见 [docs/adr](docs/adr/)，范式文档见 [docs/](docs/)，领域术语见 [GLOSSARY.md](GLOSSARY.md)。

## WebUI 页面

插件自带的 WebUI（`插件 ID` 对应的拓展页面）包含四个页面：

| 页面 | 说明 | 主要接口 |
|------|------|----------|
| 仪表盘 | 运行状态、统计、配置表单（由 shared FIELDS 派生） | `GET /status`、`GET/POST /config` |
| 监听状态 | 直播、动态、合集三类监听列表与上限，顶部健康条（轮询状态、失败原因、关注流详情） | `GET /monitors/live`、`GET /monitors/dyn`、`GET /monitors/collection`、`GET /monitors/limits`、`GET /monitors/health` |
| 会话管理 | 群与好友列表、逐个/批量启停、逐会话改写推送类型 | `GET /sessions`、`POST /sessions/:type/:id/config`、`POST /sessions/bulk-config` |
| 帮助文档 | 全部指令面板（含搜索与分页签） | `GET /help` |

登录 B 站账号不在 WebUI 中提供，仍通过私聊指令 `#bili user login` 完成。

## CI/CD 自动发布

推送 `v*` 格式的 tag 即可自动构建并创建 GitHub Release：

```bash
git tag v1.2.0
git push origin v1.2.0
```

`.github/workflows/release.yml` 会依次执行 `pnpm check`、`pnpm build`，打包 `index.mjs` / `package.json` / `webui/` / `assets/` 为 zip 并校验缺件（缺 `assets/` 会导致帮助静默降级为文本，因此在发布前直接失败）。`.github/workflows/ci.yml` 在每次 push / PR 上执行 lint + check + build。版本号在 `packages/plugin/package.json` 维护。

## 更新记录

### 1.3.0

- 新增**合集监听**：监听指定 UP 的系列或合集，新稿件以动态卡片推送到会话；首次添加只建立基线，不补推历史稿件。轮询复用动态监听的检测间隔，需先登录 B 站，详见[合集监听](#合集监听)
- 关注流监听（V2）改为按「推过的动态 id」判新：不再依据 B 站返回的更新数量取前几条，已推过的动态不会重推；没有新动态的轮次只发一次请求
- 全量动态订阅把每会话每轮的上限拆成两条独立配额（普通动态 20 条、视频与合集动态 20 条），两类内容不再互相挤占，合集稿件也不会被普通动态挤出推送窗口；超出配额的条目逐条写日志，状态页与 `#bili dyn all` 显示丢弃数
- 视频动态与合集监听之间加了归属判定：稿件落在受监听的合集/系列里时，只由合集侧推给监听了该列表的会话，同一会话不会收到两条；代价是这些会话在合集轮询停摆期间收不到该条
- 合集监听的卡片与 WebUI 列表显示 UP 头像和名字：加监听时抓取一次随记录保存，旧记录在下一轮检查时补抓；指令返回的文本列表不带头像
- 直播推送拿不到 UP 名时改用监听记录里的名字，最后回退到 uid；卡片首行与纯文本回退走同一条回退链
- WebUI：健康条在关注流模式下多出「关注流」一块，详情含每会话配额丢弃数、单轮上限与因合集归属让位的条数；监听状态页的合集列表显示头像
- 文档：新增 [ADR 0019](docs/adr/0019-dyn-novelty-ownership-and-dedupe.md)，记录判新口径、双配额、视频归属与去重规则

### 1.2.0

- 新增**动态监听双模式**：配置项「动态监听模式」可选逐主播监听（V1，默认）或关注流监听（V2）。V2 统一探测关注列表的更新数量、有更新才批量拉取，请求数与监听人数无关，可用更高频率检测（默认 60 秒）。详见[动态监听模式](#动态监听模式)
- 新增超管指令 `#bili dyn all` / `#bili dyn all on` / `#bili dyn all off`：以会话为单位订阅插件账号整个关注列表的新动态（仅 V2）
- V2 下 `dyn add` 会自动关注该主播并加入 `Monitor` 分组（分组不存在则创建）；`dyn remove` 只在「关注由插件建立且仅在该分组」时取关，用户自己的关注绝不被取消
- 新增配置项 `dynMonitorMode` 与 `dynFeedCheckIntervalSeconds`（与 `dynPollIntervalSeconds` 按模式互斥显示）
- WebUI：状态页健康条新增「关注流」徽章、监听列表显示关注归属，会话管理页显示「全量」徽标
- 文档：新增 [ADR 0017](docs/adr/0017-dynamic-monitor-dual-mode.md)，`GLOSSARY.md` 补充关注流相关术语
- 对账健壮性：关注失败按 uid 隔离并进入 5 分钟退避窗口，单个关注不上的主播不会让 V2 永远停在「对账中」；关停或翻页报错时本轮不推进基线（宁可重推，不可漏推），只有触到单轮上限才推进并标记「已截断」
- 切模式提示：首次进入 V2 的对账成功后私聊超级管理员，说明「关注 N 人 / 复用 M 人 / 失败 K 人」与只回收插件自建关注的规则；切回 V1 保留关注归属标记，`dyn remove` 在任何模式下都能回收
- 状态页与指令：健康条与 `#bili dyn all` 状态补「上次对账」「已达单轮上限」，`dyn add` 的回复按关注归属区分「插件关注」与「你已关注」

## 许可证

MIT License

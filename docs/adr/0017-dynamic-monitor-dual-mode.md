# ADR 0017: 动态监听的双模式与关注流全量订阅

日期: 2026-10-30
状态: 已采纳

## 背景

动态监听 V1 的形态是「每个监听主播各发一次 `feed/space` 请求」。它有两个结构性代价:

1. **请求数随主播数线性增长**: 10 个主播就是 10 次请求, 间隔压到 60 秒以下会被 B 站风控。
2. **延迟高**: 主播越多, 一轮轮询越长, 尾部主播的动态总是最晚被发现。

B 站自己用的另一条路是「关注列表的动态更新」: 先问一次「我关注的人有几条新动态」(`feed/all/update`, 响应只有 `update_num`), 有新动态再取一次关注流首页 (`feed/all`), 由客户端过滤出自己关心的作者。请求数与关注人数无关, 因此可以高频轮询。代价是必须真的**关注**这些主播 —— 关注关系会写进插件所用的那个 B 站账号。

本 ADR 记录双模式并存的全部取舍, 以及在此之上新增的「全量动态订阅」。

## 决策

### 1. 两种监听模式, 默认逐主播

配置项 `dynMonitorMode: 'perUid' | 'followFeed'`, 默认 `'perUid'` (即原 V1 行为不变)。这是单选, 不是并存的两个开关: 同一时刻只有一种轮询方式在跑。

| 模式 | 数据源 | 请求数/轮 | 需要关注主播 | 间隔配置 |
| --- | --- | --- | --- | --- |
| `perUid` 逐主播 | `feed/space?host_mid=<uid>` | O(主播数) | 否 | `dynPollIntervalSeconds` |
| `followFeed` 关注流 | `feed/all/update` + `feed/all` | O(1) | 是 (加入 Monitor 分组) | `dynFeedCheckIntervalSeconds` |

关注流模式的一轮分两步: 先 `feed/all/update?update_baseline=<b>` 探测, `update_num === 0` 直接结束 (空轮次几乎零成本); 非 0 才取 `feed/all?update_baseline=<b>&offset=<o>`, 按 `update_num` 取前 N 条为新动态。**不再多发第三次请求** —— `feed/all` 带 `update_baseline` 时响应本身就同时给出 `update_num` 与新的 `update_baseline`。

### 2. 复用唯一 B 站账号, 不做双账号槽

关注流模式要求「关注」「取关」「读流」是同一身份, 双账号会出现「用 A 关注、用 B 读流」的错配。因此 Cookie 存储保持单账号 (`bilibiliCookie.json` 的既有结构), V2 只是建议用户改用小号登录, 数据模型不动。

代价必须显式告知: 切到关注流模式会往当前账号的关注列表里写入条目。配置项描述与模式切换的第一次提示都要写明这一点。

### 3. 关注归属用三态, 不用布尔

`BiliDynamicMonitor.followState?: 'none' | 'plugin' | 'external'` 取代原规格的 `isFollowing?: boolean`。

- `plugin`: 这条关注边是插件建立的, 且该主播只在本插件创建的 Monitor 分组里 —— 移除监听时**允许取关**。
- `external`: 用户本来就关注了, 或用户自己也把该主播放进了 Monitor 分组 —— **绝不取关、绝不从其它分组移除**, 只删本地监听记录并说明。
- `undefined`: 尚未与 B 站对账。

理由: 「我们拥有这条关注边」与「当前处于关注状态」是两个不同事实。布尔无法区分, 会导致插件取关用户自己的关注。Monitor 分组是插件专用的归属标记: 分组存在即代表「这些关注由插件管理」, 分组缺失时创建 (分组名 `Monitor`, 已存在同名分组则复用, 不重复创建)。

### 4. 模式切换由轮询服务兑现, 配置保存不阻塞

配置只落盘。轮询服务在下一个 tick 发现 `mode !== activeMode` 时执行一次幂等 reconcile:

- `perUid → followFeed`: 查 `relation/tags` → 缺 Monitor 分组则 `tag/create` → 逐监听 uid 查 `relation/tag/user` (未关注返回 `{}`) → 需要则 `relation/modify` 关注 + `tags/addUsers` 入组 → 写 `followState` → 拉一次 `feed/all` 取基线。
- `followFeed → perUid`: 清 `followState`, 清空 `cachedIds`。

reconcile 期间暂停推送, 进度与失败写入健康快照, 失败退避重试。不阻塞 WebUI / 原生面板的保存动作 —— 保存是本地写, 关注是外部副作用, 两者不该互相卡住。

### 5. 关注流模式的四条运行规则

- **翻页但有上限**: 单轮最多 5 页 (100 条)。超过则丢弃剩余、把基线推进到最新, 并在状态里显式记「已达单轮上限」。落后比丢失更糟 —— 不推进基线会让插件长期追不上实时。
- **基线归属运行时文件**: `update_baseline` 存在 `bilibiliDynRuntimeData.json` 的保留键里 (含 `ownerUid` / `baseline` / `updateNum` / `checkedAt`), 不复用监听记录。使用时校验 `ownerUid` 与当前 `DedeUserID` 一致, 不一致视为无基线。
- **无基线时静默一轮**: 首次开启、账号更换、文件损坏时只记录基线不推送, 下一轮开始推。与逐主播模式的 `firstBind` 语义保持一致。
- **不做周期对账**: 用户手动改关注关系造成的失真只在写路径 (add / remove / 模式切换) 现查 `relation/tag/user` 覆盖, 轮询里不查。失真的后果是「少推几条」而不是「推错或误取关」, 用 N 次请求换这个精度不划算。

### 6. 全量动态订阅 (`#bili dyn all`)

超级管理员专属的会话级开关, 把关注流里的**全部**新动态 (含从未被 `dyn add` 的作者) 推给该会话。它是「不上 B 站也能知道关注列表更新了什么」的替代客户端, 因此范围就是关注流本身, 不按监听列表或分组过滤。

- 指令: `#bili dyn all on` / `#bili dyn all off` / 裸 `#bili dyn all` 回状态; 仅 `superAdmin`, 群与私聊都允许。
- 存储: 会话配置的 `dynAll?: true`, 默认关, 只持久化 `true`, 随 `normalizeRecord` 归一化。
- 抑制不删除: 开启全量期间该会话跳过逐主播推送, 但监听记录与 B 站关注关系**保留**; 关闭后自动恢复。全量只改接收方式, 不该产生取关这类对外副作用。
- 前置: 逐主播模式下拒绝 `on` (提示仅在关注流模式有效), `off` 任何模式都允许; 未登录拒绝。
- 量级: 每会话每轮上限 20 条 (一页), 逐条推不合并, 超出丢弃并 `warn`。
- 类型过滤: 不按动态类型过滤 (`pgc` / `music` / `courses` / `ugc_season` 照推), 只跳过「无文本、无图、无载体卡」的空壳。
- `LIVE_RCMD` 沿用既有规则: 已被直播监听则跳过, 否则用直播开播卡替代动态卡。
- 不受 `dyn max` 约束, 也不消耗其配额 (配额约束的是「主播数 × 目标数」的推送成本, 全量是固定的一条管道)。

### 7. 会话启用开关的唯一例外

既有铁律是「启用开关只门控指令响应, 不门控推送」。全量推送是例外: 它额外要求 `enabled !== false`, 被禁用的会话不收全量洪流。理由是量级差异 —— 逐主播推送是用户自己订阅的少量消息, 全量是每轮最多 20 条的账号级洪流, 禁用会话不该被动接收。此例外已写入 CONTEXT.md 的「会话启用开关」条目。

### 8. 逐主播模式的既有行为不变, 但有两处收缩

- **开播前预取停用**: `fetchAndPushUidDynamic` 同时被直播轮询的 `start_stream` 分支复用; 关注流模式下不再预取。理由: 关注流下一轮最迟一个间隔就自然推掉, 重复推送的代价高于卡片顺序。
- **模式切换一律清空 `cachedIds`**: 关注流模式只记录「监听池内的增量 id」, 与逐主播模式的「首页全量 id」不同构。混用会让切回逐主播模式时, 页尾旧动态被「不在缓存即新」误判成新动态重推。清空后首轮 `firstBind` 静默重建, 代价是每个主播静默一轮, 收益是永不错推历史动态。

## 理由

- **默认不变**: V1 是当前所有现有安装的行为, 也是不需要额外账号的安全选择; 新模式必须显式选择才启用。
- **请求数与主播数解耦**: 这是关注流模式唯一不可替代的价值, 也是允许把间隔压到 60 秒的前提。
- **副作用必须可见**: 自动关注/取关是本插件第一次对外部账号产生持久副作用。三态 `followState`、Monitor 分组、写路径现查, 三者合起来保证「只回收自己建的边」。
- **全量不新增数据文件**: 它只是会话配置上的一个布尔, 与监听记录正交; 另开文件会打破 ADR 0007 的拓扑。

## 后果

- 配置字段集新增 `dynMonitorMode` 与 `dynFeedCheckIntervalSeconds`, 并把 ADR 0010 从「固定 8 项」改为「准入标准 + 当前清单」, 不再按数量收敛。
- 新增 API 模块承载 `relation/tags`、`relation/tag/create`、`relation/tag/user`、`relation/modify`、`relation/tags/addUsers`; 这些是 POST + `application/x-www-form-urlencoded` + `csrf` (`bili_jct`) 的首次使用, 现有 `authRequest` 只处理 JSON 与 Cookie 注入, 需补表单编码与 csrf 读取。
- 新增关注流轮询分支与 reconcile 服务; `dynPollIntervalSeconds` 与 `dynFeedCheckIntervalSeconds` 互斥显示 (`showWhen`)。
- 健康快照新增关注流维度的检查结果; 状态页新增「关注流」块 (上次检测、`update_num`、实推数、丢弃数、基线状态、上次 reconcile)。
- 帮助产物需新增 3 条指令条目并重新生成; 配置快照测试需同步字段数与顺序断言。
- 关注失败按 uid 隔离: 单 uid 失败不中断整批, 汇总回复; 关注上限类错误 (22009) 立即停止后续关注并提示先清理关注列表。

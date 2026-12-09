# NapCat 插件开发范式总纲

本文是 NapCat 插件开发的通用范式总纲, 定位为**可迁移到任意 NapCat 插件项目的模板**: 定义统一文档骨架、生命周期铁律、分层架构模型, 并索引各专项范式与架构决策。本项目 (napcat-plugin-bilibili-monitor) 是该范式体系的参考实现, 项目细节见根目录 `AGENTS.md`。

## 文档体系与骨架

专项范式文档共六份, 全部遵循统一骨架:

> 概述 → 核心约束(铁律) → 范式正文(含正反例) → 标准范式清单(checklist) → 与其他范式的关系

| 文档 | 覆盖范围 |
| --- | --- |
| [store-pattern.md](./store-pattern.md) | 数据持久化: 单例 store、延迟实例化、模块加载期禁 IO、会话级配置承载 |
| [config-pattern.md](./config-pattern.md) | 配置全链路: FIELDS 单源、清洗纪律、运行时读写、旧配置迁移 |
| [instruction-pattern.md](./instruction-pattern.md) | 指令分发: 接收→分发→执行链路、四档权限、命名空间与作用域校验 |
| [message-send-pattern.md](./message-send-pattern.md) | 消息发送: 发送工具收敛、消息段工厂 |
| [help-output-pattern.md](./help-output-pattern.md) | 帮助输出: cmds 权威源 → 三类产物 → 运行时变体选择 |
| [webui-config-pattern.md](./webui-config-pattern.md) | WebUI: 页面集与 hash 路由、声明式配置表单、无鉴权 API、样式规范 |

命名与术语先读根目录 `GLOSSARY.md` (领域术语表, 含 _Avoid_ 反用词); 重大取舍见 `docs/adr/` (索引见下文)。写代码/起名前先查这两处。

## 生命周期铁律

NapCat 插件加载流程: **模块 import → `plugin_init(ctx)` → 运行**。所有范式共同的前提由此而来:

1. **模块加载期 (import 时) `ctx` 尚未初始化**。任何模块在加载期不得触碰 `ctx`、`ctx.dataPath`、`ctx.logger`, 不得做文件 IO, 不得调用发送函数。
2. **单例可以模块加载期导出, 前提是构造期零 IO**(构造不读 ctx、不读文件、不读配置)。真正的 IO 全部推迟到 `plugin_init` 之后。
3. 全局状态经由唯一的 `pluginState` 单例访问 (含 config 读写与清洗、data 目录 JSON 持久化、logger), 各模块不自行持有 ctx 或逐层传参。后台定时器由所属服务自持, 不设全局注册表, 清理统一在 `plugin_cleanup` 中逐服务 `stop()`。

各专项范式是这条铁律的具体化: store 的"延迟实例化" (store-pattern)、配置读写的"运行期才读盘" (config-pattern)、发送工具的"运行期才调用" (message-send-pattern)。

## 分层架构模型

```
入口 (index.ts)            生命周期装配, 不含业务
  → 接收层 (messageHandler)  会话门控、触发判定、切词、分发      [instruction-pattern]
  → 分发层 (instructionDispatch) 统一权限与作用域校验, 执行 handler
  → 执行层 (handlers/<模块>)     按模块分目录的指令 handler
  → 业务层 (services)        轮询、解析、推送、上限等业务逻辑
  → 持久化层 (store)         JSON 文件读写, 单例 + 延迟实例化     [store-pattern]
  → 外部 API 层 (api)        上游服务 HTTP 封装, 与业务解耦
横切: 发送工具 [message-send-pattern]、配置 [config-pattern]、
      帮助输出 [help-output-pattern]、权限推导
```

各层通用纪律:

- **每层只做自己的事**: 接收层不认识指令语义, 分发层不做业务, handler 内不重复权限校验, store 不含业务规则。- **纯函数优先**: 解析、清洗、模板渲染等无 IO 逻辑抽为纯函数模块 (输入 → 输出, 不触碰 ctx / store), 便于独立理解与复用。
- **外部 API 层与业务解耦**: HTTP 封装只做请求/响应与登录态注入, 不做业务判断; 业务层不直接拼 URL。
- **失败回退链**: 可视化产物 (渲染图片等) 优先, 失败回退纯文本; 外部依赖不可用时降级而不崩溃。

## 领域建模纪律

- 领域术语以 `GLOSSARY.md` 为唯一权威: 新术语在概念定型时即写入, 带 _Avoid_ 项; 与代码冲突时先校对再改。
- 默认值语义 (尤其是启用开关的默认开启/关闭) 属于领域决策, 在 GLOSSARY.md 声明, 必要时配 ADR。
- 状态机类概念 (如"直播会话") 明确事件何时有意义、基线何时重置。

## 架构决策记录 (ADR) 索引

ADR 记录"难逆转、无上下文会意外、真实权衡"三类决策, 每份声明其约束的范式:

| ADR | 结论 | 约束 |
| --- | --- | --- |
| 0001 SVG 渲染推送卡片 (已被 0015 取代) | 用外部渲染插件生成卡片图片, 失败回退文本, 不引入本地重依赖 | services 推送链路的失败回退纪律 |
| 0003 napcat-types 类型垫片 | 用 `tsconfig` `paths` 把 `napcat-types/*` 重定向到本地信实垫片, 以此恢复 `pnpm typecheck` 判定 (取代"以 vite build 为唯一验证手段") | 类型来源、构建与验证命令的使用 |
| 0004 离线变化检测 | 推翻 0002: 未直播时同样检测标题/分区变化, 独立事件类型 | 轮询比对与变化事件的实现 |
| 0005 配置 Schema 运行时注入 | Schema 构建参数注入运行时数据, 禁止 config 模块静态 import 业务模块 (避免循环引用) | config-pattern 的 Schema 静态/动态边界 |
| 0006 会话启用默认开启 | 会话级开关按 `enabled !== false` 宽松判定, 承载于独立的会话配置数据文件, 入口最前端短路 | store-pattern 的会话级配置、config-pattern、instruction-pattern 的接收层 |
| 0007 数据文件拓扑 | 按业务域拆分 7 个业务数据文件 + 会话配置 1 个, 统一 `{ version: 1, data }` 包裹, 一次性迁移 | store-pattern 的文件划分与版本约定 |
| 0008 SVG 渲染字体 (已被 0015 取代) | 改用思源黑体, 字体栈由常量统一, 宽度计算与渲染对齐 | services 渲染链路的字体取值 |
| 0009 迁移到模板三包架构 | 采用 napcat-plugin-template 的 `packages/plugin` + `packages/shared` + `packages/webui` 布局与范式 (配置单源 FIELDS、帮助结构化产物、模板 WebUI 页面集) | 全仓结构、构建与发布链路 |
| 0010 配置字段集收敛 | 配置不含插件全局启停与指令前缀 (宿主职责 / 内部常量), 字段集由准入标准约束、清单以 `FIELDS` 为准 | config-pattern 的字段集与清洗 |
| 0011 登录状态作为声明式配置 kind | 新增无 key 的 `login` kind, 面板静态展示、WebUI 交互扫码; 会话按来源限制刷新 | config-pattern / webui-config-pattern 的登录展示块与端点 |
| 0012 WebUI 监听写操作信任边界 | WebUI 视为超级管理员; 写路由无鉴权; 静默写入不发 QQ 消息/不补推; 多目标部分成功 | webui-config-pattern 的可写页面纪律、监听状态页 |
| 0013 监听健康快照只存内存 | 轮询/登录/渲染健康为进程内单例, 不新增数据文件; 重启显示未知; 空闲与异常分离 | webui-config-pattern 的健康条、store-pattern 的文件拓扑 |
| 0014 上限元数据由后端下发 | 上下限与默认值随 `GET /monitors/limits` 返回; 前端不复制常量; 超管私聊标记无限 | webui-config-pattern 的上限编辑、config/service 的默认值单源 |
| 0015 卡片改由浏览器截取 HTML 片段 | 渲染后端收敛为 browser-center 的 `/render/fragment`; 卡片/图表产出 `{html, css, selector}`; 宽度交给 CSS 自适应 (700–1000), 删除远端宽度度量与截断校准; 图片绝对 URL; `pnpm render:preview` 本地出图 | services 渲染链路、推送卡片版式与生图脚本 |
| 0016 动态推送卡片化 | 动态推送改卡片图 (`dynCard` 默认开), 渲染失败回退纯文本; 模型与片段两层纯函数, 只切推送形态不改时机与范围 | services/dyn 的卡片模型、回退纪律与推送工厂 |
| 0017 动态监听的双模式与关注流全量订阅 | 逐主播 (V1) 与关注流 (V2) 单选; V2 复用唯一 B 站账号的关注列表 (代价须显式告知), 对账写 `followState` 归属标记, 单轮 5 页上限且落基线, 全量订阅按会话开关推送 | services/dyn 的轮询分派、对账退避、store 的关注归属与运行时基线 |
| 0018 合集端点 WBI 签名但强制登录 | 实现 WBI 签名器作为公共设施 (nav 取 key + 缓存 + 失败重取); 系列端点匿名可用却仍过 Cookie 门, 与「视频/动态监听需登录」保持同一规则 | services/collection 的请求与登录门、api 签名器、健康快照的失败分类 |
| 0019 关注流新颖性与视频归属 | 新颖性改由已推 id 集合判定（`_feed`，500 条），`update_num` 只作展示；全量订阅配额拆成普通与视频/合集各 20；视频去重按会话、两侧发送成功后登记；落在受监听合集/系列里的视频对监听了该列表的会话只由合集侧推（代价：这些会话在合集停摆期间收不到） | services/dyn 的关注流判定与配额、services/collection 的归属判定、videoDedupe 的分组键 |
| 0020 推送变化类型下沉到会话 | 会话可存自己的绝对清单（缺字段跟随全局 / 空数组显式静音）；全局 `pushTypes` 降为默认值而非上限；门控按推送目标判定，uid 级运行时数据不受会话设置影响；不加指令入口 | config-pattern 的全局默认与会话覆盖、store-pattern 的三态字段、webui-config-pattern 的会话页 |

## 尚未成文的区域

以下区域有参考实现但暂无专项范式, 新增同类代码时参照现有实现:

- **API 请求层**: 外部服务 HTTP 封装的职责划分 (基础请求 / 带登录态请求 / 具体接口) 与错误处理, 参照 `packages/plugin/src/api/` 目录现有实现。
- **services 业务纪律**: 轮询 (定时器 + 增量比对)、纯函数解析、推送 (渲染 + 回退)、上限控制, 参照 `packages/plugin/src/services/` 各模块; 通用纪律见上文"分层架构模型"。
- **插件入口装配**: 生命周期函数的注册与初始化顺序 (含迁移先于配置加载), 参照 `packages/plugin/src/index.ts`。
- **帮助图片产物管线**的上游工具: 见 help-output-pattern, 工具本体在独立项目 `napcat-help-generate`。

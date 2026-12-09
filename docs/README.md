# 范式文档

`docs/` 收本仓库的实现范式与架构决策. 范式给出代码必须遵守的边界, 命名与失败时的取舍; 具体的函数, 字段和端点去代码里找. 安装, 使用与部署见根 [README.md](../README.md); 领域术语 (含 _Avoid_ 反用词) 与默认值语义以根 [GLOSSARY.md](../GLOSSARY.md) 为唯一权威. 本文只做导航, 不重复这两处的内容.

## 按顺序读

总纲加六篇专项范式, 七篇共用一套骨架: 概述, 核心约束, 范式正文, 标准范式清单, 与其他范式的关系. 通读一遍能看清整套约束; 只动某个子系统时, 先读总纲, 再跳读对应那篇.

1. [development-pattern.md](./development-pattern.md): 总纲. 文档体系与骨架, 生命周期铁律, 分层架构模型, 领域建模纪律, ADR 索引. 其余各篇都是它的具体化.
2. [store-pattern.md](./store-pattern.md): 数据持久化. 模块加载期禁 IO, 单例 store 与延迟实例化, 数据文件拓扑与基类选择, 会话级配置的承载位置.
3. [config-pattern.md](./config-pattern.md): 配置全链路. `FIELDS` 单一声明源, 字段 kind 与清洗语义, 运行时展示块, 旧配置迁移.
4. [instruction-pattern.md](./instruction-pattern.md): 指令链路. 接收, 分发, 执行三层各做什么, 权限推导与统一校验, 命名空间与作用域规则.
5. [message-send-pattern.md](./message-send-pattern.md): 消息发送. 唯一发送出口, 消息段工厂, 返回值与错误处理约定, @全体成员的三项前置检查.
6. [help-output-pattern.md](./help-output-pattern.md): 帮助输出. `cmds/` 权威源, 脚本生成的三类产物, 按角色与会话类型选变体, 图片到文本的回退.
7. [webui-config-pattern.md](./webui-config-pattern.md): WebUI. 页面集与 hash 路由, 声明式配置表单, 无鉴权 API 契约, 样式规范.

## 两个目录

- [adr/](./adr/): 架构决策记录. 按编号存放难逆转的取舍及其后果, 编号不连续, 引用时写真实存在的编号. 动某片代码前先读相关 ADR; 与既有 ADR 冲突就明说, 不要默默覆盖.
- [agents/](./agents/): 面向 AI 代理的流程文档. `docs-writing.md` 规定文档写什么, 不写什么; `docs-flow.md` 规定谁在什么时候写文档; `domain.md` 说明术语表与 ADR 在这些流程里怎么读; `issue-tracker.md` 与 `triage-labels.md` 约定 issue 文件的位置与状态取值. 这几份约束代理的行为, 不描述插件实现.

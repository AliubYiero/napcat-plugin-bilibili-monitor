/**
 * 插件配置「单一声明源」
 *
 * 这里是配置的唯一权威定义: 一份字段描述符 (FIELDS) 同时驱动
 *   - 类型     `PluginConfig`
 *   - 默认值   `getDefaultConfig()`
 *   - 清洗     `sanitizeConfig()` (含逗号列表 codec)
 *   - 后端面板 plugin 侧 `buildConfigSchema` 把 FIELDS 映射为 `ctx.NapCatConfig`
 *   - 前端表单 webui 侧 `ConfigForm` 按 kind 渲染对应控件
 *
 * 【必须】新增/修改配置项时只改本文档: 给 `PluginConfig` 加字段, 给 `FIELDS` 加同 key 描述符,
 * 二者用 `satisfies` 绑定键集, 不一致时编辑器报错 (键集一致性另有单测兜底)。
 *
 * 会话级配置 (群/好友) 不属于本文件, 由 store 承载 (见 docs/store-pattern.md)。
 */

import {
    EXTENSION_URL_TOKEN,
    PLUGIN_DESCRIPTION_TOKEN,
    PLUGIN_DISPLAY_NAME_TOKEN,
} from './displayTokens';

// ==================== 字段描述符类型 ====================

/** select / multiSelect 的候选项 */
export interface ConfigOption {
    label: string;
    value: string | number;
}

/**
 * 有值字段的 kind: 每类对应一条清洗规则、一个后端控件、一个前端控件。
 *
 * | kind          | 清洗                       | 后端控件        | 前端控件     |
 * | ------------- | -------------------------- | --------------- | ------------ |
 * | boolean       | typeof 守卫, 回退默认      | 开关            | 开关         |
 * | text          | typeof 守卫, 回退默认      | 文本框          | 文本框       |
 * | password      | 同 text (typeof 守卫)      | 跳转引导 (见下) | 密码框       |
 * | number        | typeof + 区间, 回退默认    | 数字框          | 数字框       |
 * | select        | 必须命中 options, 否则默认 | 下拉单选        | 下拉单选     |
 * | multiSelect   | 过滤非法项, 空数组合法     | 下拉多选        | 下拉多选·胶囊|
 * | stringList    | 逗号/数组 → 去空项数组     | 逗号文本框      | 标签输入     |
 * | login         | 不落盘, 无 key             | 登录状态块      | 账号卡片     |
 *
 * 【例外】`password` 原生面板无密码控件, 故其 `scope` 收窄至 `webui` / `both`。
 * 【警告】密钥明文落盘 (config.json) 并明文往返自建前端, 仅适用于对安全性要求不高的场景。
 */
export type ValueFieldKind =
    | 'boolean'
    | 'text'
    | 'password'
    | 'number'
    | 'select'
    | 'multiSelect'
    | 'stringList';

/** 全部 kind (含仅布局/展示、不落盘的字段) */
export type ConfigFieldKind =
    | ValueFieldKind
    | 'section'
    | 'display'
    | 'login';

/**
 * 字段可见范围:
 *   - `webui`  仅自建前端 (webui 的 ConfigForm) 显示
 *   - `panel`  仅 NapCat 原生自动面板 (buildConfigSchema) 显示
 *   - `both`   两处都显示 (默认)
 *
 * 【必须】scope 只影响呈现, 带 key 的字段即便在某侧隐藏, 仍清洗、仍落盘。
 */
export type FieldScope = 'webui' | 'panel' | 'both';

/**
 * 字段的展示前提: 仅当 `config[key] === equals` 时才显示。
 *
 * 【必须】只影响呈现。带 key 的字段即便当前隐藏, 仍清洗、仍落盘、
 * 仍出现在 `PluginConfig` 里; 隐藏不改变任何语义 (见 config-pattern)。
 */
export interface FieldVisibilityRule {
    /** 依赖的配置项 */
    key: keyof PluginConfig;
    /** 该配置项等于此值时显示 */
    equals: boolean | number | string;
}

interface FieldBase {
    /** 展示标签 */
    label: string;
    /** 说明文字 */
    description?: string;
    /** 可见范围, 缺省为 both */
    scope?: FieldScope;
    /** 展示前提 (依赖另一个配置项), 缺省为始终显示 */
    showWhen?: FieldVisibilityRule;
}

export interface BooleanFieldDescriptor extends FieldBase {
    kind: 'boolean';
    default: boolean;
}

export interface TextFieldDescriptor extends FieldBase {
    kind: 'text';
    default: string;
    placeholder?: string;
}

export interface PasswordFieldDescriptor extends FieldBase {
    kind: 'password';
    /** 【例外】password 不支持 `panel`; 缺省为 both */
    scope?: 'webui' | 'both';
    default: string;
    placeholder?: string;
}

export interface NumberFieldDescriptor extends FieldBase {
    kind: 'number';
    default: number;
    min?: number;
    max?: number;
    step?: number;
    placeholder?: string;
}

export interface SelectFieldDescriptor extends FieldBase {
    kind: 'select';
    default: string | number;
    options: readonly ConfigOption[];
}

export interface MultiSelectFieldDescriptor extends FieldBase {
    kind: 'multiSelect';
    default: readonly (string | number)[];
    options: readonly ConfigOption[];
}

export interface StringListFieldDescriptor extends FieldBase {
    kind: 'stringList';
    default: readonly string[];
    placeholder?: string;
}

export type ValueFieldDescriptor =
    | BooleanFieldDescriptor
    | TextFieldDescriptor
    | PasswordFieldDescriptor
    | NumberFieldDescriptor
    | SelectFieldDescriptor
    | MultiSelectFieldDescriptor
    | StringListFieldDescriptor;

/**
 * 仅布局/展示, 不落盘, 无 key
 *
 * 【必须】section 是扁平 FIELDS 中的分隔行: WebUI 以它作为分卡边界
 * (其后的字段归入同名片, 直到下一个 section); 原生面板渲染为分组标题。
 * 被 `scope` 过滤时既不可见也不作为分组边界。
 */
export interface SectionFieldDescriptor extends FieldBase {
    kind: 'section';
}

export interface DisplayFieldDescriptor {
    kind: 'display';
    /** 展示用 HTML 片段 (可含 {{...}} 占位符, 见 displayTokens) */
    content: string;
    /** 可见范围, 缺省为 both */
    scope?: FieldScope;
}

/**
 * B 站登录状态块 (无 key, 不落盘)
 *
 * 运行时状态 (账号信息 / 扫码会话) 由两侧各自注入:
 *   - 原生面板: `buildConfigSchema(ctx, loginStatus)` 参数注入, 渲染静态状态块
 *   - WebUI: `LoginField` 自行拉取 `/login/status` 并承担扫码轮询
 *
 * 【必须】description 是未登录时的说明文案的单一来源, 两侧不得各写一份。
 */
export interface LoginFieldDescriptor {
    kind: 'login';
    /** 未登录时的说明文字 */
    description?: string;
    /** 可见范围, 缺省为 both */
    scope?: FieldScope;
}

/** 带 key 的有值字段 (key 必须是 PluginConfig 的键) */
export type ConfigValueField = ValueFieldDescriptor & {
    key: keyof PluginConfig;
};

/** 布局/展示字段 */
export type ConfigLayoutField =
    | SectionFieldDescriptor
    | DisplayFieldDescriptor
    | LoginFieldDescriptor;

/** 描述符统一类型 */
export type ConfigField = ConfigValueField | ConfigLayoutField;

/**
 * 字段在当前配置下是否可见 (只看 `showWhen`, 不看 `scope`)
 *
 * `scope` 由各侧渲染器自己过滤 (webui / panel), 本函数只管「依赖另一项」。
 */
export function isFieldVisible(
    field: ConfigField,
    config: PluginConfig,
): boolean {
    const rule = 'showWhen' in field ? field.showWhen : undefined;
    if (!rule) return true;
    return (config[rule.key] as unknown) === rule.equals;
}

// ==================== 域类型 ====================

/**
 * 指令触发方式
 *
 * `prefix`: 消息以 COMMAND_PREFIX 开头 (指令 参数);
 * `atBot`:  消息以 `@机器人` 开头, 剥离后仍带前缀 (@机器人 指令 参数)。
 * 两者相互独立, 可选择其一、两者或都不选 (都不选即任何消息都不触发)。
 */
export type TriggerMode = 'prefix' | 'atBot';

/** 指令触发方式候选项 (与 TriggerMode 同源) */
export const TRIGGER_MODE_OPTIONS: readonly ConfigOption[] = [
    { label: '指令 参数', value: 'prefix' },
    { label: '@机器人 指令 参数', value: 'atBot' },
];

/**
 * 推送变化类型 (与直播/动态变化事件同域)
 */
export type PushType =
    | 'start_stream'
    | 'end_stream'
    | 'restart_stream'
    | 'title_changed'
    | 'area_changed'
    | 'offline_title_changed'
    | 'offline_area_changed';

/** 推送类型候选项 */
export const PUSH_TYPE_OPTIONS: readonly ConfigOption[] = [
    { label: '开播', value: 'start_stream' },
    { label: '下播', value: 'end_stream' },
    { label: '重新开播', value: 'restart_stream' },
    { label: '标题变化', value: 'title_changed' },
    { label: '分区变化', value: 'area_changed' },
    { label: '未直播标题变化', value: 'offline_title_changed' },
    { label: '未直播分区变化', value: 'offline_area_changed' },
];

/** 推送类型候选值清单 (由 PUSH_TYPE_OPTIONS 派生, 不另立清单) */
export const PUSH_TYPES: readonly PushType[] = PUSH_TYPE_OPTIONS.map(
    (option) => String(option.value) as PushType,
);

/** 推送类型候选值集合 (由候选清单派生) */
const PUSH_TYPE_VALUES: ReadonlySet<string> = new Set<string>(
    PUSH_TYPES,
);

/**
 * 把任意输入解析为推送类型清单 (纯函数)
 *
 * 四分支契约:
 * - 非数组            → `null` (缺失 / 非法)
 * - 空数组            → `[]`   (用户显式静音: 该会话不收任何变化)
 * - 非空且至少一项合法 → 合法子集 (过滤非法值与非字符串、去重, 按
 *                        PUSH_TYPE_OPTIONS 声明顺序归一)
 * - 非空但一项都不合法 → `null` (坏数据视为缺失, 回落跟随全局)
 *
 * 【必须】`[]` 与 `null` 严格区分: `[]` 是用户显式表达的静音, `null`
 * 是「没有这份清单」(跟随全局)。全非法清单绝不能降级成 `[]` —— 否则一次
 * 手改文件或类型改名会在用户不知情时把会话永久静音。存储层、服务层与 API
 * 共用本函数, 不各自过滤。
 */
export function parsePushTypes(value: unknown): PushType[] | null {
    if (!Array.isArray(value)) return null;
    if (value.length === 0) return [];
    const present = new Set<string>();
    for (const item of value) {
        if (typeof item !== 'string') continue;
        if (!PUSH_TYPE_VALUES.has(item)) continue;
        present.add(item);
    }
    if (present.size === 0) return null;
    return PUSH_TYPES.filter((candidate) => present.has(candidate));
}

/**
 * 动态监听模式 (与 GLOSSARY.md「动态监听模式」同域)
 *
 * - `perUid`:    逐主播模式, 每个监听主播各拉一次 `feed/space`; 不需要关注主播
 * - `followFeed`: 关注流模式, 探测关注列表的更新数量后再取关注流; 需要把主播
 *                 关注并放入 Monitor 分组
 */
export type DynMonitorMode = 'perUid' | 'followFeed';

/** 动态监听模式候选项 (与 DynMonitorMode 同源) */
export const DYN_MONITOR_MODE_OPTIONS: readonly ConfigOption[] = [
    { label: '逐主播监听 (V1)', value: 'perUid' },
    { label: '关注流监听 (V2)', value: 'followFeed' },
];

/**
 * 触发命令前缀 (插件内部单一来源)
 *
 * 【必须】前缀不再暴露给用户修改, 只作为插件内部常量使用;
 * 后端解析、帮助生成等所有需要前缀处一律引用本常量。
 */
export const COMMAND_PREFIX = '#bili';

// ==================== 配置接口 ====================

/**
 * 插件主配置接口
 *
 * 字段集必须与 `FIELDS` 完全一致 (由 `satisfies` 与单测双重保证)。
 *
 * 【必须】插件级全局启用/停用由 NapCat 宿主负责 (setPluginStatus),
 * 不在插件内自定义 `enabled` 开关。
 */
export interface PluginConfig {
    /**
     * 超级管理员 QQ 号名单 (四档角色中唯一需要人工配置的档位)。
     * WebUI 中以英文逗号分隔输入, 清洗后始终是数组。
     */
    adminUsers: string[];
    /**
     * 指令触发方式 (多选, 仅自建前端可配): `prefix` 识别以 COMMAND_PREFIX
     * 开头的消息, `atBot` 识别 `@机器人 + 前缀指令`。两者相互独立;
     * 空数组表示任何消息都不触发。
     */
    triggerModes: TriggerMode[];
    /** 直播轮询间隔(秒) */
    pollIntervalSeconds: number;
    /** 动态监听模式 (逐主播 / 关注流), 默认逐主播 */
    dynMonitorMode: DynMonitorMode;
    /** 逐主播模式的动态轮询间隔(秒) */
    dynPollIntervalSeconds: number;
    /** 关注流模式的检测间隔(秒) */
    dynFeedCheckIntervalSeconds: number;
    /** 需要推送的变化类型; 空数组表示不推送任何变化 */
    pushTypes: PushType[];
    /**
     * 动态是否以卡片图片推送; 关闭时回退纯文本, 渲染失败时同样回退。
     */
    dynCard: boolean;
    /**
     * 卡片推送时是否把附图另发一条纯图片消息 (见 GLOSSARY.md「附图消息段」)。
     */
    dynSeparateImages: boolean;
    /** 开播 @全体成员时每组 @ 的人数 */
    mentionGroupSize: number;
}

// ==================== 字段声明 ====================

/**
 * 配置字段声明 (唯一权威)
 *
 * 【必须】每项必须声明一个可渲染的 base kind (后端面板据此渲染);
 * 自定义前端交互用 webui 的覆盖注册表实现, 不改变这里的 kind。
 * `key` 会被校验为 PluginConfig 的键; 布局字段 (section/display) 不带 key。
 * 可用 `scope` 控制可见范围 (webui/panel/both, 默认 both), 仅影响呈现。
 */
export const FIELDS = [
    {
        kind: 'display',
        scope: 'panel',
        content: `<div class="prose dark:prose-invert max-w-none">
  <div style="padding: 16px; background: linear-gradient(135deg, #fff7fa 0%, #ffeaf2 100%); border: 1px solid rgba(251,114,153,0.22); border-radius: 12px; margin-bottom: 12px; color: #5c2a3d;">
    <h3 style="margin: 0 0 6px 0; font-size: 18px; font-weight: 600; color: #b23a63;">${PLUGIN_DISPLAY_NAME_TOKEN}</h3>
    <p style="margin: 0; font-size: 13px; color: #8a5a6c; opacity: 1;">${PLUGIN_DESCRIPTION_TOKEN}</p>
    <div style="display: flex; justify-content: flex-end; margin-top: 12px;">
      <a href="${EXTENSION_URL_TOKEN}" target="_blank" rel="noopener noreferrer" style="display: inline-block; padding: 6px 14px; background: #fb7299; color: #ffffff; border-radius: 8px; font-size: 13px; font-weight: 600; text-decoration: none; line-height: 20px; white-space: nowrap; box-shadow: 0 4px 10px rgba(251,114,153,0.22);" onmouseover="this.style.background='#e85f88';this.style.transform='translateY(-1px)';this.style.boxShadow='0 6px 14px rgba(251,114,153,0.28)';" onmouseout="this.style.background='#fb7299';this.style.transform='none';this.style.boxShadow='0 4px 10px rgba(251,114,153,0.22)';">跳转至拓展页面</a>
    </div>
  </div>
</div>`,
    },
    {
        kind: 'section',
        label: 'B 站账号',
    },
    {
        kind: 'login',
        description: '仅动态 / 视频监听需要登录后使用',
    },
    {
        kind: 'section',
        label: '基础配置',
    },
    {
        key: 'adminUsers',
        kind: 'stringList',
        label: '超级管理员 QQ',
        description: '多个 QQ 号使用标签输入; 超管不受会话类型限制',
        default: [],
        placeholder: '输入 QQ 号后按回车添加',
    },
    {
        key: 'triggerModes',
        kind: 'multiSelect',
        label: '指令触发方式',
        description:
            '选择可触发指令的消息形态; 全不勾选则任何消息都不触发',
        scope: 'webui',
        options: TRIGGER_MODE_OPTIONS,
        default: ['prefix', 'atBot'],
    },
    {
        kind: 'section',
        label: '直播监听配置',
    },
    {
        key: 'pollIntervalSeconds',
        kind: 'number',
        label: '直播轮询间隔(秒)',
        description: '直播状态检测的轮询周期, 最小 1 秒',
        default: 60,
        min: 1,
        step: 1,
    },
    {
        key: 'pushTypes',
        kind: 'multiSelect',
        label: '全局推送变化类型',
        description:
            '未单独设置的会话沿用它; 会话页可逐会话改写, 会话侧不受这里限制; 空选表示这些会话不推送任何变化',
        options: PUSH_TYPE_OPTIONS,
        default: PUSH_TYPE_OPTIONS.map((option) =>
            String(option.value),
        ),
    },
    {
        key: 'mentionGroupSize',
        kind: 'number',
        label: '开播 @ 分组人数',
        description: '开播 @全体成员时每组 @ 的人数, 最小 1',
        default: 10,
        min: 1,
        step: 1,
    },
    {
        kind: 'section',
        label: '动态监听配置',
    },
    {
        key: 'dynMonitorMode',
        kind: 'select',
        label: '动态监听模式',
        description:
            '逐主播监听: 每个主播各发一次请求, 不触碰关注列表。关注流监听: 统一探测关注列表的更新数量, 可更高频, 但会把被监听的主播关注到插件账号下 (写入其关注列表并加入 Monitor 分组)',
        options: DYN_MONITOR_MODE_OPTIONS,
        default: 'perUid',
    },
    {
        key: 'dynPollIntervalSeconds',
        kind: 'number',
        label: '动态轮询间隔(秒)',
        description: '逐主播模式下动态检测的轮询周期, 最小 1 秒',
        default: 300,
        min: 1,
        step: 1,
        showWhen: { key: 'dynMonitorMode', equals: 'perUid' },
    },
    {
        key: 'dynFeedCheckIntervalSeconds',
        kind: 'number',
        label: '关注流检测间隔(秒)',
        description:
            '关注流模式下探测关注列表更新的周期, 最小 5 秒; 该模式请求数与关注人数无关, 可比逐主播模式更频繁',
        default: 60,
        min: 5,
        step: 1,
        showWhen: { key: 'dynMonitorMode', equals: 'followFeed' },
    },
    {
        key: 'dynCard',
        kind: 'boolean',
        label: '动态卡片推送',
        description:
            '开启后动态以卡片图片推送; 关闭或渲染失败时回退纯文本',
        default: true,
    },
    {
        key: 'dynSeparateImages',
        kind: 'boolean',
        label: '独立发送附图',
        description:
            '卡片推送时, 存在附图则额外发送一条纯图片消息; 关闭后附图只出现在卡片内',
        default: true,
        showWhen: { key: 'dynCard', equals: true },
    },
] as const satisfies readonly ConfigField[];

// 编译期断言: FIELDS 的有值字段键集与 PluginConfig 键集完全一致 (编辑器可见)
type FieldKeys = Extract<
    (typeof FIELDS)[number],
    { key: string }
>['key'];
type KeysInSync = [keyof PluginConfig] extends [FieldKeys]
    ? [FieldKeys] extends [keyof PluginConfig]
        ? true
        : never
    : never;
const _assertKeysInSync: KeysInSync = true;
void _assertKeysInSync;

// ==================== 派生: 默认值 ====================

/** 从 FIELDS 派生默认配置 (每次返回全新对象, 数组已复制) */
export function getDefaultConfig(): PluginConfig {
    const out: Record<string, unknown> = {};
    for (const field of FIELDS) {
        if (!('key' in field)) continue;
        out[field.key] = cloneValue(
            (field as ConfigValueField).default,
        );
    }
    return out as unknown as PluginConfig;
}

function cloneValue(value: unknown): unknown {
    return Array.isArray(value) ? [...value] : value;
}

// ==================== 派生: 清洗 ====================

/**
 * 配置清洗函数 (纯函数)
 *
 * 【必须】一切外部输入的配置写回都必须经过本函数 (磁盘配置文件、WebUI 提交、
 * 指令修改)。规则从 FIELDS 的 kind 派生, 不再逐字段手写。
 *
 * 【必须】清洗不抛错: 任何非法输入都回退默认值或丢弃条目, 保证插件在损坏的
 * 配置文件下仍能启动。
 */
export function sanitizeConfig(raw: unknown): PluginConfig {
    const source = isPlainObject(raw) ? raw : {};
    const out: Record<string, unknown> = {};
    for (const field of FIELDS) {
        if (!('key' in field)) continue;
        out[field.key] = sanitizeValue(
            field as ConfigValueField,
            source[field.key],
        );
    }
    return out as unknown as PluginConfig;
}

function sanitizeValue(
    field: ConfigValueField,
    value: unknown,
): unknown {
    switch (field.kind) {
        case 'boolean':
            return typeof value === 'boolean' ? value : field.default;
        case 'text':
        case 'password':
            return typeof value === 'string' ? value : field.default;
        case 'number': {
            if (
                typeof value !== 'number' ||
                !Number.isFinite(value)
            ) {
                return field.default;
            }
            let result = value;
            if (typeof field.min === 'number')
                result = Math.max(result, field.min);
            if (typeof field.max === 'number')
                result = Math.min(result, field.max);
            return result;
        }
        case 'select':
            return field.options.some(
                (option) => option.value === value,
            )
                ? value
                : field.default;
        case 'multiSelect': {
            if (!Array.isArray(value)) return [...field.default];
            // 与 parsePushTypes 同口径: 按 options 顺序输出去重后的交集
            return field.options
                .map((option) => option.value)
                .filter((optionValue) => value.includes(optionValue));
        }
        case 'stringList':
            return decodeStringList(value, field.default);
    }
}

/**
 * stringList codec: 逗号 / 换行分隔文本 → 去空项数组
 *
 * 与 webui 的标签输入共享, 是前后端一致的唯一定义。
 * 分隔符为逗号或换行;【限制】不支持值本身含逗号 / 换行 (QQ 号等场景不涉及)。
 */
export function parseStringList(input: string): string[] {
    return input
        .split(/[,\n\r]+/)
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
}

function decodeStringList(
    value: unknown,
    fallback: readonly string[],
): string[] {
    if (typeof value === 'string') return parseStringList(value);
    if (Array.isArray(value)) {
        return value
            .map((item) => String(item).trim())
            .filter((item) => item.length > 0);
    }
    return [...fallback];
}

function isPlainObject(
    value: unknown,
): value is Record<string, unknown> {
    return (
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value)
    );
}

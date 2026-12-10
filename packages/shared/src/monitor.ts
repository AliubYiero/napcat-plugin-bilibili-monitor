/**
 * 监听状态页的跨包契约
 *
 * 后端 monitorStatusService / monitorWriteService 产出, WebUI 直接消费。
 * 只描述视图与写入结果, 不包含 store 结构或 HTTP 细节。
 */

import type { DynMonitorMode } from './config';
import type { BiliUserProfile } from './login';

/** 会话类型 (与消息事件的 message_type 同域) */
export type MonitorSessionType = 'private' | 'group';

/**
 * 关注归属 (与 GLOSSARY.md「关注归属」同域)
 *
 * 只有两种「已对账」的取值; 尚未对账用字段缺失 (`undefined`) 表达,
 * 不设 `none` 一类的第三值 —— 它无法区分「没查过」与「查过但没有归属」。
 */
export type DynFollowState = 'plugin' | 'external';

/** 会话上限类别 */
export type MonitorLimitKind =
    | 'live'
    | 'online'
    | 'dyn'
    | 'collection';

/**
 * 合集监听的列表类型
 *
 * 系列与合集是两套端点、两套 id 空间, 故记录里以 kind 区分;
 * 二者的统称是「合集监听」(见 GLOSSARY.md), 不等于其中之一。
 */
export type CollectionKind = 'series' | 'season';

/** 写入失败原因 */
export type MonitorWriteCode =
    | 'invalid'
    | 'duplicate'
    | 'limit_reached'
    | 'not_found'
    | 'login_required'
    | 'unlimited'
    | 'failed';

/** 单个目标的写入结果 */
export interface MonitorTargetResult {
    type: MonitorSessionType;
    id: string;
    ok: boolean;
    code?: MonitorWriteCode;
    message: string;
}

/** 写入请求里的目标 */
export interface MonitorTargetInput {
    type: MonitorSessionType;
    id: string;
}

/** 新增直播/动态监听请求 */
export interface AddMonitorRequest {
    uid: string;
    targets: MonitorTargetInput[];
}

/**
 * 新增合集监听请求
 *
 * 两种写法二选一: 空间列表链接 (`link`), 或 `uid` + `listId`。
 * `kind` 可选, 缺省由服务端按归属探测。
 */
export interface AddCollectionMonitorRequest {
    link?: string;
    uid?: string;
    listId?: string;
    kind?: CollectionKind;
    targets: MonitorTargetInput[];
}

/** 切换同接监听请求 */
export interface SetOnlineRequest {
    type: MonitorSessionType;
    id: string;
    enabled: boolean;
}

/** 设置会话上限请求 */
export interface SetLimitRequest {
    type: MonitorSessionType;
    id: string;
    kind: MonitorLimitKind;
    max: number;
}

/** 直播监听目标 (含开播 @ 订阅数) */
export interface LiveTargetView extends MonitorTargetInput {
    mentionCount: number;
    onlineEnabled: boolean;
}

/** 直播内容分段 */
export interface LiveContentSegmentView {
    title: string;
    parentAreaName: string;
    areaName: string;
    startTime: number;
    endTime: number;
}

/** 直播监听行 */
export interface LiveMonitorView {
    uid: string;
    uname: string;
    avatar: string;
    status: 'streaming' | 'offline';
    title: string;
    parentAreaName: string;
    areaName: string;
    liveTime: number;
    durationSec: number;
    onlineCurrent: number | null;
    onlinePeak: number | null;
    targets: LiveTargetView[];
    liveContents: LiveContentSegmentView[];
    onlineSnapshots: Array<[number, number]>;
}

/** 动态监听目标 */
export type DynTargetView = MonitorTargetInput;

/** 单个主播的动态检查健康 */
export interface DynUidHealthView {
    lastCheckAt: number | null;
    lastSuccessAt: number | null;
    lastError: string | null;
}

/** 动态监听行 */
export interface DynMonitorView {
    uid: string;
    uname: string;
    targets: DynTargetView[];
    cachedCount: number;
    /** 关注归属; `null` 表示尚未与 B 站对账 (V1 添加且从未切过关注流) */
    followState: DynFollowState | null;
    health: DynUidHealthView;
}

/** 单条合集监听的检查健康与退避状态 */
export interface CollectionMonitorHealthView {
    /** 上次检查时间 (毫秒) */
    lastCheckAt: number | null;
    /** 上次成功时间 (毫秒) */
    lastSuccessAt: number | null;
    /** 上次错误 */
    lastError: string | null;
    /** 连续失败次数 (成功即归零) */
    consecutiveFailures: number;
    /** 冷却结束时间 (毫秒); `null` 表示未在退避 */
    backoffUntil: number | null;
}

/** 合集监听行 (一行 = 一个列表, 多个目标会话聚合) */
export interface CollectionMonitorView {
    mid: string;
    /** UP 名称; 未知时为空串 (视图侧回落 mid) */
    uname: string;
    /** UP 头像 URL; 记录里没有时为空串 (视图侧画灰色占位圆) */
    avatar: string;
    kind: CollectionKind;
    listId: string;
    /** 添加时抓到的列表名 */
    name: string;
    targets: MonitorTargetInput[];
    health: CollectionMonitorHealthView;
}

/** 关注流健康视图 (关注流模式下的轮询细节) */
export interface FeedHealthView {
    /** 上次检测时间 */
    lastCheckAt: number | null;
    /** 上次探测到的更新数量 */
    lastUpdateNum: number | null;
    /** 上次实际推送条数 */
    lastPushed: number | null;
    /**
     * 上次已取到但因每会话配额未推送的条数 (可精确计数)
     *
     * 取流被页数上限截断的条数不在此列 —— 那个量未知, 只由
     * `lastLimitReached` 的「已达单轮上限」标记表达。
     */
    lastDropped: number | null;
    /**
     * 上次因合集归属让位 (稿件已由受监听的合集/系列负责, 该会话不从
     * 动态侧收到) 的目标数; 同一动态对多个会话让位会累加多次,
     * `null` 表示还没跑过一轮
     *
     * 该计数属于关注流维度: 逐主播轮次命中归属时也会累加, 但不在状态页
     * 展示; 下一轮关注流检测开始时清零。
     */
    lastOwnershipSkipped: number | null;
    /** 上次是否触到单轮上限 (状态页要显式记「已达单轮上限」) */
    lastLimitReached: boolean;
    /** 基线是否已建立 */
    baselineReady: boolean;
    /** 上次模式 reconcile 时间 */
    lastReconcileAt: number | null;
    /** 上次错误 */
    lastError: string | null;
}

/** 各档默认上限 */
export interface LimitDefaults {
    live: Record<MonitorSessionType, number>;
    online: Record<MonitorSessionType, number>;
    dyn: Record<MonitorSessionType, number>;
    collection: Record<MonitorSessionType, number>;
}

/** 上限元数据 */
export interface LimitMeta {
    min: number;
    max: number;
    defaults: LimitDefaults;
}

/** 会话已用数量 */
export interface LimitUsage {
    live: number;
    online: number;
    dyn: number;
    collection: number;
}

/** 会话显式覆盖值 (缺省表示跟随默认) */
export type LimitOverrides = Partial<
    Record<MonitorLimitKind, number>
>;

/** 上限页的会话行 */
export interface LimitSessionView {
    type: MonitorSessionType;
    id: string;
    used: LimitUsage;
    limits: LimitOverrides;
    /** 生效上限 (显式值 ?? 默认值) 由后端计算; null 表示无上限 */
    effective: Record<MonitorLimitKind, number | null>;
    unlimited: boolean;
}

/** 上限页数据 */
export interface LimitsView {
    meta: LimitMeta;
    sessions: LimitSessionView[];
}

/** 轮询健康 */
export interface PollHealth {
    running: boolean;
    lastRunAt: number | null;
    lastSuccessAt: number | null;
    nextRunAt: number | null;
    lastError: string | null;
}

/** 轮询健康视图 (含空闲/跳过语义) */
export interface PollHealthView extends PollHealth {
    idle: boolean;
    skippedNotLoggedIn: boolean;
}

/** 渲染服务健康 */
export interface RenderHealthView {
    probedAt: number | null;
    available: boolean | null;
    message: string | null;
}

/** 健康条数据 */
export interface MonitorHealthView {
    process: {
        /** 进程启动时间戳 (毫秒) */
        startTime: number;
        /** 进程运行时长 (毫秒) */
        uptime: number;
    };
    live: PollHealthView;
    dyn: PollHealthView;
    collection: PollHealthView;
    /** 当前动态监听模式 */
    dynMode: DynMonitorMode;
    /** 关注流模式细节; 逐主播模式下各字段为空闲值 */
    feed: FeedHealthView;
    login: {
        loggedIn: boolean;
        cookieExpired: boolean;
        user: BiliUserProfile | null;
    };
    render: RenderHealthView;
}

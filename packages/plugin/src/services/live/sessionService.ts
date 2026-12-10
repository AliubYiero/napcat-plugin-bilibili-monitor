/**
 * 直播场次服务
 *
 * 场次是直播的领域单位: 一次开播到下播之间产生的内容段与同接快照都
 * 属于这一场。本服务是场次的唯一入口, 在事件发生时同步归位运行时数据
 * (补录旧内容段 / 清场 / 首点采集), 按口径算平均同接, 组装同接图表,
 * 并对外提供成型的 SessionView 供卡片 / 图表 / 状态页只读。
 *
 * 本服务只做内存逻辑, 持久化一律经 BiliLiveRoomStore 的既有方法,
 * 不新增 store 业务方法; 变化检测仍留在 store, 本服务只消费 ChangeEvent。
 */

import type { OB11PostSendMsg } from 'napcat-types/napcat-onebot';
import { pluginState } from '../../core/state';
import {
    type BiliLiveContent,
    type BiliLiveRoomInfo,
    BiliLiveRoomStore,
    type BiliOnlineSnapshot,
    type ChangeEvent,
} from '../../store/biliLiveRoomStore';
import {
    buildOnlineChartImageMessage,
    type OnlineChartData,
} from './onlineChartService';
import {
    calcAverageOnline,
    onlineSnapshotService,
} from './onlineSnapshotsService';

/** 平均同接数预热期剪切窗口 (秒): 剪掉开播后前 5 分钟 */
const ONLINE_TRIM_START_SEC = 5 * 60;

/** 平均同接数尾部剪切窗口 (秒): 下播全程平均去掉最后 3 分钟 */
const ONLINE_TRIM_END_SEC = 3 * 60;

/**
 * 一场直播的成型数据 (只读视图)
 *
 * 数组字段直接引用存储里的内部数组, 调用方只读不写;
 * averageOnline 的口径随上下文而定: noteChange 填该事件的口径,
 * view 填当前场次的全程口径 (下播口径, 右端取观察时刻)。
 */
export interface SessionView {
    uid: string;
    /** 存储里的最新直播间信息; 尚未建立基线时为 undefined */
    room: BiliLiveRoomInfo | undefined;
    /** 存储里的直播状态是否为直播中 */
    isLive: boolean;
    /** 当前场次开播时间戳 (秒); 未开播或未知时为 0 */
    startTime: number;
    /** 当前内容段的右端时刻 (秒), 即本次观察时刻 */
    endTime: number;
    /** 直播内容历史 (不含当前内容段) */
    liveContents: BiliLiveContent[];
    /** 同接快照序列 */
    onlineSnapshots: BiliOnlineSnapshot[];
    /** 平均同接数 (取整), 不可算时为 null (不显示) */
    averageOnline: number | null;
}

/** 平均同接数的计算结果 */
export interface OnlineStatResult {
    /** 平均同接数 (取整), 无可用数据时为 null (不显示) */
    averageOnline: number | null;
}

/** 直播场次服务 (单例, 惰性取 store 以规避模块加载期 ctx 未就绪) */
export class LiveSessionService {
    private static instance: LiveSessionService | null = null;
    private _roomStore: BiliLiveRoomStore | null = null;

    private constructor() {}

    private get roomStore(): BiliLiveRoomStore {
        if (!this._roomStore) {
            this._roomStore = BiliLiveRoomStore.getInstance();
        }
        return this._roomStore;
    }

    static getInstance(): LiveSessionService {
        if (!LiveSessionService.instance) {
            LiveSessionService.instance = new LiveSessionService();
        }
        return LiveSessionService.instance;
    }

    // ==================== 场次生命周期 ====================

    /**
     * 开始新一场: 清上一场残留, 再触发首点同接采集
     *
     * 清场是同步的 (调用返回前已清掉), 首点采集异步进行;
     * 开播兜底与重新开播后都要立刻清掉上一场的残留。
     */
    async begin(uid: string): Promise<void> {
        this.close(uid);
        await this.sample(uid);
    }

    /** 采集当前同接: 仅对该主播开启同接监听时生效 */
    async sample(uid: string): Promise<void> {
        await onlineSnapshotService.captureOnStart(uid);
    }

    /** 清空该主播的场次运行时数据 (下播 / 重新开播后 / 移除监听) */
    close(uid: string): void {
        this.roomStore.clearRuntimeData(uid);
    }

    /**
     * 把一条变化事件归位到场次 (同步完成), 返回该事件对应的 SessionView
     *
     * 调用方在事件处理的最顶部调用一次, 后续异步渲染只读返回的 view,
     * 不再依赖"维护层刚补录完"的隐式时序。
     */
    noteChange(event: ChangeEvent): SessionView {
        try {
            this.applyChange(event);
        } catch (err) {
            pluginState.logger.warn('同接运行时数据维护出错:', err);
        }
        const { averageOnline } = this.statsFor(event);
        return this.buildView(event.uid, averageOnline);
    }

    // ==================== 只读视图 ====================

    /** 当前场次的成型数据 (平均同接取场次全程口径) */
    view(uid: string): SessionView {
        const room = this.roomStore.get(uid);
        return this.buildView(uid, this.sessionAverage(room));
    }

    /**
     * 事件口径的平均同接
     *
     * - 改标题/改分区: 取上一段内容区间的平均 (右端取内容结束时刻,
     *   不裁剪尾部)
     * - 下播: 取直播全程平均 (剪开播后前 5 分钟, 去掉最后 3 分钟)
     * - 重新开播: 复用下播口径, 结束时刻为新的开播时间
     * - 其余事件 (含未开播的同类变化): 不显示, 恒为 null
     */
    statsFor(event: ChangeEvent): OnlineStatResult {
        const result: OnlineStatResult = { averageOnline: null };
        const info = this.roomStore.get(event.uid);
        if (!info) return result;

        const snapshots = info.onlineSnapshots ?? [];
        const contents = info.liveContents ?? [];

        if (event.type === 'end_stream') {
            // 直播全程: 区间 [开播时间, 下播时间], 剪切预热期与结束尾部
            const old = event.oldRoomInfo;
            const startTime = old?.live_time || 0;
            if (startTime > 0 && snapshots.length > 0) {
                result.averageOnline = calcAverageOnline(
                    snapshots,
                    startTime,
                    event.endTimeSec ?? Math.floor(Date.now() / 1000),
                    ONLINE_TRIM_START_SEC,
                    ONLINE_TRIM_END_SEC,
                );
            }
            return result;
        }

        if (event.type === 'restart_stream') {
            // 重新开播: 复用下播口径统计上一场, 结束时刻为新开播时间
            const old = event.oldRoomInfo;
            const startTime = old?.live_time || 0;
            const endTimeSec =
                (event.newValue as number) ||
                Math.floor(Date.now() / 1000);
            if (startTime > 0 && snapshots.length > 0) {
                result.averageOnline = calcAverageOnline(
                    snapshots,
                    startTime,
                    endTimeSec,
                    ONLINE_TRIM_START_SEC,
                    ONLINE_TRIM_END_SEC,
                );
            }
            return result;
        }

        if (
            event.type === 'title_changed' ||
            event.type === 'area_changed'
        ) {
            // 上一段内容 = 内容历史最后一段 (noteChange 刚补录)
            const last = contents[contents.length - 1];
            if (last && snapshots.length > 0) {
                result.averageOnline = calcAverageOnline(
                    snapshots,
                    last.startTime,
                    last.endTime,
                );
            }
        }
        return result;
    }

    // ==================== 同接图表 ====================

    /**
     * 组装图表数据; 无房间基线时为 null
     *
     * 带事件时按"上一场"取数: 开播时间/标题/分区取变更前信息
     * (下播后 live_time 为 0, 重新开播时存储顶层字段已是新场);
     * 不带事件时取存储现状 (直播中的当前场次)。
     */
    chartData(
        uid: string,
        event?: ChangeEvent,
    ): OnlineChartData | null {
        const room = this.roomStore.get(uid);
        if (!room) return null;

        const snapshots = room.onlineSnapshots ?? [];
        const liveContents = room.liveContents ?? [];
        const old = event?.oldRoomInfo;

        if (!event) {
            return {
                uname: room.uname,
                liveTimeSec: room.live_time,
                endTimeSec: Math.floor(Date.now() / 1000),
                title: room.title,
                parentAreaName: room.parent_area_name,
                areaName: room.area_name,
                liveContents,
                onlineSnapshots: snapshots,
            };
        }

        const endTimeSec =
            event.type === 'restart_stream'
                ? (event.newValue as number)
                : event.endTimeSec;
        return {
            uname: old?.uname || room.uname,
            liveTimeSec: old?.live_time || 0,
            endTimeSec:
                endTimeSec && endTimeSec > 0
                    ? endTimeSec
                    : Math.floor(Date.now() / 1000),
            title: old?.title ?? room.title,
            parentAreaName:
                old?.parent_area_name ?? room.parent_area_name,
            areaName: old?.area_name ?? room.area_name,
            liveContents,
            onlineSnapshots: snapshots,
        };
    }

    /**
     * 组装并渲染同接图表消息 (纯图片)
     *
     * 快照不足 2 点或无房间基线时返回 null (调用方跳过或回退摘要);
     * 渲染失败也返回 null, 由调用方决定提示方式。
     */
    async chart(
        uid: string,
        event?: ChangeEvent,
    ): Promise<OB11PostSendMsg['message'] | null> {
        const data = this.chartData(uid, event);
        if (!data) return null;
        return this.renderChart(data);
    }

    /** 渲染已组装的图表数据 (调用方已判过数据是否充分) */
    async renderChart(
        data: OnlineChartData,
    ): Promise<OB11PostSendMsg['message'] | null> {
        return buildOnlineChartImageMessage(data);
    }

    // ==================== 内部实现 ====================

    /** 事件对场次的副作用: 补录旧内容段 / 开播兜底清场 */
    private applyChange(event: ChangeEvent): void {
        const nowSec = Math.floor(Date.now() / 1000);
        const old = event.oldRoomInfo;

        switch (event.type) {
            case 'start_stream': {
                // 兜底清理上一场的残留 (下播推送未启用时不会触发清理)
                void this.begin(event.uid);
                break;
            }
            case 'title_changed':
            case 'area_changed': {
                if (!old) break;
                this.appendContent(
                    event.uid,
                    contentFromOld(old, old.live_time, nowSec),
                );
                break;
            }
            case 'restart_stream': {
                if (!old) break;
                // 上一场结束时刻 = 新开播时间 (轮询间隙内的精确
                // 下播时刻拿不到, 取新开播时间近似)
                const restartEnd =
                    (event.newValue as number) || nowSec;
                this.appendContent(
                    event.uid,
                    contentFromOld(old, old.live_time, restartEnd),
                );
                break;
            }
            case 'end_stream': {
                if (!old) break;
                this.appendContent(
                    event.uid,
                    contentFromOld(
                        old,
                        this.lastContentEnd(event.uid, old),
                        nowSec,
                    ),
                );
                break;
            }
            default:
                break;
        }
    }

    /** 末段起点: 历史最后一段的结束时刻, 无历史时取开播时间 */
    private lastContentEnd(
        uid: string,
        old: BiliLiveRoomInfo,
    ): number {
        const contents = this.roomStore.get(uid)?.liveContents ?? [];
        return contents.length > 0
            ? contents[contents.length - 1].endTime
            : old.live_time;
    }

    /**
     * 将一段直播内容记入历史, 写入前与历史末条做重复检测
     *
     * 同一次 updateOrAdd 可能因标题+分区同时变化触发多个事件,
     * 各事件携带同一份 oldRoomInfo, 会导致相同内容被写入多次。
     * 判定键: title + parent_area + area + startTime 全部相同。
     */
    private appendContent(
        uid: string,
        content: BiliLiveContent,
    ): void {
        const contents = this.roomStore.get(uid)?.liveContents ?? [];
        const last = contents[contents.length - 1];
        if (
            last &&
            last.title === content.title &&
            last.parent_area_name === content.parent_area_name &&
            last.area_name === content.area_name &&
            last.startTime === content.startTime
        ) {
            pluginState.logger.debug(
                `直播内容历史重复写入，跳过 uid=${uid}`,
            );
            return;
        }
        this.roomStore.pushLiveContent(uid, content);
    }

    /** 当前场次全程平均同接 (下播口径, 右端取观察时刻) */
    private sessionAverage(
        room: BiliLiveRoomInfo | undefined,
    ): number | null {
        if (!room) return null;
        const snapshots = room.onlineSnapshots ?? [];
        const startTime = room.live_time;
        if (startTime <= 0 || snapshots.length === 0) return null;
        return calcAverageOnline(
            snapshots,
            startTime,
            Math.floor(Date.now() / 1000),
            ONLINE_TRIM_START_SEC,
            ONLINE_TRIM_END_SEC,
        );
    }

    /** 用存储现状 + 指定口径的平均同接拼一份视图 */
    private buildView(
        uid: string,
        averageOnline: number | null,
    ): SessionView {
        const room = this.roomStore.get(uid);
        return {
            uid,
            room,
            isLive: room?.live_status === 'streaming',
            startTime: room?.live_time ?? 0,
            endTime: Math.floor(Date.now() / 1000),
            liveContents: room?.liveContents ?? [],
            onlineSnapshots: room?.onlineSnapshots ?? [],
            averageOnline,
        };
    }
}

/** 用变更前的房间信息构造一段内容 (标题与分区取旧值) */
function contentFromOld(
    old: BiliLiveRoomInfo,
    startTime: number,
    endTime: number,
): BiliLiveContent {
    return {
        title: old.title,
        parent_area_name: old.parent_area_name,
        area_name: old.area_name,
        startTime,
        endTime,
    };
}

export const liveSessionService = LiveSessionService.getInstance();

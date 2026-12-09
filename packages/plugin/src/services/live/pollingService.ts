/**
 * Bilibili 直播轮询服务
 *
 * 职责：
 * 1. 定时从 B站接口拉取所有被监控主播的直播间状态
 * 2. 将最新状态喂给 BiliLiveRoomStore（内部完成变化检测）
 * 3. 监听 store 的变化事件，按配置的推送类型渲染文本并推送到各目标
 *
 * 注意：store 单例依赖 pluginState.ctx，必须在 plugin_init 之后才可实例化，
 * 因此这里使用惰性 getter，避免模块加载期过早初始化抛错。
 */

import type { OB11PostSendMsg } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import { api_getStatusInfoByUids } from '../../api/getStatusInfoByUids';
import { canSendAtAll } from '../../core/atAll';
import { pluginState } from '../../core/state';
import { BiliDynMonitorStore } from '../../store/biliDynMonitorStore';
import {
    type BiliLiveMonitor,
    BiliLiveMonitorStore,
    type BiliLiveMonitorToInfo,
} from '../../store/biliLiveMonitorStore';
import {
    type BiliLiveContent,
    BiliLiveRoomStore,
    type ChangeEvent,
    mapToRoomInfo,
} from '../../store/biliLiveRoomStore';
import {
    createAtMessageWithSeparator,
    createTextMessage,
    prependAtAllMessage,
    sendReplyByToInfo,
} from '../../utils/messageSend';
import { isFollowFeedMode } from '../dyn/dynMode';
import { fetchAndPushUidDynamic } from '../dyn/fetchUidDynamicService';
import { healthSnapshot } from '../health/healthSnapshot';
import { sessionConfigService } from '../sessionConfigService';
import {
    buildOnlineChartImageMessage,
    type OnlineChartData,
} from './onlineChartService';
import { onlineSnapshotService } from './onlineSnapshotsService';
import { buildChangeMessage } from './pushCardService';

/** B站接口单次最大请求房间数 */
const MAX_ROOM_IDS_PER_REQUEST = 100;

/** 默认轮询间隔（秒），配置缺失时兜底 */
const DEFAULT_POLL_INTERVAL = 60;

/** 轮询服务（单例） */
export class BiliLivePollingService {
    private static instance: BiliLivePollingService | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private running = false;
    private stopped = false;

    private constructor() {}

    private _liveStore: BiliLiveMonitorStore | null = null;

    /** 惰性获取监控存储（延迟到 plugin_init 之后实例化） */
    private get liveStore(): BiliLiveMonitorStore {
        if (!this._liveStore) {
            this._liveStore = BiliLiveMonitorStore.getInstance();
        }
        return this._liveStore;
    }

    private _roomStore: BiliLiveRoomStore | null = null;

    /** 惰性获取房间存储，并注册变化监听器（只注册一次） */
    private get roomStore(): BiliLiveRoomStore {
        if (!this._roomStore) {
            this._roomStore = BiliLiveRoomStore.getInstance();
            this._roomStore.on((event) => {
                void this.handleChange(event);
            });
        }
        return this._roomStore;
    }

    static getInstance(): BiliLivePollingService {
        if (!BiliLivePollingService.instance) {
            BiliLivePollingService.instance =
                new BiliLivePollingService();
        }
        return BiliLivePollingService.instance;
    }

    /** 启动轮询（plugin_init 中调用） */
    start(): void {
        if (this.running) return;
        this.running = true;
        this.stopped = false;
        // 触发 getter，初始化存储单例并注册监听器
        void this.liveStore;
        void this.roomStore;
        pluginState.logger.debug('轮询服务已启动');
        void this.tick();
    }

    /** 停止轮询（plugin_cleanup 中调用） */
    stop(): void {
        this.stopped = true;
        this.running = false;
        healthSnapshot.stopPoll('live');
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        pluginState.logger.debug('轮询服务已停止');
    }

    /** 单个轮询周期 */
    private async tick(): Promise<void> {
        if (this.stopped) return;
        healthSnapshot.beginPoll('live');
        try {
            const pollError = await this.pollOnce();
            // 直播状态更新完成后顺带采集同接快照（跟随轮询节拍, 无独立定时器）
            await this.captureOnlineSnapshots();
            healthSnapshot.completePoll('live', pollError);
        } catch (err) {
            healthSnapshot.failPoll('live', err);
            pluginState.logger.error('轮询执行出错:', err);
        } finally {
            this.scheduleNext();
        }
    }

    /** 对"开播且开启同接监听"的主播串行采集同接快照（失败静默） */
    private async captureOnlineSnapshots(): Promise<void> {
        try {
            const uids = this.liveStore.get().map((m) => m.uid);
            await onlineSnapshotService.captureBatch(uids);
        } catch (err) {
            pluginState.logger.warn('同接数批量采集出错:', err);
        }
    }

    /** 调度下一轮（读取最新配置间隔，实现"改配置即生效"） */
    private scheduleNext(): void {
        if (this.stopped) return;
        const intervalMs =
            Math.max(
                1,
                pluginState.config.pollIntervalSeconds ??
                    DEFAULT_POLL_INTERVAL,
            ) * 1000;
        healthSnapshot.setNextPoll('live', Date.now() + intervalMs);
        this.timer = setTimeout(() => {
            void this.tick();
        }, intervalMs);
    }

    /** 执行一次拉取与更新; 返回非致命批次错误 (供健康快照展示) */
    private async pollOnce(): Promise<string | null> {
        const monitors = this.liveStore.get();
        if (monitors.length === 0) {
            healthSnapshot.markIdle('live');
            pluginState.logger.debug(
                '当前无被监控主播，跳过本轮拉取',
            );
            return null;
        }
        pluginState.logger.debug(
            `开始拉取直播状态，共 ${monitors.length} 个主播`,
        );

        const uids = monitors.map((m) => m.uid);
        const errors: string[] = [];
        // 按批次请求（B站接口单次最多 100 个）
        for (
            let i = 0;
            i < uids.length;
            i += MAX_ROOM_IDS_PER_REQUEST
        ) {
            const batch = uids.slice(i, i + MAX_ROOM_IDS_PER_REQUEST);
            try {
                const response = await api_getStatusInfoByUids(batch);
                const data = response?.data;
                if (!data) {
                    const message = `拉取 ${batch.length} 个主播返回数据为空`;
                    errors.push(message);
                    pluginState.logger.warn(message);
                    continue;
                }
                pluginState.logger.debug(
                    `成功拉取 ${batch.length} 个主播的直播状态`,
                );
                for (const roomStatus of Object.values(data)) {
                    const roomInfo = mapToRoomInfo(roomStatus);
                    if (roomInfo) {
                        this.roomStore.updateOrAdd(roomInfo);
                    } else {
                        pluginState.logger.debug(
                            `忽略无效的直播间数据 (uid: ${roomStatus?.uid})`,
                        );
                    }
                }
            } catch (err) {
                // 单批失败不影响整轮，记录后继续下一批
                const message =
                    err instanceof Error ? err.message : String(err);
                errors.push(message);
                pluginState.logger.error(
                    `拉取直播间状态失败（本批 ${batch.length} 个主播）:`,
                    err,
                );
            }
        }
        return errors.length > 0 ? errors.join('; ') : null;
    }

    /** 处理变化事件并推送 */
    private async handleChange(event: ChangeEvent): Promise<void> {
        try {
            const { uid, type } = event;
            pluginState.logger.debug(
                `收到直播间变化事件: uid=${uid}, type=${type}`,
            );

            // 同接监听的运行时数据维护（先于推送, 供推送读取计算）
            this.maintainOnlineRuntimeData(event);

            // 重新开播: 独立处理（先推结束信息, 再推重新开播卡片）
            if (event.type === 'restart_stream') {
                await this.handleRestart(event);
                return;
            }

            const monitor = this.liveStore.getByUid(uid);

            try {
                // 推送目标 = 监听记录里的目标 ∩ 该会话清单含本事件类型。
                // 筛选在 try 内: 它抛错也要走 finally 的下播清场
                const targets =
                    sessionConfigService.filterPushTargets(
                        monitor?.to ?? [],
                        type,
                    );
                if (!monitor || targets.length === 0) {
                    pluginState.logger.debug(
                        `事件 ${type} 无目标接收, 跳过渲染与推送 uid=${uid}`,
                    );
                } else {
                    await this.pushChangeToTargets(
                        event,
                        monitor,
                        targets,
                    );
                }
            } finally {
                // 下播清场无条件执行: 不随有无目标、勾没勾下播而变,
                // 否则别人要看的图表会缺数据、状态页会残留上一场同接数
                if (event.type === 'end_stream') {
                    this.roomStore.clearRuntimeData(uid);
                }
            }
        } catch (err) {
            pluginState.logger.error('处理直播间变化事件出错:', err);
        }
    }

    /**
     * 把一条变化事件渲染一次, 依次推送给已按会话清单筛过的目标。
     *
     * 开播 @ 订阅与 @全体成员留在同一个目标循环里: 它们跟着该目标的
     * 「开播」开关走, 与推送共用同一份目标判定, 不需要第二处判断。
     */
    private async pushChangeToTargets(
        event: ChangeEvent,
        monitor: BiliLiveMonitor,
        targets: BiliLiveMonitorToInfo[],
    ): Promise<void> {
        const { uid, type } = event;

        // 开播: 若该主播也在动态监听中, 先拉一次动态并推送,
        // 保证新动态先于开播通知 (失败静默, 不阻断开播)
        if (event.type === 'start_stream') {
            await this.pushPendingDynamics(uid);
        }

        // 渲染一次, 多个目标复用同一份消息 (优先图片卡片, 失败回退纯文本)
        // 兜底名取监听记录里的名字, 上游快照没给名字时仍能显示 UP 名
        const message = await buildChangeMessage(
            event,
            this.roomStore,
            monitor.uname,
        );
        if (!message) {
            pluginState.logger.debug(
                `事件 ${type} 无法渲染推送消息, 跳过卡片推送 uid=${uid}`,
            );
        } else {
            for (const toInfo of targets) {
                pluginState.logger.debug(
                    `推送 ${type} 通知到 ${toInfo.type}: ${toInfo.id}（uid=${uid}）`,
                );

                // 开播事件: 群目标存在开播 @ 订阅时, 按 10 人一组额外发送 @ 提醒
                if (
                    event.type === 'start_stream' &&
                    toInfo.type === 'group'
                ) {
                    const mentionUsers = toInfo.mentionUsers ?? [];
                    if (mentionUsers.length > 0) {
                        const uname = monitor.uname || uid;
                        await sendMentionMessages(
                            pluginState.ctx,
                            toInfo,
                            mentionUsers,
                            uname,
                        );
                    }
                }

                // 开播且本群开启 @全体成员提醒时, 机器人为管理员且当日
                // 配额未用完方可在消息前置 @全体; 否则静默降级为普通消息
                let outgoing: OB11PostSendMsg['message'] = message;
                if (
                    event.type === 'start_stream' &&
                    toInfo.type === 'group' &&
                    sessionConfigService.isLiveMentionAllEnabled(
                        toInfo.id,
                    ) &&
                    (await canSendAtAll(pluginState.ctx, toInfo.id))
                ) {
                    outgoing = prependAtAllMessage(message, '\n');
                }

                await sendReplyByToInfo(
                    pluginState.ctx,
                    toInfo,
                    outgoing,
                );
            }
        }

        // 下播: 同接图表只发给勾了下播的目标, 与卡片渲染结果无关
        // (运行时数据清场由 handleChange 无条件执行, 在图表读完快照之后)
        if (event.type === 'end_stream') {
            await this.pushOnlineChart(event, targets);
        }
    }

    /**
     * 开播前预取: 该主播若在动态监听中, 复用一次常态动态轮询
     * (拉一页 → 比对缓存 → 推送新动态), 使新动态先于开播通知发出。
     * 不在动态监听中则直接返回; 任何失败都静默, 不阻断开播链路。
     */
    private async pushPendingDynamics(uid: string): Promise<void> {
        try {
            // 关注流模式下动态由 feedService 统一推送, 预取会推重并打乱基线
            if (isFollowFeedMode()) {
                pluginState.logger.debug(
                    `关注流模式下跳过开播前动态预取 (uid=${uid})`,
                );
                return;
            }
            if (!BiliDynMonitorStore.getInstance().getByUid(uid)) {
                return;
            }
            await fetchAndPushUidDynamic(uid, () => this.stopped);
        } catch (err) {
            pluginState.logger.warn(
                `开播前预取主播 ${uid} 动态出错:`,
                err,
            );
        }
    }

    /**
     * 重新开播事件处理：
     * 1. 视为上一场直播结束, 推送一次结束信息
     *    （时长/同接平均的结束时刻取新开播时间）
     * 2. 推送本场同接变化图表
     * 3. 在清理前构建重新开播卡片（同接数统计需要上一场快照）
     * 4. 清理旧场运行时数据（快照/历史/累计观众）并触发新一场首点采集
     * 5. 推送重新开播卡片
     *
     * 各段推送互为独立通知, 各自捕获错误, 单段失败不影响其余;
     * 整段只由「重新开播」这一类型逐目标门控 (目标 = 监听记录里的
     * 目标 ∩ 该会话清单含 restart_stream); 目标为空时一条都不发, 但仍
     * 执行运行时清理与首点采集（否则旧场快照会残留到下一场）
     */
    private async handleRestart(event: ChangeEvent): Promise<void> {
        const { uid } = event;
        const monitor = this.liveStore.getByUid(uid);
        // 整段 (结束信息 + 同接图表 + 重新开播卡) 共用这一份目标集合
        const targets = sessionConfigService.filterPushTargets(
            monitor?.to ?? [],
            'restart_stream',
        );
        const hasTargets = targets.length > 0;
        if (!hasTargets) {
            pluginState.logger.debug(
                `重新开播无目标接收, 跳过渲染与推送, 仅清理运行时数据 uid=${uid}`,
            );
        }

        // 1. 推送上一场的结束信息（结束时 = 新开播时间）
        // 2. 推送本场同接变化图表（之后清理旧场运行时数据）
        if (hasTargets) {
            try {
                const endEvent: ChangeEvent = {
                    ...event,
                    type: 'end_stream',
                    endTimeSec: event.newValue as number,
                };
                const endMessage = await buildChangeMessage(
                    endEvent,
                    this.roomStore,
                    monitor?.uname,
                );
                if (endMessage) {
                    for (const toInfo of targets) {
                        await sendReplyByToInfo(
                            pluginState.ctx,
                            toInfo,
                            endMessage,
                        );
                    }
                }
            } catch (err) {
                pluginState.logger.error(
                    `推送重新开播(结束信息)失败 uid=${uid}:`,
                    err,
                );
            }

            await this.pushOnlineChart(event, targets);
        }

        // 3. 重新开播卡需读取上一场同接统计, 故在清理前构建
        let restartMessage: OB11PostSendMsg['message'] | null = null;
        if (hasTargets) {
            try {
                restartMessage = await buildChangeMessage(
                    event,
                    this.roomStore,
                    monitor?.uname,
                );
            } catch (err) {
                pluginState.logger.error(
                    `构建重新开播卡片失败 uid=${uid}:`,
                    err,
                );
            }
        }

        // 4. 清理旧场运行时数据 + 触发新一场首点采集（不受门控影响）
        this.roomStore.clearRuntimeData(uid);
        void onlineSnapshotService.captureOnStart(uid);

        // 5. 推送重新开播卡片
        if (hasTargets && restartMessage) {
            try {
                for (const toInfo of targets) {
                    await sendReplyByToInfo(
                        pluginState.ctx,
                        toInfo,
                        restartMessage,
                    );
                }
            } catch (err) {
                pluginState.logger.error(
                    `推送重新开播卡片失败 uid=${uid}:`,
                    err,
                );
            }
        }
    }

    /**
     * 推送本场同接变化图表（纯图片, 渲染一次复用 base64）：
     * 挂在下播/重新开播链路的结束信息之后、运行时数据清理之前,
     * 仅对开启了同接监听的主播触发（快照不足 2 点时静默跳过,
     * 渲染失败也静默, 不回退文本）
     *
     * 数据源分工：快照与内容历史取自存储（事件维护层刚补录最后一段）;
     * 标题/分区/开播时间取变更前信息（下播后 live_time 为 0,
     * restart 时存储顶层字段已是新场）
     */
    private async pushOnlineChart(
        event: ChangeEvent,
        toList: BiliLiveMonitorToInfo[],
    ): Promise<void> {
        try {
            const { uid } = event;
            const stored = this.roomStore.get(uid);
            if (!stored) return;
            const old = event.oldRoomInfo;
            const snapshots = stored.onlineSnapshots ?? [];
            if (snapshots.length < 2) return;

            const endTimeSec =
                event.type === 'restart_stream'
                    ? (event.newValue as number)
                    : event.endTimeSec;
            const data: OnlineChartData = {
                uname: old?.uname || stored.uname,
                liveTimeSec: old?.live_time || 0,
                endTimeSec:
                    endTimeSec && endTimeSec > 0
                        ? endTimeSec
                        : Math.floor(Date.now() / 1000),
                title: old?.title ?? stored.title,
                parentAreaName:
                    old?.parent_area_name ?? stored.parent_area_name,
                areaName: old?.area_name ?? stored.area_name,
                liveContents: stored.liveContents ?? [],
                onlineSnapshots: snapshots,
            };
            const message = await buildOnlineChartImageMessage(data);
            if (!message) return;
            for (const toInfo of toList) {
                await sendReplyByToInfo(
                    pluginState.ctx,
                    toInfo,
                    message,
                );
            }
        } catch (err) {
            pluginState.logger.warn(
                `推送同接变化图表出错 uid=${event.uid}:`,
                err,
            );
        }
    }

    /**
     * 将一段直播内容记入历史，写入前与历史末条做重复检测：
     * 同一次 updateOrAdd 可能因标题+分区同时变化触发多个事件，
     * 各事件携带同一份 oldRoomInfo，会导致相同内容被写入多次。
     * 判定键：title + parent_area_name + area_name + startTime 全部相同。
     */
    private pushLiveContentDeduped(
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

    /**
     * 同接监听运行时数据维护：
     * - 开播：触发首点同接采集
     * - 直播中改标题/分区：将变更前内容记入直播内容历史
     * - 重新开播：补录旧场最后一段内容（endTime = 新开播时间）,
     *   清理与采集在 handleRestart 中按推送顺序处理
     * - 下播：先把最后一段内容补录进历史（endTime = 下播时间）,
     *   推送完成后再清空快照/历史并重置累计观众（见 afterPushCleanup）
     */
    private maintainOnlineRuntimeData(event: ChangeEvent): void {
        try {
            const nowSec = Math.floor(Date.now() / 1000);
            const old = event.oldRoomInfo;

            switch (event.type) {
                case 'start_stream': {
                    // 兜底清理上一场的残留（end_stream 推送未启用时不会触发清理）
                    this.roomStore.clearRuntimeData(event.uid);
                    void onlineSnapshotService.captureOnStart(
                        event.uid,
                    );
                    break;
                }
                case 'title_changed':
                case 'area_changed': {
                    if (!old) break;
                    this.pushLiveContentDeduped(event.uid, {
                        title: old.title,
                        parent_area_name: old.parent_area_name,
                        area_name: old.area_name,
                        startTime: old.live_time,
                        endTime: nowSec,
                    });
                    break;
                }
                case 'restart_stream': {
                    if (!old) break;
                    // 上一场结束时刻 = 新开播时间（轮询间隙内的
                    // 精确下播时刻拿不到, 取新开播时间近似）
                    const restartEnd =
                        (event.newValue as number) || nowSec;
                    this.pushLiveContentDeduped(event.uid, {
                        title: old.title,
                        parent_area_name: old.parent_area_name,
                        area_name: old.area_name,
                        startTime: old.live_time,
                        endTime: restartEnd,
                    });
                    break;
                }
                case 'end_stream': {
                    if (!old) break;
                    const contents =
                        this.roomStore.get(event.uid)?.liveContents ??
                        [];
                    const lastEnd =
                        contents.length > 0
                            ? contents[contents.length - 1].endTime
                            : old.live_time;
                    this.pushLiveContentDeduped(event.uid, {
                        title: old.title,
                        parent_area_name: old.parent_area_name,
                        area_name: old.area_name,
                        startTime: lastEnd,
                        endTime: nowSec,
                    });
                    break;
                }
                default:
                    break;
            }
        } catch (err) {
            pluginState.logger.warn('同接运行时数据维护出错:', err);
        }
    }
}

// ==================== 开播 @ 订阅消息 ====================

/**
 * 向群目标按配置的分组人数发送开播 @ 提醒消息
 * 每条消息格式：第一行 @ 用户们 (以空格分隔)，第二行「主播名」开始直播了
 */
async function sendMentionMessages(
    ctx: NapCatPluginContext,
    toInfo: BiliLiveMonitorToInfo,
    mentionUsers: string[],
    uname: string,
): Promise<void> {
    const groupSize = pluginState.config.mentionGroupSize;
    for (let i = 0; i < mentionUsers.length; i += groupSize) {
        const chunk = mentionUsers.slice(i, i + groupSize);
        const message: OB11PostSendMsg['message'] = [
            ...chunk.flatMap((qq) =>
                createAtMessageWithSeparator(qq),
            ),
            createTextMessage(`\n「${uname}」开始直播了`),
        ];
        await sendReplyByToInfo(ctx, toInfo, message);
    }
}

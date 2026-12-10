/**
 * 直播监听的写入核心
 *
 * 指令与 WebUI 共用这一份逻辑: 两边只负责把 `MonitorTargetResult[]`
 * 翻译成各自的呈现, 不再各自实现校验顺序。写入顺序固定: 校验 uid 与
 * 目标 → 重复 → 上限 → 拉取主播信息 → 同步房间基线 → 写记录。
 *
 * 补推开播是唯一的发送副作用, 由调用方用显式选项开启 (指令侧开启,
 * WebUI 不补推), 以免写入入口悄悄改变 WebUI 的静默语义。
 */

import type {
    AddMonitorRequest,
    MonitorTargetInput,
    MonitorTargetResult,
    MonitorWriteCode,
} from 'shared';
import {
    api_getStatusInfoByUids,
    type RoomStatusInfo,
} from '../../api/getStatusInfoByUids';
import { pluginState } from '../../core/state';
import {
    BiliLiveMonitorStore,
    type BiliLiveMonitorToInfo,
} from '../../store/biliLiveMonitorStore';
import {
    BiliLiveRoomStore,
    type ChangeEvent,
    mapToRoomInfo,
} from '../../store/biliLiveRoomStore';
import { sendReplyByToInfo } from '../../utils/messageSend';
import {
    dedupeTargets,
    invalidResult,
    isMonitorUid,
    parseMonitorTarget,
    result,
} from '../monitorWriteService';
import { sessionConfigService } from '../sessionConfigService';
import { getLiveLimit, isLiveLimitReached } from './limitService';
import { buildChangeMessage } from './pushCardService';

/** 新增直播监听的显式选项 */
export interface AddLiveMonitorOptions {
    /** 添加成功后补推一次开播通知 (指令侧开启; WebUI 不补推) */
    pushStartStream?: boolean;
}

/** 单个目标的判定: done 已定结果, null 表示仍待写入 */
interface Decision {
    target: MonitorTargetInput;
    done: MonitorTargetResult | null;
}

/** 上限文案 (沿用指令侧措辞) */
function liveLimitMessage(
    target: MonitorTargetInput,
    current: number,
): string {
    const limit = getLiveLimit(target);
    return target.type === 'private'
        ? `私聊仅支持监听 ${limit} 个主播, 当前监听数已达上限 (${current}/${limit}), 请先使用 #bili live remove 移除现有订阅`
        : `当前监听数已达上限 (${current}/${limit})，请联系机器人管理员或使用 #bili live remove 移除现有订阅`;
}

/** 把尚未写入的目标统一标成失败 (已定结果保持不变) */
function fillFailures(
    decisions: Decision[],
    message: string,
    code: MonitorWriteCode,
): MonitorTargetResult[] {
    return decisions.map(
        (decision) =>
            decision.done ??
            result(decision.target, false, message, code),
    );
}

/** 该目标是否接收开播推送 (按目标自己的会话清单判定) */
function isStartStreamPushEnabled(
    target: MonitorTargetInput,
): boolean {
    return sessionConfigService.isPushTypeEnabled(
        target.id,
        target.type,
        'start_stream',
    );
}

/** 补推一条开播通知 (渲染失败时静默, 不影响添加结果) */
async function pushStartStreamToTarget(
    uid: string,
    target: BiliLiveMonitorToInfo,
    uname: string,
    roomStore: BiliLiveRoomStore,
): Promise<void> {
    try {
        const event: ChangeEvent = {
            uid,
            type: 'start_stream',
            newValue: 'streaming',
        };
        const message = await buildChangeMessage(
            event,
            roomStore,
            uname,
        );
        if (message) {
            await sendReplyByToInfo(pluginState.ctx, target, message);
        }
    } catch (error) {
        pluginState.logger.debug('add 立即推送开播通知失败:', error);
    }
}

/**
 * 新增直播监听 (静默: 只建立轮询基线, 不补推历史)
 *
 * 指令侧传 `pushStartStream` 时, 主播正在直播则补推一条开播通知;
 * WebUI 不传该选项, 保持不主动发 QQ 消息。
 */
export async function addLiveMonitors(
    request: AddMonitorRequest,
    options: AddLiveMonitorOptions = {},
): Promise<MonitorTargetResult[]> {
    const uid = String(request.uid ?? '').trim();
    if (!isMonitorUid(uid)) {
        return [invalidResult('主播 UID 必须是数字')];
    }

    const targets = dedupeTargets(
        (request.targets ?? [])
            .map(parseMonitorTarget)
            .filter(
                (target): target is MonitorTargetInput => !!target,
            ),
    );
    if (targets.length === 0) {
        return [invalidResult('请至少选择一个有效推送会话')];
    }

    const monitorStore = BiliLiveMonitorStore.getInstance();
    // 先做本地判定: 必然失败的目标不该为它打上游请求
    const decisions: Decision[] = targets.map((target) => {
        if (monitorStore.has(uid, target)) {
            const uname = monitorStore.getByUid(uid)?.uname ?? '';
            return {
                target,
                done: result(
                    target,
                    false,
                    `主播「${uname || uid}」(${uid}) 已在监听列表中, 请勿重复添加`,
                    'duplicate',
                ),
            };
        }
        const current = monitorStore.listForLiveTarget(target).length;
        if (isLiveLimitReached(target, current)) {
            return {
                target,
                done: result(
                    target,
                    false,
                    liveLimitMessage(target, current),
                    'limit_reached',
                ),
            };
        }
        return { target, done: null };
    });

    const pending = decisions.filter((decision) => !decision.done);
    if (pending.length === 0) {
        return decisions.map(
            (decision) => decision.done as MonitorTargetResult,
        );
    }

    let liveInfo: RoomStatusInfo | undefined;
    try {
        const response = await api_getStatusInfoByUids([uid]);
        liveInfo = response.data?.[uid];
        if (!liveInfo) {
            pluginState.logger.error(response.code, response.message);
            return fillFailures(
                decisions,
                `未找到主播 ${uid} 的信息, 添加失败`,
                'not_found',
            );
        }
    } catch (error) {
        pluginState.logger.error(`主播 ${uid} 添加失败`, error);
        return fillFailures(
            decisions,
            `主播 ${uid} 添加失败`,
            'failed',
        );
    }

    const roomStore = BiliLiveRoomStore.getInstance();
    try {
        // 先同步房间状态作为轮询基线, 先于写入监听,
        // 避免此处触发的开播事件重复推给新目标
        const roomInfo = mapToRoomInfo(liveInfo);
        if (roomInfo) {
            roomStore.updateOrAdd(roomInfo);
        }

        for (const decision of decisions) {
            if (decision.done) continue;
            const { target } = decision;
            monitorStore.add(uid, liveInfo.uname, target);
            decision.done = result(
                target,
                true,
                `已开始监听主播「${liveInfo.uname}」(${uid})`,
            );
            if (
                options.pushStartStream &&
                liveInfo.live_status === 1 &&
                isStartStreamPushEnabled(target)
            ) {
                await pushStartStreamToTarget(
                    uid,
                    target,
                    liveInfo.uname,
                    roomStore,
                );
            }
        }
    } catch (error) {
        pluginState.logger.error(`主播 ${uid} 添加失败`, error);
        return fillFailures(
            decisions,
            `主播 ${uid} 添加失败`,
            'failed',
        );
    }

    pluginState.logger.info(
        `新增直播监听: ${uid} -> ${decisions
            .filter((decision) => decision.done?.ok)
            .map(
                (decision) =>
                    `${decision.target.type}:${decision.target.id}`,
            )
            .join(', ')}`,
    );
    return decisions.map(
        (decision) => decision.done as MonitorTargetResult,
    );
}

/** 移除单个直播目标 (同接由 store 级联关闭) */
export function removeLiveMonitor(
    uid: string,
    targetInput: MonitorTargetInput,
): MonitorTargetResult {
    const target = parseMonitorTarget(targetInput);
    if (!target) return invalidResult('无效的推送会话');

    try {
        const monitorStore = BiliLiveMonitorStore.getInstance();
        const uname = monitorStore.getByUid(uid)?.uname ?? '';
        // 移除前记录同接状态: 移除后该目标已不在记录中, 无从判断
        const hadOnline = monitorStore.hasOnlineForTarget(
            uid,
            target,
        );
        if (!monitorStore.remove(uid, target)) {
            return result(
                target,
                false,
                `未找到主播「${uname || uid}」(${uid}) 的监听信息, 移除失败`,
                'not_found',
            );
        }
        pluginState.logger.info(
            `移除直播监听: ${uid} -> ${target.type}:${target.id}`,
        );
        const cascadeNote = hadOnline
            ? '\n(该主播的同接监听已一并关闭)'
            : '';
        return result(
            target,
            true,
            `已停止监听主播「${uname || uid}」(${uid})${cascadeNote}`,
        );
    } catch (error) {
        pluginState.logger.error(`主播 ${uid} 移除监听失败`, error);
        return result(
            target,
            false,
            `主播 ${uid} 移除监听失败`,
            'failed',
        );
    }
}

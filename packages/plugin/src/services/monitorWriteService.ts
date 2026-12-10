import type {
    MonitorLimitKind,
    MonitorSessionType,
    MonitorTargetInput,
    MonitorTargetResult,
    SetLimitRequest,
    SetOnlineRequest,
} from 'shared';
import { isSuperAdmin } from '../core/admin';
import { pluginState } from '../core/state';
import { BiliLiveMonitorStore } from '../store/biliLiveMonitorStore';
import {
    getLimit,
    isLimitReached,
    LIMIT_MAX,
    LIMIT_MIN,
    removeLimit,
    setLimit,
} from './limitService';
import {
    invalidResult,
    isLimitValue,
    parseLimitKind,
    parseMonitorTarget,
    result,
} from './monitorTargets';

/** 切换单个目标的同接监听 */
export function setOnlineMonitor(
    uid: string,
    request: SetOnlineRequest,
): MonitorTargetResult {
    const target = parseMonitorTarget(request);
    if (!target) {
        return invalidResult('无效的推送会话');
    }
    if (typeof request.enabled !== 'boolean') {
        return result(
            target,
            false,
            'enabled 必须是布尔值',
            'invalid',
        );
    }

    const monitorStore = BiliLiveMonitorStore.getInstance();
    if (
        !monitorStore.has(uid, target) ||
        !monitorStore.getByUid(uid)?.to.length
    ) {
        return result(
            target,
            false,
            '请先为该会话添加直播监听',
            'not_found',
        );
    }

    if (request.enabled) {
        if (monitorStore.hasOnlineForTarget(uid, target)) {
            return result(target, true, '该会话已开启同接监听');
        }
        if (
            isLimitReached(
                'online',
                target,
                monitorStore.listForOnlineTarget(target).length,
            )
        ) {
            const limit = getLimit('online', target);
            return result(
                target,
                false,
                `同接监听已达上限 (${limit})`,
                'limit_reached',
            );
        }
        monitorStore.addOnline(uid, target);
        pluginState.logger.info(
            `WebUI 开启同接: ${uid} -> ${target.type}:${target.id}`,
        );
        return result(target, true, '已开启同接监听');
    }

    if (monitorStore.removeOnline(uid, target)) {
        pluginState.logger.info(
            `WebUI 关闭同接: ${uid} -> ${target.type}:${target.id}`,
        );
        return result(target, true, '已关闭同接监听');
    }
    return result(target, true, '该会话已处于关闭状态');
}

/** 设置单个会话的某类上限 */
export function setMonitorLimit(
    request: SetLimitRequest,
): MonitorTargetResult {
    const target = parseMonitorTarget(request);
    if (!target) {
        return invalidResult('无效的推送会话');
    }
    const kind = parseLimitKind(request.kind);
    if (!kind) {
        return result(target, false, '无效的上限类别', 'invalid');
    }
    if (!isLimitValue(request.max)) {
        return result(
            target,
            false,
            `上限必须是 ${LIMIT_MIN}~${LIMIT_MAX} 的整数`,
            'invalid',
        );
    }
    if (target.type === 'private' && isSuperAdmin(target.id)) {
        return result(
            target,
            false,
            '超级管理员私聊无上限, 无需设置',
            'unlimited',
        );
    }

    setLimit(kind, target, request.max);

    pluginState.logger.info(
        `WebUI 设置上限: ${target.type}:${target.id} ${kind}=${request.max}`,
    );
    return result(target, true, '已更新上限');
}

/** 删除单个会话的某类上限覆盖 (恢复默认) */
export function removeMonitorLimit(
    type: MonitorSessionType,
    id: string,
    kind: MonitorLimitKind,
): MonitorTargetResult {
    const target: MonitorTargetInput = { type, id };
    if (!parseMonitorTarget(target)) {
        return invalidResult('无效的推送会话');
    }
    removeLimit(kind, target);

    pluginState.logger.info(
        `WebUI 恢复默认上限: ${type}:${id} ${kind}`,
    );
    return result(target, true, '已恢复默认上限');
}

/** 上限常量 (供路由校验复用) */
export const MONITOR_LIMIT_RANGE = {
    min: LIMIT_MIN,
    max: LIMIT_MAX,
} as const;

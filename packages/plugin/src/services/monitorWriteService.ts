import type {
    MonitorLimitKind,
    MonitorSessionType,
    MonitorTargetInput,
    MonitorTargetResult,
    MonitorWriteCode,
    SetLimitRequest,
    SetOnlineRequest,
} from 'shared';
import { isSuperAdmin } from '../core/admin';
import { pluginState } from '../core/state';
import { BiliLiveMonitorStore } from '../store/biliLiveMonitorStore';
import {
    removeCollectionLimit,
    setCollectionLimit,
} from './collection/limitService';
import { removeDynLimit, setDynLimit } from './dyn/limitService';
import {
    MAX_LIMIT as LIVE_MAX_LIMIT,
    MIN_LIMIT as LIVE_MIN_LIMIT,
    removeLiveLimit,
    setLiveLimit,
} from './live/limitService';
import {
    getOnlineLimit,
    isOnlineLimitReached,
    removeOnlineLimit,
    setOnlineLimit,
} from './live/onlineLimitService';

const MIN_LIMIT = 0;
const MAX_LIMIT = 50;

const SESSION_TYPES: MonitorSessionType[] = ['private', 'group'];
const LIMIT_KINDS: MonitorLimitKind[] = [
    'live',
    'online',
    'dyn',
    'collection',
];

function isNumericId(value: unknown): value is string {
    return typeof value === 'string' && /^\d+$/.test(value);
}

/** 主播 UID 是否合法 */
export function isMonitorUid(value: unknown): value is string {
    return isNumericId(value);
}

/** 校验并规范化目标输入 */
export function parseMonitorTarget(
    value: unknown,
): MonitorTargetInput | null {
    if (!value || typeof value !== 'object') return null;
    const { type, id } = value as {
        type?: unknown;
        id?: unknown;
    };
    if (!SESSION_TYPES.includes(type as MonitorSessionType)) {
        return null;
    }
    if (!isNumericId(id)) return null;
    return { type: type as MonitorSessionType, id };
}

/** 校验上限类别 */
export function parseLimitKind(
    value: unknown,
): MonitorLimitKind | null {
    return LIMIT_KINDS.includes(value as MonitorLimitKind)
        ? (value as MonitorLimitKind)
        : null;
}

/** 上限值是否合法 (整数 0~50) */
export function isLimitValue(value: unknown): value is number {
    return (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= MIN_LIMIT &&
        value <= MAX_LIMIT
    );
}

export function result(
    target: MonitorTargetInput,
    ok: boolean,
    message: string,
    code?: MonitorWriteCode,
): MonitorTargetResult {
    return {
        type: target.type,
        id: target.id,
        ok,
        ...(code ? { code } : {}),
        message,
    };
}

export function invalidResult(message: string): MonitorTargetResult {
    return {
        type: 'group',
        id: '',
        ok: false,
        code: 'invalid',
        message,
    };
}

export function dedupeTargets(
    targets: MonitorTargetInput[],
): MonitorTargetInput[] {
    const seen = new Set<string>();
    const out: MonitorTargetInput[] = [];
    for (const target of targets) {
        const key = `${target.type}:${target.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(target);
    }
    return out;
}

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
            isOnlineLimitReached(
                target,
                monitorStore.listForOnlineTarget(target).length,
            )
        ) {
            const limit = getOnlineLimit(target);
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
            `上限必须是 ${MIN_LIMIT}~${MAX_LIMIT} 的整数`,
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

    if (kind === 'live')
        setLiveLimit(target.id, target.type, request.max);
    else if (kind === 'online')
        setOnlineLimit(target.id, target.type, request.max);
    else if (kind === 'collection')
        setCollectionLimit(target.id, target.type, request.max);
    else setDynLimit(target.id, target.type, request.max);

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
    if (kind === 'live') removeLiveLimit(id, type);
    else if (kind === 'online') removeOnlineLimit(id, type);
    else if (kind === 'collection') removeCollectionLimit(id, type);
    else removeDynLimit(id, type);

    pluginState.logger.info(
        `WebUI 恢复默认上限: ${type}:${id} ${kind}`,
    );
    return result(target, true, '已恢复默认上限');
}

/** 上限常量 (供路由校验复用) */
export const MONITOR_LIMIT_RANGE = {
    min: Math.min(MIN_LIMIT, LIVE_MIN_LIMIT),
    max: Math.max(MAX_LIMIT, LIVE_MAX_LIMIT),
} as const;

/**
 * 会话上限服务 (四类上限的唯一入口)
 *
 * 四类上限同存于 bilibiliLimits.json, 只在默认值与计数口径上分别;
 * 显式值 (含 0) 优先, 缺省回落该 kind 的默认值。超级管理员本人的
 * 私聊无上限。各调用点不得自行回落默认值。
 */

import type {
    LimitDefaults,
    MonitorLimitKind,
    MonitorSessionType,
} from 'shared';
import { isSuperAdmin } from '../core/admin';
import { BiliLimitStore } from '../store/biliLimitStore';

/** 上限类别 (顺序即展示与校验顺序) */
export const LIMIT_KINDS: MonitorLimitKind[] = [
    'live',
    'online',
    'dyn',
    'collection',
];

/** 上限允许设置的最小值 (0 表示禁止新增订阅) */
export const LIMIT_MIN = 0;
/** 上限允许设置的最大值 */
export const LIMIT_MAX = 50;

/** 各类别、各会话类型的默认上限 */
export const LIMIT_DEFAULTS: LimitDefaults = {
    live: { private: 1, group: 5 },
    online: { private: 0, group: 1 },
    dyn: { private: 0, group: 1 },
    collection: { private: 0, group: 1 },
};

/** 会话标识 (与会话型 store 的 toInfo 同形) */
export interface LimitTarget {
    id: string;
    type: MonitorSessionType;
}

/** 供上限查看指令展示的单条自定义上限 */
export interface LimitEntry extends LimitTarget {
    max: number;
}

/**
 * 获取指定会话某类上限的有效值
 * - 超级管理员本人的私聊无上限 (Infinity)
 * - 其余会话优先取显式设置值, 缺省时取默认上限
 */
export function getLimit(
    kind: MonitorLimitKind,
    target: LimitTarget,
): number {
    if (target.type === 'private' && isSuperAdmin(target.id)) {
        return Infinity;
    }
    const explicit = BiliLimitStore.getInstance().getLimit(
        target.id,
        target.type,
        kind,
    );
    return explicit ?? LIMIT_DEFAULTS[kind][target.type];
}

/** 判断当前数量是否已达该会话的该类上限 */
export function isLimitReached(
    kind: MonitorLimitKind,
    target: LimitTarget,
    currentCount: number,
): boolean {
    return currentCount >= getLimit(kind, target);
}

/**
 * 设置指定会话某类上限 (0~50, 由调用方保证范围合法)
 * 显式写入, 即使值等于当前默认值。
 */
export function setLimit(
    kind: MonitorLimitKind,
    target: LimitTarget,
    max: number,
): void {
    BiliLimitStore.getInstance().setLimit(
        target.id,
        target.type,
        kind,
        max,
    );
}

/** 删除指定会话某类上限的覆盖 (恢复默认) */
export function removeLimit(
    kind: MonitorLimitKind,
    target: LimitTarget,
): void {
    BiliLimitStore.getInstance().removeLimit(
        target.id,
        target.type,
        kind,
    );
}

/** 列出显式设置过该类上限的会话 (供上限查看指令展示) */
export function listLimits(kind: MonitorLimitKind): LimitEntry[] {
    return BiliLimitStore.getInstance()
        .getAll()
        .filter((item) => typeof item.limits[kind] === 'number')
        .map((item) => ({
            id: item.id,
            type: item.type,
            max: item.limits[kind] as number,
        }));
}

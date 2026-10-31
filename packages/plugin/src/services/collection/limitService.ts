/**
 * 合集视频监听上限服务
 *
 * 与动态/直播上限同范式, 存于 bilibiliLimits.json 的 `collection` kind
 * (默认值不同): 群聊默认 1, 私聊默认 0；超级管理员本人的私聊无上限。
 *
 * 计数单位是「该会话的合集监听记录数」(一条记录可挂多个目标),
 * 与动态上限同构 (design D10)。
 */

import { isSuperAdmin } from '../../core/admin';
import type { BiliCollectionMonitorToInfo } from '../../store/biliCollectionMonitorStore';
import { BiliLimitStore } from '../../store/biliLimitStore';

/** 上限允许设置的最小值 (0 表示禁止新增订阅) */
export const MIN_COLLECTION_LIMIT = 0;
/** 上限允许设置的最大值 */
export const MAX_COLLECTION_LIMIT = 50;
/** 私聊默认合集监听上限 */
export const DEFAULT_COLLECTION_PRIVATE_LIMIT = 0;
/** 群聊默认合集监听上限 */
export const DEFAULT_COLLECTION_GROUP_LIMIT = 1;

/** 供上限查看指令展示的单条自定义上限 */
export interface CollectionLimitEntry {
    id: string;
    type: 'private' | 'group';
    max: number;
}

/**
 * 获取指定会话的合集监听上限
 * - 超级管理员本人的私聊无上限 (返回 Infinity)
 * - 其余会话优先取显式设置值, 未设置时取默认上限
 */
export function getCollectionLimit(
    toInfo: BiliCollectionMonitorToInfo,
): number {
    if (toInfo.type === 'private' && isSuperAdmin(toInfo.id)) {
        return Infinity;
    }
    const explicit = BiliLimitStore.getInstance().getLimit(
        toInfo.id,
        toInfo.type,
        'collection',
    );
    return (
        explicit ??
        (toInfo.type === 'group'
            ? DEFAULT_COLLECTION_GROUP_LIMIT
            : DEFAULT_COLLECTION_PRIVATE_LIMIT)
    );
}

/** 判断合集订阅是否达到上限 */
export function isCollectionLimitReached(
    toInfo: BiliCollectionMonitorToInfo,
    currentCount: number,
): boolean {
    return currentCount >= getCollectionLimit(toInfo);
}

/**
 * 设置指定会话的合集监听上限 (0~50, 由调用方保证范围合法)
 * 显式写入, 即使值等于当前全局默认。
 */
export function setCollectionLimit(
    id: string,
    type: 'private' | 'group',
    max: number,
): void {
    BiliLimitStore.getInstance().setLimit(
        id,
        type,
        'collection',
        max,
    );
}

/** 删除指定会话的合集上限覆盖 (恢复默认) */
export function removeCollectionLimit(
    id: string,
    type: 'private' | 'group',
): void {
    BiliLimitStore.getInstance().removeLimit(id, type, 'collection');
}

/** 列出显式设置过合集上限的会话 (供上限查看指令展示) */
export function listCollectionLimits(): CollectionLimitEntry[] {
    return BiliLimitStore.getInstance()
        .getAll()
        .filter((item) => typeof item.limits.collection === 'number')
        .map((item) => ({
            id: item.id,
            type: item.type,
            max: item.limits.collection as number,
        }));
}

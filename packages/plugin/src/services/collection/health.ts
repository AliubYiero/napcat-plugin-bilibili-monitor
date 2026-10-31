/**
 * 合集监听的运行期健康状态与失败退避
 *
 * 只存内存: 与动态健康快照同范式 (重启后从头积累), 不落盘、不进配置。
 * 一条记录连续失败到阈值后进入指数冷却, 冷却期内该记录被跳过,
 * 其它记录照常检查 (design D21)。
 */

import type {
    CollectionKind,
    CollectionMonitorHealthView,
} from 'shared';

/** 连续失败多少次后进入冷却 */
export const COLLECTION_BACKOFF_THRESHOLD = 3;

/** 冷却时长上限: 30 分钟 */
export const COLLECTION_BACKOFF_MAX_MS = 30 * 60_000;

/** 内部状态: 时间一律用 0 表示「还没有」, 对外视图再转成 null */
export interface CollectionRuntimeState {
    lastCheckAt: number;
    lastSuccessAt: number;
    lastError: string;
    consecutiveFailures: number;
    backoffUntil: number;
}

/** 记录键: 一条监听 = (mid, kind, listId) */
export function collectionKey(
    mid: string,
    kind: CollectionKind,
    listId: string,
): string {
    return `${mid}:${kind}:${listId}`;
}

const states = new Map<string, CollectionRuntimeState>();

function emptyState(): CollectionRuntimeState {
    return {
        lastCheckAt: 0,
        lastSuccessAt: 0,
        lastError: '',
        consecutiveFailures: 0,
        backoffUntil: 0,
    };
}

/**
 * 第 `failures` 次连续失败对应的冷却时长
 *
 * `2^(failures-2)` 分钟 (第 3 次 = 2 分钟, 之后每失败一次翻倍),
 * 封顶 30 分钟。
 */
export function backoffDurationMs(failures: number): number {
    if (failures < COLLECTION_BACKOFF_THRESHOLD) return 0;
    const minutes = 2 ** (failures - 2);
    return Math.min(minutes * 60_000, COLLECTION_BACKOFF_MAX_MS);
}

/** 读一条记录的健康视图 (无记录时返回全零) */
export function getCollectionHealth(
    key: string,
): CollectionMonitorHealthView {
    const state = states.get(key) ?? emptyState();
    return {
        lastCheckAt: state.lastCheckAt || null,
        lastSuccessAt: state.lastSuccessAt || null,
        lastError: state.lastError || null,
        consecutiveFailures: state.consecutiveFailures,
        backoffUntil: state.backoffUntil || null,
    };
}

/** 该记录此刻是否在冷却中 */
export function isCollectionBackingOff(
    key: string,
    now: number = Date.now(),
): boolean {
    const state = states.get(key);
    return !!state && state.backoffUntil > now;
}

/** 冷却中记录的下次可检查时间 (无冷却返回 0) */
export function getCollectionBackoffUntil(key: string): number {
    return states.get(key)?.backoffUntil ?? 0;
}

/** 开始一轮检查 */
export function beginCollectionCheck(
    key: string,
    now: number = Date.now(),
): void {
    const state = states.get(key) ?? emptyState();
    state.lastCheckAt = now;
    states.set(key, state);
}

/** 检查成功: 失败计数归零、清冷却、清错误 */
export function markCollectionSuccess(
    key: string,
    now: number = Date.now(),
): void {
    const state = states.get(key) ?? emptyState();
    state.lastCheckAt = now;
    state.lastSuccessAt = now;
    state.lastError = '';
    state.consecutiveFailures = 0;
    state.backoffUntil = 0;
    states.set(key, state);
}

/**
 * 检查失败: 累加连续失败, 到阈值后按指数设置冷却结束时间
 *
 * @param label 已归类的原因文案 (如 `风控: 上游返回 -352`)
 */
export function markCollectionFailure(
    key: string,
    label: string,
    now: number = Date.now(),
): CollectionRuntimeState {
    const state = states.get(key) ?? emptyState();
    state.lastCheckAt = now;
    state.lastError = label;
    state.consecutiveFailures += 1;
    const backoff = backoffDurationMs(state.consecutiveFailures);
    state.backoffUntil = backoff > 0 ? now + backoff : 0;
    states.set(key, state);
    return { ...state };
}

/** 记录被移除时清掉它的健康状态 */
export function forgetCollectionHealth(key: string): void {
    states.delete(key);
}

/** 磁盘上已不存在的记录, 顺手清掉残留状态 */
export function pruneCollectionHealth(
    isValid: (key: string) => boolean,
): void {
    for (const key of [...states.keys()]) {
        if (!isValid(key)) states.delete(key);
    }
}

/** 清空 (测试与重载用) */
export function resetCollectionHealth(): void {
    states.clear();
}

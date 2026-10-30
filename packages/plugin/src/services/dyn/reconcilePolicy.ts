/**
 * 模式对账的判定策略 (纯函数, 无 store / 无 ctx 依赖)
 *
 * 对账有两个必须区分的事实:
 * - 「还没查过」: 该主播需要在本轮对账里处理;
 * - 「查过但失败了」: 已按退避策略推迟, 不能让它永久阻塞轮询 ——
 *   否则一个关注不上的 uid 会让关注流模式永远停在「对账中」, 一条都不推。
 *
 * 因此失败只记时间戳, 由 {@link isRetryDue} 决定是否到期重试。
 */

import type { DynFollowState } from 'shared';

/** 单个 uid 对账失败后的退避窗口 (ms): 窗口内的 tick 跳过它, 但其它主播照常检测 */
export const RECONCILE_RETRY_DELAY_MS = 5 * 60_000;

/** 一条监听记录的对账输入 */
export interface ReconcileCandidate {
    uid: string;
    /** 缺失 = 尚未与 B 站对账 */
    followState?: DynFollowState;
}

/** 该 uid 的对账是否已过退避窗口 (从未失败视为已到期) */
export function isRetryDue(
    failedAt: number | undefined,
    now: number,
    retryDelayMs: number = RECONCILE_RETRY_DELAY_MS,
): boolean {
    if (failedAt === undefined) return true;
    return now - failedAt >= retryDelayMs;
}

/**
 * 是否还有「待对账」的监听记录
 *
 * @param failedAt uid -> 上次失败时间
 */
export function hasPendingOwnership(
    candidates: readonly ReconcileCandidate[],
    failedAt: ReadonlyMap<string, number>,
    now: number,
    retryDelayMs: number = RECONCILE_RETRY_DELAY_MS,
): boolean {
    return candidates.some(
        (candidate) =>
            candidate.followState === undefined &&
            isRetryDue(
                failedAt.get(candidate.uid),
                now,
                retryDelayMs,
            ),
    );
}

/** 是否还留着关注归属标记 (切回逐主播模式时用于提示) */
export function hasOwnershipMarks(
    candidates: readonly ReconcileCandidate[],
): boolean {
    return candidates.some(
        (candidate) => candidate.followState !== undefined,
    );
}

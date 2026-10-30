/**
 * 模式对账的退避策略测试
 *
 * 只测纯函数: 判定「还有没有待对账的记录」。
 * 这里最重要的是「失败过的 uid 不能永久阻塞轮询」——
 * 否则一个关注不上的主播会让关注流模式永远停在「对账中」。
 */

import type { DynFollowState } from 'shared';
import { describe, expect, it } from 'vitest';
import {
    hasOwnershipMarks,
    hasPendingOwnership,
    isRetryDue,
    RECONCILE_RETRY_DELAY_MS,
    type ReconcileCandidate,
} from '../../../src/services/dyn/reconcilePolicy';

const NOW = 1_700_000_000_000;

/** 一条待对账候选 (只声明关心的字段) */
function candidate(
    uid: string,
    followState?: DynFollowState,
): ReconcileCandidate {
    return { uid, ...(followState ? { followState } : {}) };
}

/** 失败时间表 */
function failedAt(
    ...pairs: Array<[string, number]>
): Map<string, number> {
    return new Map(pairs);
}

describe('退避窗口', () => {
    it('从未失败视为已到期', () => {
        expect(isRetryDue(undefined, NOW)).toBe(true);
    });

    it('窗口内不到期, 窗口后到期', () => {
        expect(isRetryDue(NOW - 1000, NOW)).toBe(false);
        expect(isRetryDue(NOW - RECONCILE_RETRY_DELAY_MS, NOW)).toBe(
            true,
        );
        expect(
            isRetryDue(NOW - RECONCILE_RETRY_DELAY_MS - 1, NOW),
        ).toBe(true);
    });

    it('退避窗口可注入', () => {
        expect(isRetryDue(NOW - 500, NOW, 1000)).toBe(false);
        expect(isRetryDue(NOW - 1000, NOW, 1000)).toBe(true);
    });
});

describe('待对账判定', () => {
    it('未对账且从未失败 → 待对账', () => {
        expect(
            hasPendingOwnership([candidate('1')], failedAt(), NOW),
        ).toBe(true);
    });

    it('已有归属标记 → 不再待对账', () => {
        expect(
            hasPendingOwnership(
                [
                    candidate('1', 'plugin'),
                    candidate('2', 'external'),
                ],
                failedAt(),
                NOW,
            ),
        ).toBe(false);
    });

    it('失败的 uid 在退避窗口内不再阻塞', () => {
        expect(
            hasPendingOwnership(
                [candidate('1')],
                failedAt(['1', NOW - 1000]),
                NOW,
            ),
        ).toBe(false);
    });

    it('退避到期后重新待对账', () => {
        expect(
            hasPendingOwnership(
                [candidate('1')],
                failedAt(['1', NOW - RECONCILE_RETRY_DELAY_MS]),
                NOW,
            ),
        ).toBe(true);
    });

    it('多个 uid 中只要还有一个可重试就仍待对账', () => {
        expect(
            hasPendingOwnership(
                [candidate('1'), candidate('2')],
                failedAt(['1', NOW - 1000]),
                NOW,
            ),
        ).toBe(true);
    });
});

describe('归属标记', () => {
    it('任一记录带归属即为真', () => {
        expect(hasOwnershipMarks([])).toBe(false);
        expect(
            hasOwnershipMarks([candidate('1'), candidate('2')]),
        ).toBe(false);
        expect(
            hasOwnershipMarks([
                candidate('1'),
                candidate('2', 'external'),
            ]),
        ).toBe(true);
    });
});

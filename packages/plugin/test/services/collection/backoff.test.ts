/**
 * 合集监听失败退避 (内存态)
 *
 * 验收口径 (design D21): 连续失败到阈值才进冷却, 冷却按 2^n 增长封顶 30 分钟,
 * 成功一次立刻清零, 一条记录的失败不影响其它记录。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
    backoffDurationMs,
    beginCollectionCheck,
    COLLECTION_BACKOFF_MAX_MS,
    COLLECTION_BACKOFF_THRESHOLD,
    collectionKey,
    forgetCollectionHealth,
    getCollectionBackoffUntil,
    getCollectionHealth,
    isCollectionBackingOff,
    markCollectionFailure,
    markCollectionSuccess,
    pruneCollectionHealth,
    resetCollectionHealth,
} from '../../../src/services/collection/health';

const KEY = collectionKey('1', 'series', '2');
const NOW = 1_700_000_000_000;

beforeEach(() => {
    resetCollectionHealth();
});

describe('冷却时长曲线', () => {
    it('阈值以下不退避', () => {
        expect(backoffDurationMs(0)).toBe(0);
        expect(
            backoffDurationMs(COLLECTION_BACKOFF_THRESHOLD - 1),
        ).toBe(0);
    });

    it('第 3 次失败起指数增长', () => {
        expect(backoffDurationMs(3)).toBe(2 * 60_000);
        expect(backoffDurationMs(4)).toBe(4 * 60_000);
        expect(backoffDurationMs(5)).toBe(8 * 60_000);
    });

    it('封顶 30 分钟', () => {
        expect(backoffDurationMs(10)).toBe(COLLECTION_BACKOFF_MAX_MS);
        expect(backoffDurationMs(100)).toBe(
            COLLECTION_BACKOFF_MAX_MS,
        );
    });
});

describe('连续失败与恢复', () => {
    it('连续失败累积计数, 达到阈值后进入冷却', () => {
        markCollectionFailure(KEY, '网络: 请求超时', NOW);
        markCollectionFailure(KEY, '网络: 请求超时', NOW);
        expect(isCollectionBackingOff(KEY, NOW)).toBe(false);

        markCollectionFailure(KEY, '网络: 请求超时', NOW);
        expect(isCollectionBackingOff(KEY, NOW)).toBe(true);
        expect(getCollectionBackoffUntil(KEY)).toBe(NOW + 2 * 60_000);
    });

    it('冷却期内被跳过, 冷却结束后恢复', () => {
        for (let index = 0; index < 3; index += 1) {
            markCollectionFailure(KEY, '网络: 请求超时', NOW);
        }
        expect(isCollectionBackingOff(KEY, NOW + 60_000)).toBe(true);
        expect(isCollectionBackingOff(KEY, NOW + 2 * 60_000)).toBe(
            false,
        );
    });

    it('成功一次立即清零', () => {
        for (let index = 0; index < 4; index += 1) {
            markCollectionFailure(KEY, '风控: 上游返回 -352', NOW);
        }
        markCollectionSuccess(KEY, NOW + 1000);

        const health = getCollectionHealth(KEY);
        expect(health.consecutiveFailures).toBe(0);
        expect(health.backoffUntil).toBeNull();
        expect(health.lastError).toBeNull();
        expect(health.lastSuccessAt).toBe(NOW + 1000);
        expect(isCollectionBackingOff(KEY, NOW + 2000)).toBe(false);
    });

    it('一条记录退避不影响另一条', () => {
        const other = collectionKey('3', 'season', '4');
        for (let index = 0; index < 3; index += 1) {
            markCollectionFailure(KEY, '网络: 请求超时', NOW);
        }
        beginCollectionCheck(other, NOW);

        expect(isCollectionBackingOff(KEY, NOW)).toBe(true);
        expect(isCollectionBackingOff(other, NOW)).toBe(false);
    });
});

describe('视图与清理', () => {
    it('没有状态时给全空视图', () => {
        expect(getCollectionHealth(KEY)).toEqual({
            lastCheckAt: null,
            lastSuccessAt: null,
            lastError: null,
            consecutiveFailures: 0,
            backoffUntil: null,
        });
    });

    it('记录移除后清掉状态', () => {
        markCollectionFailure(KEY, '列表失效: 上游返回 147002', NOW);
        forgetCollectionHealth(KEY);
        expect(getCollectionHealth(KEY).consecutiveFailures).toBe(0);
    });

    it('磁盘上已不存在的记录被 prune 掉', () => {
        markCollectionFailure(KEY, '网络: 请求超时', NOW);
        pruneCollectionHealth(() => false);
        expect(getCollectionHealth(KEY).consecutiveFailures).toBe(0);
    });
});

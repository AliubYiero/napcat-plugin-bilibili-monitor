/**
 * 轮询轮次协议: 结局 → 健康快照 → 下一拍
 *
 * 只经公开入口 runPollRound 与 healthSnapshot 观察, 不触碰内部函数。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

import { healthSnapshot } from '../../../src/services/health/healthSnapshot';
import {
    classifyRound,
    type PollRoundOptions,
    type PollRoundOutcome,
    runPollRound,
} from '../../../src/services/health/pollRound';
import { fakeLogger } from '../../helpers/pluginState';

/** 默认下一拍延迟, 与用例里的时间断言对应 */
const DELAY = 30_000;

/** 用 live 轮次跑一次, 只覆盖本用例关心的输入 */
function run(
    work: () => Promise<PollRoundOutcome>,
    overrides: Partial<PollRoundOptions> = {},
): Promise<number | null> {
    return runPollRound({
        kind: 'live',
        work,
        nextDelayMs: () => DELAY,
        logMessage: '轮询执行出错:',
        isStopped: () => false,
        ...overrides,
    });
}

beforeEach(() => {
    healthSnapshot.reset();
    vi.clearAllMocks();
});

describe('轮询轮次协议: 五种结局', () => {
    it('ok: 刷新成功时间, 清空错误与空闲/跳过标记', async () => {
        // 先跑一轮 idle, 让上一轮留下标记与错误
        await run(async () => ({ status: 'idle' }));
        const delay = await run(async () => ({ status: 'ok' }));

        const health = healthSnapshot.getPollHealth('live');
        expect(delay).toBe(DELAY);
        expect(health).toMatchObject({
            running: false,
            lastError: null,
            idle: false,
            skippedNotLoggedIn: false,
        });
        expect(health.lastRunAt).not.toBeNull();
        expect(health.lastSuccessAt).not.toBeNull();
    });

    it('partial: joined 错误进 lastError, 成功时间照刷新', async () => {
        const delay = await run(async () => ({
            status: 'partial',
            errors: ['批次 1 失败', '批次 2 失败'],
        }));

        const health = healthSnapshot.getPollHealth('live');
        expect(delay).toBe(DELAY);
        expect(health.lastError).toBe('批次 1 失败; 批次 2 失败');
        expect(health.lastSuccessAt).not.toBeNull();
        expect(health.idle).toBe(false);
        expect(health.skippedNotLoggedIn).toBe(false);
    });

    it('idle: 记空闲标记, 无错误并刷新成功时间', async () => {
        const delay = await run(async () => ({ status: 'idle' }));

        const health = healthSnapshot.getPollHealth('live');
        expect(delay).toBe(DELAY);
        expect(health.idle).toBe(true);
        expect(health.skippedNotLoggedIn).toBe(false);
        expect(health.lastError).toBeNull();
        expect(health.lastSuccessAt).not.toBeNull();
        expect(health.running).toBe(false);
    });

    it('skipped: 记未登录标记, 无错误并刷新成功时间', async () => {
        const delay = await run(async () => ({ status: 'skipped' }));

        const health = healthSnapshot.getPollHealth('live');
        expect(delay).toBe(DELAY);
        expect(health.skippedNotLoggedIn).toBe(true);
        expect(health.idle).toBe(false);
        expect(health.lastError).toBeNull();
        expect(health.lastSuccessAt).not.toBeNull();
        expect(health.running).toBe(false);
    });

    it('failed: 只写错误, 不刷新成功时间', async () => {
        const failure = new Error('接口全部失败');
        const delay = await run(async () => ({
            status: 'failed',
            error: failure,
        }));

        const health = healthSnapshot.getPollHealth('live');
        expect(delay).toBe(DELAY);
        expect(health.lastError).toBe('接口全部失败');
        expect(health.lastSuccessAt).toBeNull();
        expect(health.running).toBe(false);
        expect(fakeLogger.error).toHaveBeenCalledWith(
            '轮询执行出错:',
            failure,
        );
    });
});

describe('轮询轮次协议: 异常与调度', () => {
    it('work 抛错视为 failed, 不向调用方抛', async () => {
        const outcome = await run(async () => {
            throw new Error('轮询网络错误');
        });

        expect(outcome).toBe(DELAY);
        expect(healthSnapshot.getPollHealth('live').lastError).toBe(
            '轮询网络错误',
        );
        expect(
            healthSnapshot.getPollHealth('live').lastSuccessAt,
        ).toBeNull();
    });

    it('未停止: nextRunAt = 本轮判定时刻 + 延迟, 并返回延迟', async () => {
        const before = Date.now();
        const delay = await run(async () => ({ status: 'ok' }), {
            nextDelayMs: () => 5_000,
        });
        const after = Date.now();

        expect(delay).toBe(5_000);
        const nextRunAt =
            healthSnapshot.getPollHealth('live').nextRunAt ?? 0;
        expect(nextRunAt).toBeGreaterThanOrEqual(before + 5_000);
        expect(nextRunAt).toBeLessThanOrEqual(after + 5_000);
    });

    it('已停止: 返回 null, 不写 nextRunAt 也不读间隔', async () => {
        healthSnapshot.stopPoll('live');
        const nextDelayMs = vi.fn(() => 5_000);
        const delay = await run(async () => ({ status: 'ok' }), {
            nextDelayMs,
            isStopped: () => true,
        });

        expect(delay).toBeNull();
        expect(nextDelayMs).not.toHaveBeenCalled();
        const health = healthSnapshot.getPollHealth('live');
        expect(health.nextRunAt).toBeNull();
        // 本轮结局照常落定, 只是不再排下一拍
        expect(health.lastSuccessAt).not.toBeNull();
        expect(health.running).toBe(false);
    });
});

describe('轮次结局归类', () => {
    it('没有失败: 全部成功', () => {
        expect(classifyRound([], 3)).toEqual({ status: 'ok' });
    });

    it('部分失败: 失败数与尝试数不等', () => {
        expect(classifyRound(['a 失败'], 3)).toEqual({
            status: 'partial',
            errors: ['a 失败'],
        });
    });

    it('全部失败: 失败数达到尝试数, 明细合并成一条错误', () => {
        expect(classifyRound(['a 失败', 'b 失败'], 2)).toEqual({
            status: 'failed',
            error: 'a 失败; b 失败',
        });
    });
});

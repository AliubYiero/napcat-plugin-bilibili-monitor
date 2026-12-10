/**
 * 轮询轮次协议
 *
 * 直播 / 动态 / 合集三个轮询服务共用同一套「开始 → 执行 → 落状态 → 排下一拍」
 * 的骨架; 各家只负责产出一轮结局, 不再各自手写 begin/complete/fail 与
 * setNextPoll 的组合。
 */

import { pluginState } from '../../core/state';
import { healthSnapshot, type PollKind } from './healthSnapshot';

/**
 * 一轮轮询的结局
 *
 * - ok: 全部成功
 * - partial: 部分失败 (仍算完成, 失败明细同时进 lastError)
 * - idle: 无监听, 本轮无事可做
 * - skipped: 未登录, 本轮未发请求
 * - failed: 全部失败 (不刷新最近成功时间)
 */
export type PollRoundOutcome =
    | { status: 'ok' }
    | { status: 'partial'; errors: string[] }
    | { status: 'idle' }
    | { status: 'skipped' }
    | { status: 'failed'; error: unknown };

/** 一轮轮询的输入 */
export interface PollRoundOptions {
    kind: PollKind;
    /** 本轮工作; 抛错视为 failed (不向调用方抛) */
    work: () => Promise<PollRoundOutcome>;
    /** 下一拍间隔 (毫秒), 轮次结束后才读取, 改配置即生效 */
    nextDelayMs: () => number;
    /** 轮次失败时的日志文案 */
    logMessage: string;
    /** 停止判据: 为真时不排下一拍 */
    isStopped: () => boolean;
}

/**
 * 执行一轮轮询
 *
 * @returns 下一拍延迟 (毫秒); 已停止时返回 null, 且不写 nextRunAt
 */
export async function runPollRound(
    options: PollRoundOptions,
): Promise<number | null> {
    const { kind, work, nextDelayMs, logMessage, isStopped } =
        options;

    healthSnapshot.beginPoll(kind);

    let outcome: PollRoundOutcome;
    try {
        outcome = await work();
    } catch (error) {
        outcome = { status: 'failed', error };
    }

    applyOutcome(kind, outcome, logMessage);

    if (isStopped()) return null;
    const delay = nextDelayMs();
    healthSnapshot.setNextPoll(kind, Date.now() + delay);
    return delay;
}

/**
 * 按失败数与尝试数归类一轮结局
 *
 * `attempted` 是本轮实际尝试的批次数 / 主播数 / 检查数。没有失败即
 * 全部成功; 失败数达到尝试数即全部失败; 其余为部分失败。
 */
export function classifyRound(
    errors: string[],
    attempted: number,
): PollRoundOutcome {
    if (errors.length === 0) return { status: 'ok' };
    if (attempted > 0 && errors.length >= attempted) {
        return { status: 'failed', error: errors.join('; ') };
    }
    return { status: 'partial', errors };
}

/** 按结局落健康快照 (只经既有方法, 不手拼字段) */
function applyOutcome(
    kind: PollKind,
    outcome: PollRoundOutcome,
    logMessage: string,
): void {
    switch (outcome.status) {
        case 'ok':
            healthSnapshot.completePoll(kind);
            return;
        case 'partial':
            healthSnapshot.completePoll(
                kind,
                outcome.errors.join('; '),
            );
            return;
        case 'idle':
            healthSnapshot.markIdle(kind);
            healthSnapshot.completePoll(kind);
            return;
        case 'skipped':
            healthSnapshot.markSkipped(kind);
            healthSnapshot.completePoll(kind);
            return;
        case 'failed':
            healthSnapshot.failPoll(kind, outcome.error);
            pluginState.logger.error(logMessage, outcome.error);
            return;
    }
}

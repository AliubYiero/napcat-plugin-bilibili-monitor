/**
 * 关注流一轮的处置判定测试
 *
 * 只测 resolveFeedRound: 由取流/分发的失败与中断信号决定本轮是否推进基线。
 * 基线是账号级游标, 推早了被跳过的动态就永久丢失 —— 这是关注流模式最贵的
 * 一类 bug, 因此把判定抽成纯函数单测。
 */
import { describe, expect, it } from 'vitest';
import {
    type FeedRoundFlags,
    resolveFeedRound,
} from '../../../src/services/dyn/feedService';

/** 默认: 一轮走完, 无失败无中断 */
function flags(patch: Partial<FeedRoundFlags> = {}): FeedRoundFlags {
    return {
        failed: false,
        aborted: false,
        distributedAborted: false,
        truncatedByPageLimit: false,
        ...patch,
    };
}

describe('resolveFeedRound', () => {
    it('正常走完一轮: 推进基线, 不标记截断', () => {
        expect(resolveFeedRound(flags())).toEqual({
            advance: true,
            limitReached: false,
        });
    });

    it('取流失败: 不推进基线', () => {
        expect(
            resolveFeedRound(flags({ failed: true })).advance,
        ).toBe(false);
    });

    it('取流中途被关停: 不推进基线', () => {
        expect(
            resolveFeedRound(flags({ aborted: true })).advance,
        ).toBe(false);
    });

    it('分发中途被中断: 不推进基线, 下轮重来', () => {
        expect(
            resolveFeedRound(flags({ distributedAborted: true }))
                .advance,
        ).toBe(false);
    });

    it('触到单轮页数上限: 推进基线并标记截断', () => {
        expect(
            resolveFeedRound(flags({ truncatedByPageLimit: true })),
        ).toEqual({ advance: true, limitReached: true });
    });

    it('截断但同时被中断: 不推进也不标记 (留给下一轮)', () => {
        expect(
            resolveFeedRound(
                flags({
                    truncatedByPageLimit: true,
                    distributedAborted: true,
                }),
            ),
        ).toEqual({ advance: false, limitReached: false });
    });
});

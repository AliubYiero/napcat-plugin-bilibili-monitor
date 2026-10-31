/**
 * 跨来源稿件去重 (内存级)
 *
 * 同一条稿件可能同时出现在动态推送与合集推送里, 只应推一次 (design D11)。
 * 重启丢失去重表最多多推一条, 因此不做持久化。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
    claimVideoPush,
    extractBvid,
    hasVideoPushed,
    rememberVideoPushed,
    resetVideoDedupe,
    VIDEO_DEDUPE_MAX,
} from '../../src/services/videoDedupe';

beforeEach(() => {
    resetVideoDedupe();
});

describe('去重表', () => {
    it('第一次认领成功, 第二次失败', () => {
        expect(claimVideoPush('1', 'BV1')).toBe(true);
        expect(claimVideoPush('1', 'BV1')).toBe(false);
        expect(hasVideoPushed('1', 'BV1')).toBe(true);
    });

    it('按 UP 分组, 不同 UP 的同名 bvid 互不影响', () => {
        rememberVideoPushed('1', 'BV1');
        expect(hasVideoPushed('2', 'BV1')).toBe(false);
    });

    it('超过容量后淘汰最早的条目', () => {
        for (let index = 0; index <= VIDEO_DEDUPE_MAX; index += 1) {
            rememberVideoPushed('1', `BV${index}`);
        }

        expect(hasVideoPushed('1', 'BV0')).toBe(false);
        expect(hasVideoPushed('1', `BV${VIDEO_DEDUPE_MAX}`)).toBe(
            true,
        );
    });

    it('批量重置后清空', () => {
        rememberVideoPushed('1', 'BV1');
        resetVideoDedupe();
        expect(hasVideoPushed('1', 'BV1')).toBe(false);
    });
});

describe('extractBvid', () => {
    it('从视频链接里取出 bvid', () => {
        expect(
            extractBvid(
                'https://www.bilibili.com/video/BV1xx411c7mD',
            ),
        ).toBe('BV1xx411c7mD');
    });

    it('带查询串也能取出', () => {
        expect(
            extractBvid(
                'https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=10',
            ),
        ).toBe('BV1xx411c7mD');
    });

    it('没有 bvid 的链接返回空串', () => {
        expect(
            extractBvid('https://www.bilibili.com/read/cv123456'),
        ).toBe('');
        expect(extractBvid(null)).toBe('');
        expect(extractBvid(undefined)).toBe('');
    });
});

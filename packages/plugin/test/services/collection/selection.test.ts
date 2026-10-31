/**
 * 合集监听新稿判定 (纯函数)
 *
 * 覆盖监听基线的三态与两种兜底:
 * - null: 静默吸收首页, 一条都不推
 * - '': 首页全部算新
 * - 有值且命中: 命中位置之前的稿件算新
 * - 有值但未命中: 按发布时间兜底
 * - 空首页: 基线保持不变
 */

import { describe, expect, it } from 'vitest';
import type { CollectionArchive } from '../../../src/api/collectionApi';
import { selectNewArchives } from '../../../src/services/collection/selection';

function archive(
    bvid: string,
    pubdate: number,
    title = bvid,
): CollectionArchive {
    return {
        bvid,
        title,
        cover: '',
        durationSeconds: 60,
        pubdate,
        view: 0,
        danmaku: null,
    };
}

/** 上游倒序: 最新在前 */
const HOME = [
    archive('BV3', 300),
    archive('BV2', 200),
    archive('BV1', 100),
];

describe('未建立基线', () => {
    it('静默吸收首页, 不推任何稿件', () => {
        const result = selectNewArchives(HOME, {
            lastSeenBvid: null,
            lastSeenAt: 0,
        });

        expect(result.fresh).toEqual([]);
        expect(result.baseline).toEqual({
            lastSeenBvid: 'BV3',
            lastSeenAt: 300,
        });
    });

    it('空首页记为空基线, 之后第一稿要推', () => {
        const result = selectNewArchives([], {
            lastSeenBvid: null,
            lastSeenAt: 0,
        });

        expect(result.fresh).toEqual([]);
        expect(result.baseline).toEqual({
            lastSeenBvid: '',
            lastSeenAt: 0,
        });
    });
});

describe('空列表基线', () => {
    it('首页全部算新, 从旧到新', () => {
        const result = selectNewArchives(HOME, {
            lastSeenBvid: '',
            lastSeenAt: 0,
        });

        expect(result.fresh.map((item) => item.bvid)).toEqual([
            'BV1',
            'BV2',
            'BV3',
        ]);
    });

    it('仍然空: 基线不变', () => {
        const baseline = { lastSeenBvid: '', lastSeenAt: 0 };
        const result = selectNewArchives([], baseline);

        expect(result.fresh).toEqual([]);
        expect(result.baseline).toEqual(baseline);
    });
});

describe('已有基线', () => {
    it('命中上次 bvid: 只推它之前的稿件', () => {
        const result = selectNewArchives(HOME, {
            lastSeenBvid: 'BV2',
            lastSeenAt: 200,
        });

        expect(result.fresh.map((item) => item.bvid)).toEqual([
            'BV3',
        ]);
        expect(result.baseline).toEqual({
            lastSeenBvid: 'BV3',
            lastSeenAt: 300,
        });
    });

    it('命中首页首条: 没有新稿', () => {
        const result = selectNewArchives(HOME, {
            lastSeenBvid: 'BV3',
            lastSeenAt: 300,
        });

        expect(result.fresh).toEqual([]);
        expect(result.baseline.lastSeenBvid).toBe('BV3');
    });

    it('未命中 (被移出列表): 按发布时间兜底, 仍然旧到新', () => {
        const result = selectNewArchives(HOME, {
            lastSeenBvid: 'BV-GONE',
            lastSeenAt: 150,
        });

        expect(result.fresh.map((item) => item.bvid)).toEqual([
            'BV2',
            'BV3',
        ]);
        expect(result.baseline.lastSeenBvid).toBe('BV3');
    });

    it('首页为空: 基线保持原值, 不丢已知 bvid', () => {
        const baseline = { lastSeenBvid: 'BV3', lastSeenAt: 300 };
        const result = selectNewArchives([], baseline);

        expect(result.fresh).toEqual([]);
        expect(result.baseline).toEqual(baseline);
    });
});

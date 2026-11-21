/**
 * 视频归属判定 (design D18b - D18g)
 *
 * 合同: 给定 UP 的 mid 与 bvid, 回答「这条稿件是否已经由某个受监听列表负责」。
 * 命中只说明「由该列表负责」; 是否让位由推送层按会话裁决, 未命中照常从动态侧推送。
 *
 * 两级判定 (D18c): 先看本地有没有该 UP 的合集监听记录, 没有就直接判未命中
 * —— 绝不能为此打接口; 有记录才发请求。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

vi.mock('../../../src/api/getVideoInfo', () => ({
    api_getVideoInfo: vi.fn(),
}));

vi.mock('../../../src/api/collectionApi', async () => {
    const actual = await vi.importActual<
        typeof import('../../../src/api/collectionApi')
    >('../../../src/api/collectionApi');
    return {
        ...actual,
        api_getSeriesArchives: vi.fn(),
    };
});

import { api_getSeriesArchives } from '../../../src/api/collectionApi';
import { api_getVideoInfo } from '../../../src/api/getVideoInfo';
import {
    getOwnershipCacheSize,
    isOwnershipCoveredForTarget,
    isVideoInMonitoredList,
    OWNERSHIP_CACHE_MAX,
    resetOwnershipCache,
} from '../../../src/services/collection/ownershipService';
import { BiliCollectionMonitorStore } from '../../../src/store/biliCollectionMonitorStore';
import {
    fakeLogger,
    resetFakeState,
} from '../../helpers/pluginState';

const store = BiliCollectionMonitorStore.getInstance();
const GROUP = { id: '100', type: 'group' } as const;
const BASELINE = { lastSeenBvid: 'BV0', lastSeenAt: 1 };

/** 一页 30 条都不含目标的系列首页 */
const FIRST_PAGE_BVIDS = Array.from(
    { length: 30 },
    (_unused, index) => `BVNO${String(index).padStart(7, '0')}`,
);

/** 记一条某个 UP 的受监听列表 */
function monitor(
    mid: string,
    kind: 'series' | 'season',
    listId: string,
): void {
    store.add({ mid, kind, listId }, '列表', GROUP, BASELINE);
}

/** 视频信息接口的成功响应 */
function videoInfo(seasonId: string | null, ownerMid = '1') {
    return {
        code: 0,
        data: {
            bvid: 'BV1',
            ownerMid,
            seasonId,
        },
    };
}

/** 系列稿件接口的一页 */
function seriesPage(bvids: string[], total = bvids.length) {
    return {
        code: 0,
        data: {
            total,
            archives: bvids.map((bvid) => ({
                bvid,
                title: bvid,
                cover: '',
                durationSeconds: 60,
                pubdate: 1,
                view: 0,
                danmaku: null,
            })),
            info: null,
        },
    };
}

beforeEach(() => {
    resetFakeState();
    store.reset();
    resetOwnershipCache();
    vi.mocked(api_getVideoInfo).mockReset();
    vi.mocked(api_getSeriesArchives).mockReset();
});

describe('本地门槛 (D18c)', () => {
    it('该 UP 没有任何合集监听时直接未命中, 不发任何请求', async () => {
        const result = await isVideoInMonitoredList('1', 'BV1');

        expect(result).toEqual({
            owned: false,
            kind: null,
            listId: null,
            mid: null,
        });
        expect(api_getVideoInfo).not.toHaveBeenCalled();
        expect(api_getSeriesArchives).not.toHaveBeenCalled();
        // 被本地门槛挡住的轮次不该产生告警噪音
        expect(fakeLogger.warn).not.toHaveBeenCalled();
    });

    it('只有别的 UP 的记录时也不发请求', async () => {
        monitor('2', 'season', '3');

        const result = await isVideoInMonitoredList('1', 'BV1');

        expect(result.owned).toBe(false);
        expect(api_getVideoInfo).not.toHaveBeenCalled();
    });
});
describe('合集归属 (D18d)', () => {
    it('稿件所属合集正被监听时命中, 只打一次视频信息接口', async () => {
        monitor('1', 'season', '300');
        vi.mocked(api_getVideoInfo).mockResolvedValue(
            videoInfo('300') as never,
        );

        const result = await isVideoInMonitoredList('1', 'BV1');

        expect(result).toEqual({
            owned: true,
            kind: 'season',
            listId: '300',
            mid: '1',
        });
        expect(api_getVideoInfo).toHaveBeenCalledTimes(1);
        expect(api_getSeriesArchives).not.toHaveBeenCalled();
    });

    it('稿件不属于任何合集时未命中', async () => {
        monitor('1', 'season', '300');
        vi.mocked(api_getVideoInfo).mockResolvedValue(
            videoInfo(null) as never,
        );

        const result = await isVideoInMonitoredList('1', 'BV1');

        expect(result.owned).toBe(false);
        expect(result.listId).toBeNull();
    });

    it('稿件在别的合集里 (未受监听) 时未命中', async () => {
        monitor('1', 'season', '300');
        vi.mocked(api_getVideoInfo).mockResolvedValue(
            videoInfo('999') as never,
        );

        expect((await isVideoInMonitoredList('1', 'BV1')).owned).toBe(
            false,
        );
    });

    it('只监听系列时不查视频信息接口', async () => {
        monitor('1', 'series', '7');
        vi.mocked(api_getSeriesArchives).mockResolvedValue(
            seriesPage(['BV1']) as never,
        );

        await isVideoInMonitoredList('1', 'BV1');

        expect(api_getVideoInfo).not.toHaveBeenCalled();
    });
});
describe('系列归属 (D18d)', () => {
    it('系列首页命中即停, 不再翻页', async () => {
        monitor('1', 'series', '7');
        vi.mocked(api_getSeriesArchives).mockResolvedValue(
            seriesPage(['BV1', 'BV2'], 60) as never,
        );

        const result = await isVideoInMonitoredList('1', 'BV1');

        expect(result).toEqual({
            owned: true,
            kind: 'series',
            listId: '7',
            mid: '1',
        });
        expect(api_getSeriesArchives).toHaveBeenCalledTimes(1);
        expect(
            vi
                .mocked(api_getSeriesArchives)
                .mock.calls[0]?.slice(0, 3),
        ).toEqual(['1', '7', 1]);
    });

    it('首页未命中时翻到第二页命中', async () => {
        monitor('1', 'series', '7');
        vi.mocked(api_getSeriesArchives)
            .mockResolvedValueOnce(
                seriesPage(FIRST_PAGE_BVIDS, 60) as never,
            )
            .mockResolvedValueOnce(seriesPage(['BV1'], 60) as never);

        const result = await isVideoInMonitoredList('1', 'BV1');

        expect(result.owned).toBe(true);
        expect(api_getSeriesArchives).toHaveBeenCalledTimes(2);
        expect(
            vi.mocked(api_getSeriesArchives).mock.calls[1]?.[2],
        ).toBe(2);
    });

    it('翻完整个系列仍未命中时判未命中', async () => {
        monitor('1', 'series', '7');
        vi.mocked(api_getSeriesArchives)
            .mockResolvedValueOnce(
                seriesPage(FIRST_PAGE_BVIDS, 31) as never,
            )
            .mockResolvedValueOnce(seriesPage(['BV9'], 31) as never);

        const result = await isVideoInMonitoredList('1', 'BV1');

        expect(result.owned).toBe(false);
        expect(api_getSeriesArchives).toHaveBeenCalledTimes(2);
    });

    it('空系列 (已失效) 安全地判未命中', async () => {
        monitor('1', 'series', '7');
        vi.mocked(api_getSeriesArchives).mockResolvedValue(
            seriesPage([], 0) as never,
        );

        expect((await isVideoInMonitoredList('1', 'BV1')).owned).toBe(
            false,
        );
        expect(api_getSeriesArchives).toHaveBeenCalledTimes(1);
    });

    it('多个受监听系列逐个枚举, 命中即停', async () => {
        monitor('1', 'series', '7');
        monitor('1', 'series', '8');
        vi.mocked(api_getSeriesArchives)
            .mockResolvedValueOnce(seriesPage(['BV9'], 1) as never)
            .mockResolvedValueOnce(seriesPage(['BV1'], 1) as never);

        const result = await isVideoInMonitoredList('1', 'BV1');

        expect(result.listId).toBe('8');
        expect(api_getSeriesArchives).toHaveBeenCalledTimes(2);
    });
});
describe('查询失败按未命中处理 (D18f)', () => {
    it('视频信息接口非 0 时判未命中并告警', async () => {
        monitor('1', 'season', '300');
        vi.mocked(api_getVideoInfo).mockResolvedValue({
            code: -404,
            message: '啥都木有',
        } as never);

        const result = await isVideoInMonitoredList('1', 'BV1');

        expect(result.owned).toBe(false);
        expect(fakeLogger.warn).toHaveBeenCalledWith(
            expect.stringContaining('归属判定'),
        );
        expect(fakeLogger.warn).toHaveBeenCalledWith(
            expect.stringContaining('code=-404'),
        );
    });

    it('视频信息接口抛错时判未命中并告警, 不让异常外溢', async () => {
        monitor('1', 'season', '300');
        vi.mocked(api_getVideoInfo).mockRejectedValue(
            new Error('网络错误'),
        );

        const result = await isVideoInMonitoredList('1', 'BV1');

        expect(result.owned).toBe(false);
        expect(fakeLogger.warn).toHaveBeenCalled();
    });

    it('系列稿件接口抛错时判未命中并告警', async () => {
        monitor('1', 'series', '7');
        vi.mocked(api_getSeriesArchives).mockRejectedValue(
            new Error('风控'),
        );

        const result = await isVideoInMonitoredList('1', 'BV1');

        expect(result.owned).toBe(false);
        expect(fakeLogger.warn).toHaveBeenCalled();
    });

    it('单个系列失效不影响其它系列判定', async () => {
        monitor('1', 'series', '7');
        monitor('1', 'series', '8');
        vi.mocked(api_getSeriesArchives)
            .mockResolvedValueOnce({ code: 147002 } as never)
            .mockResolvedValueOnce(seriesPage(['BV1']) as never);

        const result = await isVideoInMonitoredList('1', 'BV1');

        expect(result).toEqual({
            owned: true,
            kind: 'series',
            listId: '8',
            mid: '1',
        });
    });
});

describe('判定缓存 (D18e)', () => {
    it('同一 bvid 第二次判定不再请求上游', async () => {
        monitor('1', 'season', '300');
        vi.mocked(api_getVideoInfo).mockResolvedValue(
            videoInfo('300') as never,
        );

        await isVideoInMonitoredList('1', 'BV1');
        const second = await isVideoInMonitoredList('1', 'BV1');

        expect(second.owned).toBe(true);
        expect(api_getVideoInfo).toHaveBeenCalledTimes(1);
    });

    it('未命中也会被缓存', async () => {
        monitor('1', 'series', '7');
        vi.mocked(api_getSeriesArchives).mockResolvedValue(
            seriesPage(['BV9']) as never,
        );

        await isVideoInMonitoredList('1', 'BV1');
        await isVideoInMonitoredList('1', 'BV1');

        expect(api_getSeriesArchives).toHaveBeenCalledTimes(1);
    });

    it('请求失败的结果不入缓存, 下一轮重新问', async () => {
        monitor('1', 'season', '300');
        vi.mocked(api_getVideoInfo)
            .mockRejectedValueOnce(new Error('网络错误'))
            .mockResolvedValueOnce(videoInfo('300') as never);

        expect((await isVideoInMonitoredList('1', 'BV1')).owned).toBe(
            false,
        );
        const retried = await isVideoInMonitoredList('1', 'BV1');

        expect(retried.owned).toBe(true);
        expect(api_getVideoInfo).toHaveBeenCalledTimes(2);
    });

    it('缓存上限为 200, 超出后淘汰最早的条目', async () => {
        monitor('1', 'season', '300');
        vi.mocked(api_getVideoInfo).mockResolvedValue(
            videoInfo(null) as never,
        );

        for (let index = 0; index < OWNERSHIP_CACHE_MAX; index += 1) {
            await isVideoInMonitoredList(
                '1',
                `BV${String(index).padStart(10, '0')}`,
            );
        }
        expect(getOwnershipCacheSize()).toBe(OWNERSHIP_CACHE_MAX);

        await isVideoInMonitoredList('1', 'BVNEW0000000');
        expect(getOwnershipCacheSize()).toBe(OWNERSHIP_CACHE_MAX);
    });

    it('系列请求失败的结果也不入缓存', async () => {
        monitor('1', 'series', '7');
        vi.mocked(api_getSeriesArchives)
            .mockRejectedValueOnce(new Error('风控'))
            .mockResolvedValueOnce(seriesPage(['BV1']) as never);

        expect((await isVideoInMonitoredList('1', 'BV1')).owned).toBe(
            false,
        );
        const retried = await isVideoInMonitoredList('1', 'BV1');

        expect(retried.owned).toBe(true);
        expect(api_getSeriesArchives).toHaveBeenCalledTimes(2);
    });

    it('mid 不同时不共用缓存条目', async () => {
        monitor('1', 'season', '300');
        monitor('2', 'season', '300');
        vi.mocked(api_getVideoInfo).mockResolvedValue(
            videoInfo('300') as never,
        );

        await isVideoInMonitoredList('1', 'BV1');
        await isVideoInMonitoredList('2', 'BV1');

        expect(api_getVideoInfo).toHaveBeenCalledTimes(2);
    });
});

describe('UGC_SEASON 的 mid 不可信 (D18c)', () => {
    /** UGC_SEASON 动态里 module_author.mid 真实取到的是稿件 aid */
    const AID = '117649438938526';

    it('没有任何合集监听记录时仍然零请求', async () => {
        const result = await isVideoInMonitoredList(AID, 'BV1', {
            authorMidTrusted: false,
        });

        expect(result.owned).toBe(false);
        expect(api_getVideoInfo).not.toHaveBeenCalled();
        expect(api_getSeriesArchives).not.toHaveBeenCalled();
    });

    it('用 view 换出 owner.mid 后按真实 UP 判定合集', async () => {
        monitor('1', 'season', '300');
        vi.mocked(api_getVideoInfo).mockResolvedValue(
            videoInfo('300', '1') as never,
        );

        const result = await isVideoInMonitoredList(AID, 'BV1', {
            authorMidTrusted: false,
        });

        expect(result).toEqual({
            owned: true,
            kind: 'season',
            listId: '300',
            mid: '1',
        });
        expect(api_getVideoInfo).toHaveBeenCalledTimes(1);
        expect(api_getSeriesArchives).not.toHaveBeenCalled();
    });

    it('换出的 owner.mid 也用来枚举系列', async () => {
        monitor('1', 'series', '7');
        vi.mocked(api_getVideoInfo).mockResolvedValue(
            videoInfo(null, '1') as never,
        );
        vi.mocked(api_getSeriesArchives).mockResolvedValue(
            seriesPage(['BV1']) as never,
        );

        const result = await isVideoInMonitoredList(AID, 'BV1', {
            authorMidTrusted: false,
        });

        expect(result).toEqual({
            owned: true,
            kind: 'series',
            listId: '7',
            mid: '1',
        });
        // 枚举必须拿 UP 的 mid, 不能拿动态里那个 aid
        expect(
            vi.mocked(api_getSeriesArchives).mock.calls[0]?.[0],
        ).toBe('1');
    });

    it('换出的 UP 名下没有任何监听时未命中', async () => {
        monitor('1', 'season', '300');
        vi.mocked(api_getVideoInfo).mockResolvedValue(
            videoInfo('300', '2') as never,
        );

        const result = await isVideoInMonitoredList(AID, 'BV1', {
            authorMidTrusted: false,
        });

        expect(result.owned).toBe(false);
        expect(api_getSeriesArchives).not.toHaveBeenCalled();
    });

    it('view 失败时按未命中处理, 不枚举系列也不缓存', async () => {
        monitor('1', 'season', '300');
        vi.mocked(api_getVideoInfo).mockRejectedValue(
            new Error('网络错误'),
        );

        expect(
            (
                await isVideoInMonitoredList(AID, 'BV1', {
                    authorMidTrusted: false,
                })
            ).owned,
        ).toBe(false);
        expect(fakeLogger.warn).toHaveBeenCalled();
        expect(api_getSeriesArchives).not.toHaveBeenCalled();

        // 失败不留缓存: 再问一次仍要走 view
        await isVideoInMonitoredList(AID, 'BV1', {
            authorMidTrusted: false,
        });
        expect(api_getVideoInfo).toHaveBeenCalledTimes(2);
    });

    it('view 没带回作者 mid 时按未命中处理', async () => {
        monitor('1', 'season', '300');
        vi.mocked(api_getVideoInfo).mockResolvedValue({
            code: 0,
            data: { ...videoInfo(null, '1').data, ownerMid: '' },
        } as never);

        const result = await isVideoInMonitoredList(AID, 'BV1', {
            authorMidTrusted: false,
        });

        expect(result.owned).toBe(false);
        expect(fakeLogger.warn).toHaveBeenCalledWith(
            expect.stringContaining('没有作者 mid'),
        );
    });
});

describe('逐目标让位判据 (D18b)', () => {
    const HIT = {
        owned: true as const,
        kind: 'season' as const,
        listId: '300',
        mid: '1',
    };

    it('只有监听了命中列表的会话才被覆盖', () => {
        monitor('1', 'season', '300');

        expect(isOwnershipCoveredForTarget(HIT, GROUP)).toBe(true);
        expect(
            isOwnershipCoveredForTarget(HIT, {
                id: '200',
                type: 'group',
            }),
        ).toBe(false);
        // 同 id 但会话类型不同也不算同一个接收方
        expect(
            isOwnershipCoveredForTarget(HIT, {
                id: '100',
                type: 'private',
            }),
        ).toBe(false);
    });

    it('未命中、缺 mid 或记录已不在时都不覆盖', () => {
        expect(
            isOwnershipCoveredForTarget(
                { owned: false, kind: null, listId: null, mid: null },
                GROUP,
            ),
        ).toBe(false);
        // store 里没有这条记录: 宁可多推一条, 也不静默丢
        expect(isOwnershipCoveredForTarget(HIT, GROUP)).toBe(false);
    });
});

/**
 * 合集监听写入核心 (指令与 WebUI 共用)
 *
 * 这里钉住的是「顺序」与「结果码」: 未登录 / 列表不存在 / 不属于该 UP /
 * 重复 / 超上限 / 成功, 两侧呈现只做翻译, 判定不许分叉 (design D5)。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

vi.mock('../../../src/store/biliCookieStore', () => ({
    BiliCookieStore: {
        getInstance: () => ({
            has: () => cookieState.has,
            isExpired: () => cookieState.expired,
            markExpired: () => {
                cookieState.expired = true;
            },
        }),
    },
}));

const cookieState = { has: true, expired: false };

vi.mock('../../../src/api/collectionApi', async () => {
    const actual = await vi.importActual<
        typeof import('../../../src/api/collectionApi')
    >('../../../src/api/collectionApi');
    return {
        ...actual,
        api_getSeriesInfo: vi.fn(),
        api_getSeriesArchives: vi.fn(),
        api_getSeasonArchives: vi.fn(),
    };
});

vi.mock('../../../src/api/getUserCard', () => ({
    api_getUserCard: vi.fn(),
}));

import {
    api_getSeasonArchives,
    api_getSeriesArchives,
    api_getSeriesInfo,
} from '../../../src/api/collectionApi';
import { api_getUserCard } from '../../../src/api/getUserCard';
import {
    addCollectionMonitors,
    removeCollectionMonitor,
} from '../../../src/services/collection/writeService';
import { BiliCollectionMonitorStore } from '../../../src/store/biliCollectionMonitorStore';
import { BiliLimitStore } from '../../../src/store/biliLimitStore';
import { resetFakeState } from '../../helpers/pluginState';

const GROUP = { id: '100', type: 'group' } as const;
const GROUP2 = { id: '101', type: 'group' } as const;
const store = BiliCollectionMonitorStore.getInstance();
const limitStore = BiliLimitStore.getInstance();

const SERIES_INFO = {
    code: 0,
    data: {
        info: {
            mid: '1',
            kind: 'series' as const,
            listId: '2',
            name: '直播回放',
            total: 2,
        },
    },
};
const SERIES_ARCHIVES = {
    code: 0,
    data: {
        total: 2,
        archives: [
            {
                bvid: 'BV2',
                title: '第二集',
                cover: '',
                durationSeconds: 60,
                pubdate: 200,
                view: 10,
                danmaku: null,
            },
        ],
        info: null,
    },
};
const SEASON_ARCHIVES = {
    code: 0,
    data: {
        total: 1,
        archives: [
            {
                bvid: 'BV3',
                title: '合集首条',
                cover: '',
                durationSeconds: 60,
                pubdate: 300,
                view: 1,
                danmaku: 2,
            },
        ],
        info: {
            mid: '1',
            kind: 'season' as const,
            listId: '3',
            name: '合集A',
            total: 1,
        },
    },
};

/** 默认的 UP 用户卡片响应 */
const USER_CARD = {
    code: 0,
    data: {
        mid: '1',
        name: '小栞',
        avatar: 'https://i0.hdslb.com/bfs/face/a.jpg',
    },
};

beforeEach(() => {
    resetFakeState();
    store.reset();
    limitStore.reset();
    cookieState.has = true;
    cookieState.expired = false;
    vi.mocked(api_getSeriesInfo).mockReset();
    vi.mocked(api_getSeriesArchives).mockReset();
    vi.mocked(api_getSeasonArchives).mockReset();
    vi.mocked(api_getUserCard).mockReset();
    vi.mocked(api_getUserCard).mockResolvedValue(USER_CARD as never);
});

describe('成功路径', () => {
    it('uid + 列表 id 绑定系列, 并建立静默基线', async () => {
        vi.mocked(api_getSeriesInfo).mockResolvedValue(
            SERIES_INFO as never,
        );
        vi.mocked(api_getSeriesArchives).mockResolvedValue(
            SERIES_ARCHIVES as never,
        );

        const results = await addCollectionMonitors({
            uid: '1',
            listId: '2',
            kind: 'series',
            targets: [GROUP],
        });

        expect(results).toEqual([
            {
                type: 'group',
                id: '100',
                ok: true,
                message: '已开始监听系列「直播回放」',
                code: undefined,
            },
        ]);
        expect(store.find('1', 'series', '2')).toMatchObject({
            name: '直播回放',
            lastSeenBvid: 'BV2',
            lastSeenAt: 200,
        });
    });

    it('省略类型时先系列后合集自动探测', async () => {
        vi.mocked(api_getSeriesInfo).mockResolvedValue({
            code: 147002,
            message: '视频列表已失效',
        } as never);
        vi.mocked(api_getSeasonArchives).mockResolvedValue(
            SEASON_ARCHIVES as never,
        );

        const results = await addCollectionMonitors({
            uid: '1',
            listId: '3',
            targets: [GROUP],
        });

        expect(results[0]?.ok).toBe(true);
        expect(store.find('1', 'season', '3')?.name).toBe('合集A');
    });

    it('一参链接即可绑定', async () => {
        vi.mocked(api_getSeasonArchives).mockResolvedValue(
            SEASON_ARCHIVES as never,
        );

        const results = await addCollectionMonitors({
            link: 'https://space.bilibili.com/1/channel/collectiondetail?sid=3',
            targets: [GROUP],
        });

        expect(results[0]?.ok).toBe(true);
    });

    it('空列表记空基线, 之后的稿件都能推', async () => {
        vi.mocked(api_getSeriesInfo).mockResolvedValue({
            code: 0,
            data: {
                info: {
                    mid: '1',
                    kind: 'series',
                    listId: '2',
                    name: '空系列',
                    total: 0,
                },
            },
        } as never);
        vi.mocked(api_getSeriesArchives).mockResolvedValue({
            code: 0,
            data: { total: 0, archives: [], info: null },
        } as never);

        await addCollectionMonitors({
            uid: '1',
            listId: '2',
            kind: 'series',
            targets: [GROUP],
        });

        expect(store.find('1', 'series', '2')).toMatchObject({
            lastSeenBvid: '',
            lastSeenAt: 0,
        });
    });
});

describe('UP 身份 (名字 + 头像)', () => {
    /** 让系列探测成功 */
    function mockSeries() {
        vi.mocked(api_getSeriesInfo).mockResolvedValue(
            SERIES_INFO as never,
        );
        vi.mocked(api_getSeriesArchives).mockResolvedValue(
            SERIES_ARCHIVES as never,
        );
    }

    it('加监听时抓一次用户卡片并随记录落盘', async () => {
        mockSeries();

        await addCollectionMonitors({
            uid: '1',
            listId: '2',
            kind: 'series',
            targets: [GROUP],
        });

        expect(api_getUserCard).toHaveBeenCalledTimes(1);
        expect(api_getUserCard).toHaveBeenCalledWith('1');
        expect(store.find('1', 'series', '2')).toMatchObject({
            uname: '小栞',
            avatar: 'https://i0.hdslb.com/bfs/face/a.jpg',
        });
    });

    it('返回码非 0 时记空串, 添加照常成功', async () => {
        mockSeries();
        vi.mocked(api_getUserCard).mockResolvedValue({
            code: -404,
            message: '啥都木有',
        } as never);

        const results = await addCollectionMonitors({
            uid: '1',
            listId: '2',
            kind: 'series',
            targets: [GROUP],
        });

        expect(results[0]?.ok).toBe(true);
        expect(store.find('1', 'series', '2')).toMatchObject({
            uname: '',
            avatar: '',
        });
    });

    it('请求抛错时记空串, 添加照常成功', async () => {
        mockSeries();
        vi.mocked(api_getUserCard).mockRejectedValue(
            new Error('network down'),
        );

        const results = await addCollectionMonitors({
            uid: '1',
            listId: '2',
            kind: 'series',
            targets: [GROUP],
        });

        expect(results[0]?.ok).toBe(true);
        expect(store.find('1', 'series', '2')).toMatchObject({
            uname: '',
            avatar: '',
        });
    });

    it('已有记录带身份时同一个会话重复添加不再请求', async () => {
        store.add(
            { mid: '1', kind: 'series', listId: '2' },
            '直播回放',
            GROUP,
            { lastSeenBvid: 'BV1', lastSeenAt: 100 },
            {
                uname: '小栞',
                avatar: 'https://i0.hdslb.com/bfs/face/a.jpg',
            },
        );
        mockSeries();

        const results = await addCollectionMonitors({
            uid: '1',
            listId: '2',
            kind: 'series',
            targets: [GROUP],
        });

        expect(results[0]?.code).toBe('duplicate');
        expect(api_getUserCard).not.toHaveBeenCalled();
    });

    it('已有记录带身份时新增另一个群会话也不重复请求', async () => {
        store.add(
            { mid: '1', kind: 'series', listId: '2' },
            '直播回放',
            GROUP,
            { lastSeenBvid: 'BV1', lastSeenAt: 100 },
            {
                uname: '小栞',
                avatar: 'https://i0.hdslb.com/bfs/face/a.jpg',
            },
        );
        mockSeries();

        const results = await addCollectionMonitors({
            uid: '1',
            listId: '2',
            kind: 'series',
            targets: [GROUP2],
        });

        expect(results[0]?.ok).toBe(true);
        expect(api_getUserCard).not.toHaveBeenCalled();
        expect(store.find('1', 'series', '2')?.to).toEqual([
            GROUP,
            GROUP2,
        ]);
        expect(store.find('1', 'series', '2')).toMatchObject({
            uname: '小栞',
            avatar: 'https://i0.hdslb.com/bfs/face/a.jpg',
        });
    });
});

describe('失败码', () => {
    it('未登录 → login_required, 且不请求上游', async () => {
        cookieState.has = false;
        const results = await addCollectionMonitors({
            uid: '1',
            listId: '2',
            kind: 'series',
            targets: [GROUP],
        });

        expect(results[0]?.code).toBe('login_required');
        expect(api_getSeriesInfo).not.toHaveBeenCalled();
    });

    it('列表不属于该 UP → not_found', async () => {
        vi.mocked(api_getSeriesInfo).mockResolvedValue({
            code: 0,
            data: {
                info: {
                    mid: '999',
                    kind: 'series',
                    listId: '2',
                    name: '别人的',
                    total: 1,
                },
            },
        } as never);

        const results = await addCollectionMonitors({
            uid: '1',
            listId: '2',
            kind: 'series',
            targets: [GROUP],
        });

        expect(results[0]?.code).toBe('not_found');
        expect(results[0]?.message).toContain('该 UP 下没有这个列表');
    });

    it('参数非法 → invalid', async () => {
        const results = await addCollectionMonitors({
            uid: 'abc',
            listId: '2',
            targets: [GROUP],
        });

        expect(results[0]?.code).toBe('invalid');
    });

    it('重复绑定 → duplicate', async () => {
        store.add(
            { mid: '1', kind: 'series', listId: '2' },
            '直播回放',
            GROUP,
            { lastSeenBvid: 'BV1', lastSeenAt: 100 },
        );
        vi.mocked(api_getSeriesInfo).mockResolvedValue(
            SERIES_INFO as never,
        );
        vi.mocked(api_getSeriesArchives).mockResolvedValue(
            SERIES_ARCHIVES as never,
        );

        const results = await addCollectionMonitors({
            uid: '1',
            listId: '2',
            kind: 'series',
            targets: [GROUP],
        });

        expect(results[0]?.code).toBe('duplicate');
    });

    it('超过会话上限 → limit_reached', async () => {
        store.add(
            { mid: '9', kind: 'season', listId: '9' },
            '已有',
            GROUP,
            { lastSeenBvid: 'BV0', lastSeenAt: 0 },
        );
        vi.mocked(api_getSeriesInfo).mockResolvedValue(
            SERIES_INFO as never,
        );
        vi.mocked(api_getSeriesArchives).mockResolvedValue(
            SERIES_ARCHIVES as never,
        );

        const results = await addCollectionMonitors({
            uid: '1',
            listId: '2',
            kind: 'series',
            targets: [GROUP],
        });

        expect(results[0]?.code).toBe('limit_reached');
    });
});

describe('解绑', () => {
    it('只解绑指定会话的列表', () => {
        store.add(
            { mid: '1', kind: 'series', listId: '2' },
            '直播回放',
            GROUP,
            { lastSeenBvid: 'BV1', lastSeenAt: 100 },
        );

        const removed = removeCollectionMonitor(
            '1',
            'series',
            '2',
            GROUP,
        );

        expect(removed.ok).toBe(true);
        expect(store.find('1', 'series', '2')).toBeUndefined();
    });

    it('不存在的记录 → not_found', () => {
        const removed = removeCollectionMonitor(
            '1',
            'series',
            '2',
            GROUP,
        );
        expect(removed.code).toBe('not_found');
    });
});

/**
 * 合集轮询服务: 生命周期与逐条检查
 *
 * 覆盖「启动后第一轮就真的把每条记录检查一遍」这条链路 —— 记录写进磁盘
 * 但状态一直停在「等待首轮」正是这条链路断掉的外观。
 */

import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

vi.mock('../../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

const mocks = vi.hoisted(() => ({
    hasCookie: vi.fn(() => true),
    isExpired: vi.fn(() => false),
    seriesInfo: vi.fn(),
    seriesArchives: vi.fn(),
}));

vi.mock('../../../src/store/biliCookieStore', () => ({
    BiliCookieStore: {
        getInstance: () => ({
            has: mocks.hasCookie,
            isExpired: mocks.isExpired,
            markExpired: vi.fn(),
            getCookies: () => 'SESSDATA=test',
            onLoginStateChange: vi.fn(),
        }),
    },
}));

vi.mock('../../../src/api/collectionApi', () => ({
    api_getSeriesInfo: mocks.seriesInfo,
    api_getSeriesArchives: mocks.seriesArchives,
    api_getSeasonArchives: vi.fn(),
}));

// 存量记录在首轮检查时会补抓 UP 身份; 不 mock 就会真的去打 B 站接口,
// 让「启动后立即检查」的时序用例等不到首批请求
vi.mock('../../../src/api/getUserCard', () => ({
    api_getUserCard: vi.fn(async () => ({
        code: 0,
        data: { mid: '690608693', name: '小栞', avatar: '' },
    })),
}));

import {
    getCollectionHealth,
    resetCollectionHealth,
} from '../../../src/services/collection/health';
import { BiliCollectionPollingService } from '../../../src/services/collection/pollingService';
import { addCollectionMonitors } from '../../../src/services/collection/writeService';
import { BiliCollectionMonitorStore } from '../../../src/store/biliCollectionMonitorStore';
import { sleep } from '../../../src/utils/sleep';

const KEY = {
    mid: '690608693',
    kind: 'series' as const,
    listId: '91376',
};
const HEALTH_KEY = '690608693:series:91376';

function pageWithBvid(bvid: string) {
    return {
        code: 0,
        data: {
            total: 1,
            archives: [
                {
                    bvid,
                    title: '已看过的稿件',
                    cover: '',
                    durationSeconds: 60,
                    pubdate: 1_793_382_145,
                    view: 10,
                    danmaku: null,
                },
            ],
            info: null,
        },
    };
}

describe('合集轮询服务', () => {
    beforeEach(() => {
        // 单例的停止标志只在 start() 里复位, 先把上一轮的停止状态收掉,
        // 需要跑轮次的用例各自 start()
        BiliCollectionPollingService.getInstance().stop();
        BiliCollectionMonitorStore.getInstance().reset();
        resetCollectionHealth();
        mocks.seriesArchives.mockReset();
        mocks.seriesArchives.mockResolvedValue(
            pageWithBvid('BV1k1xB6jEux'),
        );
        mocks.hasCookie.mockReturnValue(true);
        mocks.isExpired.mockReturnValue(false);
    });

    afterEach(() => {
        BiliCollectionPollingService.getInstance().stop();
    });

    it('启动后立即检查已有的监听记录', async () => {
        BiliCollectionMonitorStore.getInstance().add(
            KEY,
            '直播回放',
            { type: 'group', id: '384382144' },
            {
                lastSeenBvid: 'BV1k1xB6jEux',
                lastSeenAt: 1_793_382_145,
            },
        );

        BiliCollectionPollingService.getInstance().start();
        await sleep(120);

        const health = getCollectionHealth(HEALTH_KEY);
        expect(mocks.seriesArchives).toHaveBeenCalled();
        expect(health.lastCheckAt).not.toBeNull();
        expect(health.lastSuccessAt).not.toBeNull();
        expect(health.consecutiveFailures).toBe(0);
    });

    it('未登录时整轮跳过, 不记记录级健康', async () => {
        BiliCollectionMonitorStore.getInstance().add(
            KEY,
            '直播回放',
            { type: 'group', id: '384382144' },
            {
                lastSeenBvid: 'BV1k1xB6jEux',
                lastSeenAt: 1_793_382_145,
            },
        );
        mocks.hasCookie.mockReturnValue(false);

        BiliCollectionPollingService.getInstance().start();
        await sleep(120);

        expect(mocks.seriesArchives).not.toHaveBeenCalled();
        expect(
            getCollectionHealth(HEALTH_KEY).lastCheckAt,
        ).toBeNull();
    });

    it('新增监听后立刻检查一次, 不必等下一拍', async () => {
        mocks.seriesInfo.mockResolvedValue({
            code: 0,
            data: {
                info: {
                    mid: KEY.mid,
                    kind: 'series',
                    listId: KEY.listId,
                    name: '直播回放',
                    total: 1,
                },
            },
        });
        // 正常生命周期: 服务已在 plugin_init 里启动过 (此刻还没有记录)
        BiliCollectionPollingService.getInstance().start();
        await sleep(20);
        expect(mocks.seriesArchives).not.toHaveBeenCalled();

        const results = await addCollectionMonitors({
            uid: KEY.mid,
            listId: KEY.listId,
            kind: 'series',
            targets: [{ type: 'group', id: '384382144' }],
        });
        await sleep(60);

        expect(results[0].ok).toBe(true);
        expect(mocks.seriesArchives).toHaveBeenCalled();
        const health = getCollectionHealth(HEALTH_KEY);
        expect(health.lastCheckAt).not.toBeNull();
        expect(health.consecutiveFailures).toBe(0);
    });

    it('记录不存在时 checkNow 不发请求', async () => {
        BiliCollectionPollingService.getInstance().start();
        await sleep(20);
        mocks.seriesArchives.mockClear();

        await BiliCollectionPollingService.getInstance().checkNow(
            KEY.mid,
            KEY.kind,
            KEY.listId,
        );

        expect(mocks.seriesArchives).not.toHaveBeenCalled();
    });

    it('清理后不应被 checkNow 重新拉起', async () => {
        BiliCollectionMonitorStore.getInstance().add(
            KEY,
            '直播回放',
            { type: 'group', id: '384382144' },
            {
                lastSeenBvid: 'BV1k1xB6jEux',
                lastSeenAt: 1_793_382_145,
            },
        );
        BiliCollectionPollingService.getInstance().stop();

        await BiliCollectionPollingService.getInstance().checkNow(
            KEY.mid,
            KEY.kind,
            KEY.listId,
        );

        expect(mocks.seriesArchives).not.toHaveBeenCalled();
    });
});

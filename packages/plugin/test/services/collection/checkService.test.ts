/**
 * 合集检查轮: UP 身份补抓与推送透传
 *
 * 存量记录 (uname 键缺失) 在第一次检查时补抓一次并写回; 抓不到也写空串,
 * 表示「抓过但没拿到」, 之后不再重试。推送时名字走回退链, 头像只用记录值。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

const stores = vi.hoisted(() => ({
    dyn: {
        getByUid: (_uid: string) =>
            undefined as { uname: string } | undefined,
    },
    live: {
        getAll: () => [] as Array<{ uid: string; uname: string }>,
    },
}));

vi.mock('../../../src/store/biliDynMonitorStore', () => ({
    BiliDynMonitorStore: { getInstance: () => stores.dyn },
}));

vi.mock('../../../src/store/biliLiveMonitorStore', () => ({
    BiliLiveMonitorStore: { getInstance: () => stores.live },
}));

vi.mock('../../../src/api/getUserCard', () => ({
    api_getUserCard: vi.fn(),
}));

vi.mock('../../../src/services/collection/fetchService', () => ({
    fetchCollectionPage: vi.fn(),
}));

vi.mock('../../../src/services/collection/pushService', () => ({
    pushArchiveToTargets: vi.fn(),
}));

import { api_getUserCard } from '../../../src/api/getUserCard';
import { checkCollectionRecord } from '../../../src/services/collection/checkService';
import { fetchCollectionPage } from '../../../src/services/collection/fetchService';
import { pushArchiveToTargets } from '../../../src/services/collection/pushService';
import {
    type BiliCollectionMonitor,
    BiliCollectionMonitorStore,
} from '../../../src/store/biliCollectionMonitorStore';
import { readFile, resetFakeState } from '../../helpers/pluginState';

const FILE = 'bilibiliCollectionMonitors.json';
const MID = '690608693';
const AVATAR = 'https://i0.hdslb.com/bfs/face/a.jpg';
const GROUP = { id: '100', type: 'group' } as const;

const store = BiliCollectionMonitorStore.getInstance();

const USER_CARD = {
    code: 0,
    data: { mid: MID, name: '小栞', avatar: AVATAR },
};

const EMPTY_PAGE = { total: 0, archives: [], info: null };

const ARCHIVE = {
    bvid: 'BV1xx411c7mD',
    title: '第一集',
    cover: 'https://i0.hdslb.com/bfs/archive/cover.jpg',
    durationSeconds: 600,
    pubdate: 1_700_000_000,
    view: 1000,
    danmaku: 5,
};

const PAGE_WITH_ARCHIVE = {
    total: 1,
    archives: [ARCHIVE],
    info: null,
};

/** 建一条指向群 100 的记录; 不传 identity 时 uname/avatar 键缺失 (存量态) */
function seedRecord(identity?: {
    uname: string;
    avatar: string;
}): BiliCollectionMonitor {
    store.add(
        { mid: MID, kind: 'series', listId: '2' },
        '直播回放',
        GROUP,
        { lastSeenBvid: 'BVOLD', lastSeenAt: 1 },
        identity,
    );
    const monitor = store.find(MID, 'series', '2');
    if (!monitor) throw new Error('seed failed');
    return monitor;
}

/** 读出磁盘上第一条记录 */
function persistedRecord(): Record<string, unknown> {
    const file = readFile(FILE) as {
        data: Array<Record<string, unknown>>;
    };
    return file.data[0];
}

beforeEach(() => {
    resetFakeState();
    store.reset();
    stores.dyn.getByUid = () => undefined;
    stores.live.getAll = () => [];
    vi.mocked(api_getUserCard).mockReset();
    vi.mocked(api_getUserCard).mockResolvedValue(USER_CARD as never);
    vi.mocked(fetchCollectionPage).mockReset();
    vi.mocked(fetchCollectionPage).mockResolvedValue(
        EMPTY_PAGE as never,
    );
    vi.mocked(pushArchiveToTargets).mockReset();
    vi.mocked(pushArchiveToTargets).mockResolvedValue(1);
});

describe('存量记录补抓 UP 身份', () => {
    it('uname 键缺失时抓一次并写回磁盘', async () => {
        const monitor = seedRecord();
        expect('uname' in monitor).toBe(false);

        await checkCollectionRecord(monitor);

        expect(api_getUserCard).toHaveBeenCalledTimes(1);
        expect(api_getUserCard).toHaveBeenCalledWith(MID);
        expect(store.find(MID, 'series', '2')).toMatchObject({
            uname: '小栞',
            avatar: AVATAR,
        });
        expect(persistedRecord()).toMatchObject({
            uname: '小栞',
            avatar: AVATAR,
        });
    });

    it('抓不到时写空串, 下一次检查不再请求', async () => {
        const monitor = seedRecord();
        vi.mocked(api_getUserCard).mockResolvedValue({
            code: -404,
            message: '啥都木有',
        } as never);

        await checkCollectionRecord(monitor);

        expect(store.find(MID, 'series', '2')).toMatchObject({
            uname: '',
            avatar: '',
        });
        expect(persistedRecord()).toMatchObject({
            uname: '',
            avatar: '',
        });

        const reloaded = store.find(MID, 'series', '2');
        if (!reloaded) throw new Error('record lost');
        await checkCollectionRecord(reloaded);

        expect(api_getUserCard).toHaveBeenCalledTimes(1);
    });

    it('已有身份的记录不再请求', async () => {
        const monitor = seedRecord({
            uname: '旧名字',
            avatar: 'https://i0.hdslb.com/bfs/face/old.jpg',
        });

        await checkCollectionRecord(monitor);

        expect(api_getUserCard).not.toHaveBeenCalled();
        expect(store.find(MID, 'series', '2')).toMatchObject({
            uname: '旧名字',
            avatar: 'https://i0.hdslb.com/bfs/face/old.jpg',
        });
    });
});

describe('推送时透传身份', () => {
    it('候选稿件带上记录里的名字与头像', async () => {
        const monitor = seedRecord({
            uname: '小栞',
            avatar: AVATAR,
        });
        vi.mocked(fetchCollectionPage).mockResolvedValue(
            PAGE_WITH_ARCHIVE as never,
        );

        const pushed = await checkCollectionRecord(monitor);

        expect(pushed).toBe(1);
        expect(pushArchiveToTargets).toHaveBeenCalledTimes(1);
        expect(pushArchiveToTargets).toHaveBeenCalledWith(
            ARCHIVE,
            '小栞',
            MID,
            AVATAR,
            monitor.to,
        );
    });

    it('记录名为空串时回落到动态监听的 uname', async () => {
        stores.dyn.getByUid = () => ({ uname: '动态名' });
        const monitor = seedRecord({ uname: '', avatar: '' });
        vi.mocked(fetchCollectionPage).mockResolvedValue(
            PAGE_WITH_ARCHIVE as never,
        );

        await checkCollectionRecord(monitor);

        expect(pushArchiveToTargets).toHaveBeenCalledWith(
            ARCHIVE,
            '动态名',
            MID,
            '',
            monitor.to,
        );
    });

    it('三处都没有名字时回落到 mid', async () => {
        const monitor = seedRecord({ uname: '', avatar: '' });
        vi.mocked(fetchCollectionPage).mockResolvedValue(
            PAGE_WITH_ARCHIVE as never,
        );

        await checkCollectionRecord(monitor);

        expect(pushArchiveToTargets).toHaveBeenCalledWith(
            ARCHIVE,
            MID,
            MID,
            '',
            monitor.to,
        );
    });
});

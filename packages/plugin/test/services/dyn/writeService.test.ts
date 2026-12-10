/**
 * 动态监听写入核心 (指令与 WebUI 共用)
 *
 * 钉住 WebUI 此前缺失的三件事: 关注流模式的关注边、首拉缓存、
 * 整条删空后的运行时清理与关注回收。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

const { feedMock, ensureMock, releaseMock, forgetMock } = vi.hoisted(
    () => ({
        feedMock: vi.fn(),
        ensureMock: vi.fn(),
        releaseMock: vi.fn(),
        forgetMock: vi.fn(),
    }),
);

vi.mock('../../../src/api/getDynamicFeed', () => ({
    api_getDynamicFeed: feedMock,
}));

const { cookieMock } = vi.hoisted(() => ({
    cookieMock: {
        has: vi.fn(() => true),
        isExpired: vi.fn(() => false),
        markExpired: vi.fn(),
    },
}));

vi.mock('../../../src/store/biliCookieStore', () => ({
    BiliCookieStore: { getInstance: () => cookieMock },
}));

vi.mock('../../../src/services/dyn/followService', () => ({
    ensureFollowed: ensureMock,
    releaseFollow: releaseMock,
    forgetReconcileFailure: forgetMock,
}));

import { pluginState } from '../../../src/core/state';
import {
    addDynCachedIds,
    getDynCachedIds,
} from '../../../src/services/dyn/runtimeService';
import {
    addDynMonitors,
    removeDynMonitor,
} from '../../../src/services/dyn/writeService';
import { BiliDynMonitorStore } from '../../../src/store/biliDynMonitorStore';
import { BiliDynRuntimeStore } from '../../../src/store/biliDynRuntimeStore';
import { makeDynamic } from '../../helpers/dynamic';
import { resetFakeState } from '../../helpers/pluginState';

const GROUP = { id: '100', type: 'group' } as const;
const GROUP2 = { id: '101', type: 'group' } as const;
const monitorStore = BiliDynMonitorStore.getInstance();
const runtimeStore = BiliDynRuntimeStore.getInstance();

/** 一页动态响应 */
function page(ids: string[]) {
    return {
        code: 0,
        data: {
            items: ids.map((id) =>
                makeDynamic({ id, author: 'UP', authorMid: 1 }),
            ),
        },
    };
}

beforeEach(() => {
    resetFakeState();
    monitorStore.reset();
    runtimeStore.reset();
    feedMock.mockReset();
    ensureMock.mockReset();
    releaseMock.mockReset();
    forgetMock.mockReset();
    cookieMock.has.mockReturnValue(true);
    cookieMock.isExpired.mockReturnValue(false);
    cookieMock.markExpired.mockReset();
    pluginState.config.dynMonitorMode = 'perUid';
});

describe('关注流模式', () => {
    it('先建立关注边并写入记录', async () => {
        pluginState.config.dynMonitorMode = 'followFeed';
        feedMock.mockResolvedValue(page(['d1']));
        ensureMock.mockResolvedValue({
            followState: 'plugin',
            note: ' (已由插件 B 站账号关注并加入 Monitor 分组)',
        });

        const results = await addDynMonitors({
            uid: '1',
            targets: [GROUP],
        });

        expect(ensureMock).toHaveBeenCalledWith('1', undefined);
        expect(results[0]?.ok).toBe(true);
        expect(results[0]?.message).toContain(
            '已由插件 B 站账号关注',
        );
        expect(monitorStore.getByUid('1')).toMatchObject({
            uid: '1',
            uname: 'UP',
            followState: 'plugin',
            to: [GROUP],
        });
    });

    it('关注失败 → 整条不写入并回 failed', async () => {
        pluginState.config.dynMonitorMode = 'followFeed';
        feedMock.mockResolvedValue(page(['d1']));
        ensureMock.mockRejectedValue(new Error('B 站返回 22001'));

        const results = await addDynMonitors({
            uid: '1',
            targets: [GROUP],
        });

        expect(results[0]?.code).toBe('failed');
        expect(results[0]?.message).toContain('添加已取消');
        expect(monitorStore.getByUid('1')).toBeUndefined();
        expect(getDynCachedIds('1')).toEqual([]);
    });
});

describe('新增动态监听', () => {
    it('写入记录并记录首拉缓存', async () => {
        feedMock.mockResolvedValue(page(['d1', 'd2']));

        const results = await addDynMonitors({
            uid: '1',
            targets: [GROUP],
        });

        expect(results[0]?.ok).toBe(true);
        expect(monitorStore.has('1', GROUP)).toBe(true);
        expect(getDynCachedIds('1')).toEqual(['d1', 'd2']);
    });

    it('未登录 → login_required, 且不请求上游', async () => {
        cookieMock.has.mockReturnValue(false);

        const results = await addDynMonitors({
            uid: '1',
            targets: [GROUP],
        });

        expect(results[0]?.code).toBe('login_required');
        expect(feedMock).not.toHaveBeenCalled();
        expect(monitorStore.getByUid('1')).toBeUndefined();
    });

    it('已在监听 → duplicate, 且不请求上游', async () => {
        monitorStore.add('1', 'UP', GROUP);

        const results = await addDynMonitors({
            uid: '1',
            targets: [GROUP],
        });

        expect(results[0]?.code).toBe('duplicate');
        expect(feedMock).not.toHaveBeenCalled();
    });
});

describe('移除动态监听', () => {
    it('最后一条 → 清理运行时并回收关注边', async () => {
        monitorStore.add('1', 'UP', GROUP, 'plugin');
        addDynCachedIds('1', ['d1']);
        releaseMock.mockResolvedValue('已取消对该主播的关注');

        const removed = await removeDynMonitor('1', GROUP);

        expect(removed.ok).toBe(true);
        expect(removed.message).toContain('已取消对该主播的关注');
        expect(releaseMock).toHaveBeenCalledWith('1', 'plugin');
        expect(forgetMock).toHaveBeenCalledWith('1');
        expect(monitorStore.getByUid('1')).toBeUndefined();
        expect(getDynCachedIds('1')).toEqual([]);
    });

    it('非最后一条 → 只移除目标, 不动运行时与关注', async () => {
        monitorStore.add('1', 'UP', GROUP, 'plugin');
        monitorStore.add('1', 'UP', GROUP2, 'plugin');
        addDynCachedIds('1', ['d1']);

        const removed = await removeDynMonitor('1', GROUP);

        expect(removed.ok).toBe(true);
        expect(monitorStore.getByUid('1')?.to).toEqual([GROUP2]);
        expect(releaseMock).not.toHaveBeenCalled();
        expect(forgetMock).not.toHaveBeenCalled();
        expect(getDynCachedIds('1')).toEqual(['d1']);
    });
});

/**
 * 合集记录 → UP 身份 (名字 + 头像)
 *
 * 回退链: 记录 uname → 动态监听 uname → 直播监听 uname → mid。
 * 头像只取记录字段 (没有任何别的来源), 缺失即空串。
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

import { resolveCollectionIdentity } from '../../../src/services/collection/uname';

const MID = '690608693';
const AVATAR = 'https://i0.hdslb.com/bfs/face/a.jpg';

beforeEach(() => {
    stores.dyn.getByUid = () => undefined;
    stores.live.getAll = () => [];
});

describe('resolveCollectionIdentity', () => {
    it('记录里有名字与头像时直接用记录', () => {
        stores.dyn.getByUid = () => ({ uname: '动态名' });

        expect(
            resolveCollectionIdentity({
                mid: MID,
                uname: '记录名',
                avatar: AVATAR,
            }),
        ).toEqual({ uname: '记录名', avatar: AVATAR });
    });

    it('记录名称为空串时回落到动态监听', () => {
        stores.dyn.getByUid = () => ({ uname: '动态名' });

        expect(
            resolveCollectionIdentity({
                mid: MID,
                uname: '',
                avatar: '',
            }),
        ).toEqual({ uname: '动态名', avatar: '' });
    });

    it('没有动态监听时回落到直播监听', () => {
        stores.live.getAll = () => [{ uid: MID, uname: '直播名' }];

        expect(
            resolveCollectionIdentity({
                mid: MID,
                uname: '',
                avatar: '',
            }),
        ).toEqual({ uname: '直播名', avatar: '' });
    });

    it('三处都没有名字时回落 mid', () => {
        expect(
            resolveCollectionIdentity({
                mid: MID,
                uname: '',
                avatar: '',
            }),
        ).toEqual({ uname: MID, avatar: '' });
    });

    it('名字与头像键都缺失时同样是待补抓态', () => {
        expect(resolveCollectionIdentity({ mid: MID })).toEqual({
            uname: MID,
            avatar: '',
        });
    });

    it('头像只取记录字段, 不从其它来源补', () => {
        stores.dyn.getByUid = () => ({ uname: '动态名' });

        expect(
            resolveCollectionIdentity({ mid: MID, uname: '' }).avatar,
        ).toBe('');
    });
});

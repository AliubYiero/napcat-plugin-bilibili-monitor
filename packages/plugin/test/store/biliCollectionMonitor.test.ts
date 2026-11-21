/**
 * BiliCollectionMonitorStore 合集监听配置
 *
 * 领域规则:
 * - 身份 = (mid, kind, listId), 同一列表不同会话合并为一条记录
 * - `to` 为空即删除整条记录
 * - 监听基线随记录落盘 (`null` 未建立 / `''` 已建立但为空 / 有值)
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

import { BiliCollectionMonitorStore } from '../../src/store/biliCollectionMonitorStore';
import {
    readFile,
    resetFakeState,
    seedFile,
} from '../helpers/pluginState';

const FILE = 'bilibiliCollectionMonitors.json';
const store = BiliCollectionMonitorStore.getInstance();

const GROUP = { id: '100', type: 'group' } as const;
const PRIVATE = { id: '200', type: 'private' } as const;
const KEY = { mid: '1', kind: 'series', listId: '2' } as const;
const BASELINE = { lastSeenBvid: 'BV1', lastSeenAt: 100 };

beforeEach(() => {
    resetFakeState();
    store.reset();
});

describe('add / remove', () => {
    it('新列表落盘为 version 包裹', () => {
        expect(store.add(KEY, '系列A', GROUP, BASELINE)).toBe(true);
        expect(readFile(FILE)).toEqual({
            version: 1,
            data: [
                {
                    ...KEY,
                    name: '系列A',
                    to: [{ id: '100', type: 'group' }],
                    ...BASELINE,
                },
            ],
        });
    });

    it('同一列表的第二个会话合并进同一条记录', () => {
        store.add(KEY, '系列A', GROUP, BASELINE);
        expect(store.add(KEY, '系列A', PRIVATE, BASELINE)).toBe(true);
        expect(store.get()).toHaveLength(1);
        expect(store.get()[0]?.to).toEqual([GROUP, PRIVATE]);
    });

    it('重复的目标返回 false', () => {
        store.add(KEY, '系列A', GROUP, BASELINE);
        expect(store.add(KEY, '系列A', GROUP, BASELINE)).toBe(false);
    });

    it('不同 kind 是不同记录', () => {
        store.add(KEY, '系列A', GROUP, BASELINE);
        store.add(
            { ...KEY, kind: 'season' },
            '合集A',
            GROUP,
            BASELINE,
        );
        expect(store.get()).toHaveLength(2);
    });

    it('移除最后一个目标时整条记录消失', () => {
        store.add(KEY, '系列A', GROUP, BASELINE);
        expect(
            store.remove(KEY.mid, KEY.kind, KEY.listId, GROUP),
        ).toBe(true);
        expect(store.get()).toEqual([]);
        expect(readFile(FILE)).toEqual({ version: 1, data: [] });
    });

    it('移除不存在的目标返回 false', () => {
        expect(
            store.remove(KEY.mid, KEY.kind, KEY.listId, GROUP),
        ).toBe(false);
    });
});

describe('基线', () => {
    it('updateBaseline 落盘', () => {
        store.add(KEY, '系列A', GROUP, BASELINE);
        expect(
            store.updateBaseline(KEY, {
                lastSeenBvid: 'BV2',
                lastSeenAt: 200,
            }),
        ).toBe(true);
        expect(
            store.find(KEY.mid, KEY.kind, KEY.listId)?.lastSeenBvid,
        ).toBe('BV2');
    });

    it('基线未变化时返回 false', () => {
        store.add(KEY, '系列A', GROUP, BASELINE);
        expect(store.updateBaseline(KEY, BASELINE)).toBe(false);
    });

    it('空基线以空串保存, 读取时仍是空串', () => {
        store.add(KEY, '系列A', GROUP, {
            lastSeenBvid: '',
            lastSeenAt: 0,
        });
        expect(
            store.find(KEY.mid, KEY.kind, KEY.listId)?.lastSeenBvid,
        ).toBe('');
    });
});

describe('listForTarget', () => {
    it('只返回挂在该会话下的记录', () => {
        store.add(KEY, '系列A', GROUP, BASELINE);
        store.add(
            { mid: '3', kind: 'season', listId: '4' },
            '合集B',
            PRIVATE,
            BASELINE,
        );

        expect(store.listForTarget(GROUP)).toHaveLength(1);
        expect(store.listForTarget(PRIVATE)[0]?.name).toBe('合集B');
    });
});

describe('loadFromFile 清洗', () => {
    it('丢弃身份不全、非法 kind 与空 to 的记录', () => {
        seedFile(FILE, {
            version: 1,
            data: [
                { ...KEY, name: 'ok', to: [GROUP], ...BASELINE },
                { mid: '1', kind: 'bogus', listId: '2', to: [GROUP] },
                { mid: '1', kind: 'series', listId: '', to: [GROUP] },
                { mid: '1', kind: 'series', listId: '9', to: [] },
            ],
        });
        store.reload();

        expect(store.get()).toHaveLength(1);
        expect(store.get()[0]?.name).toBe('ok');
    });

    it('缺失基线归一为 null / 0', () => {
        seedFile(FILE, {
            version: 1,
            data: [{ ...KEY, name: 'x', to: [GROUP] }],
        });
        store.reload();

        expect(store.get()[0]?.lastSeenBvid).toBeNull();
        expect(store.get()[0]?.lastSeenAt).toBe(0);
    });
});

/**
 * UP 身份 (uname / avatar) 三态
 *
 * 缺失 = 尚未抓取 (存量记录, 下轮检查补抓); '' = 抓过但没拿到 (不再重试);
 * 有值 = 正常。三态靠「键在不在」区分, 故加载时缺失必须不写键。
 */
describe('UP 身份三态', () => {
    const IDENTITY = {
        uname: '小栞',
        avatar: 'https://i0.hdslb.com/bfs/face/a.jpg',
    };

    it('新增时带上身份字段落盘', () => {
        expect(
            store.add(KEY, '系列A', GROUP, BASELINE, IDENTITY),
        ).toBe(true);
        expect(readFile(FILE)).toEqual({
            version: 1,
            data: [
                {
                    ...KEY,
                    name: '系列A',
                    ...IDENTITY,
                    to: [{ id: '100', type: 'group' }],
                    ...BASELINE,
                },
            ],
        });
    });

    it('未提供身份时不写键 (仍是待补抓态)', () => {
        store.add(KEY, '系列A', GROUP, BASELINE);
        const record = store.find(KEY.mid, KEY.kind, KEY.listId);

        expect(record && 'uname' in record).toBe(false);
        expect(record && 'avatar' in record).toBe(false);
    });

    it('空串身份也要落盘 (抓过但没拿到, 之后不再重试)', () => {
        store.add(KEY, '系列A', GROUP, BASELINE, {
            uname: '',
            avatar: '',
        });
        expect(readFile(FILE)).toEqual({
            version: 1,
            data: [
                {
                    ...KEY,
                    name: '系列A',
                    uname: '',
                    avatar: '',
                    to: [{ id: '100', type: 'group' }],
                    ...BASELINE,
                },
            ],
        });
    });

    it('合并第二个会话时补写缺失的身份', () => {
        store.add(KEY, '系列A', GROUP, BASELINE);
        store.add(KEY, '系列A', PRIVATE, BASELINE, IDENTITY);

        expect(
            store.find(KEY.mid, KEY.kind, KEY.listId),
        ).toMatchObject(IDENTITY);
    });

    it('updateIdentity 有变化才落盘', () => {
        store.add(KEY, '系列A', GROUP, BASELINE);

        expect(
            store.updateIdentity(KEY, {
                uname: '小栞',
                avatar: '',
            }),
        ).toBe(true);
        expect(readFile(FILE)).toEqual({
            version: 1,
            data: [
                {
                    ...KEY,
                    name: '系列A',
                    uname: '小栞',
                    avatar: '',
                    to: [{ id: '100', type: 'group' }],
                    ...BASELINE,
                },
            ],
        });
        expect(
            store.updateIdentity(KEY, { uname: '小栞', avatar: '' }),
        ).toBe(false);
    });

    it('记录不存在时 updateIdentity 返回 false', () => {
        expect(
            store.updateIdentity(KEY, { uname: 'x', avatar: 'y' }),
        ).toBe(false);
    });

    it('加载时只保留字符串, 缺失与非字符串都不写键', () => {
        seedFile(FILE, {
            version: 1,
            data: [
                { ...KEY, name: '待补抓', to: [GROUP] },
                {
                    ...KEY,
                    listId: '3',
                    name: '抓过为空',
                    uname: '',
                    avatar: '',
                    to: [GROUP],
                },
                {
                    ...KEY,
                    listId: '4',
                    name: '正常',
                    uname: '小栞',
                    avatar: 'a.jpg',
                    to: [GROUP],
                },
                {
                    ...KEY,
                    listId: '5',
                    name: '脏数据',
                    uname: 5,
                    avatar: null,
                    to: [GROUP],
                },
            ],
        });
        store.reload();

        const [pending, empty, ok, dirty] = store.get();
        expect(pending && 'uname' in pending).toBe(false);
        expect(pending && 'avatar' in pending).toBe(false);
        expect(empty).toMatchObject({ uname: '', avatar: '' });
        expect(ok).toMatchObject({ uname: '小栞', avatar: 'a.jpg' });
        expect(dirty && 'uname' in dirty).toBe(false);
        expect(dirty && 'avatar' in dirty).toBe(false);
    });
});

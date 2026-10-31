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

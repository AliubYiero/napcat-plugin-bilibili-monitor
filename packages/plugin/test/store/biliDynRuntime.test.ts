/**
 * BiliDynRuntimeStore 动态运行时快照
 *
 * 领域规则来源 (设计稿 §6 bilibiliDynRuntimeData.json):
 * - 键为 uid, 每个 uid 独立维护 FIFO, 上限 100, 超出从头部淘汰
 * - 每次新增已推送动态 id 后立即保存
 * - 空 cachedIds 视为无记录, 可删除该 uid 运行时项
 * - 孤立 uid 加载时内存清理, 不立即落盘
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

import { BiliDynRuntimeStore } from '../../src/store/biliDynRuntimeStore';
import {
    readFile,
    resetFakeState,
    seedFile,
} from '../helpers/pluginState';

const FILE = 'bilibiliDynRuntimeData.json';
const store = BiliDynRuntimeStore.getInstance();

beforeEach(() => {
    resetFakeState();
    store.reset();
});

describe('addCachedIds 写入', () => {
    it('新增 id 立即落盘, 键为 uid', () => {
        expect(store.addCachedIds('1', ['a', 'b'])).toBe(true);
        expect(readFile(FILE)).toEqual({
            version: 1,
            data: { 1: { cachedIds: ['a', 'b'] } },
        });
        expect(store.getCachedIds('1')).toEqual(['a', 'b']);
    });

    it('全部已存在时返回 false 且内容不变', () => {
        store.addCachedIds('1', ['a']);
        expect(store.addCachedIds('1', ['a'])).toBe(false);
        expect(store.getCachedIds('1')).toEqual(['a']);
    });

    it('重复 id 只保留一份', () => {
        store.addCachedIds('1', ['a', 'b', 'a']);
        expect(store.getCachedIds('1')).toEqual(['a', 'b']);
    });

    it('addCachedId 单条写入', () => {
        expect(store.addCachedId('1', 'a')).toBe(true);
        expect(store.getCachedIds('1')).toEqual(['a']);
    });

    it('不同 uid 各自独立', () => {
        store.addCachedIds('1', ['a']);
        store.addCachedIds('2', ['b']);
        expect(store.getCachedIds('1')).toEqual(['a']);
        expect(store.getCachedIds('2')).toEqual(['b']);
    });

    it('超过 100 从头部淘汰', () => {
        const ids = Array.from({ length: 101 }, (_, i) => `id${i}`);
        store.addCachedIds('1', ids);
        const cached = store.getCachedIds('1');
        expect(cached).toHaveLength(100);
        expect(cached[0]).toBe('id1');
        expect(cached[99]).toBe('id100');
    });

    it('分批累加同样受上限约束', () => {
        store.addCachedIds('1', ['a', 'b']);
        store.addCachedIds('1', ['c']);
        expect(store.getCachedIds('1')).toEqual(['a', 'b', 'c']);
    });

    it('非字符串 id 被忽略', () => {
        store.addCachedIds('1', ['a', 42 as unknown as string]);
        expect(store.getCachedIds('1')).toEqual(['a']);
    });
});

describe('getCachedIds 返回副本', () => {
    it('外部改动不污染存储', () => {
        store.addCachedIds('1', ['a']);
        const ids = store.getCachedIds('1');
        ids.push('b');
        expect(store.getCachedIds('1')).toEqual(['a']);
    });

    it('无记录的 uid 返回空数组', () => {
        expect(store.getCachedIds('404')).toEqual([]);
    });
});

describe('removeRuntime 删除', () => {
    it('删除后不再有记录', () => {
        store.addCachedIds('1', ['a']);
        store.removeRuntime('1');
        expect(store.has('1')).toBe(false);
        expect(readFile(FILE)).toEqual({ version: 1, data: {} });
    });

    it('删除不存在的 uid 不落盘', () => {
        store.addCachedIds('1', ['a']);
        const before = readFile(FILE);
        store.removeRuntime('404');
        expect(readFile(FILE)).toEqual(before);
    });
});

describe('pruneOrphans 孤立清理', () => {
    it('只清内存, 不落盘', () => {
        store.addCachedIds('1', ['a']);
        store.addCachedIds('2', ['b']);
        const onDisk = readFile(FILE);

        const pruned = store.pruneOrphans((uid) => uid === '1');

        expect(pruned).toEqual(['2']);
        expect(store.getCachedIds('2')).toEqual([]);
        // 磁盘内容保持原样 (孤立项在下次真正写入时才消失)
        expect(readFile(FILE)).toEqual(onDisk);
    });

    it('全部有效时不清理', () => {
        store.addCachedIds('1', ['a']);
        expect(store.pruneOrphans(() => true)).toEqual([]);
        expect(store.getCachedIds('1')).toEqual(['a']);
    });

    it('清理后再写入才落盘', () => {
        store.addCachedIds('1', ['a']);
        store.addCachedIds('2', ['b']);
        store.pruneOrphans((uid) => uid === '1');
        store.addCachedIds('1', ['c']);
        expect(readFile(FILE)).toEqual({
            version: 1,
            data: { 1: { cachedIds: ['a', 'c'] } },
        });
    });
});

describe('加载清洗', () => {
    it('空 cachedIds 的 uid 不加载', () => {
        seedFile(FILE, {
            version: 1,
            data: {
                1: { cachedIds: [] },
                2: { cachedIds: ['a'] },
            },
        });
        store.reload();
        expect(store.keys()).toEqual(['2']);
    });

    it('剔除非字符串缓存项并对超限数据截尾', () => {
        const ids = [
            ...Array.from({ length: 101 }, (_, i) => `id${i}`),
            42,
        ];
        seedFile(FILE, {
            version: 1,
            data: { 1: { cachedIds: ids } },
        });
        store.reload();
        const cached = store.getCachedIds('1');
        expect(cached).toHaveLength(100);
        expect(cached[0]).toBe('id1');
    });

    it('cachedIds 非数组的记录被丢弃', () => {
        seedFile(FILE, {
            version: 1,
            data: { 1: { cachedIds: 'oops' }, 2: {} },
        });
        store.reload();
        expect(store.keys()).toEqual([]);
    });
});

describe('保留键下已推 id 集合', () => {
    const FEED = '_feed';

    const feed = (baseline: string) => ({
        ownerUid: '9',
        baseline,
        updateNum: 0,
        checkedAt: 1,
    });

    it('追加后立即落盘到保留键的 cachedIds', () => {
        expect(store.addFeedPushedIds(['a', 'b'])).toBe(true);
        expect(readFile(FILE)).toEqual({
            version: 1,
            data: { [FEED]: { cachedIds: ['a', 'b'] } },
        });
        expect(store.getFeedPushedIds()).toEqual(['a', 'b']);
    });

    it('全部已登记时返回 false 且内容不变', () => {
        store.addFeedPushedIds(['a']);
        expect(store.addFeedPushedIds(['a'])).toBe(false);
        expect(store.getFeedPushedIds()).toEqual(['a']);
    });

    it('同批次重复只保留一份, 非字符串被忽略', () => {
        store.addFeedPushedIds([
            'a',
            'b',
            'a',
            42 as unknown as string,
        ]);
        expect(store.getFeedPushedIds()).toEqual(['a', 'b']);
    });

    it('上限 500 且先进先出 (与普通 uid 的 100 分离)', () => {
        const ids = Array.from({ length: 501 }, (_, i) => `id${i}`);
        store.addFeedPushedIds(ids);
        const pushed = store.getFeedPushedIds();
        expect(pushed).toHaveLength(500);
        expect(pushed[0]).toBe('id1');
        expect(pushed[499]).toBe('id500');
    });

    it('写关注流基线不吞掉已推 id', () => {
        store.addFeedPushedIds(['a', 'b']);
        store.setFeedBaseline(feed('b1'));
        expect(store.getFeedPushedIds()).toEqual(['a', 'b']);
        expect(store.getFeedBaseline()).toEqual(feed('b1'));
    });

    it('写基线后再追加 id 不会丢基线', () => {
        store.setFeedBaseline(feed('b1'));
        store.addFeedPushedIds(['a']);
        expect(store.getFeedBaseline()).toEqual(feed('b1'));
        expect(store.getFeedPushedIds()).toEqual(['a']);
    });

    it('移除只影响指定 id, 其余保留', () => {
        store.addFeedPushedIds(['a', 'b', 'c']);
        store.removeFeedPushedIds(['a', 'c', 'nonexistent']);
        expect(store.getFeedPushedIds()).toEqual(['b']);
    });

    it('移除不存在的 id 不落盘', () => {
        store.addFeedPushedIds(['a']);
        const before = readFile(FILE);
        store.removeFeedPushedIds(['zzz']);
        expect(readFile(FILE)).toEqual(before);
    });

    it('移空的集合与基线一起清掉保留键', () => {
        store.addFeedPushedIds(['a']);
        store.removeFeedPushedIds(['a']);
        expect(readFile(FILE)).toEqual({ version: 1, data: {} });
    });

    it('移空集合但保留基线时保留键仍在', () => {
        store.setFeedBaseline(feed('b1'));
        store.addFeedPushedIds(['a']);
        store.removeFeedPushedIds(['a']);
        expect(store.getFeedBaseline()).toEqual(feed('b1'));
        expect(store.getFeedPushedIds()).toEqual([]);
    });

    it('清空集合保留基线', () => {
        store.addFeedPushedIds(['a', 'b']);
        store.setFeedBaseline(feed('b1'));
        store.clearFeedPushedIds();
        expect(store.getFeedPushedIds()).toEqual([]);
        expect(store.getFeedBaseline()).toEqual(feed('b1'));
    });

    it('集合与基线都空时落盘清掉保留键', () => {
        store.addFeedPushedIds(['a']);
        store.clearFeedPushedIds();
        expect(readFile(FILE)).toEqual({ version: 1, data: {} });
    });

    it('getFeedPushedIds 返回副本', () => {
        store.addFeedPushedIds(['a']);
        const ids = store.getFeedPushedIds();
        ids.push('b');
        expect(store.getFeedPushedIds()).toEqual(['a']);
    });

    it('无记录时返回空数组', () => {
        expect(store.getFeedPushedIds()).toEqual([]);
    });

    it('从文件加载时集合与基线一起往返', () => {
        seedFile(FILE, {
            version: 1,
            data: {
                [FEED]: { cachedIds: ['a', 'b'], feed: feed('b1') },
            },
        });
        store.reload();
        expect(store.getFeedPushedIds()).toEqual(['a', 'b']);
        expect(store.getFeedBaseline()).toEqual(feed('b1'));
    });

    it('加载时只剔除非字符串项, 并按 500 截尾', () => {
        const ids = [
            ...Array.from({ length: 501 }, (_, i) => `id${i}`),
            42,
        ];
        seedFile(FILE, {
            version: 1,
            data: { [FEED]: { cachedIds: ids } },
        });
        store.reload();
        const pushed = store.getFeedPushedIds();
        expect(pushed).toHaveLength(500);
        expect(pushed[0]).toBe('id1');
    });

    it('只有基线没有集合的记录照常加载', () => {
        seedFile(FILE, {
            version: 1,
            data: { [FEED]: { cachedIds: [], feed: feed('b1') } },
        });
        store.reload();
        expect(store.getFeedBaseline()).toEqual(feed('b1'));
        expect(store.getFeedPushedIds()).toEqual([]);
    });

    it('只有集合没有基线的记录照常加载', () => {
        seedFile(FILE, {
            version: 1,
            data: { [FEED]: { cachedIds: ['a'] } },
        });
        store.reload();
        expect(store.getFeedPushedIds()).toEqual(['a']);
        expect(store.getFeedBaseline()).toBeNull();
    });

    it('清空所有 uid 缓存时跳过保留键 (模式切换需另清集合)', () => {
        store.addFeedPushedIds(['a']);
        store.addCachedIds('1', ['x']);
        store.clearAllCachedIds();
        expect(store.getFeedPushedIds()).toEqual(['a']);
    });
});

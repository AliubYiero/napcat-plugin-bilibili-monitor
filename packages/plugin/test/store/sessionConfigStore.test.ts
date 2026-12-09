/**
 * SessionConfigStore 会话配置存储
 *
 * 领域规则:
 * - 键为 `<type>:<id>`
 * - 默认开启: 只有显式 enabled:false 才落盘, enabled:true 归一化为"无记录"
 * - liveMentionAll 默认关闭: 只有显式 true 才落盘, 且仅群会话保留
 * - 两者皆无的会话整条删除, 文件保持精简
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

import {
    SessionConfigStore,
    sessionConfigKey,
} from '../../src/store/sessionConfigStore';
import {
    readFile,
    resetFakeState,
    seedFile,
} from '../helpers/pluginState';

const FILE = 'bilibiliSessionConfig.json';
const store = SessionConfigStore.getInstance();

beforeEach(() => {
    resetFakeState();
    store.reset();
});

describe('sessionConfigKey', () => {
    it('键为 <type>:<id>', () => {
        expect(sessionConfigKey('123', 'group')).toBe('group:123');
        expect(sessionConfigKey('10001', 'private')).toBe(
            'private:10001',
        );
    });
});

describe('默认开启语义', () => {
    it('缺记录时 find 返回 undefined', () => {
        expect(store.find('123', 'group')).toBeUndefined();
    });

    it('显式 enabled:true 不落盘 (归一化为无记录)', () => {
        store.upsert([
            { id: '123', type: 'group', config: { enabled: true } },
        ]);
        expect(store.find('123', 'group')).toBeUndefined();
        expect(readFile(FILE)).toEqual({ version: 1, data: {} });
    });

    it('显式 enabled:false 落盘', () => {
        store.upsert([
            { id: '123', type: 'group', config: { enabled: false } },
        ]);
        expect(store.find('123', 'group')).toEqual({
            id: '123',
            type: 'group',
            enabled: false,
        });
    });

    it('从 false 改回 true 会删除整条记录', () => {
        store.upsert([
            { id: '123', type: 'group', config: { enabled: false } },
        ]);
        store.upsert([
            { id: '123', type: 'group', config: { enabled: true } },
        ]);
        expect(store.find('123', 'group')).toBeUndefined();
    });
});

describe('liveMentionAll 语义', () => {
    it('群会话 liveMentionAll:true 落盘', () => {
        store.upsert([
            {
                id: '123',
                type: 'group',
                config: { liveMentionAll: true },
            },
        ]);
        expect(store.find('123', 'group')).toEqual({
            id: '123',
            type: 'group',
            liveMentionAll: true,
        });
    });

    it('liveMentionAll:false 不落盘', () => {
        store.upsert([
            {
                id: '123',
                type: 'group',
                config: { liveMentionAll: false },
            },
        ]);
        expect(store.find('123', 'group')).toBeUndefined();
    });

    it('私聊会话的 liveMentionAll 被丢弃', () => {
        store.upsert([
            {
                id: '10001',
                type: 'private',
                config: { liveMentionAll: true },
            },
        ]);
        expect(store.find('10001', 'private')).toBeUndefined();
    });
});

describe('合并与落盘', () => {
    it('enabled 与 liveMentionAll 相互独立保留', () => {
        store.upsert([
            {
                id: '123',
                type: 'group',
                config: { enabled: false, liveMentionAll: true },
            },
        ]);
        expect(store.find('123', 'group')).toEqual({
            id: '123',
            type: 'group',
            enabled: false,
            liveMentionAll: true,
        });
    });

    it('批量 upsert 一次写入多条', () => {
        store.upsert([
            { id: '1', type: 'group', config: { enabled: false } },
            { id: '2', type: 'group', config: { enabled: false } },
        ]);
        expect(readFile(FILE)).toEqual({
            version: 1,
            data: {
                'group:1': { id: '1', type: 'group', enabled: false },
                'group:2': { id: '2', type: 'group', enabled: false },
            },
        });
    });

    it('getConfig 缺记录时返回默认形态', () => {
        expect(store.getConfig('999', 'group')).toEqual({
            id: '999',
            type: 'group',
        });
    });
});

describe('pushTypes 会话清单', () => {
    it('自定义清单落盘并按候选项顺序归一', () => {
        store.upsert([
            {
                id: '123',
                type: 'group',
                config: {
                    pushTypes: ['end_stream', 'start_stream'],
                },
            },
        ]);
        expect(store.find('123', 'group')).toEqual({
            id: '123',
            type: 'group',
            pushTypes: ['start_stream', 'end_stream'],
        });
        expect(readFile(FILE)).toEqual({
            version: 1,
            data: {
                'group:123': {
                    id: '123',
                    type: 'group',
                    pushTypes: ['start_stream', 'end_stream'],
                },
            },
        });
    });

    it('空清单是有效取值: 落盘且重载后仍在', () => {
        store.upsert([
            { id: '123', type: 'group', config: { pushTypes: [] } },
        ]);
        expect(store.find('123', 'group')).toEqual({
            id: '123',
            type: 'group',
            pushTypes: [],
        });
        store.reload();
        expect(store.find('123', 'group')).toEqual({
            id: '123',
            type: 'group',
            pushTypes: [],
        });
    });

    it('非法值被丢弃: 清单内非法项过滤, 非数组整个字段丢弃', () => {
        store.upsert([
            {
                id: '1',
                type: 'group',
                config: {
                    pushTypes: ['bogus', 'area_changed'] as never,
                },
            },
            {
                id: '2',
                type: 'group',
                config: { pushTypes: 'start_stream' as never },
            },
        ]);
        expect(store.find('1', 'group')).toEqual({
            id: '1',
            type: 'group',
            pushTypes: ['area_changed'],
        });
        // 非数组不是有效取值, 且无其它字段 → 整条删除
        expect(store.find('2', 'group')).toBeUndefined();
    });

    it('全非法清单不保留字段 (视为缺失)', () => {
        store.upsert([
            {
                id: '4',
                type: 'group',
                config: { pushTypes: ['bogus'] as never },
            },
            {
                id: '5',
                type: 'group',
                config: {
                    enabled: false,
                    pushTypes: ['bogus'] as never,
                },
            },
        ]);
        // 无其它字段 → 整条删除
        expect(store.find('4', 'group')).toBeUndefined();
        // 有其它字段 → 保留记录, 但不保留 pushTypes
        expect(store.find('5', 'group')).toEqual({
            id: '5',
            type: 'group',
            enabled: false,
        });
    });

    it('与其它字段共存, 互不影响', () => {
        store.upsert([
            {
                id: '123',
                type: 'group',
                config: {
                    enabled: false,
                    pushTypes: ['start_stream'],
                },
            },
        ]);
        expect(store.find('123', 'group')).toEqual({
            id: '123',
            type: 'group',
            enabled: false,
            pushTypes: ['start_stream'],
        });
    });

    it('私聊会话同样保留清单', () => {
        store.upsert([
            {
                id: '10001',
                type: 'private',
                config: { pushTypes: [] },
            },
        ]);
        expect(store.find('10001', 'private')).toEqual({
            id: '10001',
            type: 'private',
            pushTypes: [],
        });
    });
});

describe('clearPushTypes 显式删除清单', () => {
    it('只删清单字段, 其它字段保留并一次落盘', () => {
        store.upsert([
            {
                id: '123',
                type: 'group',
                config: {
                    enabled: false,
                    pushTypes: ['start_stream'],
                },
            },
        ]);
        store.clearPushTypes('123', 'group');
        expect(store.find('123', 'group')).toEqual({
            id: '123',
            type: 'group',
            enabled: false,
        });
        expect(readFile(FILE)).toEqual({
            version: 1,
            data: {
                'group:123': {
                    id: '123',
                    type: 'group',
                    enabled: false,
                },
            },
        });
    });

    it('记录只剩清单时整条删除', () => {
        store.upsert([
            {
                id: '123',
                type: 'group',
                config: { pushTypes: [] },
            },
        ]);
        store.clearPushTypes('123', 'group');
        expect(store.find('123', 'group')).toBeUndefined();
        expect(readFile(FILE)).toEqual({ version: 1, data: {} });
    });

    it('无记录时不动已有数据', () => {
        store.upsert([
            {
                id: '1',
                type: 'group',
                config: { enabled: false },
            },
        ]);
        store.clearPushTypes('999', 'group');
        expect(store.find('999', 'group')).toBeUndefined();
        expect(readFile(FILE)).toEqual({
            version: 1,
            data: {
                'group:1': {
                    id: '1',
                    type: 'group',
                    enabled: false,
                },
            },
        });
    });
});

describe('loadFromFile 清洗', () => {
    it('丢弃键与值不自洽的记录', () => {
        seedFile(FILE, {
            version: 1,
            data: {
                'group:123': {
                    id: '456',
                    type: 'group',
                    enabled: false,
                },
                'group:789': {
                    id: '789',
                    type: 'group',
                    enabled: false,
                },
            },
        });
        store.reload();
        expect(store.keys()).toEqual(['group:789']);
    });

    it('丢弃类型非法的记录', () => {
        seedFile(FILE, {
            version: 1,
            data: {
                'group:1': { id: '1', type: 'bogus', enabled: false },
                'group:2': 'nope',
            },
        });
        store.reload();
        expect(store.keys()).toEqual([]);
    });

    it('读入时归一化: 无有效取值的记录被剔除', () => {
        seedFile(FILE, {
            version: 1,
            data: {
                'group:1': { id: '1', type: 'group', enabled: true },
                'group:2': { id: '2', type: 'group', enabled: false },
            },
        });
        store.reload();
        expect(store.keys()).toEqual(['group:2']);
    });

    it('读入时空清单记录保留, 非数组清单记录剔除', () => {
        seedFile(FILE, {
            version: 1,
            data: {
                'group:1': { id: '1', type: 'group', pushTypes: [] },
                'group:2': {
                    id: '2',
                    type: 'group',
                    pushTypes: 'start_stream',
                },
                'group:3': {
                    id: '3',
                    type: 'group',
                    pushTypes: ['bogus', 'end_stream'],
                },
                'group:4': {
                    id: '4',
                    type: 'group',
                    pushTypes: ['bogus'],
                },
            },
        });
        store.reload();
        // 空数组保留; 非数组 / 全非法清单视为缺失, 记录无其它字段即剔除
        expect(store.keys()).toEqual(['group:1', 'group:3']);
        expect(store.find('1', 'group')?.pushTypes).toEqual([]);
        expect(store.find('3', 'group')?.pushTypes).toEqual([
            'end_stream',
        ]);
    });
});

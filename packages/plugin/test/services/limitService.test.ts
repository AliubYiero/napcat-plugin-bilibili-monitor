/**
 * 会话上限服务 (四类 kind 共用同一入口)
 *
 * 验收点: 显式值 (含 0) 优先于默认; 缺省才回落该 kind 默认;
 * 显式值等于默认时仍保留; 移除即恢复默认; 超管私聊无上限;
 * listLimits 只列显式值且按 kind 隔离; 达到上限即判满。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

import type { MonitorLimitKind } from 'shared';
import {
    getLimit,
    isLimitReached,
    LIMIT_DEFAULTS,
    LIMIT_KINDS,
    LIMIT_MAX,
    LIMIT_MIN,
    listLimits,
    removeLimit,
    setLimit,
} from '../../src/services/limitService';
import { BiliLimitStore } from '../../src/store/biliLimitStore';
import {
    resetFakeState,
    seedFile,
    setAdminUsers,
} from '../helpers/pluginState';

const GROUP = { id: '100', type: 'group' } as const;
const PRIVATE = { id: '200', type: 'private' } as const;

/** 期望的默认上限 (与 LIMIT_DEFAULTS 双写, 防常量被静默改动) */
const DEFAULTS: Record<
    MonitorLimitKind,
    { group: number; private: number }
> = {
    live: { group: 5, private: 1 },
    online: { group: 1, private: 0 },
    dyn: { group: 1, private: 0 },
    collection: { group: 1, private: 0 },
};

const store = BiliLimitStore.getInstance();

beforeEach(() => {
    resetFakeState();
    store.reset();
});

describe('常量', () => {
    it('范围 0~50, 四个 kind 顺序固定', () => {
        expect(LIMIT_MIN).toBe(0);
        expect(LIMIT_MAX).toBe(50);
        expect(LIMIT_KINDS).toEqual([
            'live',
            'online',
            'dyn',
            'collection',
        ]);
    });

    it('四类默认值与约定一致', () => {
        expect(LIMIT_DEFAULTS).toEqual(DEFAULTS);
    });
});

describe.each(LIMIT_KINDS)('%s: 未设置时回落默认', (kind) => {
    it('群与私聊各取自己的默认值', () => {
        expect(getLimit(kind, GROUP)).toBe(DEFAULTS[kind].group);
        expect(getLimit(kind, PRIVATE)).toBe(DEFAULTS[kind].private);
    });
});

describe.each(LIMIT_KINDS)('%s: 显式覆盖', (kind) => {
    it('显式值优先于默认值', () => {
        setLimit(kind, GROUP, 9);
        expect(getLimit(kind, GROUP)).toBe(9);
    });

    it('显式设成等于默认时仍被保留 (不是缺省)', () => {
        const value = DEFAULTS[kind].group;
        setLimit(kind, GROUP, value);
        // 记录确实写进了存储, 而非依赖默认值
        expect(store.getLimit('100', 'group', kind)).toBe(value);
        expect(listLimits(kind)).toEqual([
            { id: '100', type: 'group', max: value },
        ]);
    });

    it('0 是有效覆盖值, 不得回落默认', () => {
        setLimit(kind, GROUP, 0);
        expect(getLimit(kind, GROUP)).toBe(0);
        // 同 id 的私聊不受影响
        expect(getLimit(kind, { id: '100', type: 'private' })).toBe(
            DEFAULTS[kind].private,
        );
    });

    it('移除后恢复默认, 且显式记录消失', () => {
        setLimit(kind, GROUP, 3);
        removeLimit(kind, GROUP);
        expect(getLimit(kind, GROUP)).toBe(DEFAULTS[kind].group);
        expect(listLimits(kind)).toEqual([]);
    });

    it('移除从未设置的会话是空操作', () => {
        removeLimit(kind, PRIVATE);
        expect(listLimits(kind)).toEqual([]);
    });

    it('同 id 的群与私聊互相独立', () => {
        setLimit(kind, GROUP, 3);
        expect(getLimit(kind, { id: '100', type: 'private' })).toBe(
            DEFAULTS[kind].private,
        );
    });
});

describe('超级管理员私聊无上限', () => {
    beforeEach(() => {
        setAdminUsers(['999']);
    });

    it.each(LIMIT_KINDS)('%s: 超管私聊返回 Infinity', (kind) => {
        expect(getLimit(kind, { id: '999', type: 'private' })).toBe(
            Infinity,
        );
    });

    it('超管私聊的显式设置不改变无上限语义', () => {
        setLimit('live', { id: '999', type: 'private' }, 2);
        expect(getLimit('live', { id: '999', type: 'private' })).toBe(
            Infinity,
        );
    });

    it('超管在群里仍受群上限约束', () => {
        expect(getLimit('live', { id: '999', type: 'group' })).toBe(
            5,
        );
    });

    it('非超管私聊按默认值与显式值走', () => {
        expect(getLimit('live', { id: '998', type: 'private' })).toBe(
            1,
        );
        setLimit('live', { id: '998', type: 'private' }, 4);
        expect(getLimit('live', { id: '998', type: 'private' })).toBe(
            4,
        );
    });
});

describe('listLimits 只列显式值且按 kind 隔离', () => {
    it('过滤掉只设置了其他 kind 的记录', () => {
        setLimit('live', GROUP, 3);
        setLimit('dyn', { id: '200', type: 'group' }, 1);

        expect(listLimits('live')).toEqual([
            { id: '100', type: 'group', max: 3 },
        ]);
        expect(listLimits('dyn')).toEqual([
            { id: '200', type: 'group', max: 1 },
        ]);
        expect(listLimits('online')).toEqual([]);
        expect(listLimits('collection')).toEqual([]);
    });

    it('0 值记录同样被列出', () => {
        setLimit('online', GROUP, 0);
        expect(listLimits('online')).toEqual([
            { id: '100', type: 'group', max: 0 },
        ]);
    });

    it('同一会话的多个 kind 互不干扰', () => {
        setLimit('live', GROUP, 3);
        setLimit('online', GROUP, 2);
        setLimit('dyn', GROUP, 0);
        expect(getLimit('live', GROUP)).toBe(3);
        expect(getLimit('online', GROUP)).toBe(2);
        expect(getLimit('dyn', GROUP)).toBe(0);
    });

    it('从文件读到的缺省 kind 不回落成显式值', () => {
        seedFile('bilibiliLimits.json', {
            version: 1,
            data: [
                {
                    id: '100',
                    type: 'group',
                    limits: { dyn: 0 },
                },
            ],
        });
        store.reload();
        expect(getLimit('dyn', GROUP)).toBe(0);
        expect(getLimit('live', GROUP)).toBe(5);
        expect(listLimits('live')).toEqual([]);
    });
});

describe('isLimitReached 边界', () => {
    it('计数达到或超过上限即判满', () => {
        expect(isLimitReached('online', GROUP, 0)).toBe(false);
        expect(isLimitReached('online', GROUP, 1)).toBe(true);
        expect(isLimitReached('online', GROUP, 2)).toBe(true);
    });

    it('默认 0 的私聊第一条就拒绝', () => {
        expect(isLimitReached('dyn', PRIVATE, 0)).toBe(true);
    });

    it('显式上限 (含 0) 参与判定', () => {
        setLimit('live', GROUP, 0);
        expect(isLimitReached('live', GROUP, 0)).toBe(true);

        setLimit('live', GROUP, 3);
        expect(isLimitReached('live', GROUP, 2)).toBe(false);
        expect(isLimitReached('live', GROUP, 3)).toBe(true);
    });

    it('超管私聊永远不到上限', () => {
        setAdminUsers(['999']);
        expect(
            isLimitReached(
                'collection',
                { id: '999', type: 'private' },
                999,
            ),
        ).toBe(false);
    });
});

/**
 * 合集监听上限服务
 *
 * 与动态上限同范式, 但默认值不同: 群 1 / 私聊 0, 超管私聊无上限。
 * 计数单位是「该会话的合集监听记录数」, 不是稿件数 (design D10)。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

import {
    DEFAULT_COLLECTION_GROUP_LIMIT,
    DEFAULT_COLLECTION_PRIVATE_LIMIT,
    getCollectionLimit,
    isCollectionLimitReached,
    listCollectionLimits,
    removeCollectionLimit,
    setCollectionLimit,
} from '../../../src/services/collection/limitService';
import { BiliLimitStore } from '../../../src/store/biliLimitStore';
import {
    resetFakeState,
    setAdminUsers,
} from '../../helpers/pluginState';

const GROUP = { id: '100', type: 'group' } as const;
const PRIVATE = { id: '200', type: 'private' } as const;

const store = BiliLimitStore.getInstance();

beforeEach(() => {
    resetFakeState();
    store.reset();
});

describe('未设置时回落默认', () => {
    it('群 1 / 私聊 0', () => {
        expect(getCollectionLimit(GROUP)).toBe(
            DEFAULT_COLLECTION_GROUP_LIMIT,
        );
        expect(getCollectionLimit(PRIVATE)).toBe(
            DEFAULT_COLLECTION_PRIVATE_LIMIT,
        );
    });

    it('超管私聊无上限', () => {
        setAdminUsers(['200']);
        expect(getCollectionLimit(PRIVATE)).toBe(Infinity);
    });
});

describe('显式上限', () => {
    it('0 是有效值, 不会被默认值覆盖', () => {
        setCollectionLimit('100', 'group', 0);
        expect(getCollectionLimit(GROUP)).toBe(0);
    });

    it('等于默认值时同样保留', () => {
        setCollectionLimit(
            '100',
            'group',
            DEFAULT_COLLECTION_GROUP_LIMIT,
        );
        expect(listCollectionLimits()).toEqual([
            {
                id: '100',
                type: 'group',
                max: DEFAULT_COLLECTION_GROUP_LIMIT,
            },
        ]);
    });

    it('恢复默认即删除覆盖', () => {
        setCollectionLimit('200', 'private', 3);
        removeCollectionLimit('200', 'private');
        expect(getCollectionLimit(PRIVATE)).toBe(
            DEFAULT_COLLECTION_PRIVATE_LIMIT,
        );
        expect(listCollectionLimits()).toEqual([]);
    });
});

describe('上限判定', () => {
    it('计数达到上限即拒绝', () => {
        expect(isCollectionLimitReached(GROUP, 0)).toBe(false);
        expect(isCollectionLimitReached(GROUP, 1)).toBe(true);
    });

    it('私聊默认 0 意味着第一条就拒绝', () => {
        expect(isCollectionLimitReached(PRIVATE, 0)).toBe(true);
    });

    it('超管私聊永远不到上限', () => {
        setAdminUsers(['200']);
        expect(isCollectionLimitReached(PRIVATE, 999)).toBe(false);
    });
});

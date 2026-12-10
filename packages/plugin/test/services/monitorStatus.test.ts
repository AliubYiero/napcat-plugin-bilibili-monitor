/**
 * 上限页视图 (getLimitsView)
 *
 * 元数据只来自限值常量的单源 (含 dyn); 会话行的生效上限由服务层
 * 算好下发 (无上限为 null), WebUI 不再自行回落默认值。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

import {
    LIMIT_DEFAULTS,
    setLimit,
} from '../../src/services/limitService';
import { getLimitsView } from '../../src/services/monitorStatusService';
import { BiliLimitStore } from '../../src/store/biliLimitStore';
import {
    resetFakeState,
    setAdminUsers,
} from '../helpers/pluginState';

const store = BiliLimitStore.getInstance();

beforeEach(() => {
    resetFakeState();
    store.reset();
});

/** 取指定会话行 */
function findSession(type: 'private' | 'group', id: string) {
    return getLimitsView().sessions.find(
        (session) => session.type === type && session.id === id,
    );
}

describe('getLimitsView 元数据', () => {
    it('min/max 取限值常量, defaults 取默认值单源 (含 dyn)', () => {
        const view = getLimitsView();
        expect(view.meta.min).toBe(0);
        expect(view.meta.max).toBe(50);
        expect(view.meta.defaults).toEqual(LIMIT_DEFAULTS);
        expect(view.meta.defaults.dyn).toEqual({
            group: 1,
            private: 0,
        });
    });
});

describe('getLimitsView 生效上限', () => {
    it('显式值优先, 其余 kind 回落该会话类型的默认值', () => {
        setLimit('live', { id: '100', type: 'group' }, 3);
        const session = findSession('group', '100');
        expect(session).toBeDefined();
        expect(session?.limits).toEqual({ live: 3 });
        expect(session?.effective).toEqual({
            live: 3,
            online: 1,
            dyn: 1,
            collection: 1,
        });
    });

    it('显式 0 是有效生效值', () => {
        setLimit('dyn', { id: '100', type: 'group' }, 0);
        expect(findSession('group', '100')?.effective.dyn).toBe(0);
    });

    it('私聊走私聊默认值', () => {
        setLimit('live', { id: '200', type: 'private' }, 2);
        const session = findSession('private', '200');
        expect(session?.effective).toEqual({
            live: 2,
            online: 0,
            dyn: 0,
            collection: 0,
        });
    });

    it('超管私聊的生效值全为 null (无上限)', () => {
        setAdminUsers(['200']);
        setLimit('live', { id: '200', type: 'private' }, 2);
        const session = findSession('private', '200');
        expect(session?.unlimited).toBe(true);
        expect(session?.effective).toEqual({
            live: null,
            online: null,
            dyn: null,
            collection: null,
        });
    });
});

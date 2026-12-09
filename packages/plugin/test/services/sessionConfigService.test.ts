/**
 * SessionConfigService 会话配置查询/写入
 *
 * 默认开启语义: 缺记录即视为启用, 仅显式 enabled:false 才禁用。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

import { sessionConfigService } from '../../src/services/sessionConfigService';
import { SessionConfigStore } from '../../src/store/sessionConfigStore';
import {
    resetFakeState,
    setGlobalPushTypes,
} from '../helpers/pluginState';

beforeEach(() => {
    resetFakeState();
    SessionConfigStore.getInstance().reset();
});

describe('isSessionEnabled 默认开启', () => {
    it('缺记录的群视为启用', () => {
        expect(
            sessionConfigService.isSessionEnabled('1', 'group'),
        ).toBe(true);
        expect(sessionConfigService.isGroupEnabled('1')).toBe(true);
    });

    it('缺记录的私聊视为启用', () => {
        expect(
            sessionConfigService.isSessionEnabled('1', 'private'),
        ).toBe(true);
    });

    it('显式禁用后返回 false', () => {
        sessionConfigService.setSessionEnabled('1', 'group', false);
        expect(sessionConfigService.isGroupEnabled('1')).toBe(false);
        expect(
            sessionConfigService.isSessionEnabled('1', 'private'),
        ).toBe(true);
    });

    it('禁用后再启用恢复默认', () => {
        sessionConfigService.setSessionEnabled('1', 'group', false);
        sessionConfigService.setSessionEnabled('1', 'group', true);
        expect(sessionConfigService.isGroupEnabled('1')).toBe(true);
    });
});

describe('isLiveMentionAllEnabled 默认关闭', () => {
    it('缺记录返回 false', () => {
        expect(
            sessionConfigService.isLiveMentionAllEnabled('1'),
        ).toBe(false);
    });

    it('开启后返回 true', () => {
        sessionConfigService.setLiveMentionAll('1', true);
        expect(
            sessionConfigService.isLiveMentionAllEnabled('1'),
        ).toBe(true);
    });

    it('与启用开关相互独立', () => {
        sessionConfigService.setSessionEnabled('1', 'group', false);
        sessionConfigService.setLiveMentionAll('1', true);
        expect(sessionConfigService.isGroupEnabled('1')).toBe(false);
        expect(
            sessionConfigService.isLiveMentionAllEnabled('1'),
        ).toBe(true);
    });
});

describe('批量设置', () => {
    it('一次禁用多个会话', () => {
        sessionConfigService.setSessionsEnabled(
            ['1', '2', '3'],
            'group',
            false,
        );
        expect(sessionConfigService.isGroupEnabled('1')).toBe(false);
        expect(sessionConfigService.isGroupEnabled('2')).toBe(false);
        expect(sessionConfigService.isGroupEnabled('3')).toBe(false);
    });
});

describe('getPushTypeOverride 会话自己的清单', () => {
    it('未设置时返回 null (跟随全局)', () => {
        expect(
            sessionConfigService.getPushTypeOverride('1', 'group'),
        ).toBeNull();
    });

    it('空清单返回空数组, 与跟随全局区分', () => {
        sessionConfigService.setSessionPushTypes('1', 'group', []);
        expect(
            sessionConfigService.getPushTypeOverride('1', 'group'),
        ).toEqual([]);
    });

    it('返回拷贝, 调用方修改不影响存储', () => {
        sessionConfigService.setSessionPushTypes('1', 'group', [
            'start_stream',
        ]);
        const first = sessionConfigService.getPushTypeOverride(
            '1',
            'group',
        );
        first?.push('end_stream');
        expect(
            sessionConfigService.getPushTypeOverride('1', 'group'),
        ).toEqual(['start_stream']);
    });
});

describe('getPushTypes 生效清单', () => {
    it('无覆盖时取全局清单', () => {
        setGlobalPushTypes(['start_stream', 'end_stream']);
        expect(
            sessionConfigService.getPushTypes('1', 'group'),
        ).toEqual(['start_stream', 'end_stream']);
    });

    it('有覆盖时优先会话清单', () => {
        setGlobalPushTypes(['start_stream']);
        sessionConfigService.setSessionPushTypes('1', 'group', [
            'end_stream',
        ]);
        expect(
            sessionConfigService.getPushTypes('1', 'group'),
        ).toEqual(['end_stream']);
    });

    it('自定义空清单时生效值为空, 不回落全局', () => {
        setGlobalPushTypes(['start_stream', 'end_stream']);
        sessionConfigService.setSessionPushTypes('1', 'private', []);
        expect(
            sessionConfigService.getPushTypes('1', 'private'),
        ).toEqual([]);
    });

    it('返回拷贝, 调用方修改不影响全局清单', () => {
        setGlobalPushTypes(['start_stream']);
        const first = sessionConfigService.getPushTypes('1', 'group');
        first.push('end_stream');
        expect(
            sessionConfigService.getPushTypes('1', 'group'),
        ).toEqual(['start_stream']);
    });
});

describe('isPushTypeEnabled 逐类型判定', () => {
    it('跟随全局时按全局清单判定', () => {
        setGlobalPushTypes(['start_stream']);
        expect(
            sessionConfigService.isPushTypeEnabled(
                '1',
                'group',
                'start_stream',
            ),
        ).toBe(true);
        expect(
            sessionConfigService.isPushTypeEnabled(
                '1',
                'group',
                'end_stream',
            ),
        ).toBe(false);
    });

    it('自定义清单可开启全局已关闭的类型', () => {
        setGlobalPushTypes(['start_stream']);
        sessionConfigService.setSessionPushTypes('1', 'group', [
            'end_stream',
        ]);
        expect(
            sessionConfigService.isPushTypeEnabled(
                '1',
                'group',
                'start_stream',
            ),
        ).toBe(false);
        expect(
            sessionConfigService.isPushTypeEnabled(
                '1',
                'group',
                'end_stream',
            ),
        ).toBe(true);
    });

    it('自定义空清单时任何类型都不接收, 不回落全局', () => {
        setGlobalPushTypes(['start_stream', 'end_stream']);
        sessionConfigService.setSessionPushTypes('1', 'group', []);
        expect(
            sessionConfigService.isPushTypeEnabled(
                '1',
                'group',
                'start_stream',
            ),
        ).toBe(false);
        expect(
            sessionConfigService.isPushTypeEnabled(
                '1',
                'group',
                'end_stream',
            ),
        ).toBe(false);
    });

    it('同号群与私聊各自独立判定', () => {
        setGlobalPushTypes(['start_stream', 'end_stream']);
        sessionConfigService.setSessionPushTypes('1', 'group', [
            'start_stream',
        ]);
        expect(
            sessionConfigService.isPushTypeEnabled(
                '1',
                'group',
                'end_stream',
            ),
        ).toBe(false);
        expect(
            sessionConfigService.isPushTypeEnabled(
                '1',
                'private',
                'end_stream',
            ),
        ).toBe(true);
    });

    it('会话之间互不影响', () => {
        setGlobalPushTypes(['start_stream']);
        sessionConfigService.setSessionPushTypes('1', 'group', [
            'end_stream',
        ]);
        expect(
            sessionConfigService.isPushTypeEnabled(
                '2',
                'group',
                'start_stream',
            ),
        ).toBe(true);
        expect(
            sessionConfigService.isPushTypeEnabled(
                '2',
                'group',
                'end_stream',
            ),
        ).toBe(false);
    });
});

describe('filterPushTargets 目标过滤', () => {
    const targets = [
        { id: '1', type: 'group' as const },
        { id: '2', type: 'group' as const },
        { id: '3', type: 'private' as const },
    ];

    it('保留生效清单包含该类型的会话, 返回新数组', () => {
        setGlobalPushTypes(['start_stream']);
        sessionConfigService.setSessionPushTypes('2', 'group', [
            'end_stream',
        ]);
        const filtered = sessionConfigService.filterPushTargets(
            targets,
            'start_stream',
        );
        expect(filtered.map((target) => target.id)).toEqual([
            '1',
            '3',
        ]);
        expect(filtered).not.toBe(targets);
        expect(targets).toHaveLength(3);
    });

    it('会话自己的清单可开启全局已关闭的类型', () => {
        setGlobalPushTypes(['start_stream']);
        sessionConfigService.setSessionPushTypes('1', 'group', [
            'end_stream',
        ]);
        const filtered = sessionConfigService.filterPushTargets(
            targets,
            'end_stream',
        );
        expect(filtered.map((target) => target.id)).toEqual(['1']);
    });

    it('空目标是空结果', () => {
        expect(
            sessionConfigService.filterPushTargets(
                [],
                'start_stream',
            ),
        ).toEqual([]);
    });
});

describe('setSessionPushTypes 覆盖与恢复', () => {
    it('null 恢复跟随全局 (字段删除, 非落空清单)', () => {
        setGlobalPushTypes(['start_stream']);
        sessionConfigService.setSessionPushTypes('1', 'group', [
            'end_stream',
        ]);
        sessionConfigService.setSessionPushTypes('1', 'group', null);
        expect(
            sessionConfigService.getPushTypeOverride('1', 'group'),
        ).toBeNull();
        expect(
            sessionConfigService.getPushTypes('1', 'group'),
        ).toEqual(['start_stream']);
    });

    it('与全局等价时删除字段 (顺序无关)', () => {
        setGlobalPushTypes(['start_stream', 'end_stream']);
        sessionConfigService.setSessionPushTypes('1', 'group', [
            'end_stream',
            'start_stream',
        ]);
        expect(
            sessionConfigService.getPushTypeOverride('1', 'group'),
        ).toBeNull();
    });

    it('全局为空时设置空清单也等价于跟随', () => {
        setGlobalPushTypes([]);
        sessionConfigService.setSessionPushTypes('1', 'group', []);
        expect(
            sessionConfigService.getPushTypeOverride('1', 'group'),
        ).toBeNull();
    });

    it('与全局不同则落盘 (含空清单)', () => {
        setGlobalPushTypes(['start_stream']);
        sessionConfigService.setSessionPushTypes('1', 'group', [
            'start_stream',
            'end_stream',
        ]);
        expect(
            sessionConfigService.getPushTypeOverride('1', 'group'),
        ).toEqual(['start_stream', 'end_stream']);

        sessionConfigService.setSessionPushTypes('2', 'group', []);
        expect(
            sessionConfigService.getPushTypeOverride('2', 'group'),
        ).toEqual([]);
    });

    it('全非法清单不落盘, 也不静默变成空清单', () => {
        setGlobalPushTypes(['start_stream']);
        sessionConfigService.setSessionPushTypes('1', 'group', [
            'bogus',
        ] as never);
        expect(
            sessionConfigService.getPushTypeOverride('1', 'group'),
        ).toBeNull();
        expect(
            sessionConfigService.getPushTypes('1', 'group'),
        ).toEqual(['start_stream']);
    });

    it('null 恢复跟随全局时字段消失, 其它字段保留', () => {
        setGlobalPushTypes(['start_stream']);
        sessionConfigService.setSessionPushTypes('1', 'group', [
            'end_stream',
        ]);
        sessionConfigService.setSessionEnabled('1', 'group', false);
        sessionConfigService.setSessionPushTypes('1', 'group', null);
        expect(
            sessionConfigService.getPushTypeOverride('1', 'group'),
        ).toBeNull();
        expect(sessionConfigService.isGroupEnabled('1')).toBe(false);
    });

    it('与启用开关相互独立', () => {
        setGlobalPushTypes(['start_stream']);
        sessionConfigService.setSessionPushTypes('1', 'group', [
            'end_stream',
        ]);
        sessionConfigService.setSessionEnabled('1', 'group', false);
        expect(sessionConfigService.isGroupEnabled('1')).toBe(false);
        expect(
            sessionConfigService.getPushTypeOverride('1', 'group'),
        ).toEqual(['end_stream']);
    });
});

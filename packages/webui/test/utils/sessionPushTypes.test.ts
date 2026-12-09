import { describe, expect, it } from 'vitest';
import type { PushType } from '../../src/types';
import { describePushTypes } from '../../src/utils/sessionPushTypes';

/** 七个推送类型 (期望值写字面量, 不复用被测实现) */
const ALL: PushType[] = [
    'start_stream',
    'end_stream',
    'restart_stream',
    'title_changed',
    'area_changed',
    'offline_title_changed',
    'offline_area_changed',
];

describe('describePushTypes 会话推送类型摘要', () => {
    it('跟随全局且全局全选', () => {
        expect(describePushTypes(null, [...ALL])).toBe(
            '跟随全局 · 全部 7 类',
        );
    });

    it('跟随全局且只有部分类型', () => {
        expect(
            describePushTypes(null, ['start_stream', 'end_stream']),
        ).toBe('跟随全局 · 2 类');
        expect(describePushTypes(null, [])).toBe('跟随全局 · 0 类');
    });

    it('自定义非空清单显示自己的数量', () => {
        expect(
            describePushTypes(['start_stream'], ['start_stream']),
        ).toBe('自定义 · 1/7');
        expect(
            describePushTypes(ALL.slice(0, 3), ALL.slice(0, 3)),
        ).toBe('自定义 · 3/7');
    });

    it('自定义全选仍显示自定义', () => {
        expect(describePushTypes([...ALL], [...ALL])).toBe(
            '自定义 · 7/7',
        );
    });

    it('自定义且为空显示不接收任何变化', () => {
        expect(describePushTypes([], [])).toBe('不接收任何变化');
        // 空清单优先, 不因全局全选而改口
        expect(describePushTypes([], [...ALL])).toBe(
            '不接收任何变化',
        );
    });
});

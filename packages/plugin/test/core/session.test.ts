/**
 * 会话身份
 *
 * 会话 = (类型, 群号或 QQ 号)。键的唯一拼法是 shared 的 sessionRefKey,
 * 从消息事件的唯一派生点是 sessionRefFromEvent; 群/私聊取值、数字 id
 * 转字符串、键拼法均沿用改造前的行为。
 */

import { sessionRefKey } from 'shared';
import { describe, expect, it } from 'vitest';
import { sessionRefFromEvent } from '../../src/core/session';

describe('sessionRefFromEvent', () => {
    it('群聊取群号, 类型为 group', () => {
        const ref = sessionRefFromEvent({
            message_type: 'group',
            group_id: 123456,
            user_id: 999,
        });
        expect(ref).toEqual({ id: '123456', type: 'group' });
    });

    it('私聊取发送者 QQ 号, 类型为 private', () => {
        const ref = sessionRefFromEvent({
            message_type: 'private',
            user_id: 456,
        });
        expect(ref).toEqual({ id: '456', type: 'private' });
    });
});

describe('sessionRefKey', () => {
    it('群聊与私聊各拼一次', () => {
        expect(sessionRefKey({ type: 'group', id: '123' })).toBe(
            'group:123',
        );
        expect(sessionRefKey({ type: 'private', id: '456' })).toBe(
            'private:456',
        );
    });

    it('与旧拼法 <type>:<id> 逐字等值', () => {
        const type = 'group' as const;
        const id = '123';
        expect(sessionRefKey({ type, id })).toBe(`${type}:${id}`);
        expect(sessionRefKey({ type: 'private', id: '456' })).toBe(
            'private:456',
        );
    });
});

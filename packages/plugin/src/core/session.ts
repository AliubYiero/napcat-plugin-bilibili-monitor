import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { SessionRef } from 'shared';

/**
 * 从消息事件取当前会话
 *
 * 群聊取群号, 私聊取发送者 QQ 号; 会话类型随 message_type。
 */
export function sessionRefFromEvent(event: OB11Message): SessionRef {
    const isGroup = event.message_type === 'group';
    return {
        id: String(isGroup ? event.group_id : event.user_id),
        type: isGroup ? 'group' : 'private',
    };
}

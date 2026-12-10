import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import type { MonitorTargetInput } from 'shared';
import { removeLiveMonitor } from '../../services/live/writeService';
import { sendReplyByToInfo } from '../../utils/messageSend';

/** 从消息事件推导当前会话 */
function currentTarget(event: OB11Message): MonitorTargetInput {
    const { message_type, group_id, user_id } = event;
    const isGroup = message_type === 'group';
    return {
        id: String(isGroup ? group_id : user_id),
        type: isGroup ? 'group' : 'private',
    };
}

/**
 * 删除直播间监听
 */
export const removeLiveHandler = async (
    ctx: NapCatPluginContext,
    event: OB11Message,
    commands: string[],
) => {
    // 获取参数, 直播间号
    const [uid] = commands;
    if (!uid) {
        ctx.logger.debug('未检测到主播UID');
        return;
    }

    const target = currentTarget(event);
    const removed = removeLiveMonitor(uid, target);
    await sendReplyByToInfo(ctx, target, removed.message);
};

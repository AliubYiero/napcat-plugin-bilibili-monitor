import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import type { MonitorTargetInput } from 'shared';
import { addDynMonitors } from '../../services/dyn/writeService';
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
 * 添加主播动态监听
 */
export const addDynHandler = async (
    ctx: NapCatPluginContext,
    event: OB11Message,
    commands: string[],
) => {
    const [uid] = commands;
    if (!uid) {
        ctx.logger.debug('未检测到主播UID');
        return;
    }

    const target = currentTarget(event);
    const results = await addDynMonitors({
        uid,
        targets: [target],
    });
    await sendReplyByToInfo(
        ctx,
        target,
        results.map((item) => item.message).join('\n'),
    );
};

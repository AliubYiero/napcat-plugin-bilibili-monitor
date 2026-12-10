import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import { sessionRefFromEvent } from '../../core/session';
import { removeLiveMonitor } from '../../services/live/writeService';
import { sendReplyByToInfo } from '../../utils/messageSend';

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

    const target = sessionRefFromEvent(event);
    const removed = removeLiveMonitor(uid, target);
    await sendReplyByToInfo(ctx, target, removed.message);
};

import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import { sessionRefFromEvent } from '../../core/session';
import { removeDynMonitor } from '../../services/dyn/writeService';
import { sendReplyByToInfo } from '../../utils/messageSend';

/**
 * 移除主播动态监听
 */
export const removeDynHandler = async (
    ctx: NapCatPluginContext,
    event: OB11Message,
    commands: string[],
) => {
    const [uid] = commands;
    if (!uid) {
        ctx.logger.debug('未检测到主播UID');
        return;
    }

    const target = sessionRefFromEvent(event);
    const removed = await removeDynMonitor(uid, target);
    await sendReplyByToInfo(ctx, target, removed.message);
};

import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import type { UserRole } from '../../core/admin';
import { addDynMonitors } from '../../services/dyn/writeService';
import { sendReplyByToInfo } from '../../utils/messageSend';

/**
 * 添加主播动态监听
 */
export const addDynHandler = async (
    ctx: NapCatPluginContext,
    _event: OB11Message,
    commands: string[],
    userRole: UserRole,
) => {
    const [uid] = commands;
    if (!uid) {
        ctx.logger.debug('未检测到主播UID');
        return;
    }

    const target = userRole.from;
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

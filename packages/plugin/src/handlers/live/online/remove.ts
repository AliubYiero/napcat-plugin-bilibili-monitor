import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import type { UserRole } from '../../../core/admin';
import { biliOnlineMonitorService } from '../../../services/live/onlineMonitorService';

/**
 * 从同接数监听列表移除主播
 */
export const removeOnlineHandler = async (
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

    await biliOnlineMonitorService.remove(uid, userRole.from);
};

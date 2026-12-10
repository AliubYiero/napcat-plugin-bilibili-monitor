import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import type { UserRole } from '../../../core/admin';
import { biliOnlineMonitorService } from '../../../services/live/onlineMonitorService';

/**
 * 添加主播到同接数监听列表
 * 前置: 该主播已在直播监听列表; 受当前会话同接监听上限约束
 */
export const addOnlineHandler = async (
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

    await biliOnlineMonitorService.add(uid, userRole.from);
};

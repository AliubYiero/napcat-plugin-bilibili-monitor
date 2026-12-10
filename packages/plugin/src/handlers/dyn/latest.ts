import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import type { UserRole } from '../../core/admin';
import { biliDynamicStoreService } from '../../services/dyn/storeService';

/**
 * 查看主播最新一条动态（输出与推送模板一致）
 */
export const latestDynHandler = async (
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

    await biliDynamicStoreService.latest(uid, userRole.from);
};

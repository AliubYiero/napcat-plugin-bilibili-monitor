import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import { sessionRefFromEvent } from '../../core/session';
import { addLiveMonitors } from '../../services/live/writeService';
import { sendReplyByToInfo } from '../../utils/messageSend';

/**
 * 添加直播间监听
 *
 * 写入口返回结果, 这里只负责把结果翻译成回复 (含补推开播的通知)。
 */
export const addLiveHandler = async (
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
    const results = await addLiveMonitors(
        { uid, targets: [target] },
        { pushStartStream: true },
    );
    await sendReplyByToInfo(
        ctx,
        target,
        results.map((item) => item.message).join('\n'),
    );
};

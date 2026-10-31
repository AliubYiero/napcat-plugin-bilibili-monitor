/**
 * 输出合集监听指令帮助
 *
 * 合集指令并进动态面板 (design: 不新增面板与图片), 故这里复用
 * 动态监听的帮助产物 (图片优先 / 文本回退)。
 */

import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import { sendHelpMessage } from '../../utils/helpMessage';
import { HELP_TEXT_MAP } from '../dyn/helpText.generated';

/** 帮助图片文件名 (与动态面板共用) */
const HELP_IMAGE = {
    user: 'bilibili-dynamic-monitor-User.png',
    admin: 'bilibili-dynamic-monitor-Admin.png',
    superAdmin: 'bilibili-dynamic-monitor-SuperAdmin.png',
} as const;

/** 输出动态监听面板 (其中已包含合集指令组) */
export const helpCollectionHandler = async (
    ctx: NapCatPluginContext,
    event: OB11Message,
) => {
    await sendHelpMessage(ctx, event, {
        imageMap: HELP_IMAGE,
        textMap: HELP_TEXT_MAP,
    });
};

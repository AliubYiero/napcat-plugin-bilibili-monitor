/**
 * 添加合集监听
 *
 * 用法:
 * - `#bili collection add <链接>` 链接自带类型时免探测
 * - `#bili collection add <uid> <listId>` 无类型时自动探测系列/合集
 * - `#bili collection add <uid> <listId> <series|season>` 显式指定类型
 *
 * 首次绑定只建立监听基线, 不推送历史稿件 (design D4)。
 */

import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import type {
    AddCollectionMonitorRequest,
    CollectionKind,
    MonitorTargetInput,
    SessionRef,
} from 'shared';
import type { UserRole } from '../../core/admin';
import { addCollectionMonitors } from '../../services/collection/writeService';
import { sendReplyByToInfo } from '../../utils/messageSend';

/**
 * 会话身份 -> 监听目标
 *
 * 会话身份由分发层推导, 这里只做命名与类型收窄。
 */
export function currentCollectionTarget(
    session: SessionRef,
): MonitorTargetInput {
    return session;
}

/** 用法说明 */
export const COLLECTION_ADD_USAGE = [
    '用法:',
    '#bili collection add <系列/合集链接>',
    '#bili collection add <uid> <列表id>',
    '#bili collection add <uid> <列表id> <series|season>',
].join('\n');

/** 把参数解析成请求 (链接优先, 其余按 uid/listId/kind 位置) */
function parseAddArgs(
    commands: string[],
    target: MonitorTargetInput,
): AddCollectionMonitorRequest | null {
    const [first, second, third] = commands;
    if (!first) return null;

    if (first.includes('/')) {
        return { link: first, targets: [target] };
    }

    if (!second) return null;
    const kind: CollectionKind | undefined =
        third === 'series' || third === 'season' ? third : undefined;
    return { uid: first, listId: second, kind, targets: [target] };
}

/** 处理合集监听添加 */
export const addCollectionHandler = async (
    ctx: NapCatPluginContext,
    _event: OB11Message,
    commands: string[],
    userRole: UserRole,
) => {
    const target = currentCollectionTarget(userRole.from);
    const request = parseAddArgs(commands, target);
    if (!request) {
        await sendReplyByToInfo(ctx, target, COLLECTION_ADD_USAGE);
        return;
    }

    const results = await addCollectionMonitors(request);
    const lines = results.map((item) => item.message);
    if (results.some((item) => item.ok)) {
        lines.push('(首次监听只建立基线, 之前的稿件不会推送)');
    }
    await sendReplyByToInfo(ctx, target, lines.join('\n'));
};

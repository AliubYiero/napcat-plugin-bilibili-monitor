/**
 * 移除合集监听
 *
 * 只查本地记录, 不发上游请求。只给列表 id 时按当前会话匹配:
 * 同一 id 同时命中系列与合集时要求补类型, 且一条都不删。
 */

import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import type { CollectionKind } from 'shared';
import type { UserRole } from '../../core/admin';
import { removeCollectionMonitor } from '../../services/collection/writeService';
import { BiliCollectionMonitorStore } from '../../store/biliCollectionMonitorStore';
import { sendReplyByToInfo } from '../../utils/messageSend';
import { currentCollectionTarget } from './add';

/** 用法说明 */
export const COLLECTION_REMOVE_USAGE = [
    '用法:',
    '#bili collection remove <列表id>',
    '#bili collection remove <列表id> <series|season>',
].join('\n');

/** 解析类型参数 */
function parseKind(value: string | undefined): CollectionKind | null {
    if (value === 'series' || value === 'season') return value;
    return null;
}

/** 处理合集监听移除 */
export const removeCollectionHandler = async (
    ctx: NapCatPluginContext,
    _event: OB11Message,
    commands: string[],
    userRole: UserRole,
) => {
    const target = currentCollectionTarget(userRole.from);
    const [listId, kindArg] = commands;
    if (!listId) {
        await sendReplyByToInfo(ctx, target, COLLECTION_REMOVE_USAGE);
        return;
    }

    const kind = parseKind(kindArg);
    const store = BiliCollectionMonitorStore.getInstance();
    const matches = store
        .listForTarget(target)
        .filter(
            (monitor) =>
                monitor.listId === listId &&
                (kind === null || monitor.kind === kind),
        );

    if (matches.length === 0) {
        await sendReplyByToInfo(
            ctx,
            target,
            `当前会话没有监听列表 ${listId}`,
        );
        return;
    }

    if (matches.length > 1) {
        await sendReplyByToInfo(
            ctx,
            target,
            `列表 id ${listId} 同时匹配多个类型, 请补类型:\n${COLLECTION_REMOVE_USAGE}`,
        );
        return;
    }

    const [monitor] = matches;
    if (!monitor) return;
    const result = removeCollectionMonitor(
        monitor.mid,
        monitor.kind,
        monitor.listId,
        target,
    );
    const label = monitor.kind === 'series' ? '系列' : '合集';
    await sendReplyByToInfo(
        ctx,
        target,
        result.ok
            ? `已取消监听${label}「${monitor.name || monitor.listId}」`
            : result.message,
    );
};

/**
 * 查看当前会话的合集监听列表
 *
 * 只查本地记录, 不发上游请求 (design: remove/list 都不触网)。
 */

import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import type { UserRole } from '../../core/admin';
import {
    collectionKey,
    getCollectionHealth,
} from '../../services/collection/health';
import { resolveCollectionIdentity } from '../../services/collection/uname';
import { BiliCollectionMonitorStore } from '../../store/biliCollectionMonitorStore';
import { formatTime } from '../../utils/format';
import { sendReplyByToInfo } from '../../utils/messageSend';
import { currentCollectionTarget } from './add';

/** 处理合集监听列表 */
export const listCollectionHandler = async (
    ctx: NapCatPluginContext,
    _event: OB11Message,
    _commands: string[],
    userRole: UserRole,
) => {
    const target = currentCollectionTarget(userRole.from);
    const monitors =
        BiliCollectionMonitorStore.getInstance().listForTarget(
            target,
        );

    if (monitors.length === 0) {
        await sendReplyByToInfo(
            ctx,
            target,
            '当前没有正在监听合集的 UP',
        );
        return;
    }

    const lines = monitors.map((monitor, index) => {
        const label = monitor.kind === 'series' ? '系列' : '合集';
        const { uname } = resolveCollectionIdentity(monitor);
        const health = getCollectionHealth(
            collectionKey(monitor.mid, monitor.kind, monitor.listId),
        );
        const lastCheck = health.lastCheckAt
            ? formatTime(health.lastCheckAt)
            : '尚未检查';
        return `${index + 1}. ${monitor.name || monitor.listId} (${label}) · UP ${uname} (${monitor.mid}) · 最近检查 ${lastCheck}`;
    });

    await sendReplyByToInfo(
        ctx,
        target,
        `当前监听合集的列表:\n${lines.join('\n')}`,
    );
};

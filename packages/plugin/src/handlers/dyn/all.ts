/**
 * 全量动态订阅开关 (仅关注流模式 V2, 超级管理员)
 *
 * - `#bili dyn all`        查看当前会话的全量订阅状态
 * - `#bili dyn all on`     开启: 本会话接收整个关注列表的新动态
 * - `#bili dyn all off`    关闭
 *
 * 与逐主播监听的关系: 开启后本会话不再接收逐主播推送 (被抑制, 记录与
 * B 站关注关系都保留), 关闭即恢复。全量推送另外要求会话未被禁用 ——
 * 这是「会话启用开关只门控指令、不门控推送」的唯一例外。
 */

import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import { isFollowFeedMode } from '../../services/dyn/dynMode';
import { healthSnapshot } from '../../services/health/healthSnapshot';
import { sessionConfigService } from '../../services/sessionConfigService';
import { BiliCookieStore } from '../../store/biliCookieStore';
import { BiliDynMonitorStore } from '../../store/biliDynMonitorStore';
import { sendReply } from '../../utils/messageSend';

/** 从事件取出当前会话标识 */
function sessionOf(event: OB11Message): {
    id: string;
    type: 'private' | 'group';
} {
    return {
        id:
            event.message_type === 'group'
                ? String(event.group_id)
                : String(event.user_id),
        type: event.message_type === 'group' ? 'group' : 'private',
    };
}

/** 开启全量动态订阅 */
export const dynAllOnHandler = async (
    ctx: NapCatPluginContext,
    event: OB11Message,
): Promise<void> => {
    if (!isFollowFeedMode()) {
        await sendReply(
            ctx,
            event,
            '该指令仅在关注流模式 (V2) 下有效\n请在插件配置中把「动态监听模式」切换为关注流后重试',
        );
        return;
    }

    const cookieStore = BiliCookieStore.getInstance();
    if (!cookieStore.has() || cookieStore.isExpired()) {
        await sendReply(
            ctx,
            event,
            'B 站未登录或 Cookie 已失效, 无法开启全量动态订阅',
        );
        return;
    }

    const session = sessionOf(event);
    if (
        sessionConfigService.isDynAllEnabled(session.id, session.type)
    ) {
        await sendReply(ctx, event, '本会话已开启全量动态订阅');
        return;
    }

    sessionConfigService.setDynAllEnabled(
        session.id,
        session.type,
        true,
    );
    const following = BiliDynMonitorStore.getInstance().get().length;
    await sendReply(
        ctx,
        event,
        [
            '已开启本会话的全量动态订阅',
            `将推送 B 站账号关注列表的全部新动态 (普通动态与视频/合集各至多 20 条)`,
            `已单独监听的主播 (${following} 个) 在本会话不再重复推送, 记录保留`,
            '发送 #bili dyn all off 关闭',
        ].join('\n'),
    );
};

/** 关闭全量动态订阅 */
export const dynAllOffHandler = async (
    ctx: NapCatPluginContext,
    event: OB11Message,
): Promise<void> => {
    const session = sessionOf(event);
    if (
        !sessionConfigService.isDynAllEnabled(
            session.id,
            session.type,
        )
    ) {
        await sendReply(ctx, event, '本会话未开启全量动态订阅');
        return;
    }

    sessionConfigService.setDynAllEnabled(
        session.id,
        session.type,
        false,
    );
    await sendReply(
        ctx,
        event,
        '已关闭本会话的全量动态订阅, 逐主播监听推送已恢复',
    );
};

/** 查看全量动态订阅状态 */
export const dynAllStatusHandler = async (
    ctx: NapCatPluginContext,
    event: OB11Message,
): Promise<void> => {
    const session = sessionOf(event);
    const enabled = sessionConfigService.isDynAllEnabled(
        session.id,
        session.type,
    );
    const sessionEnabled = sessionConfigService.isSessionEnabled(
        session.id,
        session.type,
    );
    const feed = healthSnapshot.getFeedHealth();

    const lines: string[] = [
        `动态监听模式: ${isFollowFeedMode() ? '关注流 (V2)' : '逐主播 (V1)'}`,
        `本会话全量订阅: ${enabled ? '已开启' : '未开启'}`,
    ];

    if (enabled) {
        // 两种上限分开说: 丢弃数可精确计数 (已取到但因每会话配额没推),
        // 取流被页数上限截断的剩余量未知, 只由标记表达
        const limitNotes: string[] = [];
        if ((feed.lastDropped ?? 0) > 0) {
            limitNotes.push('因每会话配额未推送');
        }
        if (feed.lastLimitReached) limitNotes.push('已达单轮上限');
        const limitNote =
            limitNotes.length > 0
                ? ` (${limitNotes.join(', ')})`
                : '';
        lines.push(
            `会话推送状态: ${sessionEnabled ? '正常' : '已被禁用 (全量推送同样停止)'}`,
            `关注流基线: ${feed.baselineReady ? '已就绪' : '未就绪'}`,
            `上次对账: ${feed.lastReconcileAt ? new Date(feed.lastReconcileAt).toLocaleString() : '尚未对账'}`,
            `最近检测: ${feed.lastCheckAt ? new Date(feed.lastCheckAt).toLocaleString() : '尚未检测'}`,
            `上次更新数: ${feed.lastUpdateNum ?? 0}, 上次推送: ${feed.lastPushed ?? 0}, 丢弃: ${feed.lastDropped ?? 0}${limitNote}`,
        );
        if (feed.lastError) {
            lines.push(`最近错误: ${feed.lastError}`);
        }
    } else if (!isFollowFeedMode()) {
        lines.push('全量订阅仅在关注流模式 (V2) 下可用');
    }

    await sendReply(ctx, event, lines.join('\n'));
};

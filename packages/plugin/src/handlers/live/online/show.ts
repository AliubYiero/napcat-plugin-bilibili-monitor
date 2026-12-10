/**
 * 查看主播同接变化图表指令
 *
 * - `#bili live online show <主播uid>`：输出指定主播的同接图表
 * - `#bili live online show`：快捷形式, 当前会话同接监听仅 1 个时
 *   直接输出（群聊场景）; 多个时提示并列出监听列表
 *
 * 未监听提示添加指引; 监听但无采样数据提示等待采集;
 * 渲染失败回退文本摘要（指令链路必须可感知, 与推送链路的静默跳过不同）
 */

import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import type { UserRole } from '../../../core/admin';
import { buildOnlineChartSummaryText } from '../../../services/live/onlineChartService';
import { biliOnlineMonitorService } from '../../../services/live/onlineMonitorService';
import { liveSessionService } from '../../../services/live/sessionService';
import { sendReplyByToInfo } from '../../../utils/messageSend';

export const showOnlineHandler = async (
    ctx: NapCatPluginContext,
    _event: OB11Message,
    commands: string[],
    userRole: UserRole,
) => {
    const toInfo = userRole.from;
    const [uidArg] = commands;

    // 解析目标主播：带 uid 直接用; 无参时要求当前会话仅 1 个监听对象
    let uid = uidArg;
    if (!uid) {
        const monitors = biliOnlineMonitorService.list(toInfo);
        if (monitors.length === 0) {
            await sendReplyByToInfo(
                ctx,
                toInfo,
                '当前未监听任何同接数据, 请先使用 #bili live online add <主播uid> 添加',
            );
            return;
        }
        if (monitors.length > 1) {
            await sendReplyByToInfo(
                ctx,
                toInfo,
                `当前会话监听了 ${monitors.length} 个主播的同接数据, 请指定:\n` +
                    monitors
                        .map(
                            (m, i) =>
                                `${i + 1}. ${m.uname || '主播'} (uid: ${m.uid})`,
                        )
                        .join('\n'),
            );
            return;
        }
        uid = monitors[0].uid;
    } else if (
        !biliOnlineMonitorService
            .list(toInfo)
            .some((m) => m.uid === uid)
    ) {
        await sendReplyByToInfo(
            ctx,
            toInfo,
            `主播 ${uid} 未开启同接监听, 请先使用 #bili live online add <主播uid> 添加`,
        );
        return;
    }

    // 快照不足两点时图表没有意义, 直接提示 (直播中的提示带上"稍后再试")
    const view = liveSessionService.view(uid);
    const data = liveSessionService.chartData(uid);
    if (!data || data.onlineSnapshots.length < 2) {
        const uname =
            biliOnlineMonitorService
                .list(toInfo)
                .find((m) => m.uid === uid)?.uname || uid;
        await sendReplyByToInfo(
            ctx,
            toInfo,
            `主播「${uname}」暂无同接采样数据` +
                (view.isLive
                    ? ', 开播采样需要一点时间, 请稍后再试'
                    : ', 同接数据仅在直播期间采集'),
        );
        return;
    }

    // 渲染图表, 失败回退文本摘要
    const message = await liveSessionService.renderChart(data);
    if (message) {
        await sendReplyByToInfo(ctx, toInfo, message);
        return;
    }
    await sendReplyByToInfo(
        ctx,
        toInfo,
        `图表渲染失败, ${buildOnlineChartSummaryText(data)}`,
    );
};

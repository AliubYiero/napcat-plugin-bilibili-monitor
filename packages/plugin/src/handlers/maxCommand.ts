/**
 * 会话上限指令的共享实现
 *
 * 四个 max 指令只在 kind、名词与计数口径上不同, 用法/提示/结果文案
 * 逐字集中在此; 各 handler 文件仅绑定规格表里的一项。
 */

import type { OB11Message } from 'napcat-types/napcat-onebot';
import type { NapCatPluginContext } from 'napcat-types/napcat-onebot/network/plugin/types';
import type { MonitorLimitKind } from 'shared';
import { getUserRole } from '../core/admin';
import { biliDynamicStoreService } from '../services/dyn/storeService';
import {
    getLimit,
    LIMIT_DEFAULTS,
    LIMIT_MAX,
    LIMIT_MIN,
    type LimitTarget,
    listLimits,
    setLimit,
} from '../services/limitService';
import { biliOnlineMonitorService } from '../services/live/onlineMonitorService';
import { biliLiveStoreService } from '../services/live/storeService';
import { BiliCollectionMonitorStore } from '../store/biliCollectionMonitorStore';
import { sendReply } from '../utils/messageSend';
import { toInfoFromEvent } from './live/utils';

/** 单个 kind 的文案与计数口径 */
interface MaxCommandSpec {
    kind: MonitorLimitKind;
    /** 指令路径 (不含 #bili 前缀, 用于拼用法文案) */
    path: string;
    /** 上限名词, 与「查看X上限」「设置X上限」等文案拼接 */
    noun: string;
    /** 范围提示前缀 (逐字, 合集带冒号) */
    rangeLabel: string;
    /** 超管私聊列出自定义上限时的标题 */
    overrideListTitle: string;
    /** 超出上限提醒里的计数单位 (已有 / 无法新增) */
    overLimitUnit: { used: string; add: string };
    /** 当前会话已监听数量 (判定口径由 kind 决定) */
    count: (target: LimitTarget) => number;
}

/** 上限指令的 kind 规格表 (文案逐字对齐各指令原有输出) */
export const MAX_COMMAND_SPECS: Record<
    MonitorLimitKind,
    MaxCommandSpec
> = {
    live: {
        kind: 'live',
        path: 'live max',
        noun: '监听',
        rangeLabel: '监听上限范围',
        overrideListTitle: '自定义上限的会话:',
        overLimitUnit: { used: '订阅', add: '订阅' },
        count: (target) => biliLiveStoreService.list(target).length,
    },
    online: {
        kind: 'online',
        path: 'live online max',
        noun: '同接监听',
        rangeLabel: '同接监听上限范围',
        overrideListTitle: '自定义上限的会话:',
        overLimitUnit: { used: '同接监听', add: '监听' },
        count: (target) =>
            biliOnlineMonitorService.list(target).length,
    },
    dyn: {
        kind: 'dyn',
        path: 'dyn max',
        noun: '动态监听',
        rangeLabel: '动态监听上限范围',
        overrideListTitle: '自定义动态上限的会话:',
        overLimitUnit: { used: '动态订阅', add: '订阅' },
        count: (target) =>
            biliDynamicStoreService.list(target).length,
    },
    collection: {
        kind: 'collection',
        path: 'collection max',
        noun: '合集监听',
        rangeLabel: '合集监听上限范围:',
        overrideListTitle: '自定义合集上限的会话:',
        overLimitUnit: { used: '合集监听', add: '监听' },
        count: (target) =>
            BiliCollectionMonitorStore.getInstance().listForTarget(
                target,
            ).length,
    },
};

/** 上限指令处理函数 (权限与作用域由分发层按参数形态校验) */
export type MaxCommandHandler = (
    ctx: NapCatPluginContext,
    event: OB11Message,
    commands: string[],
) => Promise<void>;

/**
 * 按 kind 规格生成上限指令
 * - 无参数: 查看当前会话上限
 * - 群聊带参: 设置当前群上限 (多余参数宽松忽略)
 * - 私聊带参: 需 <group|private> <id> 指定目标会话
 */
export function createMaxHandler(
    spec: MaxCommandSpec,
): MaxCommandHandler {
    const usageText = [
        '用法:',
        `#bili ${spec.path} 查看${spec.noun}上限`,
        `#bili ${spec.path} <监听数> 设置当前群${spec.noun}上限`,
        `[超管私聊] #bili ${spec.path} <监听数> <group|private> <id> 修改指定会话上限`,
    ].join('\n');

    /** 回复当前会话的上限信息; 私聊仅超管额外列出所有自定义上限 */
    const replyLimitInfo = async (
        ctx: NapCatPluginContext,
        event: OB11Message,
        target: LimitTarget,
    ): Promise<void> => {
        const limit = getLimit(spec.kind, target);
        const current = spec.count(target);
        const lines = [
            `当前会话${spec.noun}上限: ${limit === Infinity ? '无上限' : limit} (已监听 ${current})`,
        ];

        if (
            target.type === 'private' &&
            getUserRole(event).role === 'superAdmin'
        ) {
            const limits = listLimits(spec.kind);
            if (limits.length > 0) {
                lines.push(
                    `\n${spec.overrideListTitle}`,
                    ...limits.map(
                        (item) =>
                            `#${item.type === 'group' ? '群' : '私聊'} ${item.id}: ${item.max}`,
                    ),
                );
            } else {
                lines.push(
                    `\n所有会话均为默认上限 (私聊 ${LIMIT_DEFAULTS[spec.kind].private}, 群聊 ${LIMIT_DEFAULTS[spec.kind].group})`,
                );
            }
        }

        await sendReply(ctx, event, lines.join('\n'));
    };

    /** 设置上限并回复结果; 新上限低于当前监听数时附带提醒 */
    const applyLimit = async (
        ctx: NapCatPluginContext,
        event: OB11Message,
        id: string,
        type: 'private' | 'group',
        max: number,
    ): Promise<void> => {
        const target: LimitTarget = { id, type };
        setLimit(spec.kind, target, max);

        const current = spec.count(target);
        const lines = [
            `已将会话 (${type === 'group' ? '群' : '私聊'} ${id}) ${spec.noun}上限设为 ${max}`,
        ];
        if (current > max) {
            lines.push(
                `当前已有 ${current} 个${spec.overLimitUnit.used}, 超出部分仍会推送, 但无法新增${spec.overLimitUnit.add}`,
            );
        }
        await sendReply(ctx, event, lines.join('\n'));
    };

    return async (ctx, event, commands) => {
        const toInfo = toInfoFromEvent(event);
        const [firstArg, secondArg, thirdArg] = commands;

        // 无参数 → 查看模式
        if (!firstArg) {
            await replyLimitInfo(ctx, event, toInfo);
            return;
        }

        const max = Number(firstArg);
        if (
            !Number.isInteger(max) ||
            max < LIMIT_MIN ||
            max > LIMIT_MAX
        ) {
            await sendReply(
                ctx,
                event,
                `${spec.rangeLabel} ${LIMIT_MIN}~${LIMIT_MAX}\n${usageText}`,
            );
            return;
        }

        // 群聊 → 设置当前群上限 (多余参数宽松忽略)
        if (event.message_type === 'group') {
            await applyLimit(
                ctx,
                event,
                String(event.group_id),
                'group',
                max,
            );
            return;
        }

        // 私聊 → 需要指定目标会话 <group|private> <id>
        if (
            (secondArg !== 'group' && secondArg !== 'private') ||
            !thirdArg
        ) {
            await sendReply(ctx, event, usageText);
            return;
        }
        await applyLimit(ctx, event, thirdArg, secondArg, max);
    };
}

/**
 * 动态监听的写入核心
 *
 * 指令与 WebUI 共用这一份逻辑: 两边只负责把 `MonitorTargetResult[]`
 * 翻译成各自的呈现。写入顺序固定: 校验 uid 与目标 → 重复 → 上限 →
 * 拉取动态验证主播 → 关注边 (关注流模式) → 写记录 → 首拉缓存。
 *
 * 整条删除时的运行时清理与关注回收也在这里完成, 避免两套调用方
 * 各写一遍、各漏一处。
 */

import type {
    AddMonitorRequest,
    MonitorTargetInput,
    MonitorTargetResult,
    MonitorWriteCode,
} from 'shared';
import { api_getDynamicFeed } from '../../api/getDynamicFeed';
import { pluginState } from '../../core/state';
import { BiliCookieStore } from '../../store/biliCookieStore';
import { BiliDynMonitorStore } from '../../store/biliDynMonitorStore';
import {
    dedupeTargets,
    invalidResult,
    isMonitorUid,
    parseMonitorTarget,
    result,
} from '../monitorWriteService';
import { isFollowFeedMode } from './dynMode';
import {
    ensureFollowed,
    forgetReconcileFailure,
    releaseFollow,
} from './followService';
import { getDynLimit, isDynLimitReached } from './limitService';
import { addDynCachedIds, removeDynRuntime } from './runtimeService';

/** 单个目标的判定: done 已定结果, null 表示仍待写入 */
interface Decision {
    target: MonitorTargetInput;
    done: MonitorTargetResult | null;
}

/** 某个会话已监听的主播数 (上限判定口径) */
function countForTarget(
    store: BiliDynMonitorStore,
    target: MonitorTargetInput,
): number {
    return store
        .get()
        .filter((monitor) =>
            monitor.to.some(
                (item) =>
                    item.type === target.type &&
                    item.id === target.id,
            ),
        ).length;
}

/** 上限文案 (沿用指令侧措辞) */
function dynLimitMessage(
    target: MonitorTargetInput,
    current: number,
): string {
    const limit = getDynLimit(target);
    const limitText = limit === Infinity ? '无上限' : String(limit);
    return target.type === 'private'
        ? `私聊动态监听上限为 ${limitText}, 当前监听数已达上限 (${current}/${limitText}), 请先移除现有订阅`
        : `当前动态监听数已达上限 (${current}/${limitText}), 请先移除现有订阅`;
}

/** 把尚未写入的目标统一标成失败 (已定结果保持不变) */
function fillFailures(
    decisions: Decision[],
    message: string,
    code: MonitorWriteCode,
): MonitorTargetResult[] {
    return decisions.map(
        (decision) =>
            decision.done ??
            result(decision.target, false, message, code),
    );
}

/**
 * 新增动态监听 (静默: 只建立缓存基线, 不补推历史)
 *
 * 关注流模式下先建立 B 站关注边: 关注失败则整条不写入, 否则关注流
 * 永远收不到该主播的动态。
 */
export async function addDynMonitors(
    request: AddMonitorRequest,
): Promise<MonitorTargetResult[]> {
    const uid = String(request.uid ?? '').trim();
    if (!isMonitorUid(uid)) {
        return [invalidResult('主播 UID 必须是数字')];
    }

    const targets = dedupeTargets(
        (request.targets ?? [])
            .map(parseMonitorTarget)
            .filter(
                (target): target is MonitorTargetInput => !!target,
            ),
    );
    if (targets.length === 0) {
        return [invalidResult('请至少选择一个有效推送会话')];
    }

    const dynStore = BiliDynMonitorStore.getInstance();
    // 先做本地判定: 必然失败的目标不该为它打上游请求
    const decisions: Decision[] = targets.map((target) => {
        if (dynStore.has(uid, target)) {
            const uname = dynStore.getByUid(uid)?.uname ?? '';
            return {
                target,
                done: result(
                    target,
                    false,
                    `主播「${uname || uid}」(${uid}) 已在动态监听列表中, 请勿重复添加`,
                    'duplicate',
                ),
            };
        }
        const current = countForTarget(dynStore, target);
        if (isDynLimitReached(target, current)) {
            return {
                target,
                done: result(
                    target,
                    false,
                    dynLimitMessage(target, current),
                    'limit_reached',
                ),
            };
        }
        return { target, done: null };
    });

    const pending = decisions.filter((decision) => !decision.done);
    if (pending.length === 0) {
        return decisions.map(
            (decision) => decision.done as MonitorTargetResult,
        );
    }

    try {
        const response = await api_getDynamicFeed(uid);
        if (response.code !== 0 || !response.data?.items) {
            if (response.code === -101 || response.code === -352) {
                void BiliCookieStore.getInstance().markExpired();
                return fillFailures(
                    decisions,
                    'B 站登录 Cookie 已失效, 请重新登录后重试',
                    'login_required',
                );
            }
            return fillFailures(
                decisions,
                `未找到主播 ${uid} 的动态, 添加失败 (code=${response.code})`,
                'failed',
            );
        }
        const items = response.data.items;

        const uname = items[0]?.modules.module_author?.name ?? uid;
        const existing = dynStore.getByUid(uid);
        let followState = existing?.followState;
        let followNote = '';
        // 关注流模式先确保关注 (B 站侧副作用), 失败则不写入监听
        if (isFollowFeedMode()) {
            try {
                const followed = await ensureFollowed(
                    uid,
                    existing?.followState,
                );
                followState = followed.followState;
                // 归属说明由 followService 给出: external 不能说成「插件已关注」
                followNote = followed.note ?? '';
            } catch (error) {
                const detail =
                    error instanceof Error
                        ? error.message
                        : String(error);
                pluginState.logger.error(
                    `关注流模式关注主播 ${uid} 失败:`,
                    error,
                );
                return fillFailures(
                    decisions,
                    `关注主播「${uname}」(${uid}) 失败: ${detail}, 添加已取消`,
                    'failed',
                );
            }
        }

        for (const decision of decisions) {
            if (decision.done) continue;
            const { target } = decision;
            dynStore.add(uid, uname, target, followState);
            decision.done = result(
                target,
                true,
                `已开始监听主播「${uname}」(${uid}) 的动态${followNote}`,
            );
        }
        // 立即首拉记录缓存 (不推送)
        addDynCachedIds(
            uid,
            items.map((item) => item.id_str),
        );
    } catch (error) {
        pluginState.logger.error(
            `主播 ${uid} 添加动态监听失败`,
            error,
        );
        return fillFailures(
            decisions,
            `主播 ${uid} 添加动态监听失败`,
            'failed',
        );
    }

    pluginState.logger.info(
        `新增动态监听: ${uid} -> ${decisions
            .filter((decision) => decision.done?.ok)
            .map(
                (decision) =>
                    `${decision.target.type}:${decision.target.id}`,
            )
            .join(', ')}`,
    );
    return decisions.map(
        (decision) => decision.done as MonitorTargetResult,
    );
}

/**
 * 移除单个动态目标
 *
 * 最后一条目标移除后整条记录消失, 同步清理运行时快照, 并回收插件
 * 自己建立的那条关注边; 判据是归属而不是当前模式 —— 从关注流切回
 * 逐主播后归属仍保留, 此时仍必须能取关。
 */
export async function removeDynMonitor(
    uid: string,
    targetInput: MonitorTargetInput,
): Promise<MonitorTargetResult> {
    const target = parseMonitorTarget(targetInput);
    if (!target) return invalidResult('无效的推送会话');

    try {
        const dynStore = BiliDynMonitorStore.getInstance();
        const existing = dynStore.getByUid(uid);
        const uname = existing?.uname ?? '';
        const followState = existing?.followState;
        if (!dynStore.remove(uid, target)) {
            return result(
                target,
                false,
                `未找到主播「${uname || uid}」(${uid}) 的动态监听信息, 移除失败`,
                'not_found',
            );
        }

        let followNote = '';
        // 整条记录已删除 → 同步清理该 uid 的运行时快照与关注边
        if (!dynStore.getByUid(uid)) {
            removeDynRuntime(uid);
            forgetReconcileFailure(uid);
            if (followState === 'plugin') {
                try {
                    const note = await releaseFollow(
                        uid,
                        followState,
                    );
                    followNote = note ? `, ${note}` : '';
                } catch (error) {
                    const detail =
                        error instanceof Error
                            ? error.message
                            : String(error);
                    pluginState.logger.warn(
                        `回收主播 ${uid} 的关注关系失败: ${detail}`,
                    );
                    followNote = `, 但回收 B 站关注失败: ${detail}`;
                }
            }
        }

        pluginState.logger.info(
            `移除动态监听: ${uid} -> ${target.type}:${target.id}`,
        );
        return result(
            target,
            true,
            `已停止监听主播「${uname || uid}」(${uid}) 的动态${followNote}`,
        );
    } catch (error) {
        pluginState.logger.error(
            `主播 ${uid} 移除动态监听失败`,
            error,
        );
        return result(
            target,
            false,
            `主播 ${uid} 移除动态监听失败`,
            'failed',
        );
    }
}

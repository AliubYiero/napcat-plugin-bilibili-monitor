/**
 * 关注归属服务 (关注流模式的 B 站侧副作用)
 *
 * 关注流模式要求主播真的在关注列表里, 因此这个模块负责三件事:
 * 1. 建立 / 查找 Monitor 分组 (插件对关注列表的写入都落在这里)
 * 2. 关注 + 入组, 并给监听记录打上 `followState` (关注归属)
 * 3. 监听被删时, 只回收「插件自己建立的」那条关注边
 *
 * 关注归属存在的理由: 「插件关注了这个人」和「这个人在关注列表里」是两个不同
 * 事实。用户自己的关注被插件取关是不可接受的副作用, 所以只有 `plugin` 允许取关;
 * `external` 一律只删本地记录, 不动 B 站关系。
 */

import type { DynFollowState, DynMonitorMode } from 'shared';
import { api_getFeedAll } from '../../api/getFeedAll';
import {
    api_createRelationTag,
    api_getRelationTags,
    api_getUserRelationTags,
    api_modifyRelation,
    api_setRelationTags,
    RELATION_ERRORS,
    type RelationResponse,
} from '../../api/getRelation';
import { pluginState } from '../../core/state';
import { BiliCookieStore } from '../../store/biliCookieStore';
import { BiliDynMonitorStore } from '../../store/biliDynMonitorStore';
import { healthSnapshot } from '../health/healthSnapshot';
import {
    clearAllDynCachedIds,
    clearDynFeedBaseline,
    getDynFeedBaseline,
    setDynFeedBaseline,
} from './runtimeService';

/** Monitor 分组名 (插件对关注列表的唯一落点) */
export const MONITOR_TAG_NAME = 'Monitor';

/** 惰性获取监听存储 (避免模块加载期触达未初始化的 pluginState.ctx) */
let _monitorStore: BiliDynMonitorStore | null = null;
function monitorStore(): BiliDynMonitorStore {
    if (!_monitorStore) {
        _monitorStore = BiliDynMonitorStore.getInstance();
    }
    return _monitorStore;
}

/** 当前登录的 B 站账号 uid (未登录返回空串) */
export function getBiliAccountUid(): string {
    const store = BiliCookieStore.getInstance();
    return (
        store.getUser()?.uid ?? store.getCookies().DedeUserID ?? ''
    );
}

/** 把写接口的返回码翻译成人话 */
function describeRelationError(res: RelationResponse): string {
    switch (res.code) {
        case RELATION_ERRORS.NOT_LOGGED_IN:
            return 'B 站账号未登录';
        case RELATION_ERRORS.CSRF_INVALID:
            return 'CSRF 校验失败, 请重新登录';
        case RELATION_ERRORS.PRIVACY:
            return '对方隐私设置不允许关注';
        case RELATION_ERRORS.FOLLOW_LIMIT:
            return 'B 站关注数已达上限';
        case RELATION_ERRORS.TAG_NOT_FOUND:
            return 'Monitor 分组不存在';
        case RELATION_ERRORS.NOT_FOLLOWED:
            return '尚未关注该用户';
        case RELATION_ERRORS.USER_NOT_FOUND:
            return 'B 站用户不存在或已注销';
        default:
            return res.message && res.message !== '0'
                ? `B 站返回 ${res.code}: ${res.message}`
                : `B 站返回 ${res.code}`;
    }
}

/** 关注已达上限时抛出的标记错误, 供批量流程立即停止后续关注 */
export class FollowLimitError extends Error {
    constructor() {
        super('B 站关注数已达上限');
        this.name = 'FollowLimitError';
    }
}

/** 读关注分组列表, 找出 Monitor 分组 id (不存在返回 null) */
async function findMonitorTagId(): Promise<number | null> {
    const res = await api_getRelationTags();
    if (res.code !== 0) {
        throw new Error(describeRelationError(res));
    }
    const tag = (res.data ?? []).find(
        (item) => item.name === MONITOR_TAG_NAME,
    );
    return tag ? tag.tagid : null;
}

/**
 * 确保 Monitor 分组存在, 返回其 tagid
 *
 * 不存在则创建; 创建撞上「分组已存在」(可能是并发或名称大小写差异) 时重新查询。
 */
export async function ensureMonitorTag(): Promise<number> {
    const existing = await findMonitorTagId();
    if (existing !== null) return existing;

    const created = await api_createRelationTag(MONITOR_TAG_NAME);
    const tagid = created.data?.tagid;
    if (created.code === 0 && typeof tagid === 'number') {
        pluginState.logger.info(
            `关注流模式: 已创建 ${MONITOR_TAG_NAME} 分组 (tagid ${tagid})`,
        );
        return tagid;
    }
    if (created.code === RELATION_ERRORS.TAG_EXISTS) {
        const again = await findMonitorTagId();
        if (again !== null) return again;
    }
    throw new Error(describeRelationError(created));
}

/** 关注结果 */
export interface FollowResult {
    followState: DynFollowState;
    /** 需要回给用户看的补充说明 (无则 undefined) */
    note?: string;
}

/**
 * 确保主播被关注且位于 Monitor 分组, 并判定关注归属
 *
 * `relation/tag/user` 对「未关注」和「已关注但只在默认分组」都返回空对象,
 * 两者无法区分。因此空对象时用 `tags/addUsers` 探测: 未关注会返回 22105,
 * 返回 0 说明这条关注边本来就在 (只是不在任何自定义分组里) → 归属 external。
 *
 * @param uid 主播 uid
 * @param current 该监听记录已有的关注归属 (已在分组时用于保住 plugin 归属)
 */
export async function ensureFollowed(
    uid: string,
    current?: DynFollowState,
): Promise<FollowResult> {
    const tagId = await ensureMonitorTag();

    const tags = await api_getUserRelationTags(uid);
    if (tags.code !== 0) throw new Error(describeRelationError(tags));
    const groups = tags.data ?? {};
    const inMonitor = Object.hasOwn(groups, String(tagId));

    if (inMonitor) {
        // 已在目标分组: 归属沿用记录里的判定, 缺失时按「用户自己加的」保守处理
        return {
            followState: current === 'plugin' ? 'plugin' : 'external',
        };
    }

    const otherTagIds = Object.keys(groups)
        .map((key) => Number(key))
        .filter((id) => Number.isFinite(id) && id !== tagId);

    if (otherTagIds.length > 0) {
        // 已关注且在其它分组: 只追加 Monitor 分组, 不动原有分组
        const res = await api_setRelationTags(
            [uid],
            [...otherTagIds, tagId],
        );
        if (res.code !== 0)
            throw new Error(describeRelationError(res));
        return {
            followState: current === 'plugin' ? 'plugin' : 'external',
        };
    }

    // 空对象: 可能是未关注, 也可能只在默认分组 —— 用入组探测
    const probe = await api_setRelationTags([uid], [tagId]);
    if (probe.code === 0) {
        return {
            followState: current === 'plugin' ? 'plugin' : 'external',
        };
    }
    if (probe.code === RELATION_ERRORS.TAG_NOT_FOUND) {
        // 分组刚被删掉: 重建后重试一次
        await ensureMonitorTag();
        const retry = await api_setRelationTags([uid], [tagId]);
        if (retry.code === 0) {
            return {
                followState:
                    current === 'plugin' ? 'plugin' : 'external',
            };
        }
        throw new Error(describeRelationError(retry));
    }
    if (probe.code !== RELATION_ERRORS.NOT_FOLLOWED) {
        throw new Error(describeRelationError(probe));
    }

    // 确实未关注: 关注 → 入组, 这条关注边由插件建立
    const follow = await api_modifyRelation(uid, 1);
    if (follow.code === RELATION_ERRORS.FOLLOW_LIMIT) {
        throw new FollowLimitError();
    }
    if (
        follow.code !== 0 &&
        follow.code !== RELATION_ERRORS.ALREADY_FOLLOWED
    ) {
        throw new Error(describeRelationError(follow));
    }
    const tagRes = await api_setRelationTags([uid], [tagId]);
    if (tagRes.code !== 0)
        throw new Error(describeRelationError(tagRes));
    return { followState: 'plugin' };
}

/**
 * 回收插件建立的关注边 (监听整条删除时调用)
 *
 * 只对 `plugin` 动手。动手前必须现查分组 (不信任快照):
 * - 已不在 Monitor 分组: 用户自己改过, 不动
 * - 除 Monitor 外还有其它分组: 只从 Monitor 移出, 保留关注
 * - 只剩 Monitor: 取消关注
 *
 * @returns 给用户看的说明 (未做任何 B 站操作时返回 null)
 */
export async function releaseFollow(
    uid: string,
    followState: DynFollowState | undefined,
): Promise<string | null> {
    if (followState !== 'plugin') return null;

    const tagId = await findMonitorTagId();
    if (tagId === null) return null;

    const tags = await api_getUserRelationTags(uid);
    if (tags.code !== 0) throw new Error(describeRelationError(tags));
    const groups = tags.data ?? {};
    if (!Object.hasOwn(groups, String(tagId))) return null;

    const others = Object.keys(groups)
        .map((key) => Number(key))
        .filter((id) => Number.isFinite(id) && id !== tagId);

    if (others.length === 0) {
        const res = await api_modifyRelation(uid, 2);
        if (res.code !== 0)
            throw new Error(describeRelationError(res));
        return '已取消对该主播的关注';
    }

    const res = await api_setRelationTags([uid], others);
    if (res.code !== 0) throw new Error(describeRelationError(res));
    return `已从 ${MONITOR_TAG_NAME} 分组移出 (保留你在其它分组的关注)`;
}

/** 一次模式对账的结果 */
export interface ReconcileResult {
    /** 本次判定为 plugin 归属 (即由插件关注) 的数量 */
    owned: number;
    /** 本次判定为 external 归属 (用户原有) 的数量 */
    external: number;
    /** 关注失败的主播 */
    failures: Array<{ uid: string; uname: string; message: string }>;
}

/**
 * 切到关注流模式: 建组 → 逐个确保关注 + 入组 → 打 followState → 取基线
 *
 * 幂等: 已完成的记录再跑一次不会产生多余写操作 (入组探测返回 0 即结束)。
 * 任一主播关注失败都不中断整批, 只有关注数达上限才立即停止后续关注。
 */
export async function reconcileToFollowFeed(): Promise<ReconcileResult> {
    const result: ReconcileResult = {
        owned: 0,
        external: 0,
        failures: [],
    };
    const monitors = monitorStore().get();

    let limited = false;
    for (const monitor of monitors) {
        if (limited) {
            result.failures.push({
                uid: monitor.uid,
                uname: monitor.uname,
                message: '关注数已达上限, 已跳过',
            });
            continue;
        }
        try {
            const { followState } = await ensureFollowed(
                monitor.uid,
                monitor.followState,
            );
            monitorStore().setFollowState(monitor.uid, followState);
            if (followState === 'plugin') result.owned += 1;
            else if (followState === 'external') result.external += 1;
        } catch (error) {
            const message =
                error instanceof Error
                    ? error.message
                    : String(error);
            result.failures.push({
                uid: monitor.uid,
                uname: monitor.uname,
                message,
            });
            if (error instanceof FollowLimitError) limited = true;
        }
    }

    // 取一次关注流首页拿基线: 之后每轮先探测再按需翻页
    const feed = await api_getFeedAll({});
    if (feed.code !== 0) {
        throw new Error(describeRelationError(feed));
    }
    const baseline = feed.data?.update_baseline;
    if (!baseline) {
        throw new Error('关注流未返回 update_baseline');
    }
    setDynFeedBaseline({
        ownerUid: getBiliAccountUid(),
        baseline,
        updateNum: 0,
        checkedAt: Date.now(),
    });
    healthSnapshot.setFeedBaselineReady(true);

    // 上一模式 (逐主播) 的缓存对关注流一定滞后, 交接给新模式前清空
    clearAllDynCachedIds();

    return result;
}

/** 切回逐主播模式: 摘掉关注归属标记 → 清基线 → 清缓存 */
export function reconcileToPerUid(): void {
    monitorStore().clearAllFollowState();
    clearDynFeedBaseline();
    healthSnapshot.setFeedBaselineReady(false);
    // 关注流模式的缓存是整条流的增量, 与逐主播模式的首轮判定不兼容
    clearAllDynCachedIds();
}

/**
 * 当前数据与目标模式是否不一致 (决定这一 tick 要不要跑对账)
 *
 * 不持久化 activeMode: 从数据本身推导当前所处的模式 ——
 * 关注流模式 = 基线存在且所有监听记录都带关注归属;
 * 逐主播模式 = 没有任何关注归属且没有基线。
 * 这样重启后依然是幂等的, 也不会多出一个可能与实际脱节的字段。
 */
export function needsModeReconcile(mode: DynMonitorMode): boolean {
    const monitors = monitorStore().get();
    const baseline = getDynFeedBaseline();
    const ownerUid = getBiliAccountUid();
    const baselineReady =
        baseline !== null && baseline.ownerUid === ownerUid;
    const hasFollowState = monitors.some(
        (monitor) => monitor.followState !== undefined,
    );

    if (mode === 'followFeed') {
        if (!baselineReady) return true;
        return monitors.some(
            (monitor) => monitor.followState === undefined,
        );
    }
    return hasFollowState || baseline !== null;
}

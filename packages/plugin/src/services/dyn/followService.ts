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
 *
 * 对账失败按 uid 退避 (见 reconcilePolicy): 关注不上的主播不能永久卡住轮询,
 * 否则关注流模式会一直停在「对账中」, 一条动态都不推。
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
    hasOwnershipMarks,
    hasPendingOwnership,
} from './reconcilePolicy';
import {
    clearAllDynCachedIds,
    clearDynFeedBaseline,
    clearDynFeedPushedIds,
    getDynFeedBaseline,
    setDynFeedBaseline,
} from './runtimeService';

/** Monitor 分组名 (插件对关注列表的唯一落点) */
export const MONITOR_TAG_NAME = 'Monitor';

/** uid -> 上次对账失败时间; 只在内存, 重启后必然重新对账一次 */
const reconcileFailedAt = new Map<string, number>();

/** 忘掉某 uid 的对账失败记录 (移除监听时调用) */
export function forgetReconcileFailure(uid: string): void {
    reconcileFailedAt.delete(uid);
}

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
    /** 追加在 add 成功回执后的归属说明 (总会给出) */
    note: string;
}

/**
 * 已对账但记录里没有归属时的判定: 只有明确记过 plugin 才认作插件建的边
 *
 * `undefined` 一律按 external 处理 —— 宁可漏取关, 不可误取关。代价是这条
 * 关注边会永久保留 (用户可在 B 站手动取消), 换来的是绝不动用户自己的关注。
 */
function classifyOwnership(current?: DynFollowState): DynFollowState {
    return current === 'plugin' ? 'plugin' : 'external';
}

/** 归属对应的用户可见说法 (写在 add 成功的回执里) */
function ownershipNote(followState: DynFollowState): string {
    return followState === 'plugin'
        ? ' (已由插件 B 站账号关注并加入 Monitor 分组)'
        : ' (你在 B 站已关注该主播, 插件不会取关)';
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
        const followState = classifyOwnership(current);
        return { followState, note: ownershipNote(followState) };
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
        const followState = classifyOwnership(current);
        return { followState, note: ownershipNote(followState) };
    }

    // 空对象: 可能是未关注, 也可能只在默认分组 —— 用入组探测
    const probe = await api_setRelationTags([uid], [tagId]);
    if (probe.code === 0) {
        const followState = classifyOwnership(current);
        return { followState, note: ownershipNote(followState) };
    }
    if (probe.code === RELATION_ERRORS.TAG_NOT_FOUND) {
        // 分组刚被删掉: 重建后重试一次
        await ensureMonitorTag();
        const retry = await api_setRelationTags([uid], [tagId]);
        if (retry.code === 0) {
            const followState = classifyOwnership(current);
            return { followState, note: ownershipNote(followState) };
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
    return { followState: 'plugin', note: ownershipNote('plugin') };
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
 * 任一主播关注失败都不中断整批, 只有关注数达上限才立即停止后续关注;
 * 失败者记入退避表, 由 {@link needsModeReconcile} 在窗口结束后再放行重试。
 */
export async function reconcileToFollowFeed(): Promise<ReconcileResult> {
    const result: ReconcileResult = {
        owned: 0,
        external: 0,
        failures: [],
    };
    const monitors = monitorStore().get();
    const wasBaselineReady = isFeedBaselineReady();

    let limited = false;
    for (const monitor of monitors) {
        if (limited) {
            reconcileFailedAt.set(monitor.uid, Date.now());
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
            reconcileFailedAt.delete(monitor.uid);
            if (followState === 'plugin') result.owned += 1;
            else result.external += 1;
        } catch (error) {
            const message =
                error instanceof Error
                    ? error.message
                    : String(error);
            reconcileFailedAt.set(monitor.uid, Date.now());
            result.failures.push({
                uid: monitor.uid,
                uname: monitor.uname,
                message,
            });
            if (error instanceof FollowLimitError) limited = true;
            // 逐 uid 的失败只记 debug: 汇总由调用方 (pollingService) 一条 warn 说清,
            // 否则永久失败的主播每轮都会刷一遍日志
            pluginState.logger.debug(
                `关注流对账: 主播 ${monitor.uid} 关注失败 (${message}), 进入退避窗口`,
            );
        }
    }

    // 只在还没有基线时取一次: 退避重试只补关注关系, 不能重写基线 ——
    // 否则上次成功轮到本次重试之间的动态会被静默跳过
    if (!isFeedBaselineReady()) {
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
    }
    healthSnapshot.setFeedBaselineReady(true);

    // 只在「首次进入关注流」时清缓存: 退避重试不该把已推送的缓存再清一遍,
    // 否则每次重试都会让旧动态被当成新动态重推。
    if (!wasBaselineReady) {
        clearAllDynCachedIds();
        // 已推 id 集合在保留键下, 上面那条清空路径本就会跳过它 ——
        // 不显式清一次, 上个模式残留的 id 会把新模式的动态静默吞掉;
        // 清空后由首轮的「集合为空只登记不推送」重新建立基准
        clearDynFeedPushedIds();
    }

    return result;
}

/**
 * 切回逐主播模式: 清基线 → 清缓存
 *
 * 保留 `followState`: 归属标记描述的是「这条关注边是谁建的」, 与当前用哪种
 * 监听模式无关。清掉它会让 `dyn remove` 再也认不出插件建的关注边 (取关失效),
 * 再切回关注流模式时又会把插件自己建的边误判成 external。
 */
export function reconcileToPerUid(): void {
    reconcileFailedAt.clear();
    clearDynFeedBaseline();
    healthSnapshot.setFeedBaselineReady(false);
    // 关注流模式的缓存是整条流的增量, 与逐主播模式的首轮判定不兼容
    clearAllDynCachedIds();
    // 已推 id 集合同理: 保留键不在上面那条清空路径的范围内, 必须显式清
    clearDynFeedPushedIds();
    const monitors = monitorStore().get();
    if (hasOwnershipMarks(monitors)) {
        pluginState.logger.info(
            '已切回逐主播模式: 关注归属标记保留, 移除监听时仍可回收插件建立的关注',
        );
    }
}

/**
 * 当前账号的基线是否已就绪 (换号视为未就绪)
 *
 * 这是持久化口径: 重启后仍能判定, 因此「模式切换的第一次提示」也用它做闸门,
 * 不会因为内存里的健康快照被重置而重复私聊超管。
 */
export function isFeedBaselineReady(): boolean {
    const baseline = getDynFeedBaseline();
    return (
        baseline !== null && baseline.ownerUid === getBiliAccountUid()
    );
}

/**
 * 当前数据与目标模式是否不一致 (决定这一 tick 要不要跑对账)
 *
 * 不持久化 activeMode: 从数据本身推导当前所处的模式 ——
 * 关注流模式 = 基线就绪, 且没有「待对账」的监听记录;
 * 逐主播模式 = 没有关注流基线 (归属标记两种模式都保留, 不能作为判据)。
 * 这样重启后依然是幂等的, 也不会多出一个可能与实际脱节的字段。
 *
 * 对账失败的主播在退避窗口内不算「待对账」: 否则一个关注不上的 uid
 * 会让每一轮都停在"对账中", 关注流模式永远不推送。
 */
export function needsModeReconcile(mode: DynMonitorMode): boolean {
    const monitors = monitorStore().get();

    if (mode === 'followFeed') {
        if (!isFeedBaselineReady()) return true;
        return hasPendingOwnership(
            monitors,
            reconcileFailedAt,
            Date.now(),
        );
    }
    return getDynFeedBaseline() !== null;
}

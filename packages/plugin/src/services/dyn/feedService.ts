/**
 * 关注流轮询 (动态监听 V2)
 *
 * 一轮的固定形态:
 * 1. `feed/all/update` 探测关注列表的更新数量 (空轮次几乎零成本)
 * 2. 有更新才 `feed/all` 取列表: 响应里的 `update_num` 表示前几条是新的
 * 3. 需要时按 offset 继续翻页 (单轮最多 5 页), 新动态可能跨页
 * 4. 分发:
 *    - 逐主播推送: 只推「监听列表里且不在全量订阅会话」的目标
 *    - 全量订阅: 把本轮的关注流动态推给所有开启的会话 (每会话上限 20 条)
 * 5. 推进基线
 *
 * 与逐主播模式的区别: 一条请求覆盖全部主播, 因此可以把检测频率提得很高。
 * 代价是筛选发生在本地 —— 关注列表里任何人的新动态都会先被拉下来。
 */

import {
    api_checkFeedUpdate,
    api_getFeedAll,
} from '../../api/getFeedAll';
import { pluginState } from '../../core/state';
import type { BiliDynamic } from '../../store/BiliDynamic.type';
import { BiliCookieStore } from '../../store/biliCookieStore';
import { BiliDynMonitorStore } from '../../store/biliDynMonitorStore';
import { sleep } from '../../utils/sleep';
import type { OwnershipResult } from '../collection/ownershipService';
import { healthSnapshot } from '../health/healthSnapshot';
import { sessionConfigService } from '../sessionConfigService';
import { getBiliAccountUid } from './followService';
import { type ParsedDyn, parseBiliDynamic } from './parserService';
import { DYN_PUSH_INTERVAL_MS } from './pushPacing';
import {
    buildDynMessage,
    pushDynToTargets,
    resolveDynOwnership,
} from './pushService';
import {
    addDynCachedIds,
    getDynCachedIds,
    getDynFeedBaseline,
    setDynFeedBaseline,
} from './runtimeService';

/** 单轮最多翻页数 (每页约 20 条, 远超正常更新量) */
const MAX_PAGES = 5;

/** 全量订阅每会话每轮最多推送条数 */
const MAX_ALL_PER_SESSION = 20;

/** 一轮取流与分发的失败/中断信号 (纯数据, 便于单测) */
export interface FeedRoundFlags {
    /** 取流失败 (接口报错或登录失效) */
    failed: boolean;
    /** 取流中途被关停中断 */
    aborted: boolean;
    /** 分发中途被中断 */
    distributedAborted: boolean;
    /** 触到单轮页数上限, 剩余动态被丢弃 */
    truncatedByPageLimit: boolean;
}

/** 一轮的处置结果 */
export interface FeedRoundOutcome {
    /** 是否推进基线 */
    advance: boolean;
    /** 是否标记「已达单轮上限」 */
    limitReached: boolean;
}

/**
 * 判定本轮该不该推进基线 (纯函数)
 *
 * 只有「完整处理完」才推进: 取流失败、关停中断、分发中断都把位置留给下一轮。
 * 基线是账号级游标, 推早了那些没被处理的动态就永久跳过 —— 宁可重推 (由
 * `cachedIds` 兜住) 也不丢。触到页数上限是唯一例外: 位置照样推进, 但要在
 * 状态里标记截断, 否则插件会长期追不上实时。
 */
export function resolveFeedRound(
    flags: FeedRoundFlags,
): FeedRoundOutcome {
    const advance =
        !flags.failed && !flags.aborted && !flags.distributedAborted;
    return {
        advance,
        limitReached: advance && flags.truncatedByPageLimit,
    };
}

/** 惰性获取监听存储 (避免模块加载期触达未初始化的 pluginState.ctx) */
let _dynStore: BiliDynMonitorStore | null = null;
function dynStore(): BiliDynMonitorStore {
    if (!_dynStore) {
        _dynStore = BiliDynMonitorStore.getInstance();
    }
    return _dynStore;
}

/**
 * 关注流的一轮检查 (自捕获错误, 永不 reject)
 *
 * @param shouldAbort 轮询停止时的中断判据
 */
export async function runFollowFeedRound(
    shouldAbort: () => boolean = () => false,
): Promise<void> {
    const cookieStore = BiliCookieStore.getInstance();
    if (!cookieStore.has() || cookieStore.isExpired()) {
        healthSnapshot.setFeedError('B 站未登录或 Cookie 已失效');
        return;
    }

    const baseline = readBaseline();
    if (!baseline) {
        // 无基线: 这一轮只负责建立基线, 不推送 (避免把历史动态当新动态)
        await seedBaseline();
        return;
    }

    // 基线在存储里 (跨重启保留), 但健康快照是内存态:
    // 读到基线即视为就绪, 否则状态页会一直显示「对账中」
    healthSnapshot.setFeedBaselineReady(true);

    try {
        healthSnapshot.beginFeedCheck();
        const probe = await api_checkFeedUpdate(baseline);
        if (probe.code !== 0) {
            handleApiError(
                probe.code,
                probe.message,
                '探测关注流更新',
            );
            return;
        }
        const updateNum = probe.data?.update_num ?? 0;
        healthSnapshot.setFeedUpdateNum(updateNum);
        if (updateNum <= 0) {
            healthSnapshot.addFeedPush(0, 0);
            return;
        }

        const fetched = await fetchNewItems(
            baseline,
            updateNum,
            shouldAbort,
        );
        // 取流没成功时不再取列表; 列表为空时也不用分发 (多半是更新被撤回),
        // 这两种情况都交给下面的 resolveFeedRound 决定是否推进基线
        const distributed =
            fetched.failed ||
            fetched.aborted ||
            fetched.items.length === 0
                ? null
                : await distribute(fetched.items, shouldAbort);
        const outcome = resolveFeedRound({
            failed: fetched.failed,
            aborted: fetched.aborted,
            distributedAborted: distributed?.aborted ?? false,
            truncatedByPageLimit: fetched.truncatedByPageLimit,
        });

        if (outcome.advance) {
            saveBaseline(fetched.nextBaseline ?? baseline, updateNum);
        } else if (fetched.aborted) {
            pluginState.logger.debug(
                '关注流本轮被中断, 基线未推进, 下次从同一位置继续',
            );
        } else if (distributed?.aborted) {
            pluginState.logger.debug(
                `关注流分发被中断 (本轮已推 ${distributed.pushed} 条), 基线未推进`,
            );
        }

        healthSnapshot.addFeedPush(
            distributed?.pushed ?? 0,
            outcome.advance ? fetched.dropped : 0,
        );
        if (outcome.limitReached) {
            healthSnapshot.markFeedLimit();
            pluginState.logger.warn(
                `关注流单轮更新超过 ${MAX_PAGES} 页上限, 已推进基线并丢弃 ${fetched.dropped} 条 (落后比丢失更糟)`,
            );
        }
    } catch (error) {
        healthSnapshot.setFeedError(error);
        pluginState.logger.error('关注流轮询出错:', error);
    }
}

/** 读取当前账号的基线 (换号后视为无基线) */
function readBaseline(): string | null {
    const feed = getDynFeedBaseline();
    if (!feed) return null;
    const ownerUid = getBiliAccountUid();
    if (!ownerUid || feed.ownerUid !== ownerUid) return null;
    return feed.baseline;
}

/** 落一次基线 */
function saveBaseline(baseline: string, updateNum: number): void {
    setDynFeedBaseline({
        ownerUid: getBiliAccountUid(),
        baseline,
        updateNum,
        checkedAt: Date.now(),
    });
    healthSnapshot.setFeedBaselineReady(true);
}

/** 取一次列表并建立基线 (首次进入关注流模式 / 基线丢失时) */
async function seedBaseline(): Promise<void> {
    try {
        const resp = await api_getFeedAll({});
        if (resp.code !== 0) {
            handleApiError(resp.code, resp.message, '建立关注流基线');
            return;
        }
        const baseline = resp.data?.update_baseline;
        if (!baseline) {
            healthSnapshot.setFeedError(
                '关注流未返回 update_baseline',
            );
            return;
        }
        saveBaseline(baseline, 0);
        pluginState.logger.info(
            '关注流基线已建立, 本轮静默 (不推送历史动态)',
        );
    } catch (error) {
        healthSnapshot.setFeedError(error);
        pluginState.logger.error('建立关注流基线出错:', error);
    }
}

/** 本轮到的新动态 */
interface FetchedItems {
    /** 由旧到新的新动态 */
    items: BiliDynamic[];
    /** 因翻页上限被丢弃的条数 */
    dropped: number;
    /** 下一次要用的基线 (第一页返回值) */
    nextBaseline: string | null;
    /** 因翻页上限被截断 (不是接口失败, 也不是中断) */
    truncatedByPageLimit: boolean;
    /** 取流中途失败 (错误已写入健康快照) */
    failed: boolean;
    /** 被调用方中断 */
    aborted: boolean;
}

/**
 * 按 `update_num` 取回本轮的新动态 (必要时翻页)
 *
 * `feed/all` 带基线时的语义: 前 `update_num` 条是新的, 更旧的是历史。
 * 若更新量超过一页, `update_num` 会大于首页条数, 此时必须继续翻页,
 * 否则「监听的主播恰好更新在第二页」就会被漏掉。
 *
 * 失败与中断都显式上报: 调用方据此决定要不要推进基线 ——
 * 取流没走完就推进基线, 等于把没推的动态直接丢掉。
 */
async function fetchNewItems(
    baseline: string,
    updateNum: number,
    shouldAbort: () => boolean,
): Promise<FetchedItems> {
    const collected: BiliDynamic[] = [];
    let nextBaseline: string | null = null;
    let offset: string | undefined;
    let hasMore = true;
    let pages = 0;
    let totalNew = updateNum;
    let failed = false;
    let aborted = false;

    while (
        pages < MAX_PAGES &&
        hasMore &&
        collected.length < totalNew
    ) {
        if (shouldAbort()) {
            aborted = true;
            break;
        }
        const resp = await api_getFeedAll({
            updateBaseline: baseline,
            offset,
        });
        if (resp.code !== 0) {
            handleApiError(resp.code, resp.message, '获取关注流动态');
            failed = true;
            break;
        }
        pages += 1;
        nextBaseline ??= resp.data?.update_baseline ?? null;
        // 首页的 update_num 才是权威值 (后续页为 0)
        if (
            pages === 1 &&
            typeof resp.data?.update_num === 'number'
        ) {
            totalNew = resp.data.update_num;
        }
        const items = resp.data?.items ?? [];
        collected.push(...items);
        hasMore = resp.data?.has_more === true;
        offset = resp.data?.offset;
        if (!offset) break;
    }

    const fresh = collected.slice(0, totalNew);
    const dropped = Math.max(0, totalNew - fresh.length);
    const truncatedByPageLimit =
        !failed && !aborted && pages >= MAX_PAGES && dropped > 0;
    return {
        items: fresh
            .slice()
            .sort(
                (a, b) =>
                    Number(a.modules.module_author?.pub_ts ?? 0) -
                    Number(b.modules.module_author?.pub_ts ?? 0),
            ),
        dropped,
        nextBaseline,
        truncatedByPageLimit,
        failed,
        aborted,
    };
}

/** 一轮分发的产出 */
interface DistributedResult {
    /** 实际推送的条数 (跨会话累计) */
    pushed: number;
    /** 是否被调用方中断 (中断后未处理的动态要留给下一轮) */
    aborted: boolean;
}

/** 待分发的一条动态: 解析与归属判定都已就绪, 两种推送共用 */
interface PreparedItem {
    /** 原始动态条目 */
    raw: BiliDynamic;
    /** 解析结果 */
    parsed: ParsedDyn;
    /** 动态作者 id (UGC_SEASON 是稿件 aid, 归属判定内部会换出真实 mid) */
    uid: string;
    /** 归属判定结论 (预筛后只剩未命中的条目) */
    ownership: OwnershipResult;
}

/**
 * 分发前的按条预筛
 *
 * 归属判定必须**每条动态只做一次**: 放进逐目标循环里会让多会话重复判定
 * 同一稿件, 让位计数也会按会话虚高。这里先过一遍, 逐主播与全量订阅两种
 * 推送共用同一份结论; 命中的条目整条丢弃 (日志与计数在判定里记过)。
 */
async function prepareItems(
    items: BiliDynamic[],
    shouldAbort: () => boolean,
): Promise<{ items: PreparedItem[]; aborted: boolean }> {
    const prepared: PreparedItem[] = [];
    for (const item of items) {
        if (shouldAbort()) return { items: prepared, aborted: true };
        const parsed = parseBiliDynamic(item);
        const uid = String(item.modules.module_author?.mid ?? '');
        const ownership = await resolveDynOwnership(parsed, uid);
        if (ownership.owned) continue;
        prepared.push({ raw: item, parsed, uid, ownership });
    }
    return { items: prepared, aborted: false };
}

/**
 * 分发本轮新动态
 *
 * 逐主播推送只推「该监听的全部目标里没有开全量订阅」的那部分,
 * 开了全量订阅的目标由后面的整轮推送覆盖, 避免同一条推两次。
 */
async function distribute(
    items: BiliDynamic[],
    shouldAbort: () => boolean,
): Promise<DistributedResult> {
    // 归属优先 (D18b): 命中受监听列表的视频动态在这里整条剔除,
    // 后面的逐主播与全量推送都看不到它
    const prepared = await prepareItems(items, shouldAbort);
    if (prepared.aborted) return { pushed: 0, aborted: true };

    const monitors = dynStore().get();
    const monitorByUid = new Map(monitors.map((m) => [m.uid, m]));
    let pushed = 0;

    for (const entry of prepared.items) {
        if (shouldAbort()) return { pushed, aborted: true };
        if (!entry.uid) continue;
        const monitor = monitorByUid.get(entry.uid);
        if (!monitor) continue;

        // 增量缓存: 只记监听池的 id, 同时在本地再挡一次重复 (基线抖动时的保险)
        const known = getDynCachedIds(entry.uid);
        addDynCachedIds(entry.uid, [entry.raw.id_str]);
        if (known.includes(entry.raw.id_str)) continue;

        const targets = monitor.to.filter(
            (toInfo) =>
                !sessionConfigService.isDynAllEnabled(
                    toInfo.id,
                    toInfo.type,
                ),
        );
        if (targets.length === 0) continue;

        if (isShell(entry.parsed)) continue;
        await pushDynToTargets(
            entry.parsed,
            entry.uid,
            targets,
            entry.raw,
            { ownership: entry.ownership },
        );
        pushed += 1;
        await sleep(DYN_PUSH_INTERVAL_MS);
    }

    const all = await pushAllSessions(prepared.items, shouldAbort);
    return { pushed: pushed + all.pushed, aborted: all.aborted };
}

/**
 * 全量订阅: 把本轮关注流动态推给所有开启的会话
 *
 * 每会话上限 20 条: 只推最新的一批, 更早的直接丢弃 (用户要看的是现在)。
 * 会话被禁用 (`enabled === false`) 时不推 —— 这是「启用开关只门控指令」
 * 的唯一例外, 理由见 CONTEXT.md 的「全量动态订阅」。
 */
async function pushAllSessions(
    items: PreparedItem[],
    shouldAbort: () => boolean,
): Promise<DistributedResult> {
    const sessions = sessionConfigService
        .listDynAllSessions()
        .filter((session) =>
            sessionConfigService.isSessionEnabled(
                session.id,
                session.type,
            ),
        );
    if (sessions.length === 0) return { pushed: 0, aborted: false };

    const recent = items.slice(-MAX_ALL_PER_SESSION);
    const droppedByCap = items.length - recent.length;
    if (droppedByCap > 0) {
        healthSnapshot.markFeedLimit();
        pluginState.logger.warn(
            `全量订阅单轮 ${items.length} 条超过每会话上限 ${MAX_ALL_PER_SESSION}, 仅推最新 ${recent.length} 条`,
        );
    }

    let pushed = 0;
    for (const session of sessions) {
        for (const entry of recent) {
            if (shouldAbort()) return { pushed, aborted: true };
            if (isShell(entry.parsed)) continue;
            await pushDynToTargets(
                entry.parsed,
                entry.uid,
                [session],
                entry.raw,
                { ownership: entry.ownership },
            );
            pushed += 1;
            await sleep(DYN_PUSH_INTERVAL_MS);
        }
    }
    return { pushed, aborted: false };
}

/** 空壳动态: 无文本、无图片、无载体卡, 推出去只是一条空白消息 */
function isShell(parsed: ParsedDyn): boolean {
    return buildDynMessage(parsed) === null;
}

/** 统一处理关注流接口的失败 (含 Cookie 失效) */
function handleApiError(
    code: number,
    message: string | undefined,
    action: string,
): void {
    if (code === -101 || code === -352) {
        healthSnapshot.setFeedError('B 站登录 Cookie 已失效');
        void BiliCookieStore.getInstance().markExpired();
        pluginState.logger.warn(`${action}失败: Cookie 已失效`);
        return;
    }
    const text = `B 站返回 ${code}${message ? `: ${message}` : ''}`;
    healthSnapshot.setFeedError(text);
    pluginState.logger.warn(`${action}失败: ${text}`);
}

/**
 * 关注流轮询 (动态监听 V2)
 *
 * 一轮的固定形态:
 * 1. `feed/all` 取首页: 响应里的 `update_num` 只采集给状态页 (不参与判新),
 *    页内按 id 去重后与「已推 id 集合」比对, 不在集合中的即新动态
 * 2. 之后仅当上一页仍有未登记的 id 才继续翻页 (单轮最多 5 页), 新动态可能跨页
 * 3. 取流结束立即把本轮新 id 全部登记进集合 (与推送解耦)
 * 4. 分发 (集合原本为空时只登记不推送):
 *    - 逐主播推送: 只推「监听列表里且不在全量订阅会话」的目标
 *    - 全量订阅: 把本轮的关注流动态推给所有开启的会话 (普通与视频/合集
 *      各 20 条独立配额, 超出逐条告警)
 * 5. 账本收口: 正常推进基线即提交; 其余一切路径放弃本轮登记并回滚
 *
 * 与逐主播模式的区别: 一条请求覆盖全部主播, 因此可以把检测频率提得很高。
 * 代价是筛选发生在本地 —— 关注列表里任何人的新动态都会先被拉下来。
 */

import { api_getFeedAll } from '../../api/getFeedAll';
import { pluginState } from '../../core/state';
import type { BiliDynamic } from '../../store/BiliDynamic.type';
import { BiliCookieStore } from '../../store/biliCookieStore';
import { BiliDynMonitorStore } from '../../store/biliDynMonitorStore';
import { sleep } from '../../utils/sleep';
import type { OwnershipResult } from '../collection/ownershipService';
import { healthSnapshot } from '../health/healthSnapshot';
import { sessionConfigService } from '../sessionConfigService';
import { FeedRoundLedger } from './feedRoundLedger';
import { getBiliAccountUid } from './followService';
import { type ParsedDyn, parseBiliDynamic } from './parserService';
import { DYN_PUSH_INTERVAL_MS } from './pushPacing';
import { pushDynToTargets, resolveDynOwnership } from './pushService';
import {
    addDynCachedIds,
    addDynFeedPushedIds,
    getDynCachedIds,
    getDynFeedBaseline,
    getDynFeedPushedIds,
    removeDynFeedPushedIds,
    setDynFeedBaseline,
} from './runtimeService';

/** 单轮最多翻页数 (每页约 20 条, 远超正常更新量) */
const MAX_PAGES = 5;

/** 全量订阅每会话每轮最多推送的普通动态条数 */
export const MAX_ALL_PER_SESSION = 20;

/**
 * 全量订阅每会话每轮最多推送的视频/合集类动态条数
 *
 * 与普通动态分开计量: 合计仍有界 (至多两条配额之和), 但合集视频不会
 * 被同期大量普通动态挤出窗口 (D15)。
 */
export const MAX_ALL_VIDEO_PER_SESSION = 20;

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
 * 基线是账号级游标, 推早了那些没被处理的动态就永久跳过 —— 因此不推进时调用方
 * 会把这轮刚登记的 id 回滚掉, 下一轮原样重来 (宁可重推中断轮已发出的少数几条,
 * 也不丢)。触到页数上限是唯一例外: 位置照样推进, 但要在状态里标记截断, 否则
 * 插件会长期追不上实时。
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

/**
 * 归一更新数字段 (纯函数)
 *
 * 上游实测把 `update_num` 返回成字符串 `"0"` 却同时带着新条目, 因此本值
 * 只用于状态页展示, 绝不参与「哪些算新动态」的判定。
 */
export function toUpdateCount(value: unknown): number {
    const num =
        typeof value === 'number'
            ? value
            : typeof value === 'string'
              ? Number(value.trim() === '' ? Number.NaN : value)
              : Number.NaN;
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Math.floor(num);
}

/**
 * 从一页里挑出真正的新动态 (纯函数)
 *
 * 两条过滤同时做: 页内按 `id_str` 去重 (跨页重复条目只保留首次出现),
 * 以及滤掉已推 id 集合里已有的。顺序按上游给出的先后, 排序由调用方决定。
 *
 * 有意不读 `visible`、不读 `module_fold` (含其子 id 列表): 折叠是 B 站
 * 自己的展示机制, 用户明确要求插件不折叠、逐条按独立动态处理 ——
 * 后来者不要"顺手"在这里补上可见性过滤或折叠合并。
 */
export function selectFreshItems(
    items: BiliDynamic[],
    pushedIds: readonly string[],
): BiliDynamic[] {
    const known = new Set(pushedIds);
    const fresh: BiliDynamic[] = [];
    for (const item of items) {
        const id = item.id_str;
        if (!id || known.has(id)) continue;
        known.add(id);
        fresh.push(item);
    }
    return fresh;
}

/**
 * 一页里是否还有未登记的 id (纯函数, 翻页判据)
 *
 * 作为 `known` 传入的集合应包含「已推 id」与「之前页已收集的 id」,
 * 这样跨页重复的条目不会让翻页无休止地继续。
 */
export function hasFreshId(
    items: BiliDynamic[],
    known: readonly string[],
): boolean {
    const seen = new Set(known);
    for (const item of items) {
        const id = item.id_str;
        if (id && !seen.has(id)) return true;
    }
    return false;
}

/** 视频/合集类动态: 全量订阅里单独计量 (D15) */
const VIDEO_CLASS_KINDS: ReadonlySet<ParsedDyn['kind']> = new Set([
    'video',
    'ugc_season',
]);

/** 一轮配额选择的结果 */
export interface CapSelection {
    /** 保留项 (按发布时间旧 → 新, 即推送顺序) */
    kept: PreparedItem[];
    /** 超出配额的条目 (同样按旧 → 新, 供调用方逐条告警) */
    dropped: PreparedItem[];
}

/**
 * 按两条独立配额选择本轮要推送的条目 (纯函数, D15)
 *
 * 普通动态与视频/合集类各有一份配额, 都按发布时间从新到旧取满; 两类
 * 合计仍有界, 但视频/合集不会被同期大量普通动态挤出窗口。
 *
 * 返回的保留项按发布时间旧 → 新排列, 与取流顺序一致 (推送仍按时间
 * 先后发生); 丢弃项同样按旧 → 新, 逐条可枚举, 带 id 与 kind。
 */
export function selectWithinCap(
    items: PreparedItem[],
    normalCap: number,
    videoCap: number,
): CapSelection {
    const normal: PreparedItem[] = [];
    const video: PreparedItem[] = [];
    for (const entry of items) {
        if (VIDEO_CLASS_KINDS.has(entry.parsed.kind)) {
            video.push(entry);
        } else {
            normal.push(entry);
        }
    }
    const byPubTs = (a: PreparedItem, b: PreparedItem) =>
        a.parsed.pubTs - b.parsed.pubTs;
    normal.sort(byPubTs);
    video.sort(byPubTs);

    const split = (entries: PreparedItem[], cap: number) => {
        const cut = Math.max(0, entries.length - Math.max(0, cap));
        return {
            kept: entries.slice(cut),
            dropped: entries.slice(0, cut),
        };
    };
    const normalSplit = split(normal, normalCap);
    const videoSplit = split(video, videoCap);

    return {
        kept: [...normalSplit.kept, ...videoSplit.kept].sort(byPubTs),
        dropped: [...normalSplit.dropped, ...videoSplit.dropped].sort(
            byPubTs,
        ),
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

    // 本轮账本: 登记、提交、放弃是仅有的三个动作, 不变量由账本自己守
    const ledger = new FeedRoundLedger({
        register: addDynFeedPushedIds,
        unregister: removeDynFeedPushedIds,
        saveBaseline,
        log: (message) => pluginState.logger.info(message),
    });

    try {
        healthSnapshot.beginFeedCheck();
        const fetched = await fetchNewItems(baseline, shouldAbort);
        // 更新数只用于状态页展示, 不再作为「有没有新动态」的闸门:
        // 上游实测返回 "0" 的同时仍带着新条目, 按它早退会漏掉整轮。
        // 它随首页响应顺带返回, 不必再单独探测。
        healthSnapshot.setFeedUpdateNum(fetched.updateNum);

        // 集合原本为空意味着这是一次冷启动 (首次开启 / 升级 / 模式切回),
        // 本轮只登记不推送, 避免把首页已有的历史动态灌给用户。
        // 判定必须先于登记: 登记之后集合就不再是空的了。
        const coldStart = getDynFeedPushedIds().length === 0;
        // 取到就登记, 与推送解耦: 之后无论推送成功与否都不再重推同一条。
        ledger.register(fetched.registeredIds);

        // 取流没成功时不再取列表; 列表为空时也不用分发 (多半是更新被撤回),
        // 这两种情况都交给下面的 resolveFeedRound 决定是否推进基线
        const distributed =
            fetched.failed ||
            fetched.aborted ||
            fetched.items.length === 0 ||
            coldStart
                ? null
                : await distribute(fetched.items, shouldAbort);
        const outcome = resolveFeedRound({
            failed: fetched.failed,
            aborted: fetched.aborted,
            distributedAborted: distributed?.aborted ?? false,
            truncatedByPageLimit: fetched.truncatedByPageLimit,
        });

        if (outcome.advance) {
            // 提交: 基线与本轮登记一起生效
            ledger.commit(
                fetched.nextBaseline ?? baseline,
                fetched.updateNum,
            );
        } else if (fetched.aborted) {
            pluginState.logger.debug(
                '关注流本轮被中断, 基线未推进, 下次从同一位置继续',
            );
        } else if (distributed?.aborted) {
            pluginState.logger.debug(
                `关注流分发被中断 (本轮已送达 ${distributed.deliveries} 次), 基线未推进`,
            );
        }

        if (
            coldStart &&
            outcome.advance &&
            fetched.registeredIds.length > 0
        ) {
            pluginState.logger.info(
                `关注流已推 id 集合为空, 本轮只登记不推送 (登记 ${fetched.registeredIds.length} 条)`,
            );
        }

        // 两件事性质不同, 不再混进同一个数字:
        // dropped = 已取到但因每会话配额未推送 (可精确计数);
        // 取流截断量未知, 只由「已达单轮上限」标记表达。
        // 推送数只认「不重复动态条数」: 同一条送达多个会话仍算一条,
        // 实际送达次数另记 (只进诊断日志)。
        ledger.recordPush(
            distributed?.itemsPushed ?? 0,
            distributed?.deliveries ?? 0,
        );
        healthSnapshot.addFeedPush(
            ledger.itemsPushed,
            distributed?.droppedByCap ?? 0,
        );
        if (ledger.deliveries > ledger.itemsPushed) {
            pluginState.logger.debug(
                `关注流本轮去重条目 ${ledger.itemsPushed} 条, 实际送达 ${ledger.deliveries} 次`,
            );
        }
        if (outcome.limitReached) {
            healthSnapshot.markFeedLimit();
            pluginState.logger.warn(
                `关注流单轮已取满 ${MAX_PAGES} 页仍有未登记的新动态, 已推进基线 (剩余量未知, 落后比丢失更糟)`,
            );
        }
    } catch (error) {
        healthSnapshot.setFeedError(error);
        pluginState.logger.error('关注流轮询出错:', error);
    } finally {
        // 未提交的一切路径 (失败 / 中断 / 抛错 / 提前 return) 都撤回本轮
        // 登记, 否则下一轮它们会被当成已推而永久跳过。已提交时是空操作。
        ledger.abandon('本轮未提交');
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
    /** 由旧到新的新动态 (不含已推与页内重复) */
    items: BiliDynamic[];
    /** 本轮新登记的 id (供回滚用), 与 items 一一对应 */
    registeredIds: string[];
    /** 下一次要用的基线 (第一页返回值) */
    nextBaseline: string | null;
    /** 已取满页数且最后一页仍有未登记 id (剩余量未知) */
    truncatedByPageLimit: boolean;
    /** 首页响应里的 update_num (只供状态页; 无首页响应时为 0) */
    updateNum: number;
    /** 取流中途失败 (错误已写入健康快照) */
    failed: boolean;
    /** 被调用方中断 */
    aborted: boolean;
}

/**
 * 取回本轮的新动态 (必要时翻页)
 *
 * 新颖性判据是「id 不在已推集合里」, 与上游的更新数字段无关。
 * 更新数只在首页响应里采集一次 (只写健康快照), 不再额外请求探测接口。
 * 翻页停止条件同样是 id 判据: 首页必取, 之后仅当上一页里仍存在未登记的 id
 * 才继续 (最多 `MAX_PAGES` 页)。这样确实没有新动态的轮次只产生一次请求。
 *
 * 失败与中断都显式上报: 调用方据此决定要不要推进基线 ——
 * 取流没走完就推进基线, 等于把没推的动态直接丢掉。
 */
async function fetchNewItems(
    baseline: string,
    shouldAbort: () => boolean,
): Promise<FetchedItems> {
    // known = 已推 id + 本次已收集的 id: 跨页重复条目因此不会被算成两次
    const known = new Set(getDynFeedPushedIds());
    const items: BiliDynamic[] = [];
    let nextBaseline: string | null = null;
    let offset: string | undefined;
    let hasMore = true;
    let pages = 0;
    let updateNum = 0;
    let lastPageHadFresh = false;
    let failed = false;
    let aborted = false;

    while (pages < MAX_PAGES && hasMore) {
        if (pages > 0 && !lastPageHadFresh) break;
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
        // 只认首页: 翻页响应的 update_num 与「本轮更新量」无关
        if (pages === 1) {
            updateNum = toUpdateCount(resp.data?.update_num);
        }
        nextBaseline ??= resp.data?.update_baseline ?? null;

        const pageItems = resp.data?.items ?? [];
        // 翻页判据: 这一页里是否还有未登记 (既不在已推集合, 也未在本轮前几页出现过)
        // 的 id —— 完全没有新动态的页之后就不必再翻了
        lastPageHadFresh = hasFreshId(pageItems, [...known]);
        const fresh = selectFreshItems(pageItems, [...known]);
        for (const item of fresh) known.add(item.id_str);
        items.push(...fresh);

        hasMore = resp.data?.has_more === true;
        offset = resp.data?.offset;
        if (!offset) break;
    }

    // 「页数用尽」= 已取满 MAX_PAGES 且上游仍表示有下一页; 末页 has_more 为假
    // 说明整条流已经取完, 那不是截断。满足这一条且末页仍有未登记 id, 才说明
    // 后面还有新动态没取到 (剩余量未知)。
    const truncatedByPageLimit =
        !failed &&
        !aborted &&
        pages >= MAX_PAGES &&
        hasMore &&
        lastPageHadFresh;

    return {
        items: items
            .slice()
            .sort(
                (a, b) =>
                    Number(a.modules.module_author?.pub_ts ?? 0) -
                    Number(b.modules.module_author?.pub_ts ?? 0),
            ),
        registeredIds: items.map((item) => item.id_str),
        updateNum,
        nextBaseline,
        truncatedByPageLimit,
        failed,
        aborted,
    };
}

/** 全量订阅一轮的产出 (逐主播路径另有一套计数, 两者最后按 id 并集) */
interface AllSessionResult {
    /** 本轮至少送达一个会话的动态 id (供与逐主播路径并集去重) */
    deliveredIds: string[];
    /** 实际送达次数 (会话 × 条) */
    deliveries: number;
    /** 已取到但因每会话配额未推送的条数 */
    droppedByCap: number;
    /** 是否被调用方中断 (中断后未处理的动态要留给下一轮) */
    aborted: boolean;
}

/** 一轮分发的产出 */
interface DistributedResult {
    /** 至少送达一个目标的不重复动态条数 (逐主播与全量订阅合并去重) */
    itemsPushed: number;
    /** 实际送达次数 (会话 × 条; 只用于诊断日志) */
    deliveries: number;
    /** 已取到但因每会话配额未推送的条数 (可精确计数, 供状态页「丢弃数」) */
    droppedByCap: number;
    /** 是否被调用方中断 (中断后未处理的动态要留给下一轮) */
    aborted: boolean;
}

/** 待分发的一条动态: 解析与归属判定都已就绪, 两种推送共用 */
export interface PreparedItem {
    /** 原始动态条目 */
    raw: BiliDynamic;
    /** 解析结果 */
    parsed: ParsedDyn;
    /** 动态作者 id (UGC_SEASON 是稿件 aid, 归属判定内部会换出真实 mid) */
    uid: string;
    /** 归属判定结论 (命中的条目仍保留: 是否让位由目标会话逐条裁) */
    ownership: OwnershipResult;
}

/**
 * 分发前的按条预筛
 *
 * 归属判定必须**每条动态只做一次**: 放进逐目标循环里会让多会话重复判定
 * 同一稿件。这里先过一遍, 逐主播与全量订阅两种推送共用同一份结论;
 * 命中的条目**不在这里丢弃** —— 是否让位取决于目标会话有没有监听命中
 * 列表, 由推送层逐目标裁决 (日志在判定处, 计数在跳过处)。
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
    // 归属优先 (D18b): 结论在这里算一次, 逐主播与全量推送共用;
    // 命中的条目照常交给推送层, 由它按目标会话决定是否让位
    const prepared = await prepareItems(items, shouldAbort);
    if (prepared.aborted) {
        return {
            itemsPushed: 0,
            deliveries: 0,
            droppedByCap: 0,
            aborted: true,
        };
    }

    const monitors = dynStore().get();
    const monitorByUid = new Map(monitors.map((m) => [m.uid, m]));
    // 逐主播路径的送达按「会话 × 条」累计, 状态页只认去重条目数
    const deliveredIds = new Set<string>();
    let deliveries = 0;

    for (const entry of prepared.items) {
        if (shouldAbort()) {
            return {
                itemsPushed: deliveredIds.size,
                deliveries,
                droppedByCap: 0,
                aborted: true,
            };
        }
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

        // 返回值是实际送达的目标数: 全部让位或全部去重跳过时为 0,
        // 这一条就不算「本轮送达过」
        const sent = await pushDynToTargets(
            entry.parsed,
            entry.uid,
            targets,
            entry.raw,
            { ownership: entry.ownership },
        );
        if (sent > 0) {
            deliveredIds.add(entry.raw.id_str);
            deliveries += sent;
            await sleep(DYN_PUSH_INTERVAL_MS);
        }
    }

    const all = await pushAllSessions(prepared.items, shouldAbort);
    // 同一条动态可能既走逐主播又走全量订阅, 状态页口径必须按 id 并集去重
    for (const id of all.deliveredIds) deliveredIds.add(id);
    return {
        itemsPushed: deliveredIds.size,
        deliveries: deliveries + all.deliveries,
        droppedByCap: all.droppedByCap,
        aborted: all.aborted,
    };
}

/**
 * 全量订阅: 把本轮关注流动态推给所有开启的会话
 *
 * 每会话两条独立配额 (D15): 普通动态至多 20 条, 视频/合集类也至多 20 条,
 * 两类都按发布时间从新到旧取。合计仍有界, 但合集视频不会被同期大量普通
 * 动态挤出窗口。超出的条目逐条告警 (含 id 与 kind) 并标记「已达单轮上限」,
 * 不再静默切片 (D16)。
 *
 * 会话被禁用 (`enabled === false`) 时不推 —— 这是「启用开关只门控指令」
 * 的唯一例外, 理由见 GLOSSARY.md 的「全量动态订阅」。
 */
async function pushAllSessions(
    items: PreparedItem[],
    shouldAbort: () => boolean,
): Promise<AllSessionResult> {
    const sessions = sessionConfigService
        .listDynAllSessions()
        .filter((session) =>
            sessionConfigService.isSessionEnabled(
                session.id,
                session.type,
            ),
        );
    if (sessions.length === 0) {
        return {
            deliveredIds: [],
            deliveries: 0,
            droppedByCap: 0,
            aborted: false,
        };
    }

    const { kept, dropped } = selectWithinCap(
        items,
        MAX_ALL_PER_SESSION,
        MAX_ALL_VIDEO_PER_SESSION,
    );
    if (dropped.length > 0) {
        healthSnapshot.markFeedLimit();
        pluginState.logger.warn(
            `全量订阅单轮 ${items.length} 条超过每会话配额 (普通 ${MAX_ALL_PER_SESSION} 条 / 视频与合集 ${MAX_ALL_VIDEO_PER_SESSION} 条), 丢弃 ${dropped.length} 条`,
        );
        for (const entry of dropped) {
            pluginState.logger.warn(
                `全量订阅超出每会话配额丢弃动态 ${entry.raw.id_str} (${entry.parsed.kind})`,
            );
        }
    }

    const deliveredIds = new Set<string>();
    let deliveries = 0;
    for (const session of sessions) {
        for (const entry of kept) {
            if (shouldAbort()) {
                return {
                    deliveredIds: [...deliveredIds],
                    deliveries,
                    droppedByCap: dropped.length,
                    aborted: true,
                };
            }
            const sent = await pushDynToTargets(
                entry.parsed,
                entry.uid,
                [session],
                entry.raw,
                { ownership: entry.ownership },
            );
            if (sent > 0) {
                deliveredIds.add(entry.raw.id_str);
                deliveries += 1;
                await sleep(DYN_PUSH_INTERVAL_MS);
            }
        }
    }
    return {
        deliveredIds: [...deliveredIds],
        deliveries,
        droppedByCap: dropped.length,
        aborted: false,
    };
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

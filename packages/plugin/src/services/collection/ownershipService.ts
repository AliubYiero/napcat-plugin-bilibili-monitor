/**
 * 视频归属判定 (design D18b - D18g)
 *
 * 回答一个问题: 「这条稿件是否已经由某个**受监听**的合集/系列负责?」
 * 命中则「也在监听该列表」的会话从动态侧让位 (交给合集侧推); 没监听该
 * 列表的会话照常从动态侧收到 —— 让位是按会话的, 不是整条丢弃。
 *
 * 两级结构 (D18c):
 * 1. 本地门槛: 该 UP 没有任何合集监听记录 → 直接未命中, **不产生请求**。
 *    绝大多数被监听的 UP 没有合集订阅, 这道门把新增请求量压到接近零。
 * 2. 上游查询: 合集 (season) 用 view 接口一次判定; 系列 (series) 该接口
 *    无任何痕迹, 只能按受监听的 series_id 逐页枚举稿件接口比对 bvid。
 *
 * 失败一律按未命中处理 (D18f): 宁可重复一条, 不可静默丢一条。
 */

import type { CollectionKind } from 'shared';
import {
    api_getSeriesArchives,
    COLLECTION_FIRST_PAGE,
    COLLECTION_POLL_PAGE_SIZE,
} from '../../api/collectionApi';
import {
    api_getVideoInfo,
    type VideoInfo,
} from '../../api/getVideoInfo';
import { pluginState } from '../../core/state';
import { BiliCollectionMonitorStore } from '../../store/biliCollectionMonitorStore';

/** 判定缓存上限: 与视频去重表同量级, FIFO 淘汰 */
export const OWNERSHIP_CACHE_MAX = 200;

/**
 * 单个系列最多翻几页
 *
 * 受监听的系列通常只有一两个、首页 30 条即覆盖近期投稿; 页数上限只防
 * 「系列很长且每个都受监听」时单条视频动态打穿接口 (design 风险项)。
 */
export const OWNERSHIP_MAX_SERIES_PAGES = 5;

/** 一条判定结论 */
export interface OwnershipResult {
    /** 是否已由某个受监听列表负责 (命中则动态侧让位) */
    owned: boolean;
    /** 命中的列表类型; 未命中为 null */
    kind: CollectionKind | null;
    /** 命中的 series_id / season_id; 未命中为 null */
    listId: string | null;
    /**
     * 命中时该列表所属 UP 的真实 mid; 未命中为 null
     *
     * UGC_SEASON 动态的 hostUid 是稿件 aid, 这里存的是 view 换出的真实
     * mid —— 逐目标判断「该会话是否监听了这个列表」要用它作 store 键。
     */
    mid: string | null;
}

/** 未命中 (共享只读值, 调用方不要修改) */
export const OWNERSHIP_MISS: OwnershipResult = {
    owned: false,
    kind: null,
    listId: null,
    mid: null,
};

/** 判定选项 */
export interface OwnershipOptions {
    /**
     * 调用方给的 mid 是否可信为 UP 的 mid (缺省可信)
     *
     * UGC_SEASON 动态的 `module_author.mid` 实测是稿件 aid 而不是 UP 的 mid
     * (design §3), 传 false 时: 本地门槛退化为「有没有任何合集监听」,
     * 并先用 view 接口换出 `owner.mid` 再筛记录与枚举系列。那次 view 请求
     * 本来就可能为合集判定而打, 不可信 mid 只让它变成必需。
     */
    authorMidTrusted?: boolean;
}

/**
 * 判定缓存 (进程内, 不落盘)
 *
 * 键带上 mid: 归属是「该 UP 的哪些列表包含这条稿件」, mid 是判定输入,
 * 一起进键才不会在调用方传错时串味。FIFO 上限 OWNERSHIP_CACHE_MAX。
 */
const cache = new Map<string, OwnershipResult>();

/** 缓存键 */
function cacheKey(mid: string, bvid: string): string {
    return `${mid}:${bvid}`;
}

/** 写缓存并维持 FIFO 上限 */
function remember(key: string, result: OwnershipResult): void {
    cache.set(key, result);
    // Map 按插入顺序迭代, 超限就丢最早那条
    while (cache.size > OWNERSHIP_CACHE_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
    }
}

/** 清空判定缓存 (测试与重载用) */
export function resetOwnershipCache(): void {
    cache.clear();
}

/** 当前缓存条目数 (测试用) */
export function getOwnershipCacheSize(): number {
    return cache.size;
}

/** 惰性获取记录存储 (模块加载期不触达 pluginState) */
function monitorStore(): BiliCollectionMonitorStore {
    return BiliCollectionMonitorStore.getInstance();
}

/**
 * 取一次视频信息, 失败统一按警告 + null (D18f)
 *
 * 非 0 返回码 (稿件被删 / 不可见 / 风控) 与网络异常都归到这里:
 * 调用方据此按「未命中」处理, 绝不让异常外溢到推送链路。
 */
async function queryVideoInfo(
    bvid: string,
): Promise<VideoInfo | null> {
    try {
        const response = await api_getVideoInfo(bvid);
        if (response.code !== 0 || !response.data) {
            pluginState.logger.warn(
                `(；′⌒\`) 归属判定: 视频信息接口返回 code=${response.code}${response.message ? `, ${response.message}` : ''} (bvid=${bvid}), 按未命中处理`,
            );
            return null;
        }
        return response.data;
    } catch (error) {
        pluginState.logger.warn(
            `(；′⌒\`) 归属判定: 查询视频信息失败 (bvid=${bvid}), 按未命中处理:`,
            error,
        );
        return null;
    }
}

/** 一个系列的枚举结果 */
interface SeriesSearch {
    /** 命中的 series_id; 未命中为 null */
    listId: string | null;
    /** 是否发生过请求失败: 失败的「未命中」不是结论, 不入缓存 */
    failed: boolean;
}

/**
 * 在受监听的系列里找这条稿件
 *
 * 首页未命中就继续翻页, 命中即停; 单页请求失败只告警并跳过该系列 ——
 * 其它系列里仍可能命中, 没必要因为一个失效系列把整轮判定作废。
 */
async function findInSeries(
    mid: string,
    seriesId: string,
    bvid: string,
): Promise<SeriesSearch> {
    for (let page = COLLECTION_FIRST_PAGE; ; page += 1) {
        let response: Awaited<
            ReturnType<typeof api_getSeriesArchives>
        >;
        try {
            response = await api_getSeriesArchives(
                mid,
                seriesId,
                page,
                COLLECTION_POLL_PAGE_SIZE,
            );
        } catch (error) {
            pluginState.logger.warn(
                `(；′⌒\`) 归属判定: 枚举系列 ${seriesId} 第 ${page} 页失败, 跳过该系列:`,
                error,
            );
            return { listId: null, failed: true };
        }
        if (response.code !== 0 || !response.data) {
            pluginState.logger.warn(
                `(；′⌒\`) 归属判定: 系列 ${seriesId} 第 ${page} 页返回 code=${response.code}${response.message ? `, ${response.message}` : ''}, 跳过该系列`,
            );
            return { listId: null, failed: true };
        }

        const { archives, total } = response.data;
        if (archives.some((archive) => archive.bvid === bvid)) {
            return { listId: seriesId, failed: false };
        }
        // 空列表 (系列已失效 / 尚未收录) 与翻到底都到此为止
        if (archives.length === 0)
            return { listId: null, failed: false };
        if (archives.length < COLLECTION_POLL_PAGE_SIZE) {
            return { listId: null, failed: false };
        }
        if (total > 0 && page * COLLECTION_POLL_PAGE_SIZE >= total) {
            return { listId: null, failed: false };
        }
        if (page >= OWNERSHIP_MAX_SERIES_PAGES) {
            pluginState.logger.warn(
                `(；′⌒\`) 归属判定: 系列 ${seriesId} 超过 ${OWNERSHIP_MAX_SERIES_PAGES} 页仍未命中 (bvid=${bvid}), 按未命中处理`,
            );
            return { listId: null, failed: false };
        }
    }
}

/**
 * 判定一条稿件是否落在该 UP 的受监听列表里
 *
 * @param mid 稿件作者的 mid (动态侧的 hostUid); 不可信时见 options
 * @param bvid 稿件 bvid; 空值时直接未命中
 * @param options 见 OwnershipOptions (UGC_SEASON 传 authorMidTrusted: false)
 */
export async function isVideoInMonitoredList(
    mid: string,
    bvid: string,
    options: OwnershipOptions = {},
): Promise<OwnershipResult> {
    if (!bvid) return OWNERSHIP_MISS;

    const trusted = options.authorMidTrusted !== false;
    const all = monitorStore().get();

    // ① 本地门槛: 没有合集监听就一个请求都不发
    if (all.length === 0) return OWNERSHIP_MISS;
    if (trusted && (!mid || !all.some((item) => item.mid === mid))) {
        return OWNERSHIP_MISS;
    }

    // ② 缓存: 同一 bvid 在一轮里会被多条目标反复问
    const key = cacheKey(mid, bvid);
    const cached = cache.get(key);
    if (cached) return cached;

    // ③ 需要 view 的两种情形: 该 UP 有合集监听 (season 判定靠它),
    //    或调用方给的 mid 不可信 (要用 owner.mid 换出真正的 UP)
    const needsSeason =
        trusted &&
        all.some(
            (item) => item.mid === mid && item.kind === 'season',
        );
    let authorMid = mid;
    let seasonId: string | null = null;
    let failed = false;

    if (!trusted || needsSeason) {
        const info = await queryVideoInfo(bvid);
        if (!info) {
            // D18f: 查询失败按未命中; 不可信 mid 换不出真实 UP, 无从判定
            if (!trusted) return OWNERSHIP_MISS;
            failed = true;
        } else {
            // 合集归属靠 view 带回的 season_id, 可信与不可信两条路都要它
            seasonId = info.seasonId;
            if (!trusted) {
                if (!info.ownerMid) {
                    pluginState.logger.warn(
                        `(；′⌒\`) 归属判定: 视频信息里没有作者 mid (bvid=${bvid}), 按未命中处理`,
                    );
                    return OWNERSHIP_MISS;
                }
                authorMid = info.ownerMid;
                // 同一条稿件可能已经按真实 mid 判过 (另一条动态/另一轮)
                const byOwner = cache.get(cacheKey(authorMid, bvid));
                if (byOwner) {
                    remember(key, byOwner);
                    return byOwner;
                }
            }
        }
    }

    const monitors = all.filter((item) => item.mid === authorMid);
    if (monitors.length === 0) {
        // 该 UP 名下一个受监听列表都没有: 结论确定, 可以缓存
        remember(key, OWNERSHIP_MISS);
        return OWNERSHIP_MISS;
    }

    // ④ 合集: view 已经带回所属合集 id, 一次请求即可比对
    if (seasonId) {
        const hit = monitors.find(
            (item) =>
                item.kind === 'season' && item.listId === seasonId,
        );
        if (hit) {
            const result: OwnershipResult = {
                owned: true,
                kind: 'season',
                listId: hit.listId,
                mid: authorMid,
            };
            remember(key, result);
            return result;
        }
    }

    // ⑤ 系列: 逐页枚举, 命中即停
    for (const item of monitors) {
        if (item.kind !== 'series') continue;
        const found = await findInSeries(
            authorMid,
            item.listId,
            bvid,
        );
        if (found.failed) failed = true;
        if (!found.listId) continue;
        const result: OwnershipResult = {
            owned: true,
            kind: 'series',
            listId: found.listId,
            mid: authorMid,
        };
        remember(key, result);
        return result;
    }

    // ⑥ 未命中: 有请求失败时不入缓存, 下一轮重新问 (宁可多打一次请求)
    if (!failed) remember(key, OWNERSHIP_MISS);
    return OWNERSHIP_MISS;
}

/**
 * 该推送目标是否要因归属让位 (逐会话判据)
 *
 * 归属回答「这条稿件归谁推」, 但这个问题的答案取决于「该会话有没有监听
 * 命中的列表」: 同一会话开了全量订阅、另一个会话监听了该合集时, 前者
 * 应照常从动态侧收到, 后者交给合集侧 —— 两边各收到恰好一次。
 *
 * 纯查询, 只读合集监听记录; 命中记录不存在时按未覆盖处理 (宁可从动态侧
 * 多推一条, 也不静默丢)。
 */
export function isOwnershipCoveredForTarget(
    result: OwnershipResult,
    toInfo: { id: string; type: 'private' | 'group' },
): boolean {
    if (
        !result.owned ||
        !result.mid ||
        !result.kind ||
        !result.listId
    ) {
        return false;
    }
    const monitor = monitorStore().find(
        result.mid,
        result.kind,
        result.listId,
    );
    if (!monitor) return false;
    return monitor.to.some(
        (to) => to.id === toInfo.id && to.type === toInfo.type,
    );
}

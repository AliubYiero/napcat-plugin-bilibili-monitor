/**
 * B 站动态运行时快照存储
 *
 * 持久化到 data 目录的 bilibiliDynRuntimeData.json,
 * 结构: { version: 1, data: Record<string, BiliDynRuntimeInfo> }, 键为 uid。
 *
 * 只存运行时数据 (已推送动态 id 缓存), 与监听配置 (BiliDynMonitorStore) 分离。
 * 二者不得互相 import: 孤立 uid 清理与删除级联由 services/dyn/runtime.service.ts
 * 编排, 避免成环。
 */

import { BaseRecordStore } from './BaseRecordStore';
import { isPlainObject } from './storeFile';

const BILI_DYN_RUNTIME_FILENAME = 'bilibiliDynRuntimeData.json';

/** 关注流基线 (关注流模式的账号级读取位置) */
export interface BiliFeedBaseline {
    /** 建立这条基线的账号 uid (DedeUserID), 换号后视为无基线 */
    ownerUid: string;
    /** 上次读到的位置 */
    baseline: string;
    /** 上次探测到的更新数量 */
    updateNum: number;
    /** 上次写入时间 (毫秒) */
    checkedAt: number;
}

/** 单个 uid 的动态运行时快照 */
export interface BiliDynRuntimeInfo {
    /** 已缓存的动态 id_str (FIFO, 上限 100) */
    cachedIds: string[];
    /** 仅保留键 (`_feed`) 使用: 关注流基线, 普通 uid 记录不带此字段 */
    feed?: BiliFeedBaseline;
}

/**
 * 保留键: 关注流基线不是「某个主播的运行时快照」, 而是账号级的读取位置,
 * 借同一份运行时文件承载 (不新开数据文件, 见 ADR 0007), 用这个键与 uid 记录区分。
 */
export const DYN_FEED_RESERVED_KEY = '_feed';

/** 动态缓存 id 上限 */
const DYN_CACHE_MAX = 100;

export function isDynFeedReservedKey(key: string): boolean {
    return key === DYN_FEED_RESERVED_KEY;
}

export class BiliDynRuntimeStore extends BaseRecordStore<BiliDynRuntimeInfo> {
    private static instance: BiliDynRuntimeStore | null = null;

    private constructor() {
        super(BILI_DYN_RUNTIME_FILENAME);
    }

    static getInstance(): BiliDynRuntimeStore {
        if (!BiliDynRuntimeStore.instance) {
            BiliDynRuntimeStore.instance = new BiliDynRuntimeStore();
        }
        return BiliDynRuntimeStore.instance;
    }

    /** 获取某 uid 的已缓存动态 id (返回副本, 调用方可安全持有请求前快照) */
    getCachedIds(uid: string): string[] {
        return [...(this.get(uid)?.cachedIds ?? [])];
    }

    /**
     * 记录一个已推送的动态 id (去重 + FIFO 上限 100, 立即落盘)
     * @returns 是否有新增
     */
    addCachedId(uid: string, id: string): boolean {
        return this.addCachedIds(uid, [id]);
    }

    /**
     * 批量记录动态 id (整页记录, 去重 + FIFO 上限 100, 立即落盘)
     * @returns 是否有新增
     */
    addCachedIds(uid: string, ids: string[]): boolean {
        const existing = this.get(uid)?.cachedIds ?? [];
        const known = new Set(existing);
        const fresh: string[] = [];
        // 逐个判定并即时记入 known: 同一批次内的重复也只保留一份
        for (const id of ids) {
            if (typeof id !== 'string' || known.has(id)) continue;
            known.add(id);
            fresh.push(id);
        }
        if (fresh.length === 0) return false;

        const merged = [...existing, ...fresh];
        const cachedIds =
            merged.length > DYN_CACHE_MAX
                ? merged.slice(merged.length - DYN_CACHE_MAX)
                : merged;
        this.set(uid, { cachedIds });
        return true;
    }

    /** 删除该 uid 的运行时记录 (无记录时不落盘) */
    removeRuntime(uid: string): void {
        this.remove(uid);
    }

    /**
     * 清空所有 uid 的动态缓存 id (保留关注流基线)
     *
     * 只在监听模式切换时调用: 上一模式的缓存对下一模式一定是滞后的
     * (逐主播模式只缓存监听池的增量, 关注流模式缓存的是整条流的增量),
     * 继续沿用会让新模式首轮把旧动态当新动态重推。
     * @returns 被清空的 uid 列表
     */
    clearAllCachedIds(): string[] {
        const cleared = this.keys().filter(
            (uid) => !isDynFeedReservedKey(uid),
        );
        if (cleared.length === 0) return [];
        for (const uid of cleared) delete this.data[uid];
        this.saveToFile();
        return cleared;
    }

    /** 读取关注流基线 (无记录返回 null) */
    getFeedBaseline(): BiliFeedBaseline | null {
        const feed = this.get(DYN_FEED_RESERVED_KEY)?.feed;
        return feed ? { ...feed } : null;
    }

    /** 写入关注流基线 (立即落盘) */
    setFeedBaseline(feed: BiliFeedBaseline): void {
        this.set(DYN_FEED_RESERVED_KEY, { cachedIds: [], feed });
    }

    /** 清除关注流基线 (无记录时不落盘) */
    clearFeedBaseline(): void {
        this.remove(DYN_FEED_RESERVED_KEY);
    }

    /**
     * 清理孤立 uid 的运行时记录 (该 uid 已不在动态监听中)
     * 仅改内存, 不落盘 —— 孤立项会在下次真正写入时自然消失。
     * @returns 被清理的 uid 列表
     */
    pruneOrphans(isValidUid: (uid: string) => boolean): string[] {
        const pruned = this.keys().filter(
            (uid) => !isDynFeedReservedKey(uid) && !isValidUid(uid),
        );
        for (const uid of pruned) delete this.data[uid];
        return pruned;
    }

    protected loadFromFile(): Record<string, BiliDynRuntimeInfo> {
        const raw = super.loadFromFile();
        const out: Record<string, BiliDynRuntimeInfo> = {};
        for (const [uid, value] of Object.entries(raw)) {
            if (isDynFeedReservedKey(uid)) {
                const feed = readFeedBaseline(value);
                if (feed) out[uid] = { cachedIds: [], feed };
                continue;
            }
            const cachedIds = isPlainObject(value)
                ? value.cachedIds
                : undefined;
            if (!Array.isArray(cachedIds)) continue;
            const clean = cachedIds.filter(
                (id): id is string => typeof id === 'string',
            );
            // 空缓存视为无记录
            if (clean.length === 0) continue;
            out[uid] = {
                cachedIds:
                    clean.length > DYN_CACHE_MAX
                        ? clean.slice(clean.length - DYN_CACHE_MAX)
                        : clean,
            };
        }
        return out;
    }

    /** 空 cachedIds 视为无记录, 落盘前清掉; 保留键只看 feed 是否有效 */
    protected normalizeBeforeSave(): void {
        for (const uid of this.keys()) {
            if (isDynFeedReservedKey(uid)) {
                if (!this.data[uid]?.feed) delete this.data[uid];
                continue;
            }
            if ((this.data[uid]?.cachedIds?.length ?? 0) === 0) {
                delete this.data[uid];
            }
        }
    }
}

/** 从原始条目读出一条合法基线 (非法字段一律视为无基线) */
function readFeedBaseline(value: unknown): BiliFeedBaseline | null {
    if (!isPlainObject(value)) return null;
    const feed = value.feed;
    if (!isPlainObject(feed)) return null;
    const { ownerUid, baseline, updateNum, checkedAt } = feed;
    if (typeof ownerUid !== 'string' || !ownerUid) return null;
    if (typeof baseline !== 'string' || !baseline) return null;
    return {
        ownerUid,
        baseline,
        updateNum:
            typeof updateNum === 'number' &&
            Number.isFinite(updateNum)
                ? updateNum
                : 0,
        checkedAt:
            typeof checkedAt === 'number' &&
            Number.isFinite(checkedAt)
                ? checkedAt
                : 0,
    };
}

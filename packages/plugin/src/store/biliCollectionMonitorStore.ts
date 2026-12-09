/**
 * B 站合集监听存储 (监听配置)
 *
 * 「合集监听」是系列 (series) 与合集 (season) 的统称 (见 GLOSSARY.md),
 * 持久化到 data 目录的 bilibiliCollectionMonitors.json,
 * 结构: { version: 1, data: BiliCollectionMonitor[] }
 *
 * 一条记录 = 一个列表在某会话下的监听, 值里带监听基线
 * (lastSeenBvid / lastSeenAt), 轮询服务据此判断新稿。
 */

import type { CollectionKind } from 'shared';
import { BaseStore } from './BaseStore';

const BILI_COLLECTION_MONITOR_FILENAME =
    'bilibiliCollectionMonitors.json';

/** 合法的列表类型 (文件读取时校验) */
export const COLLECTION_KINDS: readonly CollectionKind[] = [
    'series',
    'season',
];

/** 列表类型是否合法 */
export function isCollectionKind(
    value: unknown,
): value is CollectionKind {
    return COLLECTION_KINDS.includes(value as CollectionKind);
}

/** 合集监听推送目标 */
export interface BiliCollectionMonitorToInfo {
    id: string;
    type: 'private' | 'group';
}

/** UP 身份 (名字 + 头像), 写入记录时的入参 */
export interface CollectionIdentity {
    uname: string;
    avatar: string;
}

/** 合集监听记录 */
export interface BiliCollectionMonitor {
    /** UP 的 mid */
    mid: string;
    /** 列表类型: 系列或合集 */
    kind: CollectionKind;
    /** series_id 或 season_id */
    listId: string;
    /** 添加时抓到的列表名 */
    name: string;
    /**
     * UP 名 (三态, 见 design D2): **键缺失** = 尚未抓取 (存量记录, 下轮检查
     * 补抓); `''` = 抓过但没拿到 (不再重试); 有值 = 正常。
     */
    uname?: string;
    /** UP 头像 URL; 三态语义同 {@link BiliCollectionMonitor.uname} */
    avatar?: string;
    /** 推送目标列表 */
    to: BiliCollectionMonitorToInfo[];
    /**
     * 监听基线 (见 GLOSSARY.md):
     * `null` = 尚未建立基线; `''` = 已建立且当时列表为空; 有值 = 正常比对
     */
    lastSeenBvid: string | null;
    /** 基线稿件的 pubdate (秒), 基线稿件被删时用于兜底 */
    lastSeenAt: number;
}

/** 判断两个推送目标是否指向同一会话 */
function isSameTarget(
    a: BiliCollectionMonitorToInfo,
    b: BiliCollectionMonitorToInfo,
): boolean {
    return a.type === b.type && a.id === b.id;
}

/** 三个字段共同构成列表的身份 */
export interface CollectionListKey {
    mid: string;
    kind: CollectionKind;
    listId: string;
}

/** 比较记录的列表身份与给定 key 是否一致 */
function isSameList(
    monitor: BiliCollectionMonitor,
    key: CollectionListKey,
): boolean {
    return (
        monitor.mid === key.mid &&
        monitor.kind === key.kind &&
        monitor.listId === key.listId
    );
}

/** 读取基线: 未建立的 `null` 与「已建立但为空」的 `''` 必须区分 */
function normalizeBaselineBvid(value: unknown): string | null {
    return typeof value === 'string' ? value : null;
}

function normalizeBaselineAt(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value)
        ? value
        : 0;
}

function normalizeTo(value: unknown): BiliCollectionMonitorToInfo[] {
    if (!Array.isArray(value)) return [];
    return value.filter(
        (item): item is BiliCollectionMonitorToInfo =>
            !!item &&
            typeof item.id === 'string' &&
            (item.type === 'group' || item.type === 'private'),
    );
}

/**
 * 归一身份字段, 保持「键在不在」的语义
 *
 * 只有字符串才保留: 缺失 (旧记录) 与非字符串 (手改脏数据) 都不写键,
 * 于是它们一律被识别为待补抓。空串是合法值, 必须原样保留。
 */
function normalizeIdentity(record: {
    uname?: unknown;
    avatar?: unknown;
}): Pick<BiliCollectionMonitor, 'uname' | 'avatar'> {
    const identity: Pick<BiliCollectionMonitor, 'uname' | 'avatar'> =
        {};
    if (typeof record.uname === 'string')
        identity.uname = record.uname;
    if (typeof record.avatar === 'string')
        identity.avatar = record.avatar;
    return identity;
}

export class BiliCollectionMonitorStore extends BaseStore<BiliCollectionMonitor> {
    private static instance: BiliCollectionMonitorStore | null = null;

    private constructor() {
        super(BILI_COLLECTION_MONITOR_FILENAME);
    }

    static getInstance(): BiliCollectionMonitorStore {
        if (!BiliCollectionMonitorStore.instance) {
            BiliCollectionMonitorStore.instance =
                new BiliCollectionMonitorStore();
        }
        return BiliCollectionMonitorStore.instance;
    }

    /** 获取当前内存中的所有合集监听记录 */
    get(): BiliCollectionMonitor[] {
        return this.getAll();
    }

    /** 按列表身份取记录 (不存在返回 undefined) */
    find(
        mid: string,
        kind: CollectionKind,
        listId: string,
    ): BiliCollectionMonitor | undefined {
        const key: CollectionListKey = { mid, kind, listId };
        return this.findItem((item) => isSameList(item, key));
    }

    /** 该列表是否已推送到指定会话 */
    has(
        mid: string,
        kind: CollectionKind,
        listId: string,
        toInfo: BiliCollectionMonitorToInfo,
    ): boolean {
        return (
            this.find(mid, kind, listId)?.to.some((t) =>
                isSameTarget(t, toInfo),
            ) ?? false
        );
    }

    /** 按会话筛选记录 (只看本地, 不发请求) */
    listForTarget(
        toInfo: BiliCollectionMonitorToInfo,
    ): BiliCollectionMonitor[] {
        return this.get().filter((monitor) =>
            monitor.to.some((t) => isSameTarget(t, toInfo)),
        );
    }

    /**
     * 添加一个推送目标 (记录不存在则新建)
     *
     * @param name 列表名
     * @param baseline 已在别处建立好的监听基线
     * @param identity UP 名字与头像; 缺省不写这两个键 (表示尚未抓取)
     * @returns 是否实际新增 (重复添加返回 false)
     */
    add(
        key: CollectionListKey,
        name: string,
        toInfo: BiliCollectionMonitorToInfo,
        baseline: { lastSeenBvid: string | null; lastSeenAt: number },
        identity?: CollectionIdentity,
    ): boolean {
        if (!key.mid || !key.listId) {
            throw new Error('mid and listId must be non-empty');
        }
        if (!toInfo?.id || !toInfo.type) {
            throw new Error('Invalid toInfo');
        }

        const existing = this.find(key.mid, key.kind, key.listId);
        if (!existing) {
            this.addItem({
                mid: key.mid,
                kind: key.kind,
                listId: key.listId,
                name,
                ...(identity
                    ? {
                          uname: identity.uname,
                          avatar: identity.avatar,
                      }
                    : {}),
                to: [toInfo],
                lastSeenBvid: baseline.lastSeenBvid,
                lastSeenAt: baseline.lastSeenAt,
            });
            return true;
        }
        if (existing.to.some((t) => isSameTarget(t, toInfo))) {
            return false;
        }
        existing.name = name || existing.name;
        // 已有记录缺身份时顺带补上 (另一个会话刚抓到的结果)
        if (identity && existing.uname === undefined) {
            existing.uname = identity.uname;
            existing.avatar = identity.avatar;
        }
        existing.to.push(toInfo);
        this.saveToFile();
        return true;
    }

    /**
     * 更新监听基线
     *
     * @returns 是否发生实际变化 (无变化不落盘)
     */
    updateBaseline(
        key: CollectionListKey,
        baseline: { lastSeenBvid: string | null; lastSeenAt: number },
    ): boolean {
        const monitor = this.find(key.mid, key.kind, key.listId);
        if (!monitor) return false;
        if (
            monitor.lastSeenBvid === baseline.lastSeenBvid &&
            monitor.lastSeenAt === baseline.lastSeenAt
        ) {
            return false;
        }
        monitor.lastSeenBvid = baseline.lastSeenBvid;
        monitor.lastSeenAt = baseline.lastSeenAt;
        this.saveToFile();
        return true;
    }

    /**
     * 写入 UP 身份 (名字 + 头像)
     *
     * 供存量记录补抓与加监听流程共用; 有变化才落盘。
     *
     * @returns 是否发生实际变化
     */
    updateIdentity(
        key: CollectionListKey,
        identity: CollectionIdentity,
    ): boolean {
        const monitor = this.find(key.mid, key.kind, key.listId);
        if (!monitor) return false;
        if (
            monitor.uname === identity.uname &&
            monitor.avatar === identity.avatar
        ) {
            return false;
        }
        monitor.uname = identity.uname;
        monitor.avatar = identity.avatar;
        this.saveToFile();
        return true;
    }

    /**
     * 移除一个推送目标 (to 为空则整条删除)
     * @returns 是否实际移除
     */
    remove(
        mid: string,
        kind: CollectionKind,
        listId: string,
        toInfo: BiliCollectionMonitorToInfo,
    ): boolean {
        const monitor = this.find(mid, kind, listId);
        if (!monitor) return false;

        const before = monitor.to.length;
        monitor.to = monitor.to.filter(
            (t) => !isSameTarget(t, toInfo),
        );
        if (monitor.to.length === before) return false;

        if (monitor.to.length === 0) {
            this.removeItem(
                (item) =>
                    item.mid === mid &&
                    item.kind === kind &&
                    item.listId === listId,
            );
        } else {
            this.saveToFile();
        }
        return true;
    }

    protected loadFromFile(): BiliCollectionMonitor[] {
        return (
            super
                .loadFromFile()
                // 脏数据清洗: 只有身份字段与 to 都成立的记录才保留
                .filter(
                    (item) =>
                        !!item &&
                        typeof item.mid === 'string' &&
                        item.mid.length > 0 &&
                        isCollectionKind(item.kind) &&
                        typeof item.listId === 'string' &&
                        item.listId.length > 0,
                )
                .map((item) => {
                    const to = normalizeTo(item.to);
                    return {
                        mid: item.mid,
                        kind: item.kind,
                        listId: item.listId,
                        name:
                            typeof item.name === 'string'
                                ? item.name
                                : '',
                        ...normalizeIdentity(item),
                        to,
                        lastSeenBvid: normalizeBaselineBvid(
                            item.lastSeenBvid,
                        ),
                        lastSeenAt: normalizeBaselineAt(
                            item.lastSeenAt,
                        ),
                    };
                })
                // to 为空的记录非法, 加载时剔除
                .filter((item) => item.to.length > 0)
        );
    }
}

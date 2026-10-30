/**
 * B 站动态监听存储 (监听配置)
 *
 * 按主播聚合, 持久化到 data 目录的 bilibiliDynMonitors.json,
 * 结构: { version: 1, data: BiliDynamicMonitor[] }
 *
 * 已推送动态 id 缓存属运行时快照, 不在此处, 见 BiliDynRuntimeStore。
 */

import type { DynFollowState } from 'shared';
import { BaseStore } from './BaseStore';

const BILI_DYN_MONITOR_FILENAME = 'bilibiliDynMonitors.json';

/** 合法的关注归属取值 (用于文件读取时的校验) */
const FOLLOW_STATES: readonly DynFollowState[] = [
    'none',
    'plugin',
    'external',
];

function normalizeFollowState(
    value: unknown,
): DynFollowState | undefined {
    return FOLLOW_STATES.includes(value as DynFollowState)
        ? (value as DynFollowState)
        : undefined;
}

/** 动态监听记录 (按主播聚合) */
export interface BiliDynamicMonitor {
    /** 主播 uid */
    uid: string;
    /** 主播名称 */
    uname: string;
    /**
     * 关注归属: 这条 B 站关注边是谁建的 (见 CONTEXT.md「关注归属」)。
     * 仅关注流模式使用; `undefined` 表示尚未与 B 站对账。
     */
    followState?: DynFollowState;
    /** 推送目标列表 */
    to: BiliDynamicMonitorToInfo[];
}

/** 动态监听推送目标 (无 mentionUsers) */
export interface BiliDynamicMonitorToInfo {
    id: string;
    type: 'private' | 'group';
}

/** 判断两个推送目标是否指向同一会话 */
function isSameTarget(
    a: BiliDynamicMonitorToInfo,
    b: BiliDynamicMonitorToInfo,
): boolean {
    return a.type === b.type && a.id === b.id;
}

export class BiliDynMonitorStore extends BaseStore<BiliDynamicMonitor> {
    private static instance: BiliDynMonitorStore | null = null;

    private constructor() {
        super(BILI_DYN_MONITOR_FILENAME);
    }

    static getInstance(): BiliDynMonitorStore {
        if (!BiliDynMonitorStore.instance) {
            BiliDynMonitorStore.instance = new BiliDynMonitorStore();
        }
        return BiliDynMonitorStore.instance;
    }

    /** 获取当前内存中的所有动态监听记录 */
    get(): BiliDynamicMonitor[] {
        return this.getAll();
    }

    /** 按主播 uid 获取记录 (不存在返回 undefined) */
    getByUid(uid: string): BiliDynamicMonitor | undefined {
        return this.findItem((item) => item.uid === uid);
    }

    /** 该主播是否已推送至指定会话 */
    has(uid: string, toInfo: BiliDynamicMonitorToInfo): boolean {
        return (
            this.getByUid(uid)?.to.some((t) =>
                isSameTarget(t, toInfo),
            ) ?? false
        );
    }

    /**
     * 添加一个推送目标
     * @param followState 关注归属 (仅关注流模式传入; 缺省不写该字段)
     * @returns 是否实际新增 (重复添加返回 false)
     */
    add(
        uid: string,
        uname: string,
        toInfo: BiliDynamicMonitorToInfo,
        followState?: DynFollowState,
    ): boolean {
        if (!uid) {
            throw new Error('uid must be a non-empty string');
        }
        if (!toInfo?.id || !toInfo.type) {
            throw new Error('Invalid toInfo');
        }

        const existing = this.getByUid(uid);
        if (!existing) {
            this.addItem({
                uid,
                uname,
                to: [toInfo],
                ...(followState ? { followState } : {}),
            });
            return true;
        }
        if (existing.to.some((t) => isSameTarget(t, toInfo))) {
            return false;
        }
        existing.uname = uname || existing.uname;
        if (followState) existing.followState = followState;
        existing.to.push(toInfo);
        this.saveToFile();
        return true;
    }

    /** 写入关注归属 (仅内存有变化时落盘) */
    setFollowState(uid: string, followState: DynFollowState): void {
        const monitor = this.getByUid(uid);
        if (!monitor || monitor.followState === followState) return;
        monitor.followState = followState;
        this.saveToFile();
    }

    /** 清空所有关注归属 (切回逐主播模式时调用) */
    clearAllFollowState(): void {
        let changed = false;
        for (const monitor of this.get()) {
            if (monitor.followState === undefined) continue;
            delete monitor.followState;
            changed = true;
        }
        if (changed) this.saveToFile();
    }

    /**
     * 移除一个推送目标 (to 为空则整条删除)
     * 删除整条记录时调用方需同步清理该 uid 的动态运行时快照。
     * @returns 是否实际移除
     */
    remove(uid: string, toInfo: BiliDynamicMonitorToInfo): boolean {
        const monitor = this.getByUid(uid);
        if (!monitor) return false;

        const before = monitor.to.length;
        monitor.to = monitor.to.filter(
            (t) => !isSameTarget(t, toInfo),
        );
        if (monitor.to.length === before) return false;

        if (monitor.to.length === 0) {
            this.removeItem((item) => item.uid === uid);
        } else {
            this.saveToFile();
        }
        return true;
    }

    protected loadFromFile(): BiliDynamicMonitor[] {
        return (
            super
                .loadFromFile()
                // to 为空的记录非法, 加载时剔除
                .filter(
                    (item) =>
                        Array.isArray(item?.to) && item.to.length > 0,
                )
                // 只取本 store 声明的字段: 旧结构里残留的 cachedIds
                // (或任何手改文件里的杂字段) 在此被丢掉
                .map((item) => ({
                    uid: item.uid,
                    uname: item.uname,
                    to: item.to,
                    ...(() => {
                        const followState = normalizeFollowState(
                            item.followState,
                        );
                        return followState ? { followState } : {};
                    })(),
                }))
        );
    }
}

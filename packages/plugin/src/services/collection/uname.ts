/**
 * UP 身份解析 (名字 + 头像)
 *
 * 合集记录自带 uname/avatar (加监听时抓一次, 存量记录检查时补抓), 优先用它;
 * 缺失时沿用旧回退链 —— 同一 UP 若同时被直播或动态监听, 名字就是现成的,
 * 都没有时回落 mid。头像只有记录这一个来源, 没有则留空由展示侧画占位。
 */

import { api_getUserCard } from '../../api/getUserCard';
import { pluginState } from '../../core/state';
import type { CollectionIdentity } from '../../store/biliCollectionMonitorStore';
import { BiliDynMonitorStore } from '../../store/biliDynMonitorStore';
import { BiliLiveMonitorStore } from '../../store/biliLiveMonitorStore';

/** 合集记录里参与身份解析的部分 */
export interface CollectionIdentitySource {
    mid: string;
    uname?: string;
    avatar?: string;
}

/**
 * 解析合集记录要展示的 UP 身份
 *
 * @param monitor 合集监听记录 (可只给 mid, 此时全走回退链)
 * @returns 名字永不为空 (兜底 mid), 头像缺失即空串
 */
export function resolveCollectionIdentity(
    monitor: CollectionIdentitySource,
): { uname: string; avatar: string } {
    const mid = monitor.mid || '';
    return {
        uname: monitor.uname || resolveUname(mid) || mid,
        avatar: monitor.avatar ?? '',
    };
}

/** 从本地监听记录里找 UP 名, 找不到返回空串 */
export function resolveUname(mid: string): string {
    if (!mid) return '';
    try {
        const dynName =
            BiliDynMonitorStore.getInstance().getByUid(mid)?.uname;
        if (dynName) return dynName;
    } catch {
        // store 尚未初始化 (模块加载期或测试) 时忽略
    }
    try {
        const live = BiliLiveMonitorStore.getInstance()
            .getAll()
            .find((monitor) => monitor.uid === mid);
        if (live?.uname) return live.uname;
    } catch {
        // 同上
    }
    return '';
}

/**
 * 取 UP 卡片身份 (名字 + 头像), 失败记空串
 *
 * 加监听与存量补抓共用这一份: 非 0 返回码与网络异常都只告警并返回空串,
 * 绝不抛错 —— 身份只是展示用, 不该阻断添加或拖垮检查轮。
 *
 * @param mid UP 的 uid
 */
export async function fetchCollectionIdentity(
    mid: string,
): Promise<CollectionIdentity> {
    try {
        const res = await api_getUserCard(mid);
        if (res.code === 0 && res.data) {
            return { uname: res.data.name, avatar: res.data.avatar };
        }
        pluginState.logger.warn(
            `(；′⌒\`) 获取 UP 用户卡片失败 (mid=${mid}, code=${res.code}): ${res.message ?? ''}`,
        );
    } catch (err) {
        pluginState.logger.warn(
            `(；′⌒\`) 获取 UP 用户卡片异常 (mid=${mid}):`,
            err,
        );
    }
    return { uname: '', avatar: '' };
}

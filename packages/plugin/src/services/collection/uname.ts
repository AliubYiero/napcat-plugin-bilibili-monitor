/**
 * UP 名解析
 *
 * 合集记录只存 mid (design D14), 不额外存主播名: 上游两个列表接口都不
 * 返回 UP 名, 单独为此拉一次空间接口不划算。改为复用已有的监听记录 ——
 * 同一 UP 若同时被直播或动态监听, 名字就是现成的; 都没有时回落 mid。
 */

import { BiliDynMonitorStore } from '../../store/biliDynMonitorStore';
import { BiliLiveMonitorStore } from '../../store/biliLiveMonitorStore';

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

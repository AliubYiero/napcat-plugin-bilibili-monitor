import { pluginState } from '../../core/state';
import {
    type BiliLiveMonitor,
    BiliLiveMonitorStore,
    type BiliLiveMonitorToInfo,
} from '../../store/biliLiveMonitorStore';
import { sendReplyByToInfo } from '../../utils/messageSend';

/**
 * Bilibili 直播监听服务 (只读查询与开播 @ 提醒)
 *
 * 写入 (新增/移除) 见 services/live/writeService.ts, 本类不再持有
 * 写入规则, 也不自行发送添加/移除回执。
 */
class BiliLiveStoreService {
    private _monitorStore: BiliLiveMonitorStore | null = null;

    /** 惰性获取存储实例（避免模块加载期触达未初始化的 pluginState.ctx） */
    private get monitorStore(): BiliLiveMonitorStore {
        if (!this._monitorStore) {
            this._monitorStore = BiliLiveMonitorStore.getInstance();
        }
        return this._monitorStore;
    }

    /**
     * 获取指定会话正在监听的主播列表
     */
    list(toInfo: BiliLiveMonitorToInfo): BiliLiveMonitor[] {
        return this.monitorStore.listForLiveTarget(toInfo);
    }

    /**
     * 判断该主播是否对指定会话开启了直播状态监听
     */
    hasInLiveMonitor(
        uid: string,
        toInfo: BiliLiveMonitorToInfo,
    ): boolean {
        return this.monitorStore.has(uid, toInfo);
    }

    /**
     * 获取全部直播监听记录（供附属功能查询主播名等）
     */
    listAll(): BiliLiveMonitor[] {
        return this.monitorStore.get();
    }

    /**
     * 根据 UID 获取已保存的主播名称, 未保存时返回空字符串
     */
    private getUname(uid: string): string {
        return this.monitorStore.getByUid(uid)?.uname ?? '';
    }

    /**
     * 添加开播 @ 订阅（仅群聊, 由 handler 保证）
     */
    async addMention(
        uid: string,
        toInfo: BiliLiveMonitorToInfo,
        qq: string,
    ) {
        try {
            if (!this.monitorStore.has(uid, toInfo)) {
                await sendReplyByToInfo(
                    pluginState.ctx,
                    toInfo,
                    `当前群未监听此主播 (uid: ${uid})`,
                );
                return;
            }
            const uname = this.getUname(uid);
            const isAdded = this.monitorStore.addMention(
                uid,
                toInfo,
                qq,
            );
            const message = isAdded
                ? `已订阅「${uname || uid}」(${uid}) 开播 @ 提醒`
                : `已订阅过「${uname || uid}」(${uid}) 开播 @ 提醒`;
            await sendReplyByToInfo(pluginState.ctx, toInfo, message);
        } catch (e) {
            pluginState.ctx.logger.error('订阅开播 @ 失败:', e);
            await sendReplyByToInfo(
                pluginState.ctx,
                toInfo,
                '订阅开播 @ 失败',
            );
        }
    }

    /**
     * 取消开播 @ 订阅（仅群聊, 由 handler 保证）
     */
    async removeMention(
        uid: string,
        toInfo: BiliLiveMonitorToInfo,
        qq: string,
    ) {
        try {
            if (!this.monitorStore.has(uid, toInfo)) {
                await sendReplyByToInfo(
                    pluginState.ctx,
                    toInfo,
                    `当前群未监听此主播 (uid: ${uid})`,
                );
                return;
            }
            const uname = this.getUname(uid);
            const isRemoved = this.monitorStore.removeMention(
                uid,
                toInfo,
                qq,
            );
            const message = isRemoved
                ? `已取消订阅「${uname || uid}」(${uid}) 开播 @ 提醒`
                : `未订阅「${uname || uid}」(${uid}) 开播 @ 提醒`;
            await sendReplyByToInfo(pluginState.ctx, toInfo, message);
        } catch (e) {
            pluginState.ctx.logger.error('取消订阅开播 @ 失败:', e);
            await sendReplyByToInfo(
                pluginState.ctx,
                toInfo,
                '取消订阅开播 @ 失败',
            );
        }
    }
}

export const biliLiveStoreService = new BiliLiveStoreService();

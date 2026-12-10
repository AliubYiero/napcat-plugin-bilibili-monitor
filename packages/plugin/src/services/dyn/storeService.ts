/**
 * Bilibili 动态监听服务（只读门面）
 *
 * 提供指定会话的监听列表与「查看最新动态」预览:
 * - list: 指定会话的动态监听列表
 * - latest: 现场拉一页取最新非置顶一条，按推送模板输出
 *
 * 写入 (新增/移除) 见 services/dyn/writeService.ts, 本类不再持有
 * 写入规则、关注边与运行时清理。
 */

import type { OB11PostSendMsg } from 'napcat-types/napcat-onebot';
import { api_getDynamicFeed } from '../../api/getDynamicFeed';
import { pluginState } from '../../core/state';
import { BiliCookieStore } from '../../store/biliCookieStore';
import {
    type BiliDynamicMonitor,
    type BiliDynamicMonitorToInfo,
    BiliDynMonitorStore,
} from '../../store/biliDynMonitorStore';
import {
    createTextMessage,
    sendReplyByToInfo,
} from '../../utils/messageSend';
import { parseBiliDynamic } from './parserService';
import { buildDynDelivery } from './pushService';

/** 动态监听服务（导出实例，内部惰性实例化 store，遵循 store-pattern） */
export class BiliDynamicStoreService {
    private _dynStore: BiliDynMonitorStore | null = null;

    /** 惰性获取监听存储实例 */
    private get dynStore(): BiliDynMonitorStore {
        if (!this._dynStore) {
            this._dynStore = BiliDynMonitorStore.getInstance();
        }
        return this._dynStore;
    }

    /** 获取指定会话正在动态监听的主播列表 */
    list(toInfo: BiliDynamicMonitorToInfo): BiliDynamicMonitor[] {
        return this.dynStore
            .get()
            .filter((monitor) =>
                monitor.to.some(
                    (t) =>
                        t.type === toInfo.type && t.id === toInfo.id,
                ),
            );
    }

    /** 查看某主播最新一条非置顶动态 (现场拉一页), 输出与推送模板一致 */
    async latest(
        uid: string,
        toInfo: BiliDynamicMonitorToInfo,
    ): Promise<void> {
        try {
            const resp = await api_getDynamicFeed(uid);
            if (resp.code !== 0 || !resp.data?.items?.length) {
                if (resp.code === -101 || resp.code === -352) {
                    void BiliCookieStore.getInstance().markExpired();
                }
                const msg =
                    resp.code === -101 || resp.code === -352
                        ? 'B 站登录 Cookie 已失效, 请重新登录后重试'
                        : `未找到主播 ${uid} 的动态 (code=${resp.code})`;
                await send(toInfo, msg);
                return;
            }
            // 最新一条非置顶且非直播推荐 (LIVE_RCMD 由 live 指令负责)
            let picked: {
                parsed: ReturnType<typeof parseBiliDynamic>;
                item: (typeof resp.data.items)[number];
            } | null = null;
            for (const it of resp.data.items) {
                if (it.modules.module_tag?.text === '置顶') continue;
                const candidate = parseBiliDynamic(it);
                if (candidate.kind === 'live') continue;
                picked = { parsed: candidate, item: it };
                break;
            }
            if (!picked) {
                await send(toInfo, `未找到主播 ${uid} 可展示的动态`);
                return;
            }
            // 推送格式随配置: 卡片开启时出卡片 + 附图消息段
            const messages = await buildDynDelivery(
                picked.parsed,
                picked.item,
            );
            if (messages.length === 0) {
                await send(toInfo, `主播 ${uid} 最新动态无法解析`);
                return;
            }
            for (const message of messages) {
                await send(toInfo, message);
            }
        } catch (e) {
            pluginState.logger.error(
                `查询主播 ${uid} 最新动态失败:`,
                e,
            );
            await send(toInfo, `查询主播 ${uid} 最新动态失败`);
        }
    }

    /** 根据 UID 获取已保存的主播名称 */
    getUname(uid: string): string {
        return this.dynStore.getByUid(uid)?.uname ?? '';
    }
}

/** 发送消息到目标 (字符串统一升级为消息段工厂产物) */
async function send(
    toInfo: BiliDynamicMonitorToInfo,
    message: string | OB11PostSendMsg['message'],
): Promise<void> {
    const msg =
        typeof message === 'string'
            ? [createTextMessage(message)]
            : message;
    await sendReplyByToInfo(pluginState.ctx, toInfo, msg);
}

export const biliDynamicStoreService = new BiliDynamicStoreService();

/**
 * Bilibili 动态轮询服务
 *
 * 职责：
 * 1. 独立 setTimeout 链式定时器（与 live polling 同范式）
 * 2. 按监听模式分派:
 *    - 逐主播模式 (V1): 每个主播一次 `feed/space` 请求, 与缓存比对出新动态
 *    - 关注流模式 (V2): 一次 `feed/all/update` 覆盖全部主播, 有更新才取列表
 * 3. 模式切换的落地: 配置只负责落盘, 真正的对账 (关注 / 建组 / 取基线 /
 *    清缓存 / 摘关注归属) 在下一轮 tick 里以幂等方式完成
 *
 * 注意：store 单例依赖 pluginState.ctx，必须 plugin_init 之后才可实例化，
 * 因此使用惰性 getter。
 */
import { pluginState } from '../../core/state';
import { BiliCookieStore } from '../../store/biliCookieStore';
import { BiliDynMonitorStore } from '../../store/biliDynMonitorStore';
import { healthSnapshot } from '../health/healthSnapshot';
import { sessionConfigService } from '../sessionConfigService';
import { runFollowFeedRound } from './feedService';
import { fetchAndPushUidDynamic } from './fetchUidDynamicService';
import {
    needsModeReconcile,
    reconcileToFollowFeed,
    reconcileToPerUid,
} from './followService';

/** 默认轮询间隔（秒），配置缺失时兜底 */
const DEFAULT_DYN_POLL_INTERVAL = 300;

/** 关注流检测间隔的兜底值（秒） */
const DEFAULT_FEED_INTERVAL = 60;

/**
 * 动态监听的间隔 (ms)
 */
const MONITOR_INTERVAL_MS = 500;

/** 动态轮询服务（单例） */
export class BiliDynamicPollingService {
    private static instance: BiliDynamicPollingService | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private running = false;
    private stopped = false;

    private _dynStore: BiliDynMonitorStore | null = null;

    /** 惰性获取动态监听存储 */
    private get dynStore(): BiliDynMonitorStore {
        if (!this._dynStore) {
            this._dynStore = BiliDynMonitorStore.getInstance();
        }
        return this._dynStore;
    }

    static getInstance(): BiliDynamicPollingService {
        if (!BiliDynamicPollingService.instance) {
            BiliDynamicPollingService.instance =
                new BiliDynamicPollingService();
        }
        return BiliDynamicPollingService.instance;
    }

    /** 启动轮询（plugin_init 中调用） */
    start(): void {
        if (this.running) return;
        this.running = true;
        this.stopped = false;
        void this.dynStore;
        pluginState.logger.debug('动态轮询服务已启动');
        void this.tick();
    }

    /** 停止轮询（plugin_cleanup 中调用） */
    stop(): void {
        this.stopped = true;
        this.running = false;
        healthSnapshot.stopPoll('dyn');
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        pluginState.logger.debug('动态轮询服务已停止');
    }

    /** 单个轮询周期 */
    private async tick(): Promise<void> {
        if (this.stopped) return;
        healthSnapshot.beginPoll('dyn');
        try {
            const pollError = await this.pollOnce();
            healthSnapshot.completePoll('dyn', pollError);
        } catch (err) {
            healthSnapshot.failPoll('dyn', err);
            pluginState.logger.error('动态轮询执行出错:', err);
        } finally {
            this.scheduleNext();
        }
    }

    /** 当前监听模式 */
    private get mode() {
        return pluginState.config.dynMonitorMode ?? 'perUid';
    }

    /** 调度下一轮（读取最新配置间隔，改配置即生效） */
    private scheduleNext(): void {
        if (this.stopped) return;
        // 两种模式各用各的间隔: 关注流可以用很高的频率探测
        const seconds =
            this.mode === 'followFeed'
                ? (pluginState.config.dynFeedCheckIntervalSeconds ??
                  DEFAULT_FEED_INTERVAL)
                : (pluginState.config.dynPollIntervalSeconds ??
                  DEFAULT_DYN_POLL_INTERVAL);
        const intervalMs = Math.max(1, seconds) * 1000;
        healthSnapshot.setNextPoll('dyn', Date.now() + intervalMs);
        this.timer = setTimeout(() => {
            void this.tick();
        }, intervalMs);
    }

    /** 执行一次动态拉取与推送; 返回非致命错误 (供健康快照展示) */
    private async pollOnce(): Promise<string | null> {
        // 未登录时跳过，避免无谓请求触发风控
        const cookieStore = BiliCookieStore.getInstance();
        if (!cookieStore.has() || cookieStore.isExpired()) {
            healthSnapshot.markSkipped('dyn');
            pluginState.logger.warn(
                'B 站未登录或 Cookie 已失效，跳过本轮动态轮询',
            );
            return null;
        }

        if (this.mode === 'followFeed') {
            return this.pollFollowFeed();
        }
        return this.pollPerUid();
    }

    /**
     * 逐主播模式的一轮
     *
     * 从关注流模式切回来时先摘关注归属并清缓存, 否则 V1 首轮会把
     * 关注流缓存里没有的历史动态当成新动态推出去。
     */
    private async pollPerUid(): Promise<string | null> {
        const monitors = this.dynStore.get();
        if (needsModeReconcile('perUid')) {
            reconcileToPerUid();
            pluginState.logger.info(
                '监听模式已切回逐主播模式: 已清除关注归属与动态缓存',
            );
        }

        if (monitors.length === 0) {
            healthSnapshot.markIdle('dyn');
            pluginState.logger.debug('当前无动态监听，跳过本轮拉取');
            return null;
        }

        const uniqueUids = [...new Set(monitors.map((m) => m.uid))];
        pluginState.logger.debug(
            `开始拉取动态，共 ${uniqueUids.length} 个主播`,
        );

        const errors: string[] = [];
        for (const uid of uniqueUids) {
            try {
                // 与开播前预取共用同一实现 (内部 in-flight 互斥去重)
                await fetchAndPushUidDynamic(uid, () => this.stopped);
                await sleep(MONITOR_INTERVAL_MS);
            } catch (err) {
                // 单个主播失败不影响其他主播
                const message =
                    err instanceof Error ? err.message : String(err);
                errors.push(`${uid}: ${message}`);
                pluginState.logger.error(
                    `拉取主播 ${uid} 动态出错:`,
                    err,
                );
            }
        }
        return errors.length > 0 ? errors.join('; ') : null;
    }

    /**
     * 关注流模式的一轮
     *
     * 全量订阅不依赖监听列表, 因此「没有监听记录」不等于空闲:
     * 只要还有会话开着全量订阅, 这里就要继续跑。
     */
    private async pollFollowFeed(): Promise<string | null> {
        const hasAllSessions =
            sessionConfigService.listDynAllSessions().length > 0;
        if (this.dynStore.get().length === 0 && !hasAllSessions) {
            healthSnapshot.markIdle('dyn');
            pluginState.logger.debug(
                '当前无动态监听且无全量订阅，跳过关注流检测',
            );
            return null;
        }

        // 模式对账: 建组 / 关注 / 入组 / 取基线 / 清缓存 (幂等, 失败下轮重试)
        if (needsModeReconcile('followFeed')) {
            await this.reconcileFeedMode();
            return null;
        }

        await runFollowFeedRound(() => this.stopped);
        return null;
    }

    /** 切到关注流模式的对账 (失败只记日志与健康快照, 下一轮重试) */
    private async reconcileFeedMode(): Promise<void> {
        try {
            pluginState.logger.info(
                '监听模式已切到关注流模式, 开始对账 (建组 / 关注 / 取基线)',
            );
            const result = await reconcileToFollowFeed();
            healthSnapshot.setFeedReconcile();
            pluginState.logger.info(
                `关注流对账完成: 插件关注 ${result.owned} 人, 复用已有 ${result.external} 人, 失败 ${result.failures.length} 人`,
            );
            if (result.failures.length > 0) {
                const detail = result.failures
                    .map((f) => `${f.uname || f.uid} (${f.message})`)
                    .join('; ');
                pluginState.logger.warn(
                    `关注流对账存在失败项, 下一轮将重试: ${detail}`,
                );
            }
        } catch (error) {
            healthSnapshot.setFeedReconcile(error);
            pluginState.logger.error(
                '关注流对账失败, 下一轮重试:',
                error,
            );
        }
    }
}

/** 睡眠工具 */
function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

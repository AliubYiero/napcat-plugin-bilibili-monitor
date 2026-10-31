/**
 * 合集视频轮询服务
 *
 * 与动态轮询同范式: 服务自持链式 setTimeout (`timer` + `stopped`),
 * `plugin_init` 里 `start()`, `plugin_cleanup` 里先 `stop()`。
 *
 * 节拍复用动态监听的间隔 (`getDynIntervalSeconds()`): 两者都是「多久
 * 看一次首页」的语义, 再开一个配置项没有独立价值 (design D8)。
 *
 * 逐条记录检查, 单条失败只进入自己的冷却, 不影响其它记录 (design D21)。
 */

import { pluginState } from '../../core/state';
import {
    type BiliCollectionMonitor,
    BiliCollectionMonitorStore,
} from '../../store/biliCollectionMonitorStore';
import { BiliCookieStore } from '../../store/biliCookieStore';
import { sleep } from '../../utils/sleep';
import { getDynIntervalSeconds } from '../dyn/dynMode';
import { DYN_PUSH_INTERVAL_MS } from '../dyn/pushPacing';
import { healthSnapshot } from '../health/healthSnapshot';
import { checkCollectionRecord } from './checkService';
import { CollectionFetchError } from './fetchService';
import {
    beginCollectionCheck,
    collectionKey,
    isCollectionBackingOff,
    markCollectionFailure,
    markCollectionSuccess,
    pruneCollectionHealth,
} from './health';

/** 失败归类的展示文案 (含冷却时长, 便于日志说明) */
function describeFailure(
    error: unknown,
    backoffUntil: number,
    now: number,
): string {
    const label =
        error instanceof CollectionFetchError
            ? error.label
            : `网络: ${error instanceof Error ? error.message : String(error)}`;
    if (backoffUntil <= now) return label;
    const minutes = Math.max(
        1,
        Math.round((backoffUntil - now) / 60_000),
    );
    return `${label} (${minutes} 分钟后重试)`;
}

/** 合集视频轮询服务（单例） */
export class BiliCollectionPollingService {
    private static instance: BiliCollectionPollingService | null =
        null;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private running = false;
    private stopped = false;

    private _store: BiliCollectionMonitorStore | null = null;

    private get store(): BiliCollectionMonitorStore {
        if (!this._store) {
            this._store = BiliCollectionMonitorStore.getInstance();
        }
        return this._store;
    }

    static getInstance(): BiliCollectionPollingService {
        if (!BiliCollectionPollingService.instance) {
            BiliCollectionPollingService.instance =
                new BiliCollectionPollingService();
        }
        return BiliCollectionPollingService.instance;
    }

    /** 启动轮询（plugin_init 中调用） */
    start(): void {
        if (this.running) return;
        this.running = true;
        this.stopped = false;
        void this.store;
        pluginState.logger.debug('合集视频轮询服务已启动');
        void this.tick();
    }

    /** 停止轮询（plugin_cleanup 中调用） */
    stop(): void {
        this.stopped = true;
        this.running = false;
        healthSnapshot.stopPoll('collection');
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        pluginState.logger.debug('合集视频轮询服务已停止');
    }

    /** 单个轮询周期 */
    private async tick(): Promise<void> {
        if (this.stopped) return;
        healthSnapshot.beginPoll('collection');
        try {
            const pollError = await this.pollOnce();
            healthSnapshot.completePoll('collection', pollError);
        } catch (err) {
            healthSnapshot.failPoll('collection', err);
            pluginState.logger.error('合集视频轮询执行出错:', err);
        } finally {
            this.scheduleNext();
        }
    }

    /** 调度下一轮（读取最新配置间隔，改配置即生效） */
    private scheduleNext(): void {
        if (this.stopped) return;
        const intervalMs =
            Math.max(1, getDynIntervalSeconds()) * 1000;
        healthSnapshot.setNextPoll(
            'collection',
            Date.now() + intervalMs,
        );
        this.timer = setTimeout(() => {
            void this.tick();
        }, intervalMs);
    }

    /** 执行一轮检查; 返回非致命错误 (供健康快照展示) */
    private async pollOnce(): Promise<string | null> {
        // 未登录时不请求: 两个端点都要 Cookie, 空手请求只会喂风控
        const cookieStore = BiliCookieStore.getInstance();
        if (!cookieStore.has() || cookieStore.isExpired()) {
            healthSnapshot.markSkipped('collection');
            pluginState.logger.warn(
                'B 站未登录或 Cookie 已失效，跳过本轮合集视频轮询',
            );
            return null;
        }

        const monitors = this.store.get();
        if (monitors.length === 0) {
            healthSnapshot.markIdle('collection');
            pruneCollectionHealth(() => false);
            pluginState.logger.debug(
                '当前无合集视频监听，跳过本轮拉取',
            );
            return null;
        }

        this.pruneHealth(monitors);
        pluginState.logger.debug(
            `开始检查合集视频，共 ${monitors.length} 条监听`,
        );

        const errors: string[] = [];
        const now = Date.now();

        for (let index = 0; index < monitors.length; index += 1) {
            if (this.stopped) break;
            const monitor = monitors[index];
            const key = collectionKey(
                monitor.mid,
                monitor.kind,
                monitor.listId,
            );

            if (isCollectionBackingOff(key, now)) {
                pluginState.logger.debug(
                    `合集 ${key} 冷却中，本轮跳过`,
                );
                continue;
            }

            await this.checkOne(monitor, key, errors);

            const isLast = index === monitors.length - 1;
            if (!isLast) await sleep(DYN_PUSH_INTERVAL_MS);
        }

        return errors.length > 0 ? errors.join('; ') : null;
    }

    /** 检查一条记录并记健康状态 */
    private async checkOne(
        monitor: BiliCollectionMonitor,
        key: string,
        errors: string[],
    ): Promise<void> {
        beginCollectionCheck(key);
        try {
            const pushed = await checkCollectionRecord(
                monitor,
                () => this.stopped,
            );
            markCollectionSuccess(key);
            if (pushed > 0) {
                pluginState.logger.info(
                    `合集 ${key} 本轮推送 ${pushed} 条`,
                );
            }
        } catch (err) {
            const now = Date.now();
            const state = markCollectionFailure(
                key,
                err instanceof CollectionFetchError
                    ? err.label
                    : `网络: ${err instanceof Error ? err.message : String(err)}`,
            );
            const detail = describeFailure(
                err,
                state.backoffUntil,
                now,
            );
            errors.push(`${key}: ${detail}`);
            if (state.backoffUntil > now) {
                pluginState.logger.warn(
                    `合集 ${key} 连续失败 ${state.consecutiveFailures} 次, 进入冷却: ${detail}`,
                );
            } else {
                pluginState.logger.warn(
                    `合集 ${key} 检查失败 (第 ${state.consecutiveFailures} 次): ${detail}`,
                );
            }
        }
    }

    /** 清掉磁盘上已不存在的记录残留的健康状态 */
    private pruneHealth(monitors: BiliCollectionMonitor[]): void {
        const keys = new Set(
            monitors.map((monitor) =>
                collectionKey(
                    monitor.mid,
                    monitor.kind,
                    monitor.listId,
                ),
            ),
        );
        pruneCollectionHealth((key) => keys.has(key));
    }
}

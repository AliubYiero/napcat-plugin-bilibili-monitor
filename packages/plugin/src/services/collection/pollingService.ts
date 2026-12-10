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

import type { CollectionKind } from 'shared';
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
import {
    type PollRoundOutcome,
    runPollRound,
} from '../health/pollRound';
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

    /** 正在检查的记录键 (定时轮次与手动触发共用, 防止同一条被并发检查) */
    private readonly inFlight = new Set<string>();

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

    /**
     * 启动轮询（plugin_init 中调用）
     *
     * 守卫用「定时器存在」而不是「running」: 定时链若被未捕获的异常打断,
     * `running` 会永远停在 true, 只看它会让服务再也起不来。
     */
    start(): void {
        if (this.running && this.timer !== null) return;
        this.running = true;
        this.stopped = false;
        void this.store;
        pluginState.logger.info(
            `合集视频轮询服务已启动 (间隔 ${Math.max(1, getDynIntervalSeconds())} 秒)`,
        );
        void this.tick();
    }

    /**
     * 立刻检查一条记录（新增监听后调用）
     *
     * 新增时刚建立基线, 这一轮不会推送任何内容, 只是把「最近检查」立刻
     * 填上, 免得用户看到长时间空白而以为轮询没启动。定时链若在进程内被
     * 打断, 这里也顺带把它拉起来。
     */
    async checkNow(
        mid: string,
        kind: CollectionKind,
        listId: string,
    ): Promise<void> {
        if (this.stopped) return;
        const monitor = this.store.find(mid, kind, listId);
        if (!monitor) return;
        if (!this.running || this.timer === null) this.start();
        await this.checkOne(
            monitor,
            collectionKey(mid, kind, listId),
            [],
        );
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
        const delay = await runPollRound({
            kind: 'collection',
            work: () => this.pollOnce(),
            nextDelayMs: () =>
                Math.max(1, getDynIntervalSeconds()) * 1000,
            logMessage: '合集视频轮询执行出错:',
            isStopped: () => this.stopped,
        });
        if (delay === null) return;
        try {
            this.scheduleNext(delay);
        } catch (err) {
            // 调度失败即定时链断裂: 放开 running 让下一次 start() /
            // checkNow() 能重新拉起来, 而不是永久早退
            this.running = false;
            pluginState.logger.error(
                '合集视频轮询调度失败, 定时链已停止:',
                err,
            );
        }
    }

    /** 调度下一轮（只负责定时器, 间隔由轮次协议给出） */
    private scheduleNext(delayMs: number): void {
        if (this.stopped) return;
        this.timer = setTimeout(() => {
            void this.tick();
        }, delayMs);
    }

    /** 执行一轮检查; 返回本轮结局 */
    private async pollOnce(): Promise<PollRoundOutcome> {
        // 未登录时不请求: 两个端点都要 Cookie, 空手请求只会喂风控
        const cookieStore = BiliCookieStore.getInstance();
        if (!cookieStore.has() || cookieStore.isExpired()) {
            pluginState.logger.warn(
                'B 站未登录或 Cookie 已失效，跳过本轮合集视频轮询',
            );
            return { status: 'skipped' };
        }

        const monitors = this.store.get();
        if (monitors.length === 0) {
            pruneCollectionHealth(() => false);
            pluginState.logger.debug(
                '当前无合集视频监听，跳过本轮拉取',
            );
            return { status: 'idle' };
        }

        this.pruneHealth(monitors);
        pluginState.logger.debug(
            `开始检查合集视频，共 ${monitors.length} 条监听`,
        );

        const errors: string[] = [];
        let checkedCount = 0;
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

            const checked = await this.checkOne(monitor, key, errors);
            if (checked) checkedCount += 1;

            const isLast = index === monitors.length - 1;
            if (!isLast) await sleep(DYN_PUSH_INTERVAL_MS);
        }

        if (errors.length === 0) return { status: 'ok' };
        if (errors.length === checkedCount) {
            return { status: 'failed', error: errors.join('; ') };
        }
        return { status: 'partial', errors };
    }

    /** 检查一条记录并记健康状态; 返回本次是否真的执行了检查 */
    private async checkOne(
        monitor: BiliCollectionMonitor,
        key: string,
        errors: string[],
    ): Promise<boolean> {
        if (this.inFlight.has(key)) return false;
        this.inFlight.add(key);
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
            return true;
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
            return true;
        } finally {
            this.inFlight.delete(key);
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

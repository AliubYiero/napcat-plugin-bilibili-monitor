/**
 * Bilibili 动态轮询服务
 *
 * 职责：
 * 1. 独立 setTimeout 链式定时器（与 live polling 同范式）
 * 2. 按监听模式分派:
 *    - 逐主播模式 (V1): 每个主播一次 `feed/space` 请求, 与缓存比对出新动态
 *    - 关注流模式 (V2): 一次 `feed/all` 覆盖全部主播, 首页响应顺带采集 `update_num` 供状态页
 * 3. 模式切换的落地: 配置只负责落盘, 真正的对账 (关注 / 建组 / 取基线 /
 *    清缓存 / 摘关注归属) 在下一轮 tick 里以幂等方式完成
 *
 * 注意：store 单例依赖 pluginState.ctx，必须 plugin_init 之后才可实例化，
 * 因此使用惰性 getter。
 */
import { pluginState } from '../../core/state';
import { BiliCookieStore } from '../../store/biliCookieStore';
import { BiliDynMonitorStore } from '../../store/biliDynMonitorStore';
import {
    createTextMessage,
    sendPrivateMessage,
} from '../../utils/messageSend';
import { sleep } from '../../utils/sleep';
import { healthSnapshot } from '../health/healthSnapshot';
import {
    type PollRoundOutcome,
    runPollRound,
} from '../health/pollRound';
import { sessionConfigService } from '../sessionConfigService';
import { getDynIntervalSeconds, getDynMonitorMode } from './dynMode';
import { runFollowFeedRound } from './feedService';
import { fetchAndPushUidDynamic } from './fetchUidDynamicService';
import {
    isFeedBaselineReady,
    needsModeReconcile,
    type ReconcileResult,
    reconcileToFollowFeed,
    reconcileToPerUid,
} from './followService';
import { DYN_PUSH_INTERVAL_MS } from './pushPacing';
import { RECONCILE_RETRY_DELAY_MS } from './reconcilePolicy';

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
        const delay = await runPollRound({
            kind: 'dyn',
            work: () => this.pollOnce(),
            nextDelayMs: () => this.pollIntervalMs(),
            logMessage: '动态轮询执行出错:',
            isStopped: () => this.stopped,
        });
        if (delay === null) return;
        this.scheduleNext(delay);
    }

    /**
     * 轮询间隔（每轮读取最新配置，改配置即生效）
     *
     * 两种模式各用各的间隔: 关注流可以用很高的频率探测;
     * 缺省值一律取 FIELDS 的默认值, 不在运行期重复书写
     */
    private pollIntervalMs(): number {
        return Math.max(1, getDynIntervalSeconds()) * 1000;
    }

    /** 调度下一轮（只负责定时器, 间隔由轮次协议给出） */
    private scheduleNext(delayMs: number): void {
        if (this.stopped) return;
        this.timer = setTimeout(() => {
            void this.tick();
        }, delayMs);
    }

    /** 执行一次动态拉取与推送; 返回本轮结局 */
    private async pollOnce(): Promise<PollRoundOutcome> {
        // 未登录时跳过，避免无谓请求触发风控
        const cookieStore = BiliCookieStore.getInstance();
        if (!cookieStore.has() || cookieStore.isExpired()) {
            pluginState.logger.warn(
                'B 站未登录或 Cookie 已失效，跳过本轮动态轮询',
            );
            return { status: 'skipped' };
        }

        if (getDynMonitorMode() === 'followFeed') {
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
    private async pollPerUid(): Promise<PollRoundOutcome> {
        const monitors = this.dynStore.get();
        if (needsModeReconcile('perUid')) {
            reconcileToPerUid();
            pluginState.logger.info(
                '监听模式已切回逐主播模式: 已清除关注流基线与动态缓存',
            );
        }

        if (monitors.length === 0) {
            pluginState.logger.debug('当前无动态监听，跳过本轮拉取');
            return { status: 'idle' };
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
                await sleep(DYN_PUSH_INTERVAL_MS);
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
        if (errors.length === 0) return { status: 'ok' };
        if (errors.length === uniqueUids.length) {
            return { status: 'failed', error: errors.join('; ') };
        }
        return { status: 'partial', errors };
    }

    /**
     * 关注流模式的一轮
     *
     * 全量订阅不依赖监听列表, 因此「没有监听记录」不等于空闲:
     * 只要还有会话开着全量订阅, 这里就要继续跑。
     */
    private async pollFollowFeed(): Promise<PollRoundOutcome> {
        const hasAllSessions =
            sessionConfigService.listDynAllSessions().length > 0;
        if (this.dynStore.get().length === 0 && !hasAllSessions) {
            pluginState.logger.debug(
                '当前无动态监听且无全量订阅，跳过关注流检测',
            );
            return { status: 'idle' };
        }

        // 模式对账: 建组 / 关注 / 入组 / 取基线 / 清缓存 (幂等)。
        // 关注失败的 uid 进退避窗口, 窗口内这里为 false —— 对账不再阻塞推送。
        // 对账跑完照常执行本轮检测: 否则每个退避到期 tick 都会整轮跳过推送。
        if (needsModeReconcile('followFeed')) {
            await this.reconcileFeedMode();
        }

        // 关注流的一轮自吞错并写 feed 健康快照, 与 dyn 轮次状态分开
        await runFollowFeedRound(() => this.stopped);
        return { status: 'ok' };
    }

    /** 切到关注流模式的对账 (失败只记日志与健康快照, 退避后重试) */
    private async reconcileFeedMode(): Promise<void> {
        try {
            const firstEntry = !isFeedBaselineReady();
            pluginState.logger.info(
                '动态监听走关注流模式, 开始对账 (建组 / 关注 / 取基线)',
            );
            const result = await reconcileToFollowFeed();
            healthSnapshot.setFeedReconcile();
            pluginState.logger.info(
                `关注流对账完成: 插件关注 ${result.owned} 人, 复用已有 ${result.external} 人, 失败 ${result.failures.length} 人`,
            );
            if (firstEntry) {
                // 模式切换的第一次提示: 关注是写用户账号的副作用, 必须显式告知
                await this.notifyModeSwitch(result);
            }
            if (result.failures.length > 0) {
                const detail = result.failures
                    .map((f) => `${f.uname || f.uid} (${f.message})`)
                    .join('; ');
                pluginState.logger.warn(
                    `关注流对账有 ${result.failures.length} 人失败, ${Math.round(RECONCILE_RETRY_DELAY_MS / 60_000)} 分钟后重试, 期间其它主播照常检测推送: ${detail}`,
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

    /** 模式切换的第一次提示 (发给每个超级管理员, 失败静默) */
    private async notifyModeSwitch(
        result: ReconcileResult,
    ): Promise<void> {
        try {
            const admins = pluginState.config.adminUsers;
            if (admins.length === 0) return;

            const lines = [
                '动态监听已切到关注流模式: 插件会把被监听的主播关注到当前 B 站账号 (Monitor 分组)。',
                `本轮对账: 插件关注 ${result.owned} 人, 复用你已有的关注 ${result.external} 人, 失败 ${result.failures.length} 人。`,
                '移除监听时只回收插件自己建立的关注, 你自己关注的不会被取关。',
            ];
            if (result.failures.length > 0) {
                lines.push(
                    `失败项会进入 ${Math.round(RECONCILE_RETRY_DELAY_MS / 60_000)} 分钟退避重试, 期间其它主播照常推送; 若是关注数已达上限, 请先清理 B 站关注列表。`,
                );
            }

            const text = createTextMessage(lines.join('\n'));
            for (const admin of admins) {
                await sendPrivateMessage(
                    pluginState.ctx,
                    admin,
                    text,
                );
            }
        } catch (error) {
            pluginState.logger.warn('模式切换提示发送失败:', error);
        }
    }
}

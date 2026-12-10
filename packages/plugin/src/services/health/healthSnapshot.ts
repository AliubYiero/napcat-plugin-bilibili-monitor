import type {
    DynUidHealthView,
    FeedHealthView,
    PollHealth,
    PollHealthView,
    RenderHealthView,
} from 'shared';
import {
    type FragmentMarkup,
    fragmentRenderService,
} from '../fragmentRenderService';

const RENDER_PROBE_CACHE_MS = 60_000;
/**
 * 探测超时: 须覆盖宿主冷启动浏览器的时间
 * 低于该值会在 Chromium 起来之前就失败, 把可用渲染误报成不可用
 */
const RENDER_PROBE_TIMEOUT_MS = 10_000;

const PROBE_MARKUP: FragmentMarkup = {
    html: '<div id="render-probe"></div>',
    css: '#render-probe{width:8px;height:8px;background:#FB7299}',
    selector: '#render-probe',
};

export type PollKind = 'live' | 'dyn' | 'collection';

interface MutablePollHealth extends PollHealth {
    idle: boolean;
    skippedNotLoggedIn: boolean;
}

function emptyPoll(): MutablePollHealth {
    return {
        running: false,
        lastRunAt: null,
        lastSuccessAt: null,
        nextRunAt: null,
        lastError: null,
        idle: false,
        skippedNotLoggedIn: false,
    };
}

function emptyDynUidHealth(): DynUidHealthView {
    return {
        lastCheckAt: null,
        lastSuccessAt: null,
        lastError: null,
    };
}

function emptyFeedHealth(): FeedHealthView {
    return {
        lastCheckAt: null,
        lastUpdateNum: null,
        lastPushed: null,
        lastDropped: null,
        lastOwnershipSkipped: null,
        lastLimitReached: false,
        baselineReady: false,
        lastReconcileAt: null,
        lastError: null,
    };
}

function toErrorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    if (typeof error === 'string') return error;
    try {
        return JSON.stringify(error);
    } catch {
        return String(error);
    }
}

export class HealthSnapshot {
    private polls: Record<PollKind, MutablePollHealth> = {
        live: emptyPoll(),
        dyn: emptyPoll(),
        collection: emptyPoll(),
    };

    private dynUids = new Map<string, DynUidHealthView>();

    private render: RenderHealthView = {
        probedAt: null,
        available: null,
        message: null,
    };

    private renderInFlight: Promise<RenderHealthView> | null = null;

    private feed: FeedHealthView = emptyFeedHealth();

    /**
     * 开始一轮关注流检测
     *
     * 顺带把「本轮推送 / 丢弃 / 让位」清零, 三者都是单轮计数而非累计值。
     */
    beginFeedCheck(): void {
        this.feed.lastCheckAt = Date.now();
        this.feed.lastPushed = 0;
        this.feed.lastDropped = 0;
        this.feed.lastLimitReached = false;
        this.resetFeedOwnershipSkipped();
    }

    /** 首页响应采集的更新数量 (只用于状态页) */
    setFeedUpdateNum(updateNum: number): void {
        this.feed.lastUpdateNum = updateNum;
    }

    /**
     * 本轮推送与丢弃的条数
     *
     * 两者都是「条」: 推送是至少送达一个目标的不重复动态条数 (同一动态
     * 送达多个会话仍算一条), 丢弃是已取到但因每会话配额未推送的条数。
     */
    addFeedPush(pushed: number, dropped: number): void {
        this.feed.lastPushed = (this.feed.lastPushed ?? 0) + pushed;
        this.feed.lastDropped =
            (this.feed.lastDropped ?? 0) + dropped;
    }

    /** 清零本轮「因合集归属让位」计数 (每次开始检测轮时调用) */
    resetFeedOwnershipSkipped(): void {
        this.feed.lastOwnershipSkipped = 0;
    }

    /** 累加本轮因合集归属让位而未从动态侧推送的目标数 (同一动态对多个会话让位会累加多次, D18g) */
    addFeedOwnershipSkipped(count: number): void {
        this.feed.lastOwnershipSkipped =
            (this.feed.lastOwnershipSkipped ?? 0) + count;
    }

    /** 本轮取流触到页数上限 (每会话配额截断另计为丢弃数), 状态页要显式说明 */
    markFeedLimit(): void {
        this.feed.lastLimitReached = true;
    }

    /** 基线是否可用 (决定本模式是否已真正开始工作) */
    setFeedBaselineReady(ready: boolean): void {
        this.feed.baselineReady = ready;
    }

    /** 一次模式对账结束 (成功或失败都记时间, 失败带原因) */
    setFeedReconcile(error: unknown = null): void {
        this.feed.lastReconcileAt = Date.now();
        // 对账不是一次检测轮次: 清掉上一轮留下的截断标记, 免得状态页
        // 一直挂着「已截断」却对不上任何一次推送
        this.feed.lastLimitReached = false;
        this.feed.lastError =
            error === null ? null : toErrorMessage(error);
    }

    /** 关注流检测失败 */
    setFeedError(error: unknown): void {
        this.feed.lastError = toErrorMessage(error);
    }

    getFeedHealth(): FeedHealthView {
        return { ...this.feed };
    }

    beginPoll(kind: PollKind): void {
        const poll = this.polls[kind];
        poll.running = true;
        poll.lastRunAt = Date.now();
        poll.idle = false;
        poll.skippedNotLoggedIn = false;
    }

    markIdle(kind: PollKind): void {
        this.polls[kind].idle = true;
    }

    markSkipped(kind: PollKind): void {
        this.polls[kind].skippedNotLoggedIn = true;
    }

    completePoll(kind: PollKind, error: string | null = null): void {
        const poll = this.polls[kind];
        poll.running = false;
        poll.lastSuccessAt = Date.now();
        poll.lastError = error;
    }

    failPoll(kind: PollKind, error: unknown): void {
        const poll = this.polls[kind];
        poll.running = false;
        poll.lastError = toErrorMessage(error);
    }

    setNextPoll(kind: PollKind, at: number): void {
        this.polls[kind].nextRunAt = at;
    }

    stopPoll(kind: PollKind): void {
        const poll = this.polls[kind];
        poll.running = false;
        poll.nextRunAt = null;
    }

    getPollHealth(kind: PollKind): PollHealthView {
        return { ...this.polls[kind] };
    }

    beginDynUidCheck(uid: string): void {
        const health = this.ensureDynUid(uid);
        health.lastCheckAt = Date.now();
    }

    successDynUid(uid: string): void {
        const health = this.ensureDynUid(uid);
        health.lastSuccessAt = Date.now();
        health.lastError = null;
    }

    failDynUid(uid: string, error: unknown): void {
        const health = this.ensureDynUid(uid);
        health.lastError = toErrorMessage(error);
    }

    getDynUidHealth(uid: string): DynUidHealthView {
        return this.dynUids.get(uid) ?? emptyDynUidHealth();
    }

    getRenderHealth(): RenderHealthView {
        return { ...this.render };
    }

    async probeRender(force = false): Promise<RenderHealthView> {
        const now = Date.now();
        if (
            !force &&
            this.render.probedAt !== null &&
            now - this.render.probedAt < RENDER_PROBE_CACHE_MS
        ) {
            return this.getRenderHealth();
        }
        if (this.renderInFlight) return this.renderInFlight;

        const task = (async () => {
            try {
                const result =
                    await fragmentRenderService.renderFragment(
                        PROBE_MARKUP,
                        { timeoutMs: RENDER_PROBE_TIMEOUT_MS },
                    );
                this.render = {
                    probedAt: Date.now(),
                    available: result.success,
                    message: result.success
                        ? null
                        : (result.message ?? '渲染失败'),
                };
            } catch (error) {
                this.render = {
                    probedAt: Date.now(),
                    available: false,
                    message: toErrorMessage(error),
                };
            } finally {
                this.renderInFlight = null;
            }
            return this.getRenderHealth();
        })();

        this.renderInFlight = task;
        return task;
    }

    reset(): void {
        this.polls = {
            live: emptyPoll(),
            dyn: emptyPoll(),
            collection: emptyPoll(),
        };
        this.dynUids.clear();
        this.feed = emptyFeedHealth();
        this.render = {
            probedAt: null,
            available: null,
            message: null,
        };
        this.renderInFlight = null;
    }

    private ensureDynUid(uid: string): DynUidHealthView {
        let health = this.dynUids.get(uid);
        if (!health) {
            health = emptyDynUidHealth();
            this.dynUids.set(uid, health);
        }
        return health;
    }
}

export const healthSnapshot = new HealthSnapshot();

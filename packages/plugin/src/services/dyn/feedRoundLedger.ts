/**
 * 关注流一轮的账本
 *
 * 一轮只有三个动作: 登记 (取到即登记, 与推送解耦)、提交 (推进基线)、
 * 放弃 (撤销本轮登记)。账本自己守住不变量: 本轮登记过的 id 要么随基线
 * 一起提交, 要么在整轮收尾时全部撤回; 撤回只撤本轮, 更早轮次的登记不动。
 *
 * 两种量纲分开累计: `itemsPushed` 是「至少送达一个目标的不重复动态条数」
 * (状态页只认这一个), `deliveries` 是「实际送达次数 (会话 × 条)」,
 * 只用于诊断 —— 两者的差就是同一动态被多个会话收到的部分。
 *
 * 外部动作全部注入: 账本不触达 store、日志与基线写入, 单测可直接验证
 * 不变量而不依赖全局状态。每轮一只账本, `register` 只在 `commit` 之前调用。
 */

/** 账本的外部动作 */
export interface FeedRoundLedgerDeps {
    /** 立即登记本轮新 id (去重与落盘由调用方负责) */
    register(ids: string[]): void;
    /** 撤销本轮登记的 id (只传本轮那批) */
    unregister(ids: string[]): void;
    /** 推进基线 */
    saveBaseline(baseline: string, updateNum: number): void;
    /** 放弃本轮时留一次痕 */
    log(message: string): void;
}

export class FeedRoundLedger {
    private readonly deps: FeedRoundLedgerDeps;

    /** 本轮登记过的 id (只用于撤回, 更早轮次的不在此) */
    private registered: string[] = [];

    private committed = false;

    private abandoned = false;

    private items = 0;

    private delivered = 0;

    constructor(deps: FeedRoundLedgerDeps) {
        this.deps = deps;
    }

    /** 本轮至少送达一个目标的不重复动态条数 (状态页口径) */
    get itemsPushed(): number {
        return this.items;
    }

    /** 本轮实际送达次数 (会话 × 条, 只用于诊断) */
    get deliveries(): number {
        return this.delivered;
    }

    /** 基线是否已随本轮提交 */
    get isCommitted(): boolean {
        return this.committed;
    }

    /** 登记本轮新 id: 立即生效, 之后推送成功与否都不再影响登记 */
    register(ids: string[]): void {
        if (ids.length === 0) return;
        // 先记账再落到存储: 落盘中途抛错时, 收尾仍能尝试撤回
        this.registered.push(...ids);
        this.deps.register(ids);
    }

    /** 推进基线并落账; 已放弃的轮次不得再提交 (否则等于丢掉本轮) */
    commit(baseline: string, updateNum: number): void {
        if (this.committed || this.abandoned) return;
        this.deps.saveBaseline(baseline, updateNum);
        this.committed = true;
    }

    /**
     * 未提交时撤销本轮登记并留一次日志
     *
     * 幂等: 重复调用、已提交、本轮没登记过 id 都是无副作用的空操作。
     */
    abandon(reason: string): void {
        if (this.committed || this.abandoned) return;
        this.abandoned = true;
        const ids = this.registered;
        this.registered = [];
        // 空轮次不写日志: 没有登记就没有需要解释的回滚
        if (ids.length === 0) return;
        this.deps.unregister(ids);
        this.deps.log(
            `关注流本轮未推进基线 (${reason}), 已回滚 ${ids.length} 条新登记的动态 id, 下轮原样重来`,
        );
    }

    /** 记一次推送: 去重条目数与实际送达次数分开累计 */
    recordPush(items: number, deliveries: number): void {
        this.items += items;
        this.delivered += deliveries;
    }
}

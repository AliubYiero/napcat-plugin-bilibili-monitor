/**
 * 关注流一轮账本的不变量
 *
 * 合同: 本轮登记过的 id 要么随基线一起提交, 要么在整轮收尾时全部撤回;
 * 撤回只撤本轮, 更早轮次的登记不动。放弃幂等, 空轮次不留日志。
 * 两种计数分开累计: 去重条目数与实际送达次数。
 */

import { describe, expect, it, vi } from 'vitest';
import { FeedRoundLedger } from '../../../src/services/dyn/feedRoundLedger';

/** 假存储: 只保留「已推 id 集合」, 便于观察提交与撤回的结果 */
function fakeDeps() {
    const stored = new Set<string>();
    const deps = {
        register: vi.fn((ids: string[]) => {
            for (const id of ids) stored.add(id);
        }),
        unregister: vi.fn((ids: string[]) => {
            for (const id of ids) stored.delete(id);
        }),
        saveBaseline: vi.fn(),
        log: vi.fn(),
    };
    return { deps, stored };
}

function makeLedger() {
    const { deps, stored } = fakeDeps();
    return { ledger: new FeedRoundLedger(deps), deps, stored };
}

describe('FeedRoundLedger', () => {
    it('register 立即登记, 未提交不推进基线', () => {
        const { ledger, deps, stored } = makeLedger();

        ledger.register(['a', 'b']);

        expect(stored).toEqual(new Set(['a', 'b']));
        expect(deps.register).toHaveBeenCalledWith(['a', 'b']);
        expect(deps.saveBaseline).not.toHaveBeenCalled();
        expect(ledger.isCommitted).toBe(false);
    });

    it('commit 推进基线并落账, 之后的 abandon 无副作用', () => {
        const { ledger, deps, stored } = makeLedger();

        ledger.register(['a']);
        ledger.commit('B2', 3);

        expect(deps.saveBaseline).toHaveBeenCalledWith('B2', 3);
        expect(ledger.isCommitted).toBe(true);

        ledger.abandon('已提交');
        expect(deps.unregister).not.toHaveBeenCalled();
        expect(deps.log).not.toHaveBeenCalled();
        expect(stored).toEqual(new Set(['a']));
    });

    it('abandon 幂等: 只撤回一次、只留一次日志', () => {
        const { ledger, deps, stored } = makeLedger();

        ledger.register(['a', 'b']);
        ledger.abandon('中断');
        expect(deps.unregister).toHaveBeenCalledTimes(1);
        expect(deps.log).toHaveBeenCalledTimes(1);
        expect(stored.size).toBe(0);
        expect(deps.log.mock.calls[0]?.[0]).toContain('中断');

        ledger.abandon('再次放弃');
        expect(deps.unregister).toHaveBeenCalledTimes(1);
        expect(deps.log).toHaveBeenCalledTimes(1);
    });

    it('abandon 只撤本轮, 更早轮次的登记保留', () => {
        const { deps, stored } = fakeDeps();

        // 每轮一只账本: 第一轮登记并提交
        const first = new FeedRoundLedger(deps);
        first.register(['old1', 'old2']);
        first.commit('B1', 0);

        // 第二轮是另一只账本: 登记另一批后放弃
        const second = new FeedRoundLedger(deps);
        second.register(['new1']);
        second.abandon('分发抛错');

        expect(stored).toEqual(new Set(['old1', 'old2']));
        expect(deps.unregister).toHaveBeenCalledWith(['new1']);
    });

    it('空 ids 不登记、空轮次不写日志', () => {
        const { ledger, deps } = makeLedger();

        ledger.register([]);
        expect(deps.register).not.toHaveBeenCalled();

        ledger.abandon('空轮');
        expect(deps.unregister).not.toHaveBeenCalled();
        expect(deps.log).not.toHaveBeenCalled();
    });

    it('放弃后再提交不落账 (基线不得越过已撤回的轮次)', () => {
        const { ledger, deps } = makeLedger();

        ledger.register(['a']);
        ledger.abandon('中断');
        ledger.commit('B2', 1);

        expect(deps.saveBaseline).not.toHaveBeenCalled();
        expect(ledger.isCommitted).toBe(false);
    });

    it('两种计数分开累计', () => {
        const { ledger } = makeLedger();

        ledger.recordPush(2, 5);
        ledger.recordPush(1, 3);

        expect(ledger.itemsPushed).toBe(3);
        expect(ledger.deliveries).toBe(8);
    });
});

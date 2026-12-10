/**
 * 关注流整轮收口 (ADR 0019 §1 与「后果」)
 *
 * 合同: 取流后先把本轮新 id 登记为已推, 再分发; 本轮不推进基线时 (取流
 * 失败 / 中断 / 分发抛错) 刚登记的 id 必须全部撤销 —— 否则下一轮同样的
 * 条目会被「已在已推集合」过滤掉, 永久丢失。正常轮次则集合 = 轮前 ∪ 本轮。
 * 已发出的少数几条下一轮重推是有意取舍。
 *
 * 这条合同由一轮账本兑现, 因此用例只经公开入口 runFollowFeedRound 观察
 * 已推 id 集合、基线与健康快照。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

const { pushMock, apiGetFeedAllMock } = vi.hoisted(() => ({
    pushMock: vi.fn(),
    apiGetFeedAllMock: vi.fn(),
}));

vi.mock('../../../src/api/getFeedAll', () => ({
    api_getFeedAll: apiGetFeedAllMock,
}));

vi.mock('../../../src/store/biliCookieStore', () => ({
    BiliCookieStore: {
        getInstance: () => ({
            has: () => true,
            isExpired: () => false,
            markExpired: vi.fn(async () => true),
        }),
    },
}));

vi.mock('../../../src/services/dyn/followService', () => ({
    getBiliAccountUid: () => '999',
}));

vi.mock('../../../src/services/dyn/pushService', async () => {
    const actual = await vi.importActual<
        typeof import('../../../src/services/dyn/pushService')
    >('../../../src/services/dyn/pushService');
    return { ...actual, pushDynToTargets: pushMock };
});

import {
    runFollowFeedRound,
    selectFreshItems,
} from '../../../src/services/dyn/feedService';
import {
    addDynFeedPushedIds,
    getDynFeedBaseline,
    getDynFeedPushedIds,
    setDynFeedBaseline,
} from '../../../src/services/dyn/runtimeService';
import { healthSnapshot } from '../../../src/services/health/healthSnapshot';
import { sessionConfigService } from '../../../src/services/sessionConfigService';
import { BiliDynMonitorStore } from '../../../src/store/biliDynMonitorStore';
import { BiliDynRuntimeStore } from '../../../src/store/biliDynRuntimeStore';
import { SessionConfigStore } from '../../../src/store/sessionConfigStore';
import { desc, makeDynamic } from '../../helpers/dynamic';
import {
    fakeLogger,
    resetFakeState,
} from '../../helpers/pluginState';

const GROUP = { id: '100', type: 'group' } as const;
const SECOND_GROUP = { id: '200', type: 'group' } as const;
const UID = '123';
const BASELINE = 'B1';

/** 一条会正常渲染成文本的新动态 (作者是后面的逐主播监听对象) */
function newItem() {
    return makeDynamic({
        id: 'new1',
        type: 'DYNAMIC_TYPE_WORD',
        authorMid: 123,
        author: 'UP',
        desc: desc('新动态'),
    });
}

/** 一页 feed/all 响应 (可带翻页) */
function page(
    items: unknown[],
    updateNum = 3,
    options: { hasMore?: boolean; offset?: string } = {},
) {
    return {
        code: 0,
        data: {
            update_num: updateNum,
            update_baseline: 'B2',
            items,
            has_more: options.hasMore ?? false,
            offset: options.offset,
        },
    };
}

/** 当前已推 id 集合 (按集合比较, 不依赖存储顺序) */
function pushedSet(): Set<string> {
    return new Set(getDynFeedPushedIds());
}

beforeEach(() => {
    resetFakeState();
    BiliDynRuntimeStore.getInstance().reset();
    BiliDynMonitorStore.getInstance().reset();
    SessionConfigStore.getInstance().reset();
    healthSnapshot.reset();
    pushMock.mockReset();
    apiGetFeedAllMock.mockReset();

    // 已有基线 + 一条旧登记: 本轮不是冷启动, 会真正走分发
    setDynFeedBaseline({
        ownerUid: '999',
        baseline: BASELINE,
        updateNum: 0,
        checkedAt: 1,
    });
    addDynFeedPushedIds(['old']);
    sessionConfigService.setDynAllEnabled(GROUP.id, GROUP.type, true);
});

describe('正常轮次: 登记随基线一起提交', () => {
    it('集合 = 轮前 ∪ 本轮, 基线推进', async () => {
        apiGetFeedAllMock.mockResolvedValue(page([newItem()]));
        pushMock.mockResolvedValue(1);

        await runFollowFeedRound();

        expect(pushedSet()).toEqual(new Set(['old', 'new1']));
        expect(getDynFeedBaseline()?.baseline).toBe('B2');
        expect(pushMock).toHaveBeenCalledTimes(1);
    });
});

describe('取流失败: 本轮登记全部撤回', () => {
    it('第一页已收集的新 id 在第二页报错时被撤销', async () => {
        apiGetFeedAllMock
            .mockResolvedValueOnce(
                page([newItem()], 3, {
                    hasMore: true,
                    offset: 'o2',
                }),
            )
            .mockResolvedValueOnce({
                code: -500,
                message: '接口挂了',
            });

        await runFollowFeedRound();

        // 基线没推进, 本轮登记必须撤销; 更早的登记原样保留
        expect(pushedSet()).toEqual(new Set(['old']));
        expect(getDynFeedBaseline()?.baseline).toBe(BASELINE);
        expect(pushMock).not.toHaveBeenCalled();
        expect(healthSnapshot.getFeedHealth().lastError).toContain(
            '接口挂了',
        );
        expect(fakeLogger.info).toHaveBeenCalledWith(
            expect.stringContaining('回滚 1 条'),
        );
    });
});

describe('中断: 本轮登记全部撤回', () => {
    it('取流中途被关停', async () => {
        const shouldAbort = vi
            .fn()
            .mockReturnValueOnce(false)
            .mockReturnValue(true);
        apiGetFeedAllMock.mockResolvedValue(
            page([newItem()], 3, {
                hasMore: true,
                offset: 'o2',
            }),
        );

        await runFollowFeedRound(shouldAbort);

        expect(pushedSet()).toEqual(new Set(['old']));
        expect(getDynFeedBaseline()?.baseline).toBe(BASELINE);
        expect(pushMock).not.toHaveBeenCalled();
        expect(fakeLogger.debug).toHaveBeenCalledWith(
            expect.stringContaining('被中断'),
        );
        expect(fakeLogger.info).toHaveBeenCalledWith(
            expect.stringContaining('回滚 1 条'),
        );
    });

    it('分发中途被关停', async () => {
        const shouldAbort = vi
            .fn()
            .mockReturnValueOnce(false)
            .mockReturnValue(true);
        apiGetFeedAllMock.mockResolvedValue(page([newItem()]));

        await runFollowFeedRound(shouldAbort);

        expect(pushedSet()).toEqual(new Set(['old']));
        expect(getDynFeedBaseline()?.baseline).toBe(BASELINE);
        expect(fakeLogger.debug).toHaveBeenCalledWith(
            expect.stringContaining('分发被中断'),
        );
        expect(fakeLogger.info).toHaveBeenCalledWith(
            expect.stringContaining('回滚 1 条'),
        );
    });
});

describe('分发抛错时的回滚', () => {
    it('撤销本轮登记、不推进基线, 下一轮仍当新动态重推', async () => {
        pushMock.mockRejectedValueOnce(new Error('发送层崩溃'));
        apiGetFeedAllMock.mockResolvedValue(page([newItem()]));

        await runFollowFeedRound();

        // (a) 本轮登记已撤销, 更早的登记保持不动, 基线留在原处
        expect(pushedSet()).toEqual(new Set(['old']));
        expect(getDynFeedBaseline()?.baseline).toBe(BASELINE);
        expect(healthSnapshot.getFeedHealth().lastError).toContain(
            '发送层崩溃',
        );
        expect(fakeLogger.info).toHaveBeenCalledWith(
            expect.stringContaining('回滚 1 条'),
        );

        // (b) 下一轮同样的条目仍在已推集合之外, 会被当成新动态
        expect(
            selectFreshItems([newItem()], getDynFeedPushedIds()),
        ).toHaveLength(1);

        pushMock.mockReset();
        pushMock.mockResolvedValue(1);
        await runFollowFeedRound();

        expect(pushMock).toHaveBeenCalledTimes(1);
        expect(pushedSet()).toEqual(new Set(['old', 'new1']));
        expect(getDynFeedBaseline()?.baseline).toBe('B2');
    });
});

describe('状态页计数只认「条」', () => {
    it('同一动态送达三个目标 (逐主播一个、全量两个) 仍记一条', async () => {
        // 逐主播目标 (未开全量订阅) 一个 + 全量订阅会话两个
        const onlyDyn = { id: '300', type: 'group' } as const;
        BiliDynMonitorStore.getInstance().add(UID, 'UP', onlyDyn);
        sessionConfigService.setDynAllEnabled(
            SECOND_GROUP.id,
            SECOND_GROUP.type,
            true,
        );
        apiGetFeedAllMock.mockResolvedValue(page([newItem()]));
        pushMock.mockResolvedValue(1);

        await runFollowFeedRound();

        // 三个目标各送达一次: 逐主播 1 次 + 全量 2 次
        expect(pushMock).toHaveBeenCalledTimes(3);
        expect(healthSnapshot.getFeedHealth().lastPushed).toBe(1);
        expect(fakeLogger.debug).toHaveBeenCalledWith(
            expect.stringContaining('实际送达 3 次'),
        );
    });
});

describe('空轮只发一次取流请求', () => {
    it('首页没有新条目时从响应里采集 update_num, 照常推进基线', async () => {
        apiGetFeedAllMock.mockResolvedValue(page([], 7));

        await runFollowFeedRound();

        // 不再有单独的 feed/all/update 探测: 空轮也只有这一次请求
        expect(apiGetFeedAllMock).toHaveBeenCalledTimes(1);
        expect(healthSnapshot.getFeedHealth().lastUpdateNum).toBe(7);
        expect(getDynFeedBaseline()?.baseline).toBe('B2');
        expect(pushMock).not.toHaveBeenCalled();
    });
});

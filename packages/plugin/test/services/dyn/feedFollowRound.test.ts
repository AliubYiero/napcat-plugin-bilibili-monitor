/**
 * 关注流整轮中断的回滚 (ADR 0019 §1 与「后果」)
 *
 * 合同: 取流后先把本轮新 id 登记为已推, 再分发; 分发抛错时基线不推进,
 * 所以刚登记的 id 必须撤销 —— 否则下一轮同样的条目会被「已在已推集合」
 * 过滤掉, 永久丢失。已发出的少数几条下一轮重推是有意取舍。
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
import { BiliDynRuntimeStore } from '../../../src/store/biliDynRuntimeStore';
import { SessionConfigStore } from '../../../src/store/sessionConfigStore';
import { desc, makeDynamic } from '../../helpers/dynamic';
import {
    fakeLogger,
    resetFakeState,
} from '../../helpers/pluginState';

const GROUP = { id: '100', type: 'group' } as const;
const BASELINE = 'B1';

/** 一条会正常渲染成文本的新动态 */
function newItem() {
    return makeDynamic({
        id: 'new1',
        type: 'DYNAMIC_TYPE_WORD',
        authorMid: 123,
        author: 'UP',
        desc: desc('新动态'),
    });
}

/** 一页 feed/all 响应 */
function page(items: unknown[], updateNum = 3) {
    return {
        code: 0,
        data: {
            update_num: updateNum,
            update_baseline: 'B2',
            items,
            has_more: false,
        },
    };
}

beforeEach(() => {
    resetFakeState();
    BiliDynRuntimeStore.getInstance().reset();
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

describe('分发抛错时的回滚', () => {
    it('撤销本轮登记、不推进基线, 下一轮仍当新动态重推', async () => {
        pushMock.mockRejectedValueOnce(new Error('发送层崩溃'));
        apiGetFeedAllMock.mockResolvedValue(page([newItem()]));

        await runFollowFeedRound();

        // (a) 本轮登记已撤销, 更早的登记保持不动, 基线留在原处
        const registered = getDynFeedPushedIds();
        expect(registered).toContain('old');
        expect(registered).not.toContain('new1');
        expect(getDynFeedBaseline()?.baseline).toBe(BASELINE);
        expect(healthSnapshot.getFeedHealth().lastError).toContain(
            '发送层崩溃',
        );
        expect(fakeLogger.debug).toHaveBeenCalledWith(
            expect.stringContaining('撤销'),
        );

        // (b) 下一轮同样的条目仍在已推集合之外, 会被当成新动态
        expect(
            selectFreshItems([newItem()], getDynFeedPushedIds()),
        ).toHaveLength(1);

        pushMock.mockReset();
        pushMock.mockResolvedValue(undefined);
        await runFollowFeedRound();

        expect(pushMock).toHaveBeenCalledTimes(1);
        expect(getDynFeedPushedIds()).toContain('new1');
        expect(getDynFeedBaseline()?.baseline).toBe('B2');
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

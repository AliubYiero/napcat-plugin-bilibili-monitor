/**
 * 关注流分发层的归属让位 (design D18b)
 *
 * 合同: 预筛只算一次归属结论, 命中的条目不得在分发前被整条丢弃。同一条
 * 视频动态推给多个全量订阅会话时, 监听了命中列表的会话从动态侧让位,
 * 其余会话照常收到恰好一次。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

vi.mock('../../../src/api/getFeedAll', () => ({
    api_getFeedAll: vi.fn(),
}));

vi.mock('../../../src/api/getVideoInfo', () => ({
    api_getVideoInfo: vi.fn(),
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

vi.mock('../../../src/utils/messageSend', async () => {
    const actual = await vi.importActual<
        typeof import('../../../src/utils/messageSend')
    >('../../../src/utils/messageSend');
    return {
        ...actual,
        sendReplyByToInfo: vi.fn(async () => true),
    };
});

import { api_getFeedAll } from '../../../src/api/getFeedAll';
import { api_getVideoInfo } from '../../../src/api/getVideoInfo';
import { resetOwnershipCache } from '../../../src/services/collection/ownershipService';
import { runFollowFeedRound } from '../../../src/services/dyn/feedService';
import {
    addDynFeedPushedIds,
    setDynFeedBaseline,
} from '../../../src/services/dyn/runtimeService';
import { healthSnapshot } from '../../../src/services/health/healthSnapshot';
import { sessionConfigService } from '../../../src/services/sessionConfigService';
import {
    hasVideoPushed,
    resetVideoDedupe,
    sessionKeyOf,
} from '../../../src/services/videoDedupe';
import { BiliCollectionMonitorStore } from '../../../src/store/biliCollectionMonitorStore';
import { BiliDynRuntimeStore } from '../../../src/store/biliDynRuntimeStore';
import { SessionConfigStore } from '../../../src/store/sessionConfigStore';
import { sendReplyByToInfo } from '../../../src/utils/messageSend';
import { archiveMajor, makeDynamic } from '../../helpers/dynamic';
import {
    fakeLogger,
    resetFakeState,
} from '../../helpers/pluginState';

const BVID = 'BV1xx411c7mD';
const UP_MID = '1550656130';
const BASELINE = 'B1';

/** 一个开了全量订阅、同时监听该合集的会话 */
const COVERED = { id: '100', type: 'group' } as const;
/** 只开了全量订阅的会话 */
const ONLY_DYN_ALL = { id: '200', type: 'group' } as const;

/** 一条投稿视频动态 (走归属判定) */
function videoItem() {
    return makeDynamic({
        id: 'new1',
        type: 'DYNAMIC_TYPE_AV',
        mid: Number(UP_MID),
        author: 'UP',
        major: archiveMajor({
            bvid: BVID,
            title: '稿件标题',
            desc: '',
            durationText: '01:00',
        }),
    });
}

/** 一页 feed/all 响应 */
function page(items: unknown[]) {
    return {
        code: 0,
        data: {
            update_num: 1,
            update_baseline: 'B2',
            items,
            has_more: false,
        },
    };
}

/** 视频信息接口: 稿件在 300 号合集里 */
function videoInfo() {
    return {
        code: 0,
        data: { bvid: BVID, ownerMid: UP_MID, seasonId: '300' },
    };
}

beforeEach(() => {
    resetFakeState();
    BiliDynRuntimeStore.getInstance().reset();
    SessionConfigStore.getInstance().reset();
    BiliCollectionMonitorStore.getInstance().reset();
    resetOwnershipCache();
    resetVideoDedupe();
    healthSnapshot.reset();
    vi.mocked(api_getFeedAll).mockReset();
    vi.mocked(api_getVideoInfo).mockReset();
    vi.mocked(sendReplyByToInfo).mockReset();
    vi.mocked(sendReplyByToInfo).mockResolvedValue(true);

    setDynFeedBaseline({
        ownerUid: '999',
        baseline: BASELINE,
        updateNum: 0,
        checkedAt: 1,
    });
    addDynFeedPushedIds(['old']);
    sessionConfigService.setDynAllEnabled(
        COVERED.id,
        COVERED.type,
        true,
    );
    sessionConfigService.setDynAllEnabled(
        ONLY_DYN_ALL.id,
        ONLY_DYN_ALL.type,
        true,
    );
});

describe('关注流里的归属让位按会话裁', () => {
    it('监听该合集的会话让位, 只有另一个会话收到一次', async () => {
        BiliCollectionMonitorStore.getInstance().add(
            { mid: UP_MID, kind: 'season', listId: '300' },
            '合集',
            COVERED,
            { lastSeenBvid: 'BV0', lastSeenAt: 1 },
        );
        vi.mocked(api_getFeedAll).mockResolvedValue(
            page([videoItem()]) as never,
        );
        vi.mocked(api_getVideoInfo).mockResolvedValue(
            videoInfo() as never,
        );

        await runFollowFeedRound();

        // 预筛没有把命中条目丢掉: 两个会话都进了推送层, 只跳过监听者
        expect(sendReplyByToInfo).toHaveBeenCalledTimes(1);
        expect(
            vi.mocked(sendReplyByToInfo).mock.calls[0]?.[1],
        ).toEqual({
            id: '200',
            type: 'group',
        });
        expect(
            healthSnapshot.getFeedHealth().lastOwnershipSkipped,
        ).toBe(1);
        expect(healthSnapshot.getFeedHealth().lastPushed).toBe(1);
        expect(fakeLogger.warn).toHaveBeenCalledWith(
            expect.stringContaining(BVID),
        );
        // 去重登记同样按会话: 让位者不登记, 接收者登记
        expect(
            hasVideoPushed(sessionKeyOf('group', '100'), BVID),
        ).toBe(false);
        expect(
            hasVideoPushed(sessionKeyOf('group', '200'), BVID),
        ).toBe(true);
    });
});

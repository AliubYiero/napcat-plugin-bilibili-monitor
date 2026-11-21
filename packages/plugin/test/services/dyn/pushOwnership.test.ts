/**
 * 动态侧的归属让位 (design D18b / D18g)
 *
 * 合同: video / ugc_season 动态在推送前问一次「这条稿件是否已由某个受监听
 * 的合集/系列负责」。命中后只让位给**正在监听该列表的会话**, 其余目标照常
 * 从动态侧收到; 每次让位记一条含 bvid 的告警与一次「因合集归属让位」计数。
 *
 * 上游判定按条只做一次, 裁决按目标进行: 同一动态对一部分会话让位、对另一
 * 部分照发, 每个被跳过的目标各记一次计数。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

vi.mock('../../../src/api/getVideoInfo', () => ({
    api_getVideoInfo: vi.fn(),
}));

vi.mock('../../../src/api/collectionApi', async () => {
    const actual = await vi.importActual<
        typeof import('../../../src/api/collectionApi')
    >('../../../src/api/collectionApi');
    return {
        ...actual,
        api_getSeriesArchives: vi.fn(),
    };
});

vi.mock('../../../src/utils/messageSend', async () => {
    const actual = await vi.importActual<
        typeof import('../../../src/utils/messageSend')
    >('../../../src/utils/messageSend');
    return {
        ...actual,
        sendReplyByToInfo: vi.fn(async () => true),
    };
});

import { api_getSeriesArchives } from '../../../src/api/collectionApi';
import { api_getVideoInfo } from '../../../src/api/getVideoInfo';
import { resetOwnershipCache } from '../../../src/services/collection/ownershipService';
import { parseBiliDynamic } from '../../../src/services/dyn/parserService';
import { pushDynToTargets } from '../../../src/services/dyn/pushService';
import { healthSnapshot } from '../../../src/services/health/healthSnapshot';
import {
    hasVideoPushed,
    rememberVideoPushed,
    resetVideoDedupe,
    sessionKeyOf,
} from '../../../src/services/videoDedupe';
import { BiliCollectionMonitorStore } from '../../../src/store/biliCollectionMonitorStore';
import type { BiliDynamicMonitorToInfo } from '../../../src/store/biliDynMonitorStore';
import { sendReplyByToInfo } from '../../../src/utils/messageSend';
import {
    archiveMajor,
    desc,
    makeDynamic,
    ugcSeasonMajor,
} from '../../helpers/dynamic';
import {
    fakeLogger,
    resetFakeState,
} from '../../helpers/pluginState';

const store = BiliCollectionMonitorStore.getInstance();
const GROUP = { id: '100', type: 'group' } as const;
const BASELINE = { lastSeenBvid: 'BV0', lastSeenAt: 1 };

/** 受监听 UP 的 mid */
const UP_MID = '1550656130';
/** UGC_SEASON 动态里 module_author.mid 实际取到的稿件 aid */
const AID = '117649438938526';
const BVID = 'BV1xx411c7mD';

/** 两个不同会话: 用来验证让位按会话裁, 而不是整条动态一起丢 */
const TARGETS: BiliDynamicMonitorToInfo[] = [
    { id: '100', type: 'group' },
    { id: '200', type: 'group' },
];

/** 第三个会话: 只占住归属记录, 不在本批推送目标里 */
const OTHER_GROUP: BiliDynamicMonitorToInfo = {
    id: '300',
    type: 'group',
};

/** 记一条某个 UP 的受监听列表 */
function monitorFor(
    to: BiliDynamicMonitorToInfo,
    kind: 'series' | 'season',
    listId: string,
    mid = UP_MID,
): void {
    store.add({ mid, kind, listId }, '列表', to, BASELINE);
}

/** 默认让 GROUP 监听; 同一个列表 key 的 add 会合并目标 */
function monitor(
    kind: 'series' | 'season',
    listId: string,
    mid = UP_MID,
): void {
    monitorFor(GROUP, kind, listId, mid);
}

/** 视频信息接口的成功响应 */
function videoInfo(seasonId: string | null, ownerMid = UP_MID) {
    return {
        code: 0,
        data: {
            bvid: BVID,
            ownerMid,
            seasonId,
        },
    };
}

/** 系列稿件接口的一页 */
function seriesPage(bvids: string[], total = bvids.length) {
    return {
        code: 0,
        data: {
            total,
            archives: bvids.map((bvid) => ({
                bvid,
                title: bvid,
                cover: '',
                durationSeconds: 60,
                pubdate: 1,
                view: 0,
                danmaku: null,
            })),
            info: null,
        },
    };
}

/** 一条投稿视频动态 */
function videoDyn(mid = UP_MID) {
    return parseBiliDynamic(
        makeDynamic({
            type: 'DYNAMIC_TYPE_AV',
            mid: Number(mid),
            author: 'UP',
            major: archiveMajor({
                bvid: BVID,
                title: '稿件标题',
                desc: '',
                durationText: '01:00',
            }),
        }),
    );
}

/** 一条合集更新动态 (module_author.mid 是 aid) */
function seasonDyn() {
    return parseBiliDynamic(
        makeDynamic({
            type: 'DYNAMIC_TYPE_UGC_SEASON',
            mid: Number(AID),
            author: 'UP',
            major: ugcSeasonMajor({
                bvid: BVID,
                title: '合集稿件',
                cover: '',
            }),
        }),
    );
}

beforeEach(() => {
    resetFakeState();
    store.reset();
    resetOwnershipCache();
    resetVideoDedupe();
    healthSnapshot.reset();
    // 模拟「一轮关注流检测开始」: 让位计数是单轮计数, 这里清零
    healthSnapshot.beginFeedCheck();
    vi.mocked(api_getVideoInfo).mockReset();
    vi.mocked(api_getSeriesArchives).mockReset();
    vi.mocked(sendReplyByToInfo).mockReset();
    vi.mocked(sendReplyByToInfo).mockResolvedValue(true);
});

describe('命中归属时按会话让位 (D18b)', () => {
    it('只让位监听了该列表的会话, 其它会话照常收到', async () => {
        monitor('season', '300');
        vi.mocked(api_getVideoInfo).mockResolvedValue(
            videoInfo('300') as never,
        );

        const sent = await pushDynToTargets(
            videoDyn(),
            UP_MID,
            TARGETS,
        );

        // 目标 100 监听了该合集 → 让位; 目标 200 没监听 → 照常收到
        expect(sent).toBe(1);
        expect(sendReplyByToInfo).toHaveBeenCalledTimes(1);
        expect(
            vi.mocked(sendReplyByToInfo).mock.calls[0]?.[1],
        ).toEqual({
            id: '200',
            type: 'group',
        });
        // 计数按「少推的目标」记: 一条动态让位一次
        expect(
            healthSnapshot.getFeedHealth().lastOwnershipSkipped,
        ).toBe(1);
        expect(fakeLogger.warn).toHaveBeenCalledWith(
            expect.stringContaining(BVID),
        );
        // 让位给合集侧, 去重表也不能被动态侧抢先登记
        expect(
            hasVideoPushed(sessionKeyOf('group', '100'), BVID),
        ).toBe(false);
        expect(
            hasVideoPushed(sessionKeyOf('group', '200'), BVID),
        ).toBe(true);
    });

    it('系列枚举命中时同样按会话让位', async () => {
        monitor('series', '7');
        vi.mocked(api_getSeriesArchives).mockResolvedValue(
            seriesPage([BVID]) as never,
        );

        await pushDynToTargets(videoDyn(), UP_MID, TARGETS);

        expect(sendReplyByToInfo).toHaveBeenCalledTimes(1);
        expect(
            healthSnapshot.getFeedHealth().lastOwnershipSkipped,
        ).toBe(1);
    });

    it('UGC_SEASON 用 view 换出真实 UP 后命中合集', async () => {
        monitor('season', '300');
        vi.mocked(api_getVideoInfo).mockResolvedValue(
            videoInfo('300') as never,
        );

        // 传进去的是 aid, 判定必须靠 view 换出的 owner.mid
        await pushDynToTargets(seasonDyn(), AID, TARGETS);

        expect(sendReplyByToInfo).toHaveBeenCalledTimes(1);
        expect(api_getVideoInfo).toHaveBeenCalledTimes(1);
        expect(
            healthSnapshot.getFeedHealth().lastOwnershipSkipped,
        ).toBe(1);
    });

    it('两个会话都监听该列表时都不从动态侧推', async () => {
        monitor('season', '300');
        monitorFor(TARGETS[1], 'season', '300');
        vi.mocked(api_getVideoInfo).mockResolvedValue(
            videoInfo('300') as never,
        );

        const sent = await pushDynToTargets(
            videoDyn(),
            UP_MID,
            TARGETS,
        );

        expect(sent).toBe(0);
        expect(sendReplyByToInfo).not.toHaveBeenCalled();
        expect(
            healthSnapshot.getFeedHealth().lastOwnershipSkipped,
        ).toBe(2);
    });

    it('命中结论由预筛传入时不再重复判定, 仍逐目标裁决', async () => {
        monitor('season', '300');
        await pushDynToTargets(videoDyn(), UP_MID, TARGETS, null, {
            ownership: {
                owned: true,
                kind: 'season',
                listId: '300',
                mid: UP_MID,
            },
        });

        expect(sendReplyByToInfo).toHaveBeenCalledTimes(1);
        expect(api_getVideoInfo).not.toHaveBeenCalled();
        expect(
            healthSnapshot.getFeedHealth().lastOwnershipSkipped,
        ).toBe(1);
    });

    it('命中列表只被别的会话监听时, 本批目标都照常收到', async () => {
        monitorFor(OTHER_GROUP, 'season', '300');
        vi.mocked(api_getVideoInfo).mockResolvedValue(
            videoInfo('300') as never,
        );

        await pushDynToTargets(videoDyn(), UP_MID, TARGETS);

        expect(api_getVideoInfo).toHaveBeenCalledTimes(1);
        expect(sendReplyByToInfo).toHaveBeenCalledTimes(2);
        expect(
            healthSnapshot.getFeedHealth().lastOwnershipSkipped,
        ).toBe(0);
    });
});

describe('未命中照常推送', () => {
    it('该 UP 没有合集监听时零请求, 照常推给两个目标', async () => {
        await pushDynToTargets(videoDyn(), UP_MID, TARGETS);

        expect(sendReplyByToInfo).toHaveBeenCalledTimes(2);
        expect(api_getVideoInfo).not.toHaveBeenCalled();
        expect(
            healthSnapshot.getFeedHealth().lastOwnershipSkipped,
        ).toBe(0);
        // 逐目标登记: 两个会话各记一条
        expect(
            hasVideoPushed(sessionKeyOf('group', '100'), BVID),
        ).toBe(true);
        expect(
            hasVideoPushed(sessionKeyOf('group', '200'), BVID),
        ).toBe(true);
    });

    it('稿件属于别的 (未受监听) 合集时照常推送', async () => {
        monitor('season', '300');
        vi.mocked(api_getVideoInfo).mockResolvedValue(
            videoInfo('999') as never,
        );

        await pushDynToTargets(videoDyn(), UP_MID, TARGETS);

        expect(sendReplyByToInfo).toHaveBeenCalledTimes(2);
        expect(
            healthSnapshot.getFeedHealth().lastOwnershipSkipped,
        ).toBe(0);
    });

    it('非视频类动态不做归属判定', async () => {
        monitor('season', '300');
        const dyn = parseBiliDynamic(
            makeDynamic({
                type: 'DYNAMIC_TYPE_WORD',
                mid: Number(UP_MID),
                author: 'UP',
                desc: desc('今天也在补番'),
            }),
        );

        await pushDynToTargets(dyn, UP_MID, TARGETS);

        expect(sendReplyByToInfo).toHaveBeenCalledTimes(2);
        expect(api_getVideoInfo).not.toHaveBeenCalled();
    });
});

describe('逐会话去重 (D17 / D18)', () => {
    it('同一会话已推过的稿件不再发送, 其它会话照常收到', async () => {
        // 会话 100 已由另一侧 (合集推送) 登记过这张稿件
        rememberVideoPushed(sessionKeyOf('group', '100'), BVID);

        const sent = await pushDynToTargets(
            videoDyn(),
            UP_MID,
            TARGETS,
        );

        expect(sent).toBe(1);
        expect(sendReplyByToInfo).toHaveBeenCalledTimes(1);
        const sentTo = vi
            .mocked(sendReplyByToInfo)
            .mock.calls.map(([, target]) => target);
        expect(sentTo).toEqual([{ id: '200', type: 'group' }]);
        expect(
            hasVideoPushed(sessionKeyOf('group', '200'), BVID),
        ).toBe(true);
        // 跳过时留一条含 bvid 的 debug, 便于回溯
        expect(fakeLogger.debug).toHaveBeenCalledWith(
            expect.stringContaining(BVID),
        );
    });

    it('合集类动态登记在会话键下, 不记到 aid 上', async () => {
        await pushDynToTargets(seasonDyn(), AID, [TARGETS[0]]);

        expect(
            hasVideoPushed(sessionKeyOf('group', '100'), BVID),
        ).toBe(true);
        // 旧实现按 hostUid (这里是 aid) 登记, 与合集侧永远撞不上
        expect(hasVideoPushed(AID, BVID)).toBe(false);
        expect(
            hasVideoPushed(sessionKeyOf('group', '200'), BVID),
        ).toBe(false);
    });

    it('发送失败的目标不登记, 下次仍会尝试', async () => {
        vi.mocked(sendReplyByToInfo).mockResolvedValue(false);

        await pushDynToTargets(videoDyn(), UP_MID, [TARGETS[0]]);

        expect(
            hasVideoPushed(sessionKeyOf('group', '100'), BVID),
        ).toBe(false);
    });
});

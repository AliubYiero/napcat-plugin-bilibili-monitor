/**
 * 直播场次服务 (场次唯一入口)
 *
 * 这里钉住三件事: 事件对场次运行时数据的归位 (内容段补录/去重/清场)、
 * 平均同接的四种口径 (窗口常量随迁, 数值必须与旧口径一致)、以及图表
 * 数据的形状。断言只走公开接口 (noteChange / statsFor / view / chart*),
 * 不检查内部实现。
 *
 * 领域规则来源: GLOSSARY.md 的「同接数」「直播内容」「同接快照」。
 */

import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

vi.mock('../../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

const { onlineMock } = vi.hoisted(() => ({ onlineMock: vi.fn() }));

vi.mock('../../../src/api/getOnlineGoldRank', () => ({
    api_getOnlineGoldRank: onlineMock,
}));

import { liveSessionService } from '../../../src/services/live/sessionService';
import { BiliLiveMonitorStore } from '../../../src/store/biliLiveMonitorStore';
import {
    type BiliLiveContent,
    type BiliLiveRoomInfo,
    BiliLiveRoomStore,
    type BiliOnlineSnapshot,
} from '../../../src/store/biliLiveRoomStore';
import { resetFakeState } from '../../helpers/pluginState';

const UID = '15810';
/** 开播时间 (秒) */
const START = 1_788_000_000;
/** 当前观察时刻 (秒), 开播后 2 小时 */
const NOW = START + 7200;

const roomStore = BiliLiveRoomStore.getInstance();
const monitorStore = BiliLiveMonitorStore.getInstance();

/** 造一个完整直播间信息, 覆盖项显式传参 */
function makeRoom(
    overrides: Partial<BiliLiveRoomInfo> = {},
): BiliLiveRoomInfo {
    return {
        room_id: 545318,
        uid: UID,
        live_status: 'streaming',
        title: '标题',
        parent_area_name: '单机游戏',
        area_name: '其他单机',
        live_time: START,
        uname: '主播A',
        avatar: '',
        cover_from_user: '',
        keyframe: '',
        liveContents: [],
        onlineSnapshots: [],
        ...overrides,
    };
}

/** 造一段直播内容 */
function content(
    startTime: number,
    endTime: number,
): BiliLiveContent {
    return {
        title: '标题',
        parent_area_name: '单机游戏',
        area_name: '其他单机',
        startTime,
        endTime,
    };
}

/** 按分钟造同接快照: value(i) 取第 i 分钟的同接数 */
function snapshots(
    minutes: number,
    value: (index: number) => number,
): BiliOnlineSnapshot[] {
    return Array.from({ length: minutes + 1 }, (_unused, index) => [
        value(index),
        START + index * 60,
    ]);
}

beforeEach(() => {
    resetFakeState();
    roomStore.reset();
    monitorStore.reset();
    onlineMock.mockReset();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW * 1000));
});

afterEach(() => {
    vi.useRealTimers();
});

describe('场次生命周期', () => {
    it('begin 清掉上一场残留, 并采集新一场首点', async () => {
        monitorStore.add(UID, '主播A', { id: '100', type: 'group' });
        monitorStore.addOnline(UID, { id: '100', type: 'group' });
        roomStore.upsertSilent(
            makeRoom({
                liveContents: [content(START - 600, START - 60)],
                onlineSnapshots: [[9, START - 120]],
            }),
        );
        onlineMock.mockResolvedValue(42);

        await liveSessionService.begin(UID);

        expect(onlineMock).toHaveBeenCalledTimes(1);
        expect(roomStore.get(UID)?.liveContents).toEqual([]);
        expect(roomStore.get(UID)?.onlineSnapshots).toEqual([
            [42, NOW],
        ]);
    });

    it('未开启同接监听时 begin 只清场, 不请求同接接口', async () => {
        monitorStore.add(UID, '主播A', { id: '100', type: 'group' });
        roomStore.upsertSilent(
            makeRoom({ onlineSnapshots: [[9, START]] }),
        );

        await liveSessionService.begin(UID);

        expect(onlineMock).not.toHaveBeenCalled();
        expect(roomStore.get(UID)?.onlineSnapshots).toEqual([]);
    });

    it('close 清空快照与内容历史', () => {
        roomStore.upsertSilent(
            makeRoom({
                liveContents: [content(START, START + 60)],
                onlineSnapshots: [[9, START]],
            }),
        );

        liveSessionService.close(UID);

        expect(roomStore.get(UID)?.liveContents).toEqual([]);
        expect(roomStore.get(UID)?.onlineSnapshots).toEqual([]);
    });
});

describe('noteChange 内容段归位', () => {
    it('改标题补录旧段, 结束时刻取当前时刻', () => {
        const old = makeRoom();
        roomStore.upsertSilent(old);

        const view = liveSessionService.noteChange({
            uid: UID,
            type: 'title_changed',
            oldValue: '标题',
            newValue: '新标题',
            oldRoomInfo: old,
        });

        expect(roomStore.get(UID)?.liveContents).toEqual([
            {
                title: '标题',
                parent_area_name: '单机游戏',
                area_name: '其他单机',
                startTime: START,
                endTime: NOW,
            },
        ]);
        expect(view.liveContents).toHaveLength(1);
    });

    it('标题与分区同时变化时, 相同内容只记一条', () => {
        const old = makeRoom();
        roomStore.upsertSilent(old);

        // 同一次 updateOrAdd 会为两个字段各发一条事件, 携带同一份旧信息
        liveSessionService.noteChange({
            uid: UID,
            type: 'title_changed',
            oldRoomInfo: old,
        });
        liveSessionService.noteChange({
            uid: UID,
            type: 'area_changed',
            oldRoomInfo: old,
        });

        expect(roomStore.get(UID)?.liveContents).toHaveLength(1);
    });

    it('连续两次相同标题变化也仍只记一条', () => {
        const old = makeRoom();
        roomStore.upsertSilent(old);

        liveSessionService.noteChange({
            uid: UID,
            type: 'title_changed',
            oldRoomInfo: old,
        });
        vi.setSystemTime(new Date((NOW + 600) * 1000));
        liveSessionService.noteChange({
            uid: UID,
            type: 'title_changed',
            oldRoomInfo: old,
        });

        expect(roomStore.get(UID)?.liveContents).toHaveLength(1);
    });

    it('下播补录末段 (起点接历史末段), close 后清空', () => {
        const old = makeRoom();
        roomStore.upsertSilent(
            makeRoom({
                live_status: 'offline',
                live_time: 0,
                liveContents: [content(START, START + 600)],
                onlineSnapshots: [[100, START + 660]],
            }),
        );

        const view = liveSessionService.noteChange({
            uid: UID,
            type: 'end_stream',
            oldValue: 'streaming',
            newValue: 'offline',
            oldRoomInfo: old,
        });

        expect(roomStore.get(UID)?.liveContents).toEqual([
            content(START, START + 600),
            content(START + 600, NOW),
        ]);
        expect(view.liveContents).toHaveLength(2);

        liveSessionService.close(UID);
        expect(roomStore.get(UID)?.liveContents).toEqual([]);
        expect(roomStore.get(UID)?.onlineSnapshots).toEqual([]);
    });

    it('重新开播补录旧场, 结束时刻取新开播时间', () => {
        const old = makeRoom();
        const restartAt = START + 300;
        roomStore.upsertSilent(
            makeRoom({ live_time: restartAt, title: '新标题' }),
        );

        liveSessionService.noteChange({
            uid: UID,
            type: 'restart_stream',
            oldValue: START,
            newValue: restartAt,
            oldRoomInfo: old,
        });

        expect(roomStore.get(UID)?.liveContents).toEqual([
            {
                title: '标题',
                parent_area_name: '单机游戏',
                area_name: '其他单机',
                startTime: START,
                endTime: restartAt,
            },
        ]);
    });
});

describe('statsFor 平均同接口径', () => {
    it('下播取全程平均, 剪开播后 5 分钟与最后 3 分钟', () => {
        const old = makeRoom();
        roomStore.upsertSilent(
            makeRoom({
                onlineSnapshots: snapshots(60, (index) =>
                    index < 5 || index > 57 ? 0 : 100,
                ),
            }),
        );

        const { averageOnline } = liveSessionService.statsFor({
            uid: UID,
            type: 'end_stream',
            oldRoomInfo: old,
            endTimeSec: START + 3600,
        });

        expect(averageOnline).toBe(100);
    });

    it('重新开播复用下播口径, 结束时刻取新开播时间', () => {
        const old = makeRoom();
        // 开播 30 分钟后掉到 0; 若用"当前时刻"收尾, 平均会被拉低
        roomStore.upsertSilent(
            makeRoom({
                onlineSnapshots: snapshots(120, (index) =>
                    index >= 5 && index <= 30 ? 100 : 0,
                ),
            }),
        );

        const { averageOnline } = liveSessionService.statsFor({
            uid: UID,
            type: 'restart_stream',
            oldRoomInfo: old,
            oldValue: START,
            newValue: START + 1800,
        });

        expect(averageOnline).toBe(100);
    });

    it('改标题取最后一段内容区间, 首尾都不剪', () => {
        const old = makeRoom();
        // 最后一段只有 2 分钟: 任何剪切都会把区间剪空
        const last = content(START + 3300, START + 3420);
        roomStore.upsertSilent(
            makeRoom({
                liveContents: [content(START, START + 3300), last],
                onlineSnapshots: snapshots(120, (index) =>
                    index >= 55 ? 100 : 0,
                ),
            }),
        );

        const { averageOnline } = liveSessionService.statsFor({
            uid: UID,
            type: 'title_changed',
            oldRoomInfo: old,
        });

        expect(averageOnline).toBe(100);
    });

    it('无快照时为 null', () => {
        const old = makeRoom();
        roomStore.upsertSilent(makeRoom());

        expect(
            liveSessionService.statsFor({
                uid: UID,
                type: 'end_stream',
                oldRoomInfo: old,
                endTimeSec: NOW,
            }).averageOnline,
        ).toBeNull();
    });

    it('未开播的标题/分区变化不算平均同接', () => {
        const old = makeRoom({
            live_status: 'offline',
            live_time: 0,
        });
        roomStore.upsertSilent(
            makeRoom({
                live_status: 'offline',
                live_time: 0,
                onlineSnapshots: snapshots(10, () => 100),
            }),
        );

        expect(
            liveSessionService.statsFor({
                uid: UID,
                type: 'offline_title_changed',
                oldRoomInfo: old,
            }).averageOnline,
        ).toBeNull();
    });
});

describe('view 成型场次数据', () => {
    it('给出直播状态、当前段起止、内容历史、快照与全程平均', () => {
        roomStore.upsertSilent(
            makeRoom({
                liveContents: [content(START, START + 600)],
                onlineSnapshots: snapshots(120, () => 100),
            }),
        );

        const view = liveSessionService.view(UID);

        expect(view.isLive).toBe(true);
        expect(view.startTime).toBe(START);
        expect(view.endTime).toBe(NOW);
        expect(view.liveContents).toHaveLength(1);
        expect(view.onlineSnapshots).toHaveLength(121);
        expect(view.averageOnline).toBe(100);
    });

    it('无基线时为空视图', () => {
        const view = liveSessionService.view('404');

        expect(view.room).toBeUndefined();
        expect(view.isLive).toBe(false);
        expect(view.averageOnline).toBeNull();
        expect(view.liveContents).toEqual([]);
    });
});

describe('chart 图表数据', () => {
    it('带事件时取上一场口径 (开播时间/标题/分区取变更前)', () => {
        const old = makeRoom();
        roomStore.upsertSilent(
            makeRoom({
                live_time: START + 300,
                title: '新标题',
                liveContents: [content(START, START + 300)],
                onlineSnapshots: [[100, START + 60]],
            }),
        );

        const data = liveSessionService.chartData(UID, {
            uid: UID,
            type: 'restart_stream',
            oldValue: START,
            newValue: START + 300,
            oldRoomInfo: old,
        });

        expect(data).toEqual({
            uname: '主播A',
            liveTimeSec: START,
            endTimeSec: START + 300,
            title: '标题',
            parentAreaName: '单机游戏',
            areaName: '其他单机',
            liveContents: [content(START, START + 300)],
            onlineSnapshots: [[100, START + 60]],
        });
    });

    it('不带事件时取存储现状, 右端取当前时刻', () => {
        roomStore.upsertSilent(
            makeRoom({ onlineSnapshots: [[100, START + 60]] }),
        );

        const data = liveSessionService.chartData(UID);

        expect(data).toEqual({
            uname: '主播A',
            liveTimeSec: START,
            endTimeSec: NOW,
            title: '标题',
            parentAreaName: '单机游戏',
            areaName: '其他单机',
            liveContents: [],
            onlineSnapshots: [[100, START + 60]],
        });
    });

    it('无基线时为 null', () => {
        expect(liveSessionService.chartData('404')).toBeNull();
        expect(
            liveSessionService.chartData('404', undefined),
        ).toBeNull();
    });

    it('快照不足 2 点时不出图', async () => {
        roomStore.upsertSilent(
            makeRoom({ onlineSnapshots: [[100, START]] }),
        );

        await expect(
            liveSessionService.chart(UID),
        ).resolves.toBeNull();
    });
});

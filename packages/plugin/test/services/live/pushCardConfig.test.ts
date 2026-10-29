import { describe, expect, it } from 'vitest';
import { collectCardConfig } from '../../../src/services/live/pushCardService';
import type {
    BiliLiveRoomInfo,
    BiliLiveRoomStore,
    BiliOnlineSnapshot,
    ChangeEvent,
} from '../../../src/store/biliLiveRoomStore';
import {
    formatDuration,
    formatTime,
} from '../../../src/utils/format';

/** 渲染插件约定的直播事件类型：0 开播 / 1 下播 / 4 重新开播 */
const START_LIVE = 0;
const STOP_LIVE = 1;
const RESTART_LIVE = 4;

/** 上一场开播时间 */
const OLD_START = 1_788_000_000;
/** 重新开播时间（上一场已播 2:41:30） */
const RESTART_AT = OLD_START + 9_690;

function roomInfo(
    overrides: Partial<BiliLiveRoomInfo> = {},
): BiliLiveRoomInfo {
    return {
        room_id: 545318,
        uid: '15810',
        live_status: 'streaming',
        title: '在异形火力精英2中集结',
        parent_area_name: '单机游戏',
        area_name: '其他单机',
        live_time: OLD_START,
        uname: '异形火力精英2官方',
        avatar: 'https://i0.hdslb.com/face.jpg',
        cover_from_user: 'https://i0.hdslb.com/cover.jpg',
        keyframe: '',
        liveContents: [],
        onlineSnapshots: [],
        ...overrides,
    };
}

/** 只实现 collectCardConfig 用到的 get(uid) */
function fakeStore(info: BiliLiveRoomInfo): BiliLiveRoomStore {
    return {
        get: (uid: string) => (uid === info.uid ? info : undefined),
    } as unknown as BiliLiveRoomStore;
}

function restartEvent(old: BiliLiveRoomInfo): ChangeEvent {
    return {
        uid: old.uid,
        type: 'restart_stream',
        oldValue: old.live_time,
        newValue: RESTART_AT,
        oldRoomInfo: old,
    };
}

describe('collectCardConfig 时长口径', () => {
    it('开播卡片不显示时长', () => {
        const latest = roomInfo();
        const config = collectCardConfig(
            { uid: latest.uid, type: 'start_stream' },
            START_LIVE,
            latest,
            undefined,
            OLD_START + 60,
            formatTime((OLD_START + 60) * 1000),
        );

        expect(config.liveDuration).toBe('');
        expect(config.isLive).toBe(true);
    });

    it('重新开播卡片不显示时长（时长由结束信息给出）', () => {
        const old = roomInfo();
        const latest = roomInfo({ live_time: RESTART_AT });
        const config = collectCardConfig(
            restartEvent(old),
            RESTART_LIVE,
            latest,
            old,
            RESTART_AT + 8,
            formatTime((RESTART_AT + 8) * 1000),
        );

        expect(config.liveDuration).toBe('');
        expect(config.isLive).toBe(true);
        // 头部时间为新场开播时间
        expect(config.liveTime).toBe(formatTime(RESTART_AT * 1000));
    });

    it('重新开播合成的结束信息取上一场开播时间与新开播时刻', () => {
        const old = roomInfo();
        // 存储顶层已是新场, 只有 oldRoomInfo 保留上一场的开播时间
        const latest = roomInfo({ live_time: RESTART_AT });
        const config = collectCardConfig(
            {
                ...restartEvent(old),
                type: 'end_stream',
                endTimeSec: RESTART_AT,
            },
            STOP_LIVE,
            latest,
            old,
            RESTART_AT + 2,
            formatTime((RESTART_AT + 2) * 1000),
        );

        expect(config.liveDuration).toBe(
            formatDuration(RESTART_AT - OLD_START),
        );
    });

    it('真实下播回退到变更前快照的开播时间', () => {
        const old = roomInfo();
        const latest = roomInfo({
            live_status: 'offline',
            live_time: 0,
        });
        const nowSec = OLD_START + 3_600;
        const config = collectCardConfig(
            { uid: old.uid, type: 'end_stream', oldRoomInfo: old },
            STOP_LIVE,
            latest,
            old,
            nowSec,
            formatTime(nowSec * 1000),
        );

        expect(config.liveDuration).toBe(formatDuration(3_600));
    });

    it('重新开播卡片带上一场平均同接', () => {
        const snapshots: BiliOnlineSnapshot[] = [];
        for (let ts = OLD_START; ts <= RESTART_AT; ts += 60) {
            snapshots.push([100, ts]);
        }
        const old = roomInfo({ onlineSnapshots: snapshots });
        const latest = roomInfo({
            live_time: RESTART_AT,
            onlineSnapshots: snapshots,
        });
        const config = collectCardConfig(
            restartEvent(old),
            RESTART_LIVE,
            latest,
            old,
            RESTART_AT + 8,
            formatTime((RESTART_AT + 8) * 1000),
            fakeStore(latest),
        );

        expect(config.averageOnline).toBe(100);
    });
});

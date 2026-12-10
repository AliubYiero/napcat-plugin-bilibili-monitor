import { describe, expect, it } from 'vitest';
import {
    collectCardConfig,
    renderFirstLine,
    renderTextMessage,
} from '../../../src/services/live/pushCardService';
import type { SessionView } from '../../../src/services/live/sessionService';
import type {
    BiliLiveRoomInfo,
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

/** 造一份场次视图 (平均同接口径由 sessionService 算好) */
function sessionView(
    room: BiliLiveRoomInfo,
    averageOnline: number | null = null,
): SessionView {
    return {
        uid: room.uid,
        room,
        isLive: room.live_status === 'streaming',
        startTime: room.live_time,
        endTime: room.live_time,
        liveContents: room.liveContents,
        onlineSnapshots: room.onlineSnapshots,
        averageOnline,
    };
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
            sessionView(latest),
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
            sessionView(latest),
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
            sessionView(latest),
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
            sessionView(latest),
            nowSec,
            formatTime(nowSec * 1000),
        );

        expect(config.liveDuration).toBe(formatDuration(3_600));
    });

    it('重新开播卡片显示场次视图里的平均同接', () => {
        const old = roomInfo();
        const latest = roomInfo({ live_time: RESTART_AT });
        const config = collectCardConfig(
            restartEvent(old),
            RESTART_LIVE,
            sessionView(latest, 100),
            RESTART_AT + 8,
            formatTime((RESTART_AT + 8) * 1000),
        );

        expect(config.averageOnline).toBe(100);
    });

    it('没有口径的事件不显示平均同接', () => {
        const latest = roomInfo();
        const config = collectCardConfig(
            { uid: latest.uid, type: 'start_stream' },
            START_LIVE,
            sessionView(latest, 100),
            OLD_START + 60,
            formatTime((OLD_START + 60) * 1000),
        );

        expect(config.averageOnline).toBeNull();
    });
});

describe('collectCardConfig UP 名保底', () => {
    it('快照与变更前快照都没有名字时取兜底名', () => {
        const latest = roomInfo({ uname: '' });
        const config = collectCardConfig(
            { uid: latest.uid, type: 'start_stream' },
            START_LIVE,
            sessionView(latest),
            OLD_START + 60,
            formatTime((OLD_START + 60) * 1000),
            '监听记录里的名字',
        );

        expect(config.upName).toBe('监听记录里的名字');
    });

    it('兜底名也缺失时取 uid 而非空串', () => {
        const latest = roomInfo({ uname: '' });
        const config = collectCardConfig(
            { uid: latest.uid, type: 'start_stream' },
            START_LIVE,
            sessionView(latest),
            OLD_START + 60,
            formatTime((OLD_START + 60) * 1000),
            '',
        );

        expect(config.upName).toBe(latest.uid);
    });

    it('快照有名字时不被兜底名顶掉', () => {
        const latest = roomInfo({ uname: '快照里的名字' });
        const config = collectCardConfig(
            { uid: latest.uid, type: 'start_stream' },
            START_LIVE,
            sessionView(latest),
            OLD_START + 60,
            formatTime((OLD_START + 60) * 1000),
            '监听记录里的名字',
        );

        expect(config.upName).toBe('快照里的名字');
    });
});

describe('renderFirstLine UP 名保底', () => {
    const time = formatTime((OLD_START + 60) * 1000);

    it('快照没有名字时用兜底名', () => {
        const latest = roomInfo({ uname: '' });
        expect(
            renderFirstLine(
                { uid: latest.uid, type: 'start_stream' },
                time,
                latest,
                undefined,
                '监听记录里的名字',
            ),
        ).toContain('「监听记录里的名字」');
    });

    it('快照与兜底名都缺失时用 uid, 不留空引号对', () => {
        const latest = roomInfo({ uname: '' });
        const line = renderFirstLine(
            { uid: latest.uid, type: 'start_stream' },
            time,
            latest,
            undefined,
            '',
        );

        expect(line).toContain(`「${latest.uid}」`);
        expect(line).not.toContain('「」');
    });

    it('下播事件的纯文本回退同样用兜底名', () => {
        const old = roomInfo({ uname: '' });
        const message = renderTextMessage(
            { uid: old.uid, type: 'end_stream', oldRoomInfo: old },
            sessionView(old),
            '监听记录里的名字',
        );

        expect(typeof message).toBe('string');
        expect(message).toContain('「监听记录里的名字」 结束了直播');
    });

    it('下播事件快照无名字时同样回落到兜底名', () => {
        const old = roomInfo({ uname: '' });
        const latest = roomInfo({
            live_status: 'offline',
            live_time: 0,
            uname: '',
        });
        expect(
            renderFirstLine(
                {
                    uid: old.uid,
                    type: 'end_stream',
                    oldRoomInfo: old,
                },
                time,
                latest,
                old,
                '监听记录里的名字',
            ),
        ).toContain('「监听记录里的名字」 结束了直播');
    });
});

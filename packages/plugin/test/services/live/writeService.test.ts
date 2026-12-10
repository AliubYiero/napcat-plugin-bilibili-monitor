/**
 * 直播监听写入核心 (指令与 WebUI 共用)
 *
 * 钉住校验顺序与补推开关: 重复/上限在本地判定, 不为必然失败的请求
 * 打上游; 只有指令侧显式开启时才补推开播。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

const { statusMock, buildChangeMock, sendMock } = vi.hoisted(() => ({
    statusMock: vi.fn(),
    buildChangeMock: vi.fn(),
    sendMock: vi.fn(),
}));

vi.mock('../../../src/api/getStatusInfoByUids', () => ({
    api_getStatusInfoByUids: statusMock,
}));

vi.mock('../../../src/services/live/pushCardService', () => ({
    buildChangeMessage: buildChangeMock,
}));

vi.mock('../../../src/utils/messageSend', () => ({
    sendReplyByToInfo: sendMock,
}));

import {
    addLiveMonitors,
    removeLiveMonitor,
} from '../../../src/services/live/writeService';
import { BiliLimitStore } from '../../../src/store/biliLimitStore';
import { BiliLiveMonitorStore } from '../../../src/store/biliLiveMonitorStore';
import { BiliLiveRoomStore } from '../../../src/store/biliLiveRoomStore';
import { resetFakeState } from '../../helpers/pluginState';

const GROUP = { id: '100', type: 'group' } as const;
const GROUP2 = { id: '101', type: 'group' } as const;
const monitorStore = BiliLiveMonitorStore.getInstance();
const roomStore = BiliLiveRoomStore.getInstance();
const limitStore = BiliLimitStore.getInstance();

/** 接口返回的主播信息 */
function liveInfo(overrides: Record<string, unknown> = {}) {
    return {
        uid: 1,
        uname: '小栎',
        live_status: 0,
        live_time: 0,
        room_id: 1000,
        title: '标题',
        area_v2_parent_name: '虚拟',
        area_v2_name: '虚拟主播',
        face: '',
        cover_from_user: '',
        keyframe: '',
        ...overrides,
    };
}

beforeEach(() => {
    resetFakeState();
    monitorStore.reset();
    roomStore.reset();
    limitStore.reset();
    statusMock.mockReset();
    buildChangeMock.mockReset();
    sendMock.mockReset();
    buildChangeMock.mockResolvedValue('开播卡片');
});

describe('新增直播监听', () => {
    it('成功写记录并建立房间基线', async () => {
        statusMock.mockResolvedValue({
            code: 0,
            data: { '1': liveInfo() },
        });

        const results = await addLiveMonitors({
            uid: '1',
            targets: [GROUP],
        });

        expect(results).toEqual([
            {
                type: 'group',
                id: '100',
                ok: true,
                message: '已开始监听主播「小栎」(1)',
            },
        ]);
        expect(monitorStore.has('1', GROUP)).toBe(true);
        expect(roomStore.get('1')).toMatchObject({
            uid: '1',
            uname: '小栎',
            live_status: 'offline',
        });
    });

    it('已在监听 → duplicate, 且不请求上游', async () => {
        monitorStore.add('1', '小栎', GROUP);

        const results = await addLiveMonitors({
            uid: '1',
            targets: [GROUP],
        });

        expect(results[0]?.code).toBe('duplicate');
        expect(results[0]?.message).toContain('已在监听列表中');
        expect(statusMock).not.toHaveBeenCalled();
    });

    it('达到会话上限 → limit_reached, 且不请求上游', async () => {
        limitStore.setLimit('100', 'group', 'live', 1);
        monitorStore.add('9', '别人', GROUP);

        const results = await addLiveMonitors({
            uid: '1',
            targets: [GROUP],
        });

        expect(results[0]?.code).toBe('limit_reached');
        expect(results[0]?.message).toContain(
            '当前监听数已达上限 (1/1)',
        );
        expect(statusMock).not.toHaveBeenCalled();
    });

    it('主播不存在 → not_found, 且不写记录', async () => {
        statusMock.mockResolvedValue({ code: 0, data: {} });

        const results = await addLiveMonitors({
            uid: '1',
            targets: [GROUP],
        });

        expect(results[0]?.code).toBe('not_found');
        expect(monitorStore.getByUid('1')).toBeUndefined();
    });

    it('补推开关为真且正在直播 → 推一条开播通知', async () => {
        statusMock.mockResolvedValue({
            code: 0,
            data: { '1': liveInfo({ live_status: 1 }) },
        });

        await addLiveMonitors(
            { uid: '1', targets: [GROUP] },
            { pushStartStream: true },
        );

        expect(buildChangeMock).toHaveBeenCalledTimes(1);
        expect(sendMock).toHaveBeenCalledTimes(1);
        expect(sendMock.mock.calls[0]?.[2]).toBe('开播卡片');
    });

    it('不传补推开关 → 只写记录, 不发消息', async () => {
        statusMock.mockResolvedValue({
            code: 0,
            data: { '1': liveInfo({ live_status: 1 }) },
        });

        const results = await addLiveMonitors({
            uid: '1',
            targets: [GROUP],
        });

        expect(results[0]?.ok).toBe(true);
        expect(buildChangeMock).not.toHaveBeenCalled();
        expect(sendMock).not.toHaveBeenCalled();
    });
});

describe('移除直播监听', () => {
    it('移除一个目标并保留其它目标', () => {
        monitorStore.add('1', '小栎', GROUP);
        monitorStore.add('1', '小栎', GROUP2);

        const removed = removeLiveMonitor('1', GROUP);

        expect(removed.ok).toBe(true);
        expect(monitorStore.getByUid('1')?.to).toEqual([GROUP2]);
    });

    it('目标不存在 → not_found', () => {
        const removed = removeLiveMonitor('1', GROUP);
        expect(removed.code).toBe('not_found');
    });
});

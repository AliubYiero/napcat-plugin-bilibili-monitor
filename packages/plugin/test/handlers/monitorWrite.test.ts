/**
 * 指令 handler 的结果翻译
 *
 * 写入口只返回 MonitorTargetResult[], 回执由 handler 发出; 这里钉住
 * 四个 handler 把结果文案原样发出, 且不再由 service 直接发送。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    addLiveMock,
    removeLiveMock,
    addDynMock,
    removeDynMock,
    sendMock,
} = vi.hoisted(() => ({
    addLiveMock: vi.fn(),
    removeLiveMock: vi.fn(),
    addDynMock: vi.fn(),
    removeDynMock: vi.fn(),
    sendMock: vi.fn(),
}));

vi.mock('../../src/services/live/writeService', () => ({
    addLiveMonitors: addLiveMock,
    removeLiveMonitor: removeLiveMock,
}));

vi.mock('../../src/services/dyn/writeService', () => ({
    addDynMonitors: addDynMock,
    removeDynMonitor: removeDynMock,
}));

vi.mock('../../src/utils/messageSend', () => ({
    sendReplyByToInfo: sendMock,
}));

import type { UserRole } from '../../src/core/admin';
import { addDynHandler } from '../../src/handlers/dyn/add';
import { removeDynHandler } from '../../src/handlers/dyn/remove';
import { addLiveHandler } from '../../src/handlers/live/add';
import { removeLiveHandler } from '../../src/handlers/live/remove';

const ctx = { logger: { debug: vi.fn() } } as never;
const event = {
    message_type: 'group',
    group_id: 100,
    user_id: 1,
} as never;
const TARGET = { id: '100', type: 'group' };
const ROLE: UserRole = {
    userId: '1',
    role: 'admin',
    from: { id: '100', type: 'group' },
};

beforeEach(() => {
    addLiveMock.mockReset();
    removeLiveMock.mockReset();
    addDynMock.mockReset();
    removeDynMock.mockReset();
    sendMock.mockReset();
});

describe('指令回执', () => {
    it('live add: 回复结果文案并开启补推', async () => {
        addLiveMock.mockResolvedValue([
            {
                type: 'group',
                id: '100',
                ok: true,
                message: '已开始监听主播「小栎」(1)',
            },
        ]);

        await addLiveHandler(ctx, event, ['1'], ROLE);

        expect(addLiveMock).toHaveBeenCalledWith(
            { uid: '1', targets: [TARGET] },
            { pushStartStream: true },
        );
        expect(sendMock).toHaveBeenCalledWith(
            ctx,
            TARGET,
            '已开始监听主播「小栎」(1)',
        );
    });

    it('live remove: 回复结果文案', async () => {
        removeLiveMock.mockReturnValue({
            type: 'group',
            id: '100',
            ok: false,
            code: 'not_found',
            message: '未找到主播「小栎」(1) 的监听信息, 移除失败',
        });

        await removeLiveHandler(ctx, event, ['1'], ROLE);

        expect(removeLiveMock).toHaveBeenCalledWith('1', TARGET);
        expect(sendMock).toHaveBeenCalledWith(
            ctx,
            TARGET,
            '未找到主播「小栎」(1) 的监听信息, 移除失败',
        );
    });

    it('dyn add: 回复结果文案, 不补推', async () => {
        addDynMock.mockResolvedValue([
            {
                type: 'group',
                id: '100',
                ok: true,
                message: '已开始监听主播「UP」(1) 的动态',
            },
        ]);

        await addDynHandler(ctx, event, ['1'], ROLE);

        expect(addDynMock).toHaveBeenCalledWith({
            uid: '1',
            targets: [TARGET],
        });
        expect(sendMock).toHaveBeenCalledWith(
            ctx,
            TARGET,
            '已开始监听主播「UP」(1) 的动态',
        );
    });

    it('dyn remove: 回复结果文案', async () => {
        removeDynMock.mockResolvedValue({
            type: 'group',
            id: '100',
            ok: true,
            message: '已停止监听主播「UP」(1) 的动态',
        });

        await removeDynHandler(ctx, event, ['1'], ROLE);

        expect(removeDynMock).toHaveBeenCalledWith('1', TARGET);
        expect(sendMock).toHaveBeenCalledWith(
            ctx,
            TARGET,
            '已停止监听主播「UP」(1) 的动态',
        );
    });

    it('缺少 uid 时不发送任何消息', async () => {
        await addLiveHandler(ctx, event, [], ROLE);
        await addDynHandler(ctx, event, [], ROLE);

        expect(sendMock).not.toHaveBeenCalled();
    });
});

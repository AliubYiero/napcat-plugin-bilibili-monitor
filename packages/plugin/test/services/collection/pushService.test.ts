/**
 * 合集推送的逐会话去重 (design D17 / D18)
 *
 * 合同: 目标循环内「先查该会话是否已推过 → 发送 → 发送成功后才登记」。
 * 同一会话已推过就跳过 (哪怕另一侧登记的), 其它会话照常收到;
 * 返回实际发送成功的目标数。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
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

import type { CollectionArchive } from '../../../src/api/collectionApi';
import { pushArchiveToTargets } from '../../../src/services/collection/pushService';
import {
    hasVideoPushed,
    rememberVideoPushed,
    resetVideoDedupe,
    sessionKeyOf,
} from '../../../src/services/videoDedupe';
import { sendReplyByToInfo } from '../../../src/utils/messageSend';
import { resetFakeState } from '../../helpers/pluginState';

const BVID = 'BV1xx411c7mD';
const MID = '1550656130';

const ARCHIVE: CollectionArchive = {
    bvid: BVID,
    title: '稿件标题',
    cover: '',
    durationSeconds: 60,
    pubdate: 1_700_000_000,
    view: 1000,
    danmaku: null,
};

const TARGETS = [
    { id: '100', type: 'group' },
    { id: '200', type: 'private' },
] as const;

/** 取实际发送到的会话键 */
function sentSessionKeys(): string[] {
    return vi
        .mocked(sendReplyByToInfo)
        .mock.calls.map(([, target]) =>
            sessionKeyOf(target.type, target.id),
        );
}

beforeEach(() => {
    resetFakeState();
    resetVideoDedupe();
    vi.mocked(sendReplyByToInfo).mockReset();
    vi.mocked(sendReplyByToInfo).mockResolvedValue(true);
});

describe('pushArchiveToTargets 逐会话去重', () => {
    it('同一会话已推过 (另一侧登记) 时跳过, 其它会话照常收到', async () => {
        // 动态侧先把这个会话标记为已推 (键格式是两侧共享的契约)
        rememberVideoPushed(sessionKeyOf('group', '100'), BVID);

        const sent = await pushArchiveToTargets(
            ARCHIVE,
            'UP',
            MID,
            '',
            [...TARGETS],
        );

        expect(sent).toBe(1);
        expect(sentSessionKeys()).toEqual(['private:200']);
        expect(
            hasVideoPushed(sessionKeyOf('private', '200'), BVID),
        ).toBe(true);
    });

    it('不同会话各自收到一次, 返回成功目标数', async () => {
        const sent = await pushArchiveToTargets(
            ARCHIVE,
            'UP',
            MID,
            '',
            [...TARGETS],
        );

        expect(sent).toBe(2);
        expect(sentSessionKeys()).toEqual([
            'group:100',
            'private:200',
        ]);
        expect(
            hasVideoPushed(sessionKeyOf('group', '100'), BVID),
        ).toBe(true);
        expect(
            hasVideoPushed(sessionKeyOf('private', '200'), BVID),
        ).toBe(true);
    });

    it('同一会话再次推送同一条稿件时不再发送', async () => {
        await pushArchiveToTargets(ARCHIVE, 'UP', MID, '', [
            TARGETS[0],
        ]);
        const sent = await pushArchiveToTargets(
            ARCHIVE,
            'UP',
            MID,
            '',
            [TARGETS[0]],
        );

        expect(sent).toBe(0);
        expect(sendReplyByToInfo).toHaveBeenCalledTimes(1);
    });

    it('发送失败的目标不登记, 下次仍会尝试', async () => {
        vi.mocked(sendReplyByToInfo).mockResolvedValue(false);

        const sent = await pushArchiveToTargets(
            ARCHIVE,
            'UP',
            MID,
            '',
            [TARGETS[0]],
        );

        expect(sent).toBe(0);
        expect(
            hasVideoPushed(sessionKeyOf('group', '100'), BVID),
        ).toBe(false);
    });
});

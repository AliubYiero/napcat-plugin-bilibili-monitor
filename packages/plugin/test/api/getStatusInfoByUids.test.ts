/**
 * 批量直播间状态请求: 单次最多 100 个房间号
 *
 * 边界是闭区间: 恰好 100 个合法, 101 个才拒绝。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/api/baseRequest', () => ({
    default: {
        post: vi.fn(async () => ({
            data: { code: 0, data: {} },
        })),
    },
}));

import baseRequest from '../../src/api/baseRequest';
import { api_getStatusInfoByUids } from '../../src/api/getStatusInfoByUids';

beforeEach(() => {
    vi.clearAllMocks();
});

describe('api_getStatusInfoByUids', () => {
    it('恰好 100 个房间号仍可请求', async () => {
        const uids = Array.from(
            { length: 100 },
            (_, index) => String(index + 1),
        );
        await api_getStatusInfoByUids(uids);
        expect(baseRequest.post).toHaveBeenCalledTimes(1);
    });

    it('超过 100 个房间号被拒绝且不发请求', async () => {
        const uids = Array.from(
            { length: 101 },
            (_, index) => String(index + 1),
        );
        await expect(api_getStatusInfoByUids(uids)).rejects.toThrow(
            '最多请求 100 个房间号',
        );
        expect(baseRequest.post).not.toHaveBeenCalled();
    });
});

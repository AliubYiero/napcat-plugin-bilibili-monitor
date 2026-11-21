/**
 * UP 用户卡片请求封装
 *
 * 只钉两件事: 归一后的字段 (name / face → avatar), 以及
 * 「非 0 返回码不抛错, 交给调用方判断」—— 加监听流程依赖这个约定,
 * 抛错会把「头像抓不到」升级成「加不上监听」。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/api/authRequest', () => ({
    default: { get: vi.fn() },
}));

import authRequest from '../../src/api/authRequest';
import {
    api_getUserCard,
    USER_CARD_URL,
} from '../../src/api/getUserCard';

const mockedGet = vi.mocked(authRequest.get);

beforeEach(() => {
    mockedGet.mockReset();
});

/** 造一份上游响应 */
function rawResponse(payload: unknown) {
    return { data: payload } as never;
}

describe('api_getUserCard', () => {
    it('归一 card 里的名字与头像', async () => {
        mockedGet.mockResolvedValue(
            rawResponse({
                code: 0,
                data: {
                    card: {
                        mid: '690608693',
                        name: '小栞',
                        face: 'https://i0.hdslb.com/bfs/face/a.jpg',
                    },
                },
            }),
        );

        const res = await api_getUserCard('690608693');

        expect(res).toEqual({
            code: 0,
            data: {
                mid: '690608693',
                name: '小栞',
                avatar: 'https://i0.hdslb.com/bfs/face/a.jpg',
            },
        });
    });

    it('上游把 mid 写成数字时归一为字符串', async () => {
        mockedGet.mockResolvedValue(
            rawResponse({
                code: 0,
                data: {
                    card: { mid: 690608693, name: '小栞', face: '' },
                },
            }),
        );

        const res = await api_getUserCard('690608693');

        expect(res.data?.mid).toBe('690608693');
        expect(res.data?.avatar).toBe('');
    });

    it('缺 card 时回落请求的 mid, 名字与头像为空串', async () => {
        mockedGet.mockResolvedValue(
            rawResponse({ code: 0, data: {} }),
        );

        const res = await api_getUserCard('123');

        expect(res).toEqual({
            code: 0,
            data: { mid: '123', name: '', avatar: '' },
        });
    });

    it('非 0 返回码不抛错, 原样交回 code 与 message', async () => {
        mockedGet.mockResolvedValue(
            rawResponse({ code: -404, message: '啥都木有' }),
        );

        const res = await api_getUserCard('123');

        expect(res).toEqual({ code: -404, message: '啥都木有' });
        expect(res.data).toBeUndefined();
    });

    it('请求带该 UP 的空间页 Referer', async () => {
        mockedGet.mockResolvedValue(
            rawResponse({ code: 0, data: {} }),
        );

        await api_getUserCard('690608693');

        expect(mockedGet).toHaveBeenCalledWith(USER_CARD_URL, {
            params: { mid: '690608693' },
            headers: {
                Referer: 'https://space.bilibili.com/690608693',
            },
        });
    });
});

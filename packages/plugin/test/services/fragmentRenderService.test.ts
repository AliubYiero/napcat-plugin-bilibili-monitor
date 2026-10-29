import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    buildFragmentRequestBody,
    FRAGMENT_RENDER_PATH,
    FragmentRenderService,
} from '../../src/services/fragmentRenderService';

const MARKUP = {
    html: '<div id="card">卡片</div>',
    css: '#card{width:10px}',
    selector: '#card',
};

interface FetchCall {
    url: string;
    body: Record<string, unknown>;
}

function stubFetch(
    responder: (call: FetchCall) => Promise<unknown> | unknown,
): ReturnType<typeof vi.fn> {
    const mock = vi.fn(
        async (url: string, init: { body: string }) => {
            const body = JSON.parse(init.body) as Record<
                string,
                unknown
            >;
            return responder({ url, body });
        },
    );
    vi.stubGlobal('fetch', mock);
    return mock;
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('buildFragmentRequestBody', () => {
    it('省略未指定的可选参数', () => {
        expect(buildFragmentRequestBody(MARKUP)).toEqual(MARKUP);
    });

    it('按需带上视口、缩放与超时', () => {
        expect(
            buildFragmentRequestBody(MARKUP, {
                width: 700,
                height: 218,
                deviceScaleFactor: 1,
                timeoutMs: 15_000,
            }),
        ).toEqual({
            ...MARKUP,
            width: 700,
            height: 218,
            deviceScaleFactor: 1,
            timeoutMs: 15_000,
        });
    });
});

describe('FragmentRenderService', () => {
    it('成功时取出 imageBase64 并打到片段端点', async () => {
        const fetchMock = stubFetch(() => ({
            json: async () => ({
                code: 0,
                data: { imageBase64: 'aGk=', format: 'image/png' },
            }),
        }));

        const service = new FragmentRenderService(
            'http://127.0.0.1:1234',
        );
        const result = await service.renderFragment(MARKUP, {
            timeoutMs: 15_000,
        });

        expect(result).toEqual({
            success: true,
            imageBase64: 'aGk=',
        });
        const call = fetchMock.mock.calls[0] as unknown as [
            string,
            { body: string },
        ];
        expect(call[0]).toBe(
            `http://127.0.0.1:1234${FRAGMENT_RENDER_PATH}`,
        );
        expect(JSON.parse(call[1].body)).toEqual({
            ...MARKUP,
            timeoutMs: 15_000,
        });
    });

    it('业务错误码转成失败与原因', async () => {
        stubFetch(() => ({
            json: async () => ({
                code: 429,
                message: '渲染队列已满, 请稍后重试',
            }),
        }));

        const result =
            await new FragmentRenderService().renderFragment(MARKUP);

        expect(result.success).toBe(false);
        expect(result.message).toBe('渲染队列已满, 请稍后重试');
    });

    it('响应不是 JSON 时带上 HTTP 状态', async () => {
        stubFetch(() => ({
            status: 503,
            json: async () => {
                throw new Error('Unexpected token <');
            },
        }));

        const result =
            await new FragmentRenderService().renderFragment(MARKUP);

        expect(result.success).toBe(false);
        expect(result.message).toBe('渲染失败 (HTTP 503)');
    });

    it('连接异常转成失败与原因', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockRejectedValue(new Error('连接失败')),
        );

        const result =
            await new FragmentRenderService().renderFragment(MARKUP);

        expect(result).toEqual({
            success: false,
            message: '连接失败',
        });
    });

    it('code 为 0 但缺图片时视为失败', async () => {
        stubFetch(() => ({
            json: async () => ({ code: 0, data: {} }),
        }));

        const result =
            await new FragmentRenderService().renderFragment(MARKUP);

        expect(result.success).toBe(false);
    });
});

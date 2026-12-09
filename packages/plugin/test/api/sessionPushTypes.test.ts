/**
 * 会话推送类型 API
 *
 * 合同: GET /sessions 每行带「自己的清单 (无覆盖为 null)」与「生效清单」;
 * POST /sessions/:type/:id/config 字段存在才更新, 响应回该行两个字段;
 * 数组 = 设置, null = 跟随全局。
 *
 * 只测路由外部行为 (请求进、响应出), 不触碰 handler 内部。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

import { registerApiRoutes } from '../../src/services/apiService';
import { sessionConfigService } from '../../src/services/sessionConfigService';
import { SessionConfigStore } from '../../src/store/sessionConfigStore';
import {
    resetFakeState,
    setGlobalPushTypes,
} from '../helpers/pluginState';

interface FakeResponse {
    statusCode: number;
    body: unknown;
    status(code: number): FakeResponse;
    json(body: unknown): FakeResponse;
    setHeader(): FakeResponse;
    sendFile(): void;
}

type Handler = (
    req: Record<string, unknown>,
    res: FakeResponse,
) => unknown;

const handlers = new Map<string, Handler>();

function createResponse(): FakeResponse {
    const res: FakeResponse = {
        statusCode: 200,
        body: undefined,
        status(code) {
            res.statusCode = code;
            return res;
        },
        json(body) {
            res.body = body;
            return res;
        },
        setHeader() {
            return res;
        },
        sendFile() {},
    };
    return res;
}

const ctx = {
    pluginName: 'test-plugin',
    adapterName: 'test',
    pluginManager: { config: {} },
    logger: {
        log: vi.fn(),
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
    },
    router: {
        getNoAuth: (path: string, handler: Handler) =>
            handlers.set(`GET ${path}`, handler),
        postNoAuth: (path: string, handler: Handler) =>
            handlers.set(`POST ${path}`, handler),
        deleteNoAuth: (path: string, handler: Handler) =>
            handlers.set(`DELETE ${path}`, handler),
    },
    actions: {
        call: vi.fn(async (action: string) => {
            if (action === 'get_group_list') {
                return [
                    {
                        group_id: 1,
                        group_name: '测试群',
                        member_count: 2,
                        max_member_count: 200,
                    },
                ];
            }
            return [{ user_id: 2, nickname: '测试好友' }];
        }),
    },
};

async function request(
    method: 'GET' | 'POST',
    path: string,
    req: Record<string, unknown> = {},
): Promise<FakeResponse> {
    const handler = handlers.get(`${method} ${path}`);
    if (!handler) {
        throw new Error(`未注册路由 ${method} ${path}`);
    }
    const res = createResponse();
    await handler(req, res);
    return res;
}

beforeEach(() => {
    resetFakeState();
    SessionConfigStore.getInstance().reset();
    handlers.clear();
    registerApiRoutes(ctx as never);
});

describe('GET /sessions', () => {
    it('每行返回自己的清单与生效清单', async () => {
        setGlobalPushTypes(['start_stream', 'end_stream']);
        sessionConfigService.setSessionPushTypes('1', 'group', [
            'end_stream',
        ]);

        const res = await request('GET', '/sessions');
        expect(res.body).toMatchObject({
            code: 0,
            data: [
                {
                    id: '1',
                    type: 'group',
                    pushTypes: ['end_stream'],
                    effectivePushTypes: ['end_stream'],
                },
                {
                    id: '2',
                    type: 'private',
                    pushTypes: null,
                    effectivePushTypes: [
                        'start_stream',
                        'end_stream',
                    ],
                },
            ],
        });
    });
});

describe('POST /sessions/:type/:id/config', () => {
    it('只传清单不会把启用开关改成禁用', async () => {
        sessionConfigService.setSessionEnabled('1', 'group', false);

        const res = await request(
            'POST',
            '/sessions/:type/:id/config',
            {
                params: { type: 'group', id: '1' },
                body: { pushTypes: ['start_stream'] },
            },
        );

        expect(res.statusCode).toBe(200);
        expect(
            sessionConfigService.isSessionEnabled('1', 'group'),
        ).toBe(false);
        expect(res.body).toMatchObject({
            code: 0,
            data: {
                pushTypes: ['start_stream'],
                effectivePushTypes: ['start_stream'],
            },
        });
    });

    it('只传启用开关保留既有清单', async () => {
        setGlobalPushTypes(['start_stream', 'end_stream']);
        sessionConfigService.setSessionPushTypes('1', 'group', [
            'end_stream',
        ]);

        const res = await request(
            'POST',
            '/sessions/:type/:id/config',
            {
                params: { type: 'group', id: '1' },
                body: { enabled: false },
            },
        );

        expect(res.statusCode).toBe(200);
        expect(sessionConfigService.isGroupEnabled('1')).toBe(false);
        expect(
            sessionConfigService.getPushTypeOverride('1', 'group'),
        ).toEqual(['end_stream']);
        expect(res.body).toMatchObject({
            code: 0,
            data: {
                pushTypes: ['end_stream'],
                effectivePushTypes: ['end_stream'],
            },
        });
    });

    it('清单 null 恢复跟随全局', async () => {
        setGlobalPushTypes(['start_stream']);
        sessionConfigService.setSessionPushTypes('2', 'private', [
            'end_stream',
        ]);

        const res = await request(
            'POST',
            '/sessions/:type/:id/config',
            {
                params: { type: 'private', id: '2' },
                body: { pushTypes: null },
            },
        );

        expect(res.body).toMatchObject({
            code: 0,
            data: {
                pushTypes: null,
                effectivePushTypes: ['start_stream'],
            },
        });
    });

    it('空数组是显式静音, 返回空清单', async () => {
        setGlobalPushTypes(['start_stream']);

        const res = await request(
            'POST',
            '/sessions/:type/:id/config',
            {
                params: { type: 'group', id: '1' },
                body: { pushTypes: [] },
            },
        );

        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({
            code: 0,
            data: {
                pushTypes: [],
                effectivePushTypes: [],
            },
        });
    });

    it('全非法清单返回 400 且不覆盖既有清单', async () => {
        setGlobalPushTypes(['start_stream']);
        sessionConfigService.setSessionPushTypes('1', 'group', [
            'end_stream',
        ]);

        const res = await request(
            'POST',
            '/sessions/:type/:id/config',
            {
                params: { type: 'group', id: '1' },
                body: { pushTypes: ['bogus'] },
            },
        );

        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({ code: -1 });
        expect(
            sessionConfigService.getPushTypeOverride('1', 'group'),
        ).toEqual(['end_stream']);
    });

    it('清单既非数组也非 null 时返回 400', async () => {
        const res = await request(
            'POST',
            '/sessions/:type/:id/config',
            {
                params: { type: 'group', id: '1' },
                body: { pushTypes: 'start_stream' },
            },
        );

        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({ code: -1 });
    });
});

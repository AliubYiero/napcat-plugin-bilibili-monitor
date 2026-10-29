/**
 * 本地模拟 napcat-plugin-browser-center 的 `/render/fragment`
 *
 * 线上由宿主里的 Chromium 负责渲染；本地没有 NapCat，故用 playwright-core
 * 驱动系统 Chrome 复刻同一套流程（外壳拼装 → 等字体/图片 → 元素截图 → base64），
 * 让插件侧代码照常发 HTTP，从而验证的是真实的请求/响应链路。
 *
 * 该服务只服务于 `pnpm render:preview`，不进 vitest（CI 无浏览器）。
 */
import { existsSync } from 'node:fs';
import {
    createServer,
    type IncomingMessage,
    type ServerResponse,
} from 'node:http';
import { type Browser, chromium } from 'playwright-core';

import { buildShellHtml } from './shell';

/** 与 browser-center 一致的无鉴权前缀 */
const API_PREFIX = '/plugin/napcat-plugin-browser-center/api';
const FRAGMENT_PATH = `${API_PREFIX}/render/fragment`;

/** 宿主默认视口 */
const DEFAULT_WIDTH = 800;
const DEFAULT_HEIGHT = 600;
/** 宿主的字体等待上限 */
const FONT_WAIT_MS = 5_000;
/** 宿主的输出上限（PNG > 10MB 直接 413） */
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
/** 默认端口与 NapCat 宿主一致 */
const DEFAULT_PORT = 6099;

/** 宿主侧的启动参数（取 browser-center 的子集） */
const LAUNCH_ARGS = [
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-extensions',
];

/** 系统浏览器候选项（宿主用同一套顺序做发现） */
const BROWSER_CANDIDATES = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];

export interface MockServerOptions {
    /** 监听端口，默认 6099 */
    port?: number;
    /** 显式指定浏览器可执行文件，默认按候选顺序探测 */
    executablePath?: string;
}

export interface MockRenderServer {
    /** 服务的根地址，如 `http://127.0.0.1:6099` */
    url: string;
    close: () => Promise<void>;
}

interface FragmentRequest {
    html?: string;
    css?: string;
    selector?: string;
    width?: number;
    height?: number;
    deviceScaleFactor?: number;
    timeoutMs?: number;
}

/**
 * 启动模拟宿主
 *
 * 复用同一个浏览器实例（与宿主一致），每个请求独立开页面。
 */
export async function startMockRenderServer(
    options: MockServerOptions = {},
): Promise<MockRenderServer> {
    const executablePath = resolveBrowser(options.executablePath);
    const browser = await chromium.launch({
        executablePath,
        headless: true,
        args: LAUNCH_ARGS,
    });
    const port = options.port ?? DEFAULT_PORT;

    const server = createServer((request, response) => {
        void handleRequest(request, response, browser);
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve());
    });

    return {
        url: `http://127.0.0.1:${port}`,
        close: async () => {
            await browser.close();
            await new Promise<void>((resolve) => {
                server.close(() => resolve());
            });
        },
    };
}

/** 探测可用的浏览器可执行文件 */
function resolveBrowser(explicit?: string): string {
    if (explicit) {
        if (!existsSync(explicit)) {
            throw new Error(`指定的浏览器不存在: ${explicit}`);
        }
        return explicit;
    }

    const fromEnv = process.env.CHROME_PATH;
    if (fromEnv && existsSync(fromEnv)) {
        return fromEnv;
    }

    for (const candidate of BROWSER_CANDIDATES) {
        if (existsSync(candidate)) {
            return candidate;
        }
    }

    throw new Error(
        '未找到可用的浏览器，请用 CHROME_PATH 环境变量指定 chrome.exe 路径',
    );
}

/** 路由分发 */
async function handleRequest(
    request: IncomingMessage,
    response: ServerResponse,
    browser: Browser,
): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');

    if (request.method !== 'POST' || url.pathname !== FRAGMENT_PATH) {
        sendJson(response, 404, {
            code: 'NOT_FOUND',
            message: `未知端点: ${request.method ?? 'GET'} ${url.pathname}`,
        });
        return;
    }

    const startedAt = Date.now();

    try {
        const body = parseBody(await readBody(request));
        const markup = requireMarkup(body);
        const viewport = {
            width: clampDimension(body.width, DEFAULT_WIDTH),
            height: clampDimension(body.height, DEFAULT_HEIGHT),
        };

        const page = await browser.newPage({
            viewport,
            deviceScaleFactor: body.deviceScaleFactor ?? 1,
        });

        try {
            await page.setContent(
                buildShellHtml({
                    html: markup.html,
                    css: markup.css,
                }),
                {
                    waitUntil: 'load',
                    timeout: body.timeoutMs ?? 30_000,
                },
            );
            await page.evaluate(waitForAssets, FONT_WAIT_MS);

            const element = page.locator(markup.selector).first();
            const box = await element.boundingBox();
            const png = await element.screenshot({ type: 'png' });

            if (png.byteLength > MAX_OUTPUT_BYTES) {
                sendJson(response, 413, {
                    code: 'OUTPUT_TOO_LARGE',
                    message: `输出 ${png.byteLength} 字节，超过 ${MAX_OUTPUT_BYTES} 上限`,
                });
                return;
            }

            sendJson(response, 200, {
                code: 0,
                data: {
                    imageBase64: png.toString('base64'),
                    format: 'png',
                    width: Math.round(box?.width ?? viewport.width),
                    height: Math.round(
                        box?.height ?? viewport.height,
                    ),
                    durationMs: Date.now() - startedAt,
                },
            });
        } finally {
            await page.close();
        }
    } catch (error) {
        sendJson(response, 400, {
            code: 'INVALID_ARGUMENT',
            message: toErrorMessage(error),
        });
    }
}

/** 在页面内等待字体与图片就绪（与宿主同一策略） */
async function waitForAssets(fontWaitMs: number): Promise<void> {
    await Promise.race([
        document.fonts.ready,
        new Promise<void>((resolve) => {
            setTimeout(resolve, fontWaitMs);
        }),
    ]);

    await Promise.all(
        Array.from(document.images, (image) => {
            if (image.complete) {
                return Promise.resolve();
            }
            return new Promise<void>((resolve) => {
                image.addEventListener('load', () => resolve(), {
                    once: true,
                });
                image.addEventListener('error', () => resolve(), {
                    once: true,
                });
            });
        }),
    );
}

/** 解析请求体 */
function parseBody(raw: string): FragmentRequest {
    if (!raw) {
        throw new Error('请求体为空');
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
        throw new Error('请求体必须是 JSON 对象');
    }
    return parsed as FragmentRequest;
}

/** 校验必填字段 */
function requireMarkup(body: FragmentRequest): {
    html: string;
    css: string;
    selector: string;
} {
    if (!body.html || typeof body.html !== 'string') {
        throw new Error('html 必填');
    }
    if (!body.selector || typeof body.selector !== 'string') {
        throw new Error('selector 必填');
    }
    return {
        html: body.html,
        css: typeof body.css === 'string' ? body.css : '',
        selector: body.selector,
    };
}

/** 尺寸夹取到 1–4096 */
function clampDimension(
    value: number | undefined,
    fallback: number,
): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return fallback;
    }
    return Math.min(4096, Math.max(1, Math.round(value)));
}

/** 读取完整请求体 */
async function readBody(request: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
        chunks.push(Buffer.from(chunk as Buffer));
    }
    return Buffer.concat(chunks).toString('utf8');
}

/** 统一 JSON 响应 */
function sendJson(
    response: ServerResponse,
    status: number,
    payload: unknown,
): void {
    const body = JSON.stringify(payload);
    response.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body),
        'cache-control': 'no-store',
    });
    response.end(body);
}

/** 取错误文案 */
function toErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

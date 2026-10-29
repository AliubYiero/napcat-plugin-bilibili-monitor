/**
 * 片段渲染服务
 *
 * 唯一的外部渲染出口: 调 napcat-plugin-browser-center 的 `/render/fragment`,
 * 由宿主的 Chromium 把 html + css 排版成页面, 再截取目标元素的边框盒。
 * 本服务不做业务判断, 只负责请求组装、响应解析与错误归类。
 */

/**
 * 渲染字体族 CSS 栈 (卡片与图表的 font-family)
 * 首选思源黑体, 其余为宿主字体回退; 宽度由浏览器布局决定, 故缺字体只影响观感
 */
export const RENDER_FONT_FAMILY = `'Noto Sans CJK SC','Noto Sans SC','Microsoft YaHei',sans-serif`;

/** 片段渲染端点路径 (相对宿主 WebUI 根) */
export const FRAGMENT_RENDER_PATH =
    '/plugin/napcat-plugin-browser-center/api/render/fragment';

/**
 * 卡片/图表的渲染超时
 *
 * 须覆盖宿主的排队 + 冷启动浏览器 + 外部图片下载; 超时后宿主回 504,
 * 业务侧按渲染失败回退纯文本。
 */
export const FRAGMENT_RENDER_TIMEOUT_MS = 15_000;

/**
 * 一次片段渲染的完整输入
 *
 * `selector` 走 Playwright 选择器语义, 多匹配取首个; 截图范围是该元素的
 * 边框盒 (含 padding/border, 不含 margin)。
 */
export interface FragmentMarkup {
    /** 直接注入 body 的 HTML 片段 */
    html: string;
    /** 注入 head 的 CSS */
    css: string;
    /** 目标元素选择器 */
    selector: string;
}

/** 片段渲染的可选参数 (缺省时由宿主配置决定) */
export interface FragmentRenderOptions {
    /** 视口宽 (CSS 像素), 1–4096 */
    width?: number;
    /** 视口高 (CSS 像素), 1–4096 */
    height?: number;
    /** 输出像素密度, 0.5–4 */
    deviceScaleFactor?: number;
    /** 总超时 (含排队), 1000–120000 */
    timeoutMs?: number;
}

/** 片段渲染结果; 失败不抛错, 由调用方决定回退策略 */
export interface FragmentRenderResult {
    success: boolean;
    imageBase64?: string;
    message?: string;
}

/**
 * 客户端兜底超时的宽限
 *
 * 服务端已按 `timeoutMs` 自行超时并返回 504, 这里只是防止宿主整体卡死时
 * 请求永久挂住把轮询链拖停。
 */
const CLIENT_TIMEOUT_GRACE_MS = 5_000;

/** 组装 `/render/fragment` 请求体 (省略未指定的可选参数) */
export function buildFragmentRequestBody(
    markup: FragmentMarkup,
    options: FragmentRenderOptions = {},
): Record<string, unknown> {
    const body: Record<string, unknown> = {
        html: markup.html,
        css: markup.css,
        selector: markup.selector,
    };
    if (options.width !== undefined) body.width = options.width;
    if (options.height !== undefined) body.height = options.height;
    if (options.deviceScaleFactor !== undefined) {
        body.deviceScaleFactor = options.deviceScaleFactor;
    }
    if (options.timeoutMs !== undefined)
        body.timeoutMs = options.timeoutMs;
    return body;
}

function toErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export class FragmentRenderService {
    constructor(
        private readonly baseUrl: string = 'http://127.0.0.1:6099',
    ) {}

    /**
     * 用给定片段在宿主浏览器里渲染出一张 PNG
     *
     * @param markup 目标元素的 html / css / selector
     * @param options 视口、缩放与超时覆盖
     */
    async renderFragment(
        markup: FragmentMarkup,
        options: FragmentRenderOptions = {},
    ): Promise<FragmentRenderResult> {
        const url = `${this.baseUrl}${FRAGMENT_RENDER_PATH}`;
        const graceMs = options.timeoutMs ?? 30_000;

        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(
                    buildFragmentRequestBody(markup, options),
                ),
                signal: AbortSignal.timeout(
                    graceMs + CLIENT_TIMEOUT_GRACE_MS,
                ),
            });

            const payload = (await response
                .json()
                .catch(() => null)) as {
                code?: number;
                data?: { imageBase64?: string };
                message?: string;
            } | null;

            if (payload?.code === 0 && payload.data?.imageBase64) {
                return {
                    success: true,
                    imageBase64: payload.data.imageBase64,
                };
            }

            return {
                success: false,
                message:
                    payload?.message ??
                    `渲染失败 (HTTP ${response.status})`,
            };
        } catch (error) {
            return { success: false, message: toErrorMessage(error) };
        }
    }
}

export const fragmentRenderService = new FragmentRenderService();

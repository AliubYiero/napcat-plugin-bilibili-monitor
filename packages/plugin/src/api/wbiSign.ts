/**
 * WBI 签名
 *
 * B 站部分 Web 接口 (如合集稿件列表) 要求查询串带 WBI 签名, 否则可能被
 * 风控拦截 (-352)。算法三步:
 *
 * 1. 取 nav 接口返回的 `wbi_img.img_url` / `sub_url`, 各取文件名作为
 *    imgKey / subKey;
 * 2. 两 key 拼接后按固定混排表 (mixinKeyEncTab) 重排, 取前 32 位作为
 *    mixinKey;
 * 3. 参数 (含 `wts` 秒级时间戳) 按 key 升序拼成查询串, 末尾接 mixinKey
 *    做 md5 得到 `w_rid`。
 *
 * nav 在未登录 (code -101) 时同样返回 `wbi_img`, 因此本模块不要求登录态;
 * 但产品上合集监听强制登录, 见 docs/adr/0018
 * (collection-endpoints-require-login.md)。
 *
 * 模块加载期零 IO: 密钥按需拉取并缓存, 首次失败会重取一次。
 */

import { createHash } from 'node:crypto';
import authRequest, { authLogger } from './authRequest';

/** 混排表 (官方实现里的 mixinKeyEncTab, 顺序不可改) */
const MIXIN_KEY_ENC_TAB: readonly number[] = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27,
    43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48,
    7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54,
    21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

/** mixinKey 长度 */
const MIXIN_KEY_LENGTH = 32;

const NAV_URL = 'https://api.bilibili.com/x/web-interface/nav';

/** 签名时从参数值里剔除的字符 (官方实现同样过滤) */
const INVALID_CHARS = /[!'()*]/g;

/** nav 响应里本模块用到的字段 */
interface NavWbiResponse {
    code: number;
    data?: {
        wbi_img?: {
            img_url?: string;
            sub_url?: string;
        };
    };
}

/** WBI 密钥对 (均为 32 位十六进制串) */
export interface WbiKeys {
    imgKey: string;
    subKey: string;
}

/** 密钥获取函数 (测试里注入替身, 生产走 nav) */
export type WbiKeyLoader = () => Promise<WbiKeys>;

/** 缓存中的密钥 (首次成功拉取后常驻, 需要时用 resetWbiKeyCache 清掉) */
let cachedKeys: WbiKeys | null = null;

/** 清空密钥缓存 (换号或收到 -352 后可强制下次重新拉取) */
export function resetWbiKeyCache(): void {
    cachedKeys = null;
}

/**
 * 从 wbi_img 地址里取出密钥
 *
 * 地址形如 `https://i0.hdslb.com/bfs/wbi/<key>.png`, key 就是文件名去扩展名。
 */
export function extractWbiKey(url: string): string {
    const path = url.split(/[?#]/)[0] ?? '';
    const file = path.slice(path.lastIndexOf('/') + 1);
    const dot = file.lastIndexOf('.');
    return dot > 0 ? file.slice(0, dot) : file;
}

/** 由两个 key 计算 mixinKey (混排后取前 32 位) */
export function buildMixinKey(
    imgKey: string,
    subKey: string,
): string {
    const raw = `${imgKey}${subKey}`;
    let mixed = '';
    for (const index of MIXIN_KEY_ENC_TAB) {
        mixed += raw[index] ?? '';
    }
    return mixed.slice(0, MIXIN_KEY_LENGTH);
}

/** 参数值归一化: 数字转字符串, 并剔除官方实现忽略的字符 */
function normalizeValue(value: string | number): string {
    return String(value).replace(INVALID_CHARS, '');
}

/** 计算 md5 十六进制摘要 */
function md5Hex(input: string): string {
    return createHash('md5').update(input, 'utf8').digest('hex');
}

/**
 * 构造带签名的查询串 (含 `wts` 与 `w_rid`)
 *
 * 返回的是可以直接拼到 URL 后面的完整查询串: 签名覆盖的正是这个顺序,
 * 因此调用方不能再让 axios 重新排序或编码参数。
 *
 * @param params 业务参数 (不含 wts / w_rid)
 * @param mixinKey 由 {@link buildMixinKey} 算出
 * @param wts 秒级时间戳 (测试固定该值以保证结果可复现)
 */
export function buildWbiQuery(
    params: Record<string, string | number>,
    mixinKey: string,
    wts: number,
): string {
    const entries = Object.entries({ ...params, wts })
        .map(([key, value]) => [key, normalizeValue(value)] as const)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const query = entries
        .map(
            ([key, value]) =>
                `${encodeURIComponent(key)}=${encodeURIComponent(value)}`,
        )
        .join('&');
    return `${query}&w_rid=${md5Hex(query + mixinKey)}`;
}

/** 请求 nav 接口取密钥 (未登录也能拿到) */
async function fetchWbiKeys(): Promise<WbiKeys> {
    const res = await authRequest.get<NavWbiResponse>(NAV_URL);
    const wbiImg = res.data?.data?.wbi_img;
    if (!wbiImg?.img_url || !wbiImg?.sub_url) {
        throw new Error('nav 响应缺少 wbi_img, 无法计算 WBI 签名');
    }
    return {
        imgKey: extractWbiKey(wbiImg.img_url),
        subKey: extractWbiKey(wbiImg.sub_url),
    };
}

/**
 * 取 WBI 密钥 (带缓存, 首次失败重取一次)
 *
 * @param loader 密钥获取函数, 默认请求 nav; 测试注入替身以避免网络与
 *   pluginState 依赖。
 */
export async function getWbiKeys(
    loader: WbiKeyLoader = fetchWbiKeys,
): Promise<WbiKeys> {
    if (cachedKeys) {
        return cachedKeys;
    }
    try {
        cachedKeys = await loader();
    } catch (e) {
        authLogger().warn('(´･ω･`) WBI 密钥获取失败, 重取一次:', e);
        cachedKeys = await loader();
    }
    return cachedKeys;
}

/**
 * 为一个请求生成签名查询串
 *
 * @param params 业务参数 (不含 wts / w_rid)
 * @param now 当前毫秒时间戳 (测试固定该值)
 */
export async function signWbiParams(
    params: Record<string, string | number>,
    now: number = Date.now(),
): Promise<string> {
    const { imgKey, subKey } = await getWbiKeys();
    return buildWbiQuery(
        params,
        buildMixinKey(imgKey, subKey),
        Math.floor(now / 1000),
    );
}

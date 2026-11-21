/**
 * UP 用户卡片 API
 *
 * 接口文档: GET https://api.bilibili.com/x/web-interface/card
 *
 * 合集监听只拿得到 mid, 而列表接口不返回 UP 名与头像。本接口匿名可用,
 * 一次请求同时给出名字 (name) 与头像 (face), 且不要求该 UP 开过播
 * (对比 get_status_info_by_uids 需要直播间)。
 *
 * 只做请求与字段归一, 不做业务判断: 非 0 返回码原样交回调用方,
 * 由调用方决定记空串还是提示 —— 头像抓不到不该阻断加监听。
 */

import authRequest from './authRequest';

/** 用户卡片地址 */
export const USER_CARD_URL =
    'https://api.bilibili.com/x/web-interface/card';

/** 归一后的用户卡片 */
export interface UserCardData {
    mid: string;
    /** UP 名; 上游缺失时为空串 */
    name: string;
    /** 头像 URL; 上游缺失时为空串 */
    avatar: string;
}

export interface UserCardResponse {
    code: number;
    message?: string;
    data?: UserCardData;
}

/** 上游卡片体 (只声明插件用到的字段) */
interface RawCard {
    mid?: number | string;
    name?: string;
    face?: string;
}

interface RawUserCardResponse {
    code: number;
    message?: string;
    data?: { card?: RawCard };
}

/** 字符串字段兜底 (上游偶尔把 mid 写成数字) */
function toStringValue(value: unknown): string {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
    }
    return '';
}

/**
 * 取某个 UP 的用户卡片
 *
 * @param mid UP 的 uid
 * @returns 0 时带归一后的 data; 其它 code 原样返回, 不抛错
 */
export async function api_getUserCard(
    mid: string,
): Promise<UserCardResponse> {
    const res = await authRequest.get<RawUserCardResponse>(
        USER_CARD_URL,
        {
            params: { mid },
            headers: {
                Referer: `https://space.bilibili.com/${mid}`,
            },
        },
    );
    const raw = res.data;
    if (raw.code !== 0) {
        return { code: raw.code, message: raw.message };
    }
    const card = raw.data?.card;
    return {
        code: 0,
        data: {
            mid: toStringValue(card?.mid) || mid,
            name: toStringValue(card?.name),
            avatar: toStringValue(card?.face),
        },
    };
}

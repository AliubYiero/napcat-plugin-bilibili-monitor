/**
 * 单条稿件的视频信息 (view 接口)
 *
 * 一次请求同时拿到两样东西 (design D18d):
 * - 作者: mid / 名字 / 头像, 视频动态缺 UP 名时用它兜底
 * - 所属合集: `ugc_season.id` 与标题, 归属判定靠它一次性完成
 *
 * 该端点**匿名可读** (无 Cookie 也返回 code 0), 但仍走 authRequest:
 * 登录态下返回更完整, 且与本模块其它接口共用同一套头与超时。
 *
 * 系列 (series) 在这个响应里**没有任何痕迹** (不返回 series_id),
 * 系列的归属只能逐页枚举 `x/series/archives` —— 见 ownershipService。
 *
 * 本模块只做请求与字段归一, 不含业务判断。
 */

import authRequest from './authRequest';

const VIDEO_VIEW_URL =
    'https://api.bilibili.com/x/web-interface/view';

/** 归一后的稿件信息 */
export interface VideoInfo {
    bvid: string;
    /** 作者的 mid; 上游缺失时为空串 */
    ownerMid: string;
    ownerName: string;
    ownerFace: string;
    /** 所属合集 id; 不属于任何合集时为 null */
    seasonId: string | null;
    /** 所属合集标题; 不属于任何合集时为 null */
    seasonTitle: string | null;
}

export interface VideoInfoResponse {
    code: number;
    message?: string;
    /** code 非 0 时缺失 */
    data?: VideoInfo;
}

/** view 接口的原始响应 (只声明本插件用到的字段) */
interface VideoViewRawResponse {
    code: number;
    message?: string;
    data?: {
        bvid?: string;
        season_id?: number | string;
        owner?: {
            mid?: number | string;
            name?: string;
            face?: string;
        };
        ugc_season?: {
            id?: number | string;
            title?: string;
        };
    };
}

/** 字符串字段兜底 (上游常把 id 写成数字) */
function toStringValue(value: unknown): string {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
    }
    return '';
}

/** 可缺失的字符串字段: 缺失或非法一律归 null */
function toStringOrNull(value: unknown): string | null {
    const text = toStringValue(value);
    return text.length > 0 ? text : null;
}

/**
 * 取单条稿件的视频信息
 *
 * 非 0 返回码 (稿件被删 / 不可见 / 风控) 与网络异常都不在这里处理:
 * 前者原样返回, 后者由调用方接住 —— 归属判定要把它们统一按未命中处理。
 */
export async function api_getVideoInfo(
    bvid: string,
): Promise<VideoInfoResponse> {
    const res = await authRequest.get<VideoViewRawResponse>(
        VIDEO_VIEW_URL,
        {
            params: { bvid },
            headers: {
                Referer: `https://www.bilibili.com/video/${bvid}`,
            },
        },
    );
    const raw = res.data;
    if (raw.code !== 0 || !raw.data) {
        return { code: raw.code, message: raw.message };
    }
    const data = raw.data;
    // 合集 id 优先取 ugc_season, 缺失时退回顶层 season_id:
    // 两者指同一个合集, 多一条兜底就少一次「明明在合集里却判未命中」
    const seasonId =
        toStringOrNull(data.ugc_season?.id) ??
        toStringOrNull(data.season_id);
    return {
        code: 0,
        data: {
            bvid: toStringValue(data.bvid) || bvid,
            ownerMid: toStringValue(data.owner?.mid),
            ownerName: toStringValue(data.owner?.name),
            ownerFace: toStringValue(data.owner?.face),
            seasonId,
            seasonTitle: seasonId
                ? toStringOrNull(data.ugc_season?.title)
                : null,
        },
    };
}

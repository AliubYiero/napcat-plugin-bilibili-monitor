/**
 * 关注流动态接口 (关注流模式的唯一数据源)
 *
 * - GET /x/polymer/web-dynamic/v1/feed/all/update  探测关注列表的更新数量 (轻)
 * - GET /x/polymer/web-dynamic/v1/feed/all         取关注流首页 / 翻页
 *
 * 两者都需要登录态 (authRequest 拦截器自动注入 Cookie)。
 * `feed/all` 带 `update_baseline` 时, 响应同时给出 `update_num` 与新的基线。
 * 但上游实测 `update_num` 不可信 (可为字符串 "0" 却同时带着新条目), 因此本插件
 * 只把它当展示用的健康数据; 哪些算新动态由本地已推 id 集合判定 (见 ADR 0019)。
 */
import type { BiliDynamic } from '../store/BiliDynamic.type';
import authRequest from './authRequest';

/** 统一响应包 (只声明本插件用到的字段) */
interface FeedResponseBase {
    code: number;
    message?: string;
    ttl?: number;
}

/** 探测更新的响应 */
export interface FeedUpdateResponse extends FeedResponseBase {
    data?: {
        update_num?: number;
    };
}

/** 关注流列表的响应 */
export interface FeedAllResponse extends FeedResponseBase {
    data?: {
        update_num?: number;
        update_baseline?: string;
        offset?: string;
        has_more?: boolean;
        items?: BiliDynamic[];
    };
}

/** 关注流列表的请求参数 */
export interface FeedAllParams {
    /** 上次读到的位置; 缺省时按「无基线」处理 (返回当前列表) */
    updateBaseline?: string;
    /** 翻页偏移量, 取上一页响应里的 offset */
    offset?: string;
}

const FEED_ALL_URL =
    'https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/all';
const FEED_UPDATE_URL =
    'https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/all/update';

/** 探测关注列表的更新数量 (仅用于状态页展示, 不参与「哪些算新动态」的判定) */
export async function api_checkFeedUpdate(
    updateBaseline: string,
): Promise<FeedUpdateResponse> {
    const res = await authRequest.get<FeedUpdateResponse>(
        FEED_UPDATE_URL,
        {
            params: {
                update_baseline: updateBaseline,
                web_location: '333.1365',
            },
        },
    );
    return res.data;
}

/** 拉取关注流一页 (带基线时返回基线之后的条目, 页内可能夹带已读旧条目) */
export async function api_getFeedAll(
    params: FeedAllParams = {},
): Promise<FeedAllResponse> {
    const query: Record<string, string | number> = {
        timezone_offset: -480,
        features: 'itemOpusStyle',
        web_location: '333.1365',
    };
    if (params.updateBaseline) {
        query.update_baseline = params.updateBaseline;
    }
    if (params.offset) {
        query.offset = params.offset;
    }
    const res = await authRequest.get<FeedAllResponse>(FEED_ALL_URL, {
        params: query,
    });
    return res.data;
}

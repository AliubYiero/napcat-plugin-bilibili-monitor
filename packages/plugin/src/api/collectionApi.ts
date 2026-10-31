/**
 * 合集监听的上游接口 (系列 / 合集)
 *
 * 「合集监听」覆盖两种列表 (见 CONTEXT.md):
 * - 系列 (series): `x/series/*`, 免签名, 匿名可读; 本插件仍带 Cookie。
 * - 合集 (season): `polymer/web-space/seasons_archives_list`, 需 WBI 签名。
 *
 * 两个端点返回里的 `mid` 都必须由调用方核对归属: `season_id` 全局唯一且与
 * UP 无关, 撞号时接口照样返回 `code 0` (见 docs/adr/0018)。
 *
 * 本模块只做请求与字段归一, 不含业务判断。
 */

import type { CollectionKind } from 'shared';
import authRequest from './authRequest';
import { signWbiParams } from './wbiSign';

const SERIES_INFO_URL = 'https://api.bilibili.com/x/series/series';
const SERIES_ARCHIVES_URL =
    'https://api.bilibili.com/x/series/archives';
const SEASON_ARCHIVES_URL =
    'https://api.bilibili.com/x/polymer/web-space/seasons_archives_list';

/** 轮询与基线各取一页, 页码固定为第一页 */
export const COLLECTION_FIRST_PAGE = 1;

/** 单页稿件数: 一次轮询最多覆盖这么多个新稿 */
export const COLLECTION_POLL_PAGE_SIZE = 30;

/** 空间页来源, 少带一个请求头就更容易被风控 */
const SPACE_HEADERS = {
    Referer: 'https://space.bilibili.com/',
} as const;

/** 归一后的稿件 (两个端点的公共视图) */
export interface CollectionArchive {
    bvid: string;
    title: string;
    cover: string;
    /** 时长 (秒) */
    durationSeconds: number;
    /** 发布时间 (秒) */
    pubdate: number;
    view: number;
    /** 弹幕数; 系列端点不提供该字段 */
    danmaku: number | null;
}

/** 归一后的列表信息 */
export interface CollectionListInfo {
    mid: string;
    kind: CollectionKind;
    listId: string;
    name: string;
    total: number;
}

/** 稿件页 (合集接口同时带回列表信息) */
export interface CollectionArchivesData {
    total: number;
    archives: CollectionArchive[];
    /** 系列稿件接口不返回列表信息, 此时为 null */
    info: CollectionListInfo | null;
}

export interface CollectionArchivesResponse {
    code: number;
    message?: string;
    data?: CollectionArchivesData;
}

export interface CollectionListInfoResponse {
    code: number;
    message?: string;
    data?: { info: CollectionListInfo };
}

/** 系列稿件接口的原始条目 (只声明本插件用到的字段) */
interface SeriesArchivesItem {
    bvid?: string;
    title?: string;
    pic?: string;
    pubdate?: number;
    duration?: number;
    stat?: { view?: number };
}

interface SeriesArchivesRawResponse {
    code: number;
    message?: string;
    data?: {
        page?: { num?: number; size?: number; total?: number };
        archives?: SeriesArchivesItem[];
    };
}

interface SeriesInfoRawResponse {
    code: number;
    message?: string;
    data?: {
        meta?: {
            series_id?: number | string;
            mid?: number | string;
            name?: string;
            total?: number;
        };
    };
}

/** 合集接口的原始条目 (合集比系列多一个弹幕数) */
interface SeasonArchivesItem extends SeriesArchivesItem {
    stat?: { view?: number; danmaku?: number };
}

interface SeasonArchivesRawResponse {
    code: number;
    message?: string;
    data?: {
        page?: { num?: number; size?: number; total?: number };
        archives?: SeasonArchivesItem[];
        meta?: {
            season_id?: number | string;
            mid?: number | string;
            name?: string;
            total?: number;
        };
    };
}

/** 数字字段兜底 */
function toNumber(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value)
        ? value
        : 0;
}

/** 字符串字段兜底 (上游偶尔把 id 写成数字) */
function toStringValue(value: unknown): string {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
    }
    return '';
}

/** 归一稿件条目 */
function normalizeArchive(
    item: SeriesArchivesItem & { stat?: { danmaku?: number } },
): CollectionArchive {
    return {
        bvid: toStringValue(item.bvid),
        title: toStringValue(item.title),
        cover: toStringValue(item.pic),
        durationSeconds: toNumber(item.duration),
        pubdate: toNumber(item.pubdate),
        view: toNumber(item.stat?.view),
        danmaku:
            typeof item.stat?.danmaku === 'number'
                ? item.stat.danmaku
                : null,
    };
}

/**
 * 取系列 (series) 元信息
 *
 * 免签名; 列表不存在时上游返回 `code 147002` (视频列表已失效)。
 */
export async function api_getSeriesInfo(
    seriesId: string,
): Promise<CollectionListInfoResponse> {
    const res = await authRequest.get<SeriesInfoRawResponse>(
        SERIES_INFO_URL,
        {
            params: { series_id: seriesId },
            headers: SPACE_HEADERS,
        },
    );
    const raw = res.data;
    const meta = raw.data?.meta;
    if (raw.code !== 0 || !meta) {
        return { code: raw.code, message: raw.message };
    }
    return {
        code: 0,
        data: {
            info: {
                mid: toStringValue(meta.mid),
                kind: 'series',
                listId: toStringValue(meta.series_id),
                name: toStringValue(meta.name),
                total: toNumber(meta.total),
            },
        },
    };
}

/**
 * 取系列 (series) 稿件第一页
 *
 * 免签名, 按 `pubdate` 倒序, 首页即最新; 该接口的 `stat` 没有弹幕数。
 */
export async function api_getSeriesArchives(
    mid: string,
    seriesId: string,
    page: number = COLLECTION_FIRST_PAGE,
    pageSize: number = COLLECTION_POLL_PAGE_SIZE,
): Promise<CollectionArchivesResponse> {
    const res = await authRequest.get<SeriesArchivesRawResponse>(
        SERIES_ARCHIVES_URL,
        {
            params: {
                mid,
                series_id: seriesId,
                pn: page,
                ps: pageSize,
            },
            headers: SPACE_HEADERS,
        },
    );
    const raw = res.data;
    if (raw.code !== 0 || !raw.data) {
        return { code: raw.code, message: raw.message };
    }
    return {
        code: 0,
        data: {
            total: toNumber(raw.data.page?.total),
            archives: (raw.data.archives ?? []).map(normalizeArchive),
            info: null,
        },
    };
}

/**
 * 取合集 (season) 元信息与稿件第一页
 *
 * 需 WBI 签名; 返回里同时带回 `meta`, 故一次请求即可确认归属与列表名。
 */
export async function api_getSeasonArchives(
    mid: string,
    seasonId: string,
    page: number = COLLECTION_FIRST_PAGE,
    pageSize: number = COLLECTION_POLL_PAGE_SIZE,
): Promise<CollectionArchivesResponse> {
    const query = await signWbiParams({
        mid,
        season_id: seasonId,
        page_num: page,
        page_size: pageSize,
        sort_reverse: 'false',
    });
    const res = await authRequest.get<SeasonArchivesRawResponse>(
        `${SEASON_ARCHIVES_URL}?${query}`,
        { headers: SPACE_HEADERS },
    );
    const raw = res.data;
    if (raw.code !== 0 || !raw.data) {
        return { code: raw.code, message: raw.message };
    }
    const meta = raw.data.meta;
    return {
        code: 0,
        data: {
            total: toNumber(raw.data.page?.total ?? meta?.total),
            archives: (raw.data.archives ?? []).map(normalizeArchive),
            info: meta
                ? {
                      mid: toStringValue(meta.mid),
                      kind: 'season',
                      listId: toStringValue(meta.season_id),
                      name: toStringValue(meta.name),
                      total: toNumber(meta.total),
                  }
                : null,
        },
    };
}

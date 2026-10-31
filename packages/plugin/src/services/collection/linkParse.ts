/**
 * 合集监听链接解析 (纯函数)
 *
 * 支持 B 站空间页的列表链接:
 * - 新版统一入口: `space.bilibili.com/{mid}/lists/{id}?type=series|season`
 * - 系列: `space.bilibili.com/{mid}/channel/seriesdetail?sid={seriesId}`
 * - 合集: `space.bilibili.com/{mid}/channel/collectiondetail?sid={seasonId}`
 *
 * 链接里既有 UP 的 mid 也有列表 id, 因此一个参数就能完成绑定 (design D12)。
 * 带类型时直接用, 不带类型时交给调用方探测 (issue 05)。
 */

import type { CollectionKind } from 'shared';

/** 解析结果 */
export interface ParsedCollectionLink {
    /** UP 的 uid (链接里的第一段数字) */
    mid: string;
    /** 链接类型; 无法判定时为 null, 由调用方探测 */
    kind: CollectionKind | null;
    /** 列表 id (series_id / season_id) */
    listId: string;
}

const SPACE_HOST = 'space.bilibili.com';
const WWW_HOST = 'www.bilibili.com';

/** 查询参数里的类型值 → 列表类型 */
function kindFromTypeParam(
    value: string | null,
): CollectionKind | null {
    if (value === 'series') return 'series';
    if (value === 'season') return 'season';
    return null;
}

/** 路径 → 列表类型 */
function kindFromPath(pathname: string): CollectionKind | null {
    const path = pathname.toLowerCase();
    if (path.includes('/channel/seriesdetail')) return 'series';
    if (path.includes('/channel/collectiondetail')) return 'season';
    return null;
}

/** 从查询参数里取列表 id */
function listIdFromSearch(search: string): string {
    const params = new URLSearchParams(search);
    return (
        params.get('sid') ??
        params.get('series_id') ??
        params.get('season_id') ??
        ''
    );
}

/** 从路径里取列表 id (`/{mid}/lists/{id}`) */
function listIdFromPath(pathname: string): string {
    const segments = pathname.split('/').filter(Boolean);
    const listsIndex = segments.findIndex(
        (segment) => segment.toLowerCase() === 'lists',
    );
    if (listsIndex >= 0) return segments[listsIndex + 1] ?? '';
    return '';
}

/** 从路径里取 mid (`/{mid}/channel/...`、`/{mid}/lists/...` 或 `/medialist/play/{mid}`) */
function midFromPath(pathname: string): string {
    const segments = pathname.split('/').filter(Boolean);
    const channelIndex = segments.indexOf('channel');
    if (channelIndex > 0) return segments[channelIndex - 1] ?? '';
    const listsIndex = segments.findIndex(
        (segment) => segment.toLowerCase() === 'lists',
    );
    if (listsIndex > 0) return segments[listsIndex - 1] ?? '';
    const playIndex = segments.findIndex(
        (segment) => segment.toLowerCase() === 'play',
    );
    if (playIndex >= 0 && segments[playIndex + 1]) {
        return segments[playIndex + 1] ?? '';
    }
    return '';
}

/**
 * 解析链接; 不像列表链接时返回 null
 *
 * 只做形状识别, 不校验列表是否真的存在 —— 那一步要请求上游。
 */
export function parseCollectionLink(
    input: string,
): ParsedCollectionLink | null {
    const raw = input.trim();
    if (!raw) return null;

    let url: URL;
    try {
        url = new URL(
            /^https?:\/\//i.test(raw) ? raw : `https://${raw}`,
        );
    } catch {
        return null;
    }

    const host = url.hostname.toLowerCase();
    if (host !== SPACE_HOST && host !== WWW_HOST) return null;

    const params = new URLSearchParams(url.search);
    // 先认链接自带类型, 再退回路径特征
    const kind =
        kindFromTypeParam(params.get('type')) ??
        kindFromPath(url.pathname);

    const listId =
        listIdFromSearch(url.search) || listIdFromPath(url.pathname);
    if (!/^\d+$/.test(listId)) return null;

    const mid = midFromPath(url.pathname);
    if (!/^\d+$/.test(mid)) return null;

    return { mid, kind, listId };
}

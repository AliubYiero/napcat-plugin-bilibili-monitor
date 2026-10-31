/**
 * 合集稿件拉取 (含失败归类)
 *
 * 超时/断网由 axios 抛出, 上游业务错误则由 `code` 表达; 两类都要收敛成
 * 一种可展示的失败原因 (风控 / 列表失效 / 网络), 供状态列与日志复用。
 */

import type { CollectionKind } from 'shared';
import {
    api_getSeasonArchives,
    api_getSeriesArchives,
    type CollectionArchivesData,
} from '../../api/collectionApi';

/** 失败原因三分类 (对应状态列的「退避中」原因) */
export type CollectionFailureKind = 'risk' | 'invalid' | 'network';

/** 失败原因的展示名 */
export const COLLECTION_FAILURE_LABELS: Record<
    CollectionFailureKind,
    string
> = {
    risk: '风控',
    invalid: '列表失效',
    network: '网络',
};

/** 带归类的拉取失败 */
export class CollectionFetchError extends Error {
    readonly kind: CollectionFailureKind;
    readonly code: number | null;

    constructor(
        kind: CollectionFailureKind,
        message: string,
        code: number | null = null,
    ) {
        super(message);
        this.name = 'CollectionFetchError';
        this.kind = kind;
        this.code = code;
    }

    /** 展示用: `列表失效: 视频列表已失效` */
    get label(): string {
        return `${COLLECTION_FAILURE_LABELS[this.kind]}: ${this.message}`;
    }
}

/** 风控类错误码: 签名校验失败 / 请求被拦截 / 禁止访问 */
const RISK_CODES = new Set([-352, -403, -412]);

/** 列表已失效 / 不存在 */
const INVALID_CODES = new Set([147002, -404, 8]);

/** 把上游 `code` 归到失败原因 */
function classifyCode(
    code: number,
    message: string,
): CollectionFailureKind {
    if (RISK_CODES.has(code)) return 'risk';
    if (INVALID_CODES.has(code)) return 'invalid';
    if (/失效|不存在|已删除/.test(message)) return 'invalid';
    return 'network';
}

/** axios 错误 → 可展示文案 */
function describeThrown(err: unknown): string {
    if (err instanceof CollectionFetchError) return err.message;
    if (err instanceof Error) {
        // axios 超时 / 断网的 message 足够说明问题
        return err.message || err.name;
    }
    return String(err);
}

/**
 * 拉取某个列表的首页
 *
 * @throws {CollectionFetchError} 请求失败、上游非 0、归属不符
 */
export async function fetchCollectionPage(
    mid: string,
    kind: CollectionKind,
    listId: string,
): Promise<CollectionArchivesData> {
    let response: Awaited<ReturnType<typeof api_getSeriesArchives>>;
    try {
        response =
            kind === 'series'
                ? await api_getSeriesArchives(mid, listId)
                : await api_getSeasonArchives(mid, listId);
    } catch (err) {
        throw new CollectionFetchError(
            'network',
            describeThrown(err),
        );
    }

    if (response.code !== 0 || !response.data) {
        const message =
            response.message || `上游返回 ${response.code}`;
        throw new CollectionFetchError(
            classifyCode(response.code, message),
            message,
            response.code,
        );
    }

    const info = response.data.info;
    // season_id 全局唯一且与 UP 无关, 撞号时上游照样 code 0
    if (info && info.mid !== mid) {
        throw new CollectionFetchError(
            'invalid',
            `列表归属不符 (归属 ${info.mid})`,
        );
    }

    return response.data;
}

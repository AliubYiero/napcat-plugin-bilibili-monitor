/**
 * 合集监听的写入核心
 *
 * 指令与 WebUI 共用这一份逻辑 (design D5/D15): 两边只负责把
 * `MonitorTargetResult[]` 翻译成各自的呈现, 不再各自实现校验顺序。
 *
 * 写入顺序固定 (design 的 add 流程): 解析参数 → 登录门 → 定类型与名称
 * → 上限 → 重复 → 建立静默基线 → 写记录。
 */

import type {
    AddCollectionMonitorRequest,
    CollectionKind,
    MonitorTargetInput,
    MonitorTargetResult,
    MonitorWriteCode,
} from 'shared';
import {
    api_getSeasonArchives,
    api_getSeriesArchives,
    api_getSeriesInfo,
    type CollectionListInfo,
} from '../../api/collectionApi';
import { api_getUserCard } from '../../api/getUserCard';
import { pluginState } from '../../core/state';
import {
    BiliCollectionMonitorStore,
    COLLECTION_KINDS,
    type CollectionIdentity,
} from '../../store/biliCollectionMonitorStore';
import { BiliCookieStore } from '../../store/biliCookieStore';
import {
    dedupeTargets,
    invalidResult,
    isMonitorUid,
    parseMonitorTarget,
    result,
} from '../monitorWriteService';
import { CollectionFetchError } from './fetchService';
import { collectionKey, forgetCollectionHealth } from './health';
import {
    getCollectionLimit,
    isCollectionLimitReached,
} from './limitService';
import { parseCollectionLink } from './linkParse';
import { BiliCollectionPollingService } from './pollingService';

/** 列表类型的中文名 */
export const COLLECTION_KIND_LABELS: Record<CollectionKind, string> =
    {
        series: '系列',
        season: '合集',
    };

/** 列表身份 + 名称 + 首轮基线 */
interface ResolvedList extends CollectionListInfo {
    baseline: { lastSeenBvid: string | null; lastSeenAt: number };
}

/** 探测阶段的失败 (带结果码, 直接映射给调用方) */
class CollectionResolveError extends Error {
    readonly code: MonitorWriteCode;

    constructor(message: string, code: MonitorWriteCode) {
        super(message);
        this.name = 'CollectionResolveError';
        this.code = code;
    }
}

/** 列表 id 是否合法 */
function isListId(value: unknown): value is string {
    return typeof value === 'string' && /^\d+$/.test(value);
}

/** 由总条数与首页首条算出静默基线 (design D23) */
function buildBaseline(
    total: number,
    firstBvid: string,
    firstPubdate: number,
): ResolvedList['baseline'] {
    if (total > 0 && firstBvid) {
        return { lastSeenBvid: firstBvid, lastSeenAt: firstPubdate };
    }
    // 空列表也要能绑定: 记成「已建立但为空」, 之后第一条就算新稿
    return { lastSeenBvid: '', lastSeenAt: 0 };
}

/** 把探测/请求异常翻译成结果码 */
function toFailure(error: unknown): CollectionResolveError {
    if (error instanceof CollectionResolveError) return error;
    if (error instanceof CollectionFetchError) {
        return new CollectionResolveError(
            error.label,
            error.kind === 'invalid' ? 'not_found' : 'failed',
        );
    }
    const message =
        error instanceof Error ? error.message : String(error);
    return new CollectionResolveError(
        `请求失败: ${message}`,
        'failed',
    );
}

/** 取系列: 元信息 (免签名) + 首页首条建基线 */
async function resolveSeries(
    mid: string,
    listId: string,
): Promise<ResolvedList> {
    const info = await api_getSeriesInfo(listId);
    if (info.code !== 0 || !info.data) {
        throw new CollectionResolveError(
            info.message || `未找到系列 ${listId}`,
            'not_found',
        );
    }
    const meta = info.data.info;
    if (meta.mid !== mid) {
        throw new CollectionResolveError(
            '该 UP 下没有这个列表',
            'not_found',
        );
    }

    const page = await api_getSeriesArchives(mid, listId, 1, 1);
    if (page.code !== 0 || !page.data) {
        throw new CollectionResolveError(
            page.message || `未找到系列 ${listId} 的稿件`,
            'not_found',
        );
    }
    const first = page.data.archives[0];
    return {
        ...meta,
        name: meta.name || `系列 ${listId}`,
        total: meta.total || page.data.total,
        baseline: buildBaseline(
            meta.total || page.data.total,
            first?.bvid ?? '',
            first?.pubdate ?? 0,
        ),
    };
}

/** 取合集: 一次请求同时拿到元信息与首页首条 (需签名) */
async function resolveSeason(
    mid: string,
    listId: string,
): Promise<ResolvedList> {
    const page = await api_getSeasonArchives(mid, listId, 1, 1);
    if (page.code !== 0 || !page.data) {
        throw new CollectionResolveError(
            page.message || `未找到合集 ${listId}`,
            'not_found',
        );
    }
    const info = page.data.info;
    if (!info) {
        throw new CollectionResolveError(
            `未找到合集 ${listId}`,
            'not_found',
        );
    }
    if (info.mid !== mid) {
        throw new CollectionResolveError(
            '该 UP 下没有这个列表',
            'not_found',
        );
    }
    const first = page.data.archives[0];
    return {
        ...info,
        name: info.name || `合集 ${listId}`,
        total: info.total || page.data.total,
        baseline: buildBaseline(
            info.total || page.data.total,
            first?.bvid ?? '',
            first?.pubdate ?? 0,
        ),
    };
}

/**
 * 定类型与名称
 *
 * 有 type 直查并校验归属; 无 type 先试免签名的系列, 再试签名的合集,
 * 都不匹配就回「该 UP 下没有这个列表」。探测依据写进日志, 便于排查
 * 撞号与失效 (design D13)。
 */
async function resolveList(
    mid: string,
    listId: string,
    kind: CollectionKind | null,
): Promise<ResolvedList> {
    if (kind === 'series') return resolveSeries(mid, listId);
    if (kind === 'season') return resolveSeason(mid, listId);

    try {
        const series = await resolveSeries(mid, listId);
        pluginState.logger.debug(
            `合集探测: ${listId} 命中系列 (x/series/series 归属 ${mid})`,
        );
        return series;
    } catch (error) {
        const failure = toFailure(error);
        // 归属不符/不存在都值得再试另一种类型, 但请求类失败直接上抛
        if (failure.code === 'failed') throw failure;
        pluginState.logger.debug(
            `合集探测: ${listId} 未命中系列 (${failure.message}), 改试合集`,
        );
    }

    try {
        const season = await resolveSeason(mid, listId);
        pluginState.logger.debug(
            `合集探测: ${listId} 命中合集 (seasons_archives_list 归属 ${mid})`,
        );
        return season;
    } catch (error) {
        const failure = toFailure(error);
        if (failure.code === 'failed') throw failure;
        pluginState.logger.debug(
            `合集探测: ${listId} 未命中合集 (${failure.message})`,
        );
        throw new CollectionResolveError(
            '该 UP 下没有这个列表',
            'not_found',
        );
    }
}

/**
 * 取 UP 的身份 (名字 + 头像)
 *
 * 加监听时抓一次并缓存进记录 (design D3)。已有记录抓过身份时直接复用,
 * 因此重复添加同一条监听不会再打接口 (票 User Story 7)。抓取失败记空串
 * 并告警, 绝不阻断添加 —— 头像只是卡片装饰。
 */
async function fetchCollectionIdentity(
    mid: string,
    kind: CollectionKind,
    listId: string,
): Promise<CollectionIdentity> {
    const existing = BiliCollectionMonitorStore.getInstance().find(
        mid,
        kind,
        listId,
    );
    if (existing?.avatar !== undefined) {
        return {
            uname: existing.uname ?? '',
            avatar: existing.avatar,
        };
    }

    try {
        const res = await api_getUserCard(mid);
        if (res.code === 0 && res.data) {
            return { uname: res.data.name, avatar: res.data.avatar };
        }
        pluginState.logger.warn(
            `(；′⌒\`) 获取 UP 用户卡片失败 (mid=${mid}, code=${res.code}): ${res.message ?? ''}`,
        );
    } catch (err) {
        pluginState.logger.warn(
            `(；′⌒\`) 获取 UP 用户卡片异常 (mid=${mid}):`,
            err,
        );
    }
    return { uname: '', avatar: '' };
}

/** 从请求里取出列表身份 (链接优先) */
function parseRequestIdentity(request: AddCollectionMonitorRequest): {
    mid: string;
    listId: string;
    kind: CollectionKind | null;
} | null {
    const link = String(request.link ?? '').trim();
    if (link) {
        const parsed = parseCollectionLink(link);
        if (!parsed) return null;
        return {
            mid: parsed.mid,
            listId: parsed.listId,
            kind: parsed.kind ?? request.kind ?? null,
        };
    }

    const mid = String(request.uid ?? '').trim();
    const listId = String(request.listId ?? '').trim();
    if (!isMonitorUid(mid) || !isListId(listId)) return null;
    return { mid, listId, kind: request.kind ?? null };
}

/**
 * 新增合集监听 (静默: 首次只建基线, 不推送历史稿件)
 */
export async function addCollectionMonitors(
    request: AddCollectionMonitorRequest,
): Promise<MonitorTargetResult[]> {
    const targets = dedupeTargets(
        (request.targets ?? [])
            .map(parseMonitorTarget)
            .filter(
                (target): target is MonitorTargetInput => !!target,
            ),
    );
    if (targets.length === 0) {
        return [invalidResult('请至少选择一个有效推送会话')];
    }

    const identity = parseRequestIdentity(request);
    if (!identity) {
        return [
            invalidResult(
                '请提供 UP 的系列/合集链接, 或数字形式的 UID 与列表 id',
            ),
        ];
    }
    const { mid, listId } = identity;

    // 强制登录: 两个端点都带 Cookie, 空手请求只会喂风控 (ADR 0018)
    const cookieStore = BiliCookieStore.getInstance();
    if (!cookieStore.has() || cookieStore.isExpired()) {
        return targets.map((target) =>
            result(
                target,
                false,
                '需要先登录 B 站 (指令 #bili user login)',
                'login_required',
            ),
        );
    }

    const store = BiliCollectionMonitorStore.getInstance();
    // 顺序固定: 上限 → 重复 → 取列表信息 (issue 04)
    // 前两步都能在本地判定, 不该为必然失败的请求去打上游
    const checkKinds = identity.kind
        ? [identity.kind]
        : COLLECTION_KINDS;
    const decisions = targets.map((target) => {
        const matchedKind = checkKinds.find((kind) =>
            store.has(mid, kind, listId, target),
        );
        if (matchedKind) {
            return {
                target,
                done: result(
                    target,
                    false,
                    `该${COLLECTION_KIND_LABELS[matchedKind]}已推送到这个会话`,
                    'duplicate',
                ) as MonitorTargetResult | null,
            };
        }
        const currentCount = store.listForTarget(target).length;
        const limit = getCollectionLimit(target);
        if (isCollectionLimitReached(target, currentCount)) {
            return {
                target,
                done: result(
                    target,
                    false,
                    `该会话的合集监听已达上限 (上限 ${limit}, 当前 ${currentCount} 条)`,
                    'limit_reached',
                ) as MonitorTargetResult | null,
            };
        }
        return { target, done: null as MonitorTargetResult | null };
    });

    const pending = decisions.filter((decision) => !decision.done);
    if (pending.length === 0) {
        return decisions.map(
            (decision) => decision.done as MonitorTargetResult,
        );
    }

    let resolved: ResolvedList;
    try {
        resolved = await resolveList(mid, listId, identity.kind);
    } catch (error) {
        const failure = toFailure(error);
        if (failure.code === 'failed') {
            pluginState.logger.error(
                `WebUI 新增合集监听失败 (${mid}/${listId}):`,
                error,
            );
        }
        return decisions.map(
            (decision) =>
                decision.done ??
                result(
                    decision.target,
                    false,
                    failure.message,
                    failure.code,
                ),
        );
    }

    // 与写记录同一事务: 先拿身份, 再逐目标落盘 (失败已收敛为空串)
    const upIdentity = await fetchCollectionIdentity(
        mid,
        resolved.kind,
        listId,
    );

    const kindLabel = COLLECTION_KIND_LABELS[resolved.kind];
    for (const decision of pending) {
        const { target } = decision;
        store.add(
            { mid, kind: resolved.kind, listId },
            resolved.name,
            target,
            resolved.baseline,
            upIdentity,
        );
        forgetCollectionHealth(
            collectionKey(mid, resolved.kind, listId),
        );
        pluginState.logger.info(
            `新增合集监听: ${mid}/${resolved.kind}/${listId} -> ${target.type}:${target.id}`,
        );
        decision.done = result(
            target,
            true,
            `已开始监听${kindLabel}「${resolved.name}」`,
        );
    }

    // 立刻检查一次: 刚建立基线不会推送内容, 只是让「最近检查」马上有值
    void BiliCollectionPollingService.getInstance().checkNow(
        mid,
        resolved.kind,
        listId,
    );

    return decisions.map(
        (decision) => decision.done as MonitorTargetResult,
    );
}

/**
 * 移除单个目标的合集监听
 *
 * 最后一条目标移除后整条记录消失, 之后不再请求该列表 (design D14)。
 */
export function removeCollectionMonitor(
    mid: string,
    kind: CollectionKind,
    listId: string,
    targetInput: MonitorTargetInput,
): MonitorTargetResult {
    const target = parseMonitorTarget(targetInput);
    if (!target) return invalidResult('无效的推送会话');
    if (!isMonitorUid(mid) || !isListId(listId)) {
        return result(target, false, '无效的列表', 'invalid');
    }

    const store = BiliCollectionMonitorStore.getInstance();
    if (!store.remove(mid, kind, listId, target)) {
        return result(
            target,
            false,
            '没有找到对应的合集监听',
            'not_found',
        );
    }
    if (!store.find(mid, kind, listId)) {
        forgetCollectionHealth(collectionKey(mid, kind, listId));
    }
    pluginState.logger.info(
        `移除合集监听: ${mid}/${kind}/${listId} -> ${target.type}:${target.id}`,
    );
    return result(target, true, '已取消合集监听');
}

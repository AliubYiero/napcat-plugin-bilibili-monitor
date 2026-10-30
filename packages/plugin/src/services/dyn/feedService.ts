/**
 * 关注流轮询 (动态监听 V2)
 *
 * 一轮的固定形态:
 * 1. `feed/all/update` 探测关注列表的更新数量 (空轮次几乎零成本)
 * 2. 有更新才 `feed/all` 取列表: 响应里的 `update_num` 表示前几条是新的
 * 3. 需要时按 offset 继续翻页 (单轮最多 5 页), 新动态可能跨页
 * 4. 分发:
 *    - 逐主播推送: 只推「监听列表里且不在全量订阅会话」的目标
 *    - 全量订阅: 把本轮的关注流动态推给所有开启的会话 (每会话上限 20 条)
 * 5. 推进基线
 *
 * 与逐主播模式的区别: 一条请求覆盖全部主播, 因此可以把检测频率提得很高。
 * 代价是筛选发生在本地 —— 关注列表里任何人的新动态都会先被拉下来。
 */

import {
    api_checkFeedUpdate,
    api_getFeedAll,
} from '../../api/getFeedAll';
import { pluginState } from '../../core/state';
import type { BiliDynamic } from '../../store/BiliDynamic.type';
import { BiliCookieStore } from '../../store/biliCookieStore';
import { BiliDynMonitorStore } from '../../store/biliDynMonitorStore';
import { healthSnapshot } from '../health/healthSnapshot';
import { sessionConfigService } from '../sessionConfigService';
import { getBiliAccountUid } from './followService';
import { type ParsedDyn, parseBiliDynamic } from './parserService';
import { buildDynMessage, pushDynToTargets } from './pushService';
import {
    addDynCachedIds,
    getDynCachedIds,
    getDynFeedBaseline,
    setDynFeedBaseline,
} from './runtimeService';

/** 单轮最多翻页数 (每页约 20 条, 远超正常更新量) */
const MAX_PAGES = 5;

/** 全量订阅每会话每轮最多推送条数 */
const MAX_ALL_PER_SESSION = 20;

/** 动态之间的推送间隔 (ms) */
const PUSH_INTERVAL_MS = 500;

/** 惰性获取监听存储 (避免模块加载期触达未初始化的 pluginState.ctx) */
let _dynStore: BiliDynMonitorStore | null = null;
function dynStore(): BiliDynMonitorStore {
    if (!_dynStore) {
        _dynStore = BiliDynMonitorStore.getInstance();
    }
    return _dynStore;
}

/** 睡眠工具 */
function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 关注流的一轮检查 (自捕获错误, 永不 reject)
 *
 * @param shouldAbort 轮询停止时的中断判据
 */
export async function runFollowFeedRound(
    shouldAbort: () => boolean = () => false,
): Promise<void> {
    const cookieStore = BiliCookieStore.getInstance();
    if (!cookieStore.has() || cookieStore.isExpired()) {
        healthSnapshot.setFeedError('B 站未登录或 Cookie 已失效');
        return;
    }

    const baseline = readBaseline();
    if (!baseline) {
        // 无基线: 这一轮只负责建立基线, 不推送 (避免把历史动态当新动态)
        await seedBaseline();
        return;
    }

    // 基线在存储里 (跨重启保留), 但健康快照是内存态:
    // 读到基线即视为就绪, 否则状态页会一直显示「对账中」
    healthSnapshot.setFeedBaselineReady(true);

    try {
        healthSnapshot.beginFeedCheck();
        const probe = await api_checkFeedUpdate(baseline);
        if (probe.code !== 0) {
            handleApiError(
                probe.code,
                probe.message,
                '探测关注流更新',
            );
            return;
        }
        const updateNum = probe.data?.update_num ?? 0;
        healthSnapshot.setFeedUpdateNum(updateNum);
        if (updateNum <= 0) {
            healthSnapshot.addFeedPush(0, 0);
            return;
        }

        const { items, dropped, nextBaseline } = await fetchNewItems(
            baseline,
            updateNum,
            shouldAbort,
        );
        if (items.length === 0) {
            // 探测说有更新但没拿到内容 (多半是更新被撤回): 推进基线避免反复空转
            saveBaseline(nextBaseline ?? baseline, updateNum);
            healthSnapshot.addFeedPush(0, dropped);
            return;
        }

        const pushed = await distribute(items, shouldAbort);
        saveBaseline(nextBaseline ?? baseline, updateNum);
        healthSnapshot.addFeedPush(pushed, dropped);
        if (dropped > 0) {
            pluginState.logger.warn(
                `关注流单轮更新超过 ${MAX_PAGES} 页上限, 已推进基线并丢弃 ${dropped} 条 (落后优于丢失)`,
            );
        }
    } catch (error) {
        healthSnapshot.setFeedError(error);
        pluginState.logger.error('关注流轮询出错:', error);
    }
}

/** 读取当前账号的基线 (换号后视为无基线) */
function readBaseline(): string | null {
    const feed = getDynFeedBaseline();
    if (!feed) return null;
    const ownerUid = getBiliAccountUid();
    if (!ownerUid || feed.ownerUid !== ownerUid) return null;
    return feed.baseline;
}

/** 落一次基线 */
function saveBaseline(baseline: string, updateNum: number): void {
    setDynFeedBaseline({
        ownerUid: getBiliAccountUid(),
        baseline,
        updateNum,
        checkedAt: Date.now(),
    });
    healthSnapshot.setFeedBaselineReady(true);
}

/** 取一次列表并建立基线 (首次进入关注流模式 / 基线丢失时) */
async function seedBaseline(): Promise<void> {
    try {
        const resp = await api_getFeedAll({});
        if (resp.code !== 0) {
            handleApiError(resp.code, resp.message, '建立关注流基线');
            return;
        }
        const baseline = resp.data?.update_baseline;
        if (!baseline) {
            healthSnapshot.setFeedError(
                '关注流未返回 update_baseline',
            );
            return;
        }
        saveBaseline(baseline, 0);
        pluginState.logger.info(
            '关注流基线已建立, 本轮静默 (不推送历史动态)',
        );
    } catch (error) {
        healthSnapshot.setFeedError(error);
        pluginState.logger.error('建立关注流基线出错:', error);
    }
}

/** 本轮到的新动态 */
interface FetchedItems {
    /** 由旧到新的新动态 */
    items: BiliDynamic[];
    /** 因翻页上限被丢弃的条数 */
    dropped: number;
    /** 下一次要用的基线 (第一页返回值) */
    nextBaseline: string | null;
}

/**
 * 按 `update_num` 取回本轮的新动态 (必要时翻页)
 *
 * `feed/all` 带基线时的语义: 前 `update_num` 条是新的, 更旧的是历史。
 * 若更新量超过一页, `update_num` 会大于首页条数, 此时必须继续翻页,
 * 否则「监听的主播恰好更新在第二页」就会被漏掉。
 */
async function fetchNewItems(
    baseline: string,
    updateNum: number,
    shouldAbort: () => boolean,
): Promise<FetchedItems> {
    const collected: BiliDynamic[] = [];
    let nextBaseline: string | null = null;
    let offset: string | undefined;
    let hasMore = true;
    let pages = 0;
    let totalNew = updateNum;

    while (
        pages < MAX_PAGES &&
        hasMore &&
        collected.length < totalNew
    ) {
        if (shouldAbort()) break;
        const resp = await api_getFeedAll({
            updateBaseline: baseline,
            offset,
        });
        if (resp.code !== 0) {
            handleApiError(resp.code, resp.message, '获取关注流动态');
            break;
        }
        pages += 1;
        nextBaseline ??= resp.data?.update_baseline ?? null;
        // 首页的 update_num 才是权威值 (后续页为 0)
        if (
            pages === 1 &&
            typeof resp.data?.update_num === 'number'
        ) {
            totalNew = resp.data.update_num;
        }
        const items = resp.data?.items ?? [];
        collected.push(...items);
        hasMore = resp.data?.has_more === true;
        offset = resp.data?.offset;
        if (!offset) break;
    }

    const fresh = collected.slice(0, totalNew);
    const dropped = Math.max(0, totalNew - fresh.length);
    return {
        items: fresh
            .slice()
            .sort(
                (a, b) =>
                    Number(a.modules.module_author?.pub_ts ?? 0) -
                    Number(b.modules.module_author?.pub_ts ?? 0),
            ),
        dropped,
        nextBaseline,
    };
}

/**
 * 分发本轮新动态
 *
 * @returns 实际推送的条数 (跨会话累计)
 */
async function distribute(
    items: BiliDynamic[],
    shouldAbort: () => boolean,
): Promise<number> {
    const monitors = dynStore().get();
    const monitorByUid = new Map(monitors.map((m) => [m.uid, m]));
    let pushed = 0;

    // 逐主播推送: 只处理监听列表里的作者, 且跳过开了全量订阅的会话
    for (const item of items) {
        if (shouldAbort()) break;
        const uid = String(item.modules.module_author?.mid ?? '');
        if (!uid) continue;
        const monitor = monitorByUid.get(uid);
        if (!monitor) continue;

        // 增量缓存: 只记监听池的 id, 同时在本地再挡一次重复 (基线抖动时的保险)
        const known = getDynCachedIds(uid);
        addDynCachedIds(uid, [item.id_str]);
        if (known.includes(item.id_str)) continue;

        const targets = monitor.to.filter(
            (toInfo) =>
                !sessionConfigService.isDynAllEnabled(
                    toInfo.id,
                    toInfo.type,
                ),
        );
        if (targets.length === 0) continue;

        const parsed = parseBiliDynamic(item);
        if (isShell(parsed)) continue;
        await pushDynToTargets(parsed, uid, targets, item);
        pushed += 1;
        await sleep(PUSH_INTERVAL_MS);
    }

    pushed += await pushAllSessions(items, shouldAbort);
    return pushed;
}

/**
 * 全量订阅: 把本轮关注流动态推给所有开启的会话
 *
 * 每会话上限 20 条: 只推最新的一批, 更早的直接丢弃 (用户要看的是现在)。
 * 会话被禁用 (`enabled === false`) 时不推 —— 这是「启用开关只门控指令」
 * 的唯一例外, 理由见 CONTEXT.md 的「全量动态订阅」。
 */
async function pushAllSessions(
    items: BiliDynamic[],
    shouldAbort: () => boolean,
): Promise<number> {
    const sessions = sessionConfigService
        .listDynAllSessions()
        .filter((session) =>
            sessionConfigService.isSessionEnabled(
                session.id,
                session.type,
            ),
        );
    if (sessions.length === 0) return 0;

    const recent = items.slice(-MAX_ALL_PER_SESSION);
    const droppedByCap = items.length - recent.length;
    if (droppedByCap > 0) {
        pluginState.logger.warn(
            `全量订阅单轮 ${items.length} 条超过每会话上限 ${MAX_ALL_PER_SESSION}, 仅推最新 ${recent.length} 条`,
        );
    }

    let pushed = 0;
    for (const session of sessions) {
        for (const item of recent) {
            if (shouldAbort()) return pushed;
            const parsed = parseBiliDynamic(item);
            if (isShell(parsed)) continue;
            const uid = String(item.modules.module_author?.mid ?? '');
            await pushDynToTargets(parsed, uid, [session], item);
            pushed += 1;
            await sleep(PUSH_INTERVAL_MS);
        }
    }
    return pushed;
}

/** 空壳动态: 无文本、无图片、无载体卡, 推出去只是一条空白消息 */
function isShell(parsed: ParsedDyn): boolean {
    return buildDynMessage(parsed) === null;
}

/** 统一处理关注流接口的失败 (含 Cookie 失效) */
function handleApiError(
    code: number,
    message: string | undefined,
    action: string,
): void {
    if (code === -101 || code === -352) {
        healthSnapshot.setFeedError('B 站登录 Cookie 已失效');
        void BiliCookieStore.getInstance().markExpired();
        pluginState.logger.warn(`${action}失败: Cookie 已失效`);
        return;
    }
    const text = `B 站返回 ${code}${message ? `: ${message}` : ''}`;
    healthSnapshot.setFeedError(text);
    pluginState.logger.warn(`${action}失败: ${text}`);
}

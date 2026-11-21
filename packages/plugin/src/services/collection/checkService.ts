/**
 * 单条合集监听的检查与推送
 *
 * 一轮: 拉首页 → 纯函数选新稿 → 逐条推送 (旧 → 新, 条间 500ms) → 落基线。
 * 基线在推送**之后**落盘: 中途崩溃或发送失败时宁可下一轮重推 (同进程内有
 * 共享去重表兜底), 也不要把没送出去的稿件永久吞掉。
 * 失败直接抛出, 由调用方记健康状态。
 */

import { api_getUserCard } from '../../api/getUserCard';
import { pluginState } from '../../core/state';
import {
    type BiliCollectionMonitor,
    BiliCollectionMonitorStore,
    type CollectionIdentity,
} from '../../store/biliCollectionMonitorStore';
import { sleep } from '../../utils/sleep';
import { DYN_PUSH_INTERVAL_MS } from '../dyn/pushPacing';
import { fetchCollectionPage } from './fetchService';
import { collectionKey } from './health';
import { pushArchiveToTargets } from './pushService';
import { selectNewArchives } from './selection';
import { resolveCollectionIdentity } from './uname';

/**
 * 存量记录补抓 UP 身份 (design D4)
 *
 * 只在 `uname` 键缺失 (旧版本写的记录) 时抓一次, 抓到什么就写回什么 ——
 * 空串同样落盘, 表示「抓过但没拿到」, 之后不再重试 (design D2 的三态)。
 * 抓取失败也不抛错: 身份只是展示用, 不该拖垮检查轮。
 */
async function backfillIdentity(
    monitor: BiliCollectionMonitor,
): Promise<void> {
    if (monitor.uname !== undefined) return;

    let identity: CollectionIdentity = { uname: '', avatar: '' };
    try {
        const res = await api_getUserCard(monitor.mid);
        if (res.code === 0 && res.data) {
            identity = {
                uname: res.data.name,
                avatar: res.data.avatar,
            };
        } else {
            pluginState.logger.warn(
                `(；′⌒\`) 补抓 UP 用户卡片失败 (mid=${monitor.mid}, code=${res.code}): ${res.message ?? ''}`,
            );
        }
    } catch (err) {
        pluginState.logger.warn(
            `(；′⌒\`) 补抓 UP 用户卡片异常 (mid=${monitor.mid}):`,
            err,
        );
    }

    BiliCollectionMonitorStore.getInstance().updateIdentity(
        {
            mid: monitor.mid,
            kind: monitor.kind,
            listId: monitor.listId,
        },
        identity,
    );
}

/**
 * 检查一条记录并按需推送
 *
 * @returns 本轮推送的稿件数
 */
export async function checkCollectionRecord(
    monitor: BiliCollectionMonitor,
    shouldAbort: () => boolean = () => false,
): Promise<number> {
    // 存量记录在这一轮把缺失的身份补上, 再继续常规检查
    await backfillIdentity(monitor);

    const { mid, kind, listId } = monitor;
    const data = await fetchCollectionPage(mid, kind, listId);

    const selection = selectNewArchives(data.archives, {
        lastSeenBvid: monitor.lastSeenBvid,
        lastSeenAt: monitor.lastSeenAt,
    });

    if (selection.fresh.length === 0) {
        saveBaseline(mid, kind, listId, selection.baseline, monitor);
        return 0;
    }

    const { uname, avatar } = resolveCollectionIdentity(monitor);
    const key = collectionKey(mid, kind, listId);
    pluginState.logger.info(
        `合集 ${key} 发现 ${selection.fresh.length} 条新稿件, 开始推送`,
    );

    let pushed = 0;
    let lastPushed = -1;
    for (let index = 0; index < selection.fresh.length; index += 1) {
        if (shouldAbort()) break;
        const archive = selection.fresh[index];
        try {
            pushed += await pushArchiveToTargets(
                archive,
                uname,
                mid,
                avatar,
                monitor.to,
            );
            lastPushed = index;
        } catch (err) {
            // 单条发送失败不影响同批其它稿件
            pluginState.logger.error(
                `推送合集稿件 ${archive.bvid} 失败:`,
                err,
            );
        }
        const isLast = index === selection.fresh.length - 1;
        if (!isLast) await sleep(DYN_PUSH_INTERVAL_MS);
    }

    // 中途被中止: 基线只推进到已处理的最后一条, 剩下的下一轮继续
    if (lastPushed >= 0 && lastPushed < selection.fresh.length - 1) {
        const lastArchive = selection.fresh[lastPushed];
        saveBaseline(
            mid,
            kind,
            listId,
            {
                lastSeenBvid: lastArchive.bvid,
                lastSeenAt: lastArchive.pubdate,
            },
            monitor,
        );
    } else {
        saveBaseline(mid, kind, listId, selection.baseline, monitor);
    }

    return pushed;
}

/** 基线有变化才落盘 (store 内部也会比对, 这里省一次 IO 判定) */
function saveBaseline(
    mid: string,
    kind: BiliCollectionMonitor['kind'],
    listId: string,
    baseline: {
        lastSeenBvid: string | null;
        lastSeenAt: number;
    },
    monitor: BiliCollectionMonitor,
): void {
    if (
        baseline.lastSeenBvid === monitor.lastSeenBvid &&
        baseline.lastSeenAt === monitor.lastSeenAt
    ) {
        return;
    }
    BiliCollectionMonitorStore.getInstance().updateBaseline(
        { mid, kind, listId },
        baseline,
    );
}

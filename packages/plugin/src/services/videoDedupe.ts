/**
 * 视频去重表 (内存级, 跨域共享)
 *
 * 动态推送与合集推送共享同一张表: 同一条稿件可能既是动态又出现在合集
 * 首页, 同一会话里只能出现一次。重启即丢, 代价只是多推一条 (design D11)。
 *
 * 分组键是**会话键**而不是 UP 的 uid (design D17): 一个会话收到某条稿件
 * 不影响另一个会话照常收到。键的唯一构造点是 {@link sessionKeyOf},
 * 两侧共用, 防止拼法漂移。
 *
 * 旧实现按 UP 的 uid 分组时还有一处隐患: 合集类动态 (ugc_season) 的
 * `module_author.mid` 实际是稿件 aid 而不是 UP 的 mid, 动态侧记在 aid 下、
 * 合集侧查在真实 mid 下, 两侧的键永远撞不上, 去重等于失效。改成会话键后
 * 两侧才真正共享同一组记录。
 *
 * 组内 FIFO 上限 `VIDEO_DEDUPE_MAX` 条 —— 首页一次只有一页,
 * 记住最近这么多条已足够覆盖两侧的时间差。
 */

import type { SessionType } from 'shared';
import { sessionRefKey } from 'shared';

/** 每个会话记住的稿件条数上限 */
export const VIDEO_DEDUPE_MAX = 100;

const pushedVideos = new Map<string, Set<string>>();

/**
 * 构造会话键 (形如 `group:123` / `private:456`)
 *
 * 动态侧与合集侧共用这一个构造点: 拼法一旦漂移, 两侧就会互相看不见,
 * 同一会话会收到两条同稿件。
 */
export function sessionKeyOf(type: SessionType, id: string): string {
    if (!type || !id) return '';
    return sessionRefKey({ type, id });
}

/** 该会话的这张稿件是否已经推过 */
export function hasVideoPushed(
    sessionKey: string,
    bvid: string,
): boolean {
    if (!sessionKey || !bvid) return false;
    return pushedVideos.get(sessionKey)?.has(bvid) ?? false;
}

/** 记住该会话已推送的稿件 (同 bvid 重复调用幂等) */
export function rememberVideoPushed(
    sessionKey: string,
    bvid: string,
): void {
    if (!sessionKey || !bvid) return;
    let group = pushedVideos.get(sessionKey);
    if (!group) {
        group = new Set<string>();
        pushedVideos.set(sessionKey, group);
    }
    group.add(bvid);
    // Set 按插入顺序迭代, 超限就丢最早的那条
    while (group.size > VIDEO_DEDUPE_MAX) {
        const oldest = group.values().next().value;
        if (oldest === undefined) break;
        group.delete(oldest);
    }
}

/** 从任意 B 站链接里取 bvid (取不到返回 '') */
export function extractBvid(url: string | null | undefined): string {
    if (!url) return '';
    const matched = /BV[0-9A-Za-z]{10}/.exec(url);
    return matched?.[0] ?? '';
}

/** 清空去重表 (测试与重载用) */
export function resetVideoDedupe(): void {
    pushedVideos.clear();
}

/**
 * 视频去重表 (内存级, 跨域共享)
 *
 * 动态推送与合集推送共享同一张表: 同一条稿件可能既是动态又出现在合集
 * 首页, 谁先推都行, 但不能推两遍。重启即丢, 代价只是多推一条 (design D11)。
 *
 * 按 UP 分组, 组内 FIFO 上限 `VIDEO_DEDUPE_MAX` 条 —— 首页一次只有一页,
 * 记住最近这么多条已足够覆盖两侧的时间差。
 */

/** 每个 UP 记住的稿件条数上限 */
export const VIDEO_DEDUPE_MAX = 100;

const pushedVideos = new Map<string, Set<string>>();

/** 该 UP 的这张稿件是否已经推过 */
export function hasVideoPushed(uid: string, bvid: string): boolean {
    if (!uid || !bvid) return false;
    return pushedVideos.get(uid)?.has(bvid) ?? false;
}

/** 记住已推送的稿件 (同 bvid 重复调用幂等) */
export function rememberVideoPushed(uid: string, bvid: string): void {
    if (!uid || !bvid) return;
    let group = pushedVideos.get(uid);
    if (!group) {
        group = new Set<string>();
        pushedVideos.set(uid, group);
    }
    group.add(bvid);
    // Set 按插入顺序迭代, 超限就丢最早的那条
    while (group.size > VIDEO_DEDUPE_MAX) {
        const oldest = group.values().next().value;
        if (oldest === undefined) break;
        group.delete(oldest);
    }
}

/**
 * 判定并登记: 未推过返回 true 并记下, 推过返回 false
 *
 * 单次调用即完成「查 + 记」, 避免调用方漏记。
 */
export function claimVideoPush(uid: string, bvid: string): boolean {
    if (!uid || !bvid) return false;
    if (hasVideoPushed(uid, bvid)) return false;
    rememberVideoPushed(uid, bvid);
    return true;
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

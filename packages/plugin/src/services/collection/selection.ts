/**
 * 新稿件判定 (纯函数)
 *
 * 基线三态 (见 GLOSSARY.md「监听基线」):
 * - `null`: 还没建过基线, 本轮静默吸收首页, 一条都不推
 * - `''`: 基线已建立但当时列表是空的, 首页所有稿件都算新
 * - 有值: 该 bvid 出现在首页时, 它之前的稿件都算新;
 *   找不到它时 (被删/被移出列表) 用发布时间兜底
 */

import type { CollectionArchive } from '../../api/collectionApi';

/** 监听基线 */
export interface ArchiveBaseline {
    /** `null` 未建立 / `''` 已建立但为空 / 有值 正常比对 */
    lastSeenBvid: string | null;
    /** 最近一次见到的稿件发布时间 (秒); 仅在 bvid 找不到时兜底 */
    lastSeenAt: number;
}

/** 一轮选择的结果 */
export interface ArchiveSelection {
    /** 需要推送的稿件, 从旧到新 */
    fresh: CollectionArchive[];
    /** 本轮结束后的基线 */
    baseline: ArchiveBaseline;
}

/** 首页为空时基线保持不变 (没有新信息, 不能把已知 bvid 丢掉) */
function keepBaseline(baseline: ArchiveBaseline): ArchiveBaseline {
    return { ...baseline };
}

/**
 * 从首页里挑出新稿件
 *
 * @param archives 首页稿件 (上游倒序: 最新在前)
 * @param baseline 当前基线
 */
export function selectNewArchives(
    archives: CollectionArchive[],
    baseline: ArchiveBaseline,
): ArchiveSelection {
    const newest = archives[0] ?? null;

    // 未建立基线: 静默吸收首页
    if (baseline.lastSeenBvid === null) {
        return {
            fresh: [],
            baseline: newest
                ? {
                      lastSeenBvid: newest.bvid,
                      lastSeenAt: newest.pubdate,
                  }
                : { lastSeenBvid: '', lastSeenAt: 0 },
        };
    }

    // 空列表基线: 首页全部算新
    if (baseline.lastSeenBvid === '') {
        if (!newest) {
            return { fresh: [], baseline: keepBaseline(baseline) };
        }
        return {
            fresh: [...archives].reverse(),
            baseline: {
                lastSeenBvid: newest.bvid,
                lastSeenAt: newest.pubdate,
            },
        };
    }

    if (!newest) {
        return { fresh: [], baseline: keepBaseline(baseline) };
    }

    const seenIndex = archives.findIndex(
        (archive) => archive.bvid === baseline.lastSeenBvid,
    );
    const fresh =
        seenIndex >= 0
            ? archives.slice(0, seenIndex)
            : archives.filter(
                  (archive) => archive.pubdate > baseline.lastSeenAt,
              );

    return {
        fresh: fresh.reverse(),
        baseline: {
            lastSeenBvid: newest.bvid,
            lastSeenAt: newest.pubdate,
        },
    };
}

/**
 * 合集稿件的文本折叠 (纯函数)
 *
 * 卡片走 `buildArchiveCardModel`, 纯文本回退只吃稿件字段,
 * 因此单独一组构造器, 不伪造动态实体。
 */

import type { CollectionArchive } from '../../api/collectionApi';
import { formatTime } from '../../utils/format';
import type { ArchiveCardInput } from '../dyn/dynCardModel';

/** 稿件页链接 */
export function archiveUrl(bvid: string): string {
    return bvid ? `https://www.bilibili.com/video/${bvid}` : '';
}

/**
 * 封面右下角时长文案
 *
 * B 站封面的写法: 不足 1 小时用 `M:SS`, 否则 `H:MM:SS`。
 */
export function formatCoverDuration(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds <= 0) return '';
    const total = Math.floor(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** 播放量文案 (与卡片数据行一致, 直接给数字) */
function viewText(view: number): string {
    return Number.isFinite(view) && view >= 0 ? String(view) : '';
}

/**
 * 纯文本回退消息
 *
 * @param archive 稿件
 * @param uname UP 名 (空串时用 mid 兜底)
 * @param mid UP 的 uid
 */
export function buildArchiveMessageText(
    archive: CollectionArchive,
    uname: string,
    mid: string,
): string {
    const author = uname || mid;
    const lines: string[] = [
        `${formatTime(archive.pubdate * 1000)} 「${author}」 投稿了视频`,
    ];
    if (archive.title) lines.push(`标题: ${archive.title}`);
    const duration = formatCoverDuration(archive.durationSeconds);
    if (duration) lines.push(`时长: ${duration}`);
    const views = viewText(archive.view);
    if (views) lines.push(`播放: ${views}`);
    const url = archiveUrl(archive.bvid);
    if (url) lines.push(`链接: ${url}`);
    return lines.join('\n');
}

/**
 * 稿件 + UP 身份 → 卡片输入
 *
 * 卡片作者位放 UP 名与头像 (不标列表名), 见 design D20。
 */
export function toArchiveCardInput(
    archive: CollectionArchive,
    uname: string,
    mid: string,
    avatar: string,
): ArchiveCardInput {
    return {
        bvid: archive.bvid,
        title: archive.title,
        cover: archive.cover,
        durationText: formatCoverDuration(archive.durationSeconds),
        pubdate: archive.pubdate,
        view: archive.view,
        danmaku: archive.danmaku,
        uname,
        mid,
        avatar,
    };
}

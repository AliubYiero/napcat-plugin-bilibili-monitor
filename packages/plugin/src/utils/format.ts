/**
 * 文本格式化工具
 * 供消息渲染 (纯文本回退 / 卡片图片) 共用
 */

/** 格式化时间: YYYY/MM/DD HH:mm:ss */
export function formatTime(timestamp: number): string {
    const d = new Date(timestamp);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 格式化时长: HH:MM:SS */
export function formatDuration(seconds: number): string {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

/**
 * 复合分区文本: 父 - 子
 * 任一侧为空时只显示另一侧;两侧相同只显示子;都为空显示"未知分区"
 */
export function formatArea(parent?: string, area?: string): string {
    const parentName = parent?.trim() || '';
    const areaName = area?.trim() || '';
    if (!parentName && !areaName) return '未知分区';
    if (!parentName || !areaName || parentName === areaName)
        return areaName || parentName;
    return `${parentName} - ${areaName}`;
}

/** 直播间链接 */
export function roomUrl(roomId?: number): string {
    return roomId ? `https://live.bilibili.com/${roomId}` : '';
}

/** 作者标识: 上游作者字段里与本函数相关的两支 */
export interface AuthorIdentity {
    name?: string;
    mid?: number | string;
}

/**
 * 作者显示名: 名字缺失时回退到作者 id
 *
 * 与合集侧的「名字或 mid」同一口径 (design D20): 上游没给名字时至少留下
 * 可定位的标识。两个字段都缺失时返回空串, 不发明「未知 UP」这类无信息
 * 文案。纯文本回退 (parserService) 与卡片 (dynCardModel) 共用本函数,
 * 保证两条渲染路径给出同一个名字。
 */
export function resolveAuthorName(
    author?: AuthorIdentity | null,
): string {
    const name = author?.name ?? '';
    if (name) return name;
    const mid = author?.mid;
    // 0 与空串都视为缺失: B 站真实 uid 恒为正整数
    if (
        mid === undefined ||
        mid === null ||
        mid === 0 ||
        mid === ''
    ) {
        return '';
    }
    return String(mid);
}

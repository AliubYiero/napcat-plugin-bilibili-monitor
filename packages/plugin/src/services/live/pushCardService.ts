/**
 * 直播推送卡片服务
 *
 * 职责：
 * 1. 从变化事件与房间存储收集卡片所需数据
 * 2. 生成卡片 HTML + CSS 片段（宽度由 CSS 自适应：最小 700px，上限 1000px）
 * 3. 经浏览器渲染插件把片段截图为图片
 * 4. 组装三段式消息 [文本, 图片, 链接]；任何环节失败返回 null，
 *    由调用方回退到纯文本推送
 */

import type {
    OB11MessageDataType,
    OB11PostSendMsg,
} from 'napcat-types/napcat-onebot';
import { pluginState } from '../../core/state';
import type {
    BiliLiveRoomInfo,
    BiliLiveRoomStore,
    ChangeEvent,
    ChangeType,
} from '../../store/biliLiveRoomStore';
import {
    formatArea,
    formatDuration,
    formatTime,
    roomUrl,
} from '../../utils/format';
import {
    FRAGMENT_RENDER_TIMEOUT_MS,
    type FragmentMarkup,
    fragmentRenderService,
    RENDER_FONT_FAMILY,
} from '../fragmentRenderService';
import { calcAverageOnline } from './onlineSnapshotsService';

/** 平均同接数剪切窗口（秒）：剪掉开播后前 5 分钟的预热期 */
const ONLINE_TRIM_START_SEC = 5 * 60;

/** 平均同接数尾部剪切窗口（秒）：下播全程平均去掉最后 3 分钟 */
const ONLINE_TRIM_END_SEC = 3 * 60;

/** 直播事件类型（与渲染插件约定的枚举） */
const LiveType = {
    START_LIVE: 0,
    STOP_LIVE: 1,
    CHANGE_LIVE_PARTITION: 2,
    CHANGE_LIVE_TITLE: 3,
    RESTART_LIVE: 4,
} as const;

/** 卡片最小宽度 */
const CARD_MIN_WIDTH = 700;
/** 卡片最大宽度 */
const CARD_MAX_WIDTH = 1000;
/** 卡片固定高度 */
const CARD_HEIGHT = 218;
/** 卡片外框宽度 */
const CARD_BORDER_WIDTH = 1;
/** 标题字体大小 */
const TITLE_FONT_SIZE = 15;

/**
 * 渲染视口
 *
 * 卡片的 `width:fit-content` 以视口宽度为上限，视口若窄于卡片上限，
 * 长标题会被提前省略成短卡片；故视口必须比卡片最大宽度更宽。
 * 高度留出余量，避免卡片在视口底边被裁。
 *
 * 导出一份供生图脚本 (`pnpm render:preview`) 复用，保证预览与线上同一视口。
 */
export const CARD_RENDER_VIEWPORT = {
    width: CARD_MAX_WIDTH + 100,
    height: CARD_HEIGHT + 80,
} as const;

/**
 * 宽度布局说明（与 SVG 版版式一一对应）：
 * 左外距 16、头像 48、间距 16、右外距 32，外框 1px；
 * 内容卡片左缘自此起算，封面固定 236 宽，内容区左右内边距各 16。
 * 卡片宽度 = 左侧固定段 (16+48+16+32+2+236) + 标题宽 + 32，
 * 即标题可用宽 = cardWidth - 380；CSS 版把这条等式交给
 * `width:fit-content` + `max-width` 自适应，长标题由标题行的
 * `text-overflow:ellipsis` 截断。
 */

/** 卡片渲染配置（也是卡片标记的入参，供生图脚本构造样本） */
export interface CardConfig {
    roomId: number;
    cover: string;
    avatar: string;
    upName: string;
    /** 开播时间 */
    liveTime: string;
    /** 事件发生时间 */
    time: string;
    type: number;
    title: string;
    partition: string;
    liveDuration: string;
    /** 推送时是否正在直播 */
    isLive: boolean;
    /** 平均同接数（null 不显示） */
    averageOnline: number | null;
}

/**
 * 解算推送里显示的 UP 名（第一行文本与卡片共用同一条链路）
 *
 * 回退链: 最新快照 → 变更前快照 → 兜底名（监听记录里的名字）→ uid。
 * 逐级 trim, 空串视为缺失; 以 uid 收尾保证永不出现空的引号对。
 * 两处渲染共用本函数, 避免各自拼链导致卡片与第一行文本不一致。
 */
export function resolveLiveDisplayName(
    event: ChangeEvent,
    latest: BiliLiveRoomInfo | undefined,
    old: BiliLiveRoomInfo | undefined,
    fallbackUname?: string,
): string {
    const candidates = [latest?.uname, old?.uname, fallbackUname];
    for (const candidate of candidates) {
        const name = (candidate ?? '').trim();
        if (name) return name;
    }
    return event.uid;
}

/**
 * 构建推送消息：优先返回三段式 [文本, 图片, 链接]，
 * 数据不足、渲染失败或异常时返回 null，由调用方回退纯文本。
 * @param fallbackUname 兜底 UP 名（监听记录里的名字）
 */
export async function buildPushCardMessage(
    event: ChangeEvent,
    roomStore: BiliLiveRoomStore,
    fallbackUname?: string,
): Promise<OB11PostSendMsg['message'] | null> {
    try {
        const latest = roomStore.get(event.uid);
        const old = event.oldRoomInfo;
        if (!latest && !old) return null;

        const type = mapChangeType(event.type);
        if (type === null) return null;

        // 第一行文本与链接（数据源与纯文本回退一致）
        const time = formatTime(Date.now());
        const firstLine = renderFirstLine(
            event,
            time,
            latest,
            old,
            fallbackUname,
        );
        if (!firstLine) return null;

        const nowSec = Math.floor(Date.now() / 1000);
        const config = collectCardConfig(
            event,
            type,
            latest,
            old,
            nowSec,
            time,
            roomStore,
            fallbackUname,
        );

        // 渲染卡片片段为图片（宽度由 CSS 自适应，长标题由省略号截断）
        const result = await fragmentRenderService.renderFragment(
            buildCardMarkup(config),
            {
                width: CARD_RENDER_VIEWPORT.width,
                height: CARD_RENDER_VIEWPORT.height,
                timeoutMs: FRAGMENT_RENDER_TIMEOUT_MS,
            },
        );
        if (!result.success || !result.imageBase64) {
            pluginState.logger.debug(
                `卡片渲染失败, 回退纯文本: ${result.message ?? '未知原因'}`,
            );
            return null;
        }

        // 组装三段式消息：第一行文本 / 纯链接/ 图片
        return [
            {
                type: 'text' as OB11MessageDataType.text,
                data: {
                    text: `${firstLine}\n${roomUrl(config.roomId)}`,
                },
            },
            {
                type: 'image' as OB11MessageDataType.image,
                data: { file: `base64://${result.imageBase64}` },
            },
        ];
    } catch (err) {
        pluginState.logger.debug(
            '生成推送卡片出错, 回退纯文本:',
            err,
        );
        return null;
    }
}

/**
 * 构建推送消息：优先渲染卡片图片，渲染失败时回退纯文本。
 * 供轮询推送与 add 立即推送等场景复用。
 */
export async function buildChangeMessage(
    event: ChangeEvent,
    roomStore: BiliLiveRoomStore,
    fallbackUname?: string,
): Promise<OB11PostSendMsg['message'] | null> {
    const imageMessage = await buildPushCardMessage(
        event,
        roomStore,
        fallbackUname,
    );
    return (
        imageMessage ??
        renderTextMessage(event, roomStore, fallbackUname)
    );
}

/**
 * 渲染推送消息第一行（事件描述），无法渲染时返回 null
 * @param fallbackUname 兜底 UP 名, 与卡片配置共用 resolveLiveDisplayName
 */
export function renderFirstLine(
    event: ChangeEvent,
    time: string,
    latest: BiliLiveRoomInfo | undefined,
    old: BiliLiveRoomInfo | undefined,
    fallbackUname?: string,
): string | null {
    const uname = resolveLiveDisplayName(
        event,
        latest,
        old,
        fallbackUname,
    );
    switch (event.type) {
        case 'start_stream':
            // 开播事件显示开播时间而非事件发生时间
            return latest
                ? latest.live_time > 0
                    ? `[${formatTime(latest.live_time * 1000)}] 「${uname}」 开始了直播 「${latest.title}」`
                    : `[${time}] 「${uname}」 开始了直播 「${latest.title}」`
                : null;
        case 'restart_stream':
            // 与开播事件一致：显示新一场的开播时间
            return latest
                ? latest.live_time > 0
                    ? `[${formatTime(latest.live_time * 1000)}] 「${uname}」 重新开播了 「${latest.title}」`
                    : `[${time}] 「${uname}」 重新开播了 「${latest.title}」`
                : null;
        case 'end_stream': {
            if (!old) return null;
            // 追加本次直播时长（开播时间缺失时省略）；
            // 重新开播触发的结束信息以新开播时间为结束时刻
            const endTimeSec =
                event.endTimeSec ?? Math.floor(Date.now() / 1000);
            const durationSec = endTimeSec - old.live_time;
            const durationText =
                durationSec > 0
                    ? `，直播时长 ${formatDuration(durationSec)}`
                    : '';
            return `[${time}] 「${uname}」 结束了直播${durationText}`;
        }
        case 'title_changed':
        case 'offline_title_changed':
            return latest
                ? `[${time}] 「${uname}」 修改了直播标题 「${event.oldValue ?? ''}」→「${event.newValue ?? ''}」`
                : null;
        case 'area_changed':
        case 'offline_area_changed': {
            if (!latest) return null;
            const oldArea = event.oldValue as
                | { parent?: string; area?: string }
                | undefined;
            const newArea = event.newValue as
                | { parent?: string; area?: string }
                | undefined;
            return `[${time}] 「${uname}」 修改了直播分区 「${formatArea(oldArea?.parent, oldArea?.area)}」→「${formatArea(newArea?.parent, newArea?.area)}」`;
        }
        default:
            return null;
    }
}

/**
 * 渲染纯文本推送（卡片不可用时的回退载体）
 * @param fallbackUname 兜底 UP 名, 与卡片配置共用同一条回退链
 */
export function renderTextMessage(
    event: ChangeEvent,
    roomStore: BiliLiveRoomStore,
    fallbackUname?: string,
): OB11PostSendMsg['message'] | null {
    const latest = roomStore.get(event.uid);
    const old = event.oldRoomInfo;
    const time = formatTime(Date.now());
    const nowSec = Math.floor(Date.now() / 1000);

    // 第一行统一由 renderFirstLine 生成, 保证与图片卡片一致
    const firstLine = renderFirstLine(
        event,
        time,
        latest,
        old,
        fallbackUname,
    );
    if (!firstLine) return null;

    switch (event.type) {
        case 'start_stream': {
            if (!latest) return null;
            const text = [
                firstLine,
                `标题: ${latest.title}`,
                `分区: ${formatArea(latest.parent_area_name, latest.area_name)}`,
                `链接: ${roomUrl(latest.room_id)}`,
            ].join('\n');
            // 附带图片（放最后）：优先直播间封面，缺失时回退到关键帧
            const imageUrl =
                latest.cover_from_user || latest.keyframe;
            if (!imageUrl) return text;
            return [
                {
                    type: 'text' as OB11MessageDataType.text,
                    data: { text },
                },
                {
                    type: 'image' as OB11MessageDataType.image,
                    data: { file: imageUrl },
                },
            ];
        }
        case 'restart_stream': {
            // 行结构同 start_stream: 携带最新标题/分区/链接与封面图
            if (!latest) return null;
            const text = [
                firstLine,
                `标题: ${latest.title}`,
                `分区: ${formatArea(latest.parent_area_name, latest.area_name)}`,
                `链接: ${roomUrl(latest.room_id)}`,
            ].join('\n');
            const imageUrl =
                latest.cover_from_user || latest.keyframe;
            if (!imageUrl) return text;
            return [
                {
                    type: 'text' as OB11MessageDataType.text,
                    data: { text },
                },
                {
                    type: 'image' as OB11MessageDataType.image,
                    data: { file: imageUrl },
                },
            ];
        }
        case 'end_stream': {
            if (!old) return null;
            const { averageOnline } = computeOnlineStats(
                event,
                roomStore,
            );
            // 重新开播触发的结束信息以新开播时间为结束时刻
            const endTimeSec = event.endTimeSec ?? nowSec;
            return [
                firstLine,
                durationLine(old.live_time, endTimeSec),
                `标题: ${old.title}`,
                `分区: ${formatArea(old.parent_area_name, old.area_name)}`,
                onlineLine(averageOnline),
                `链接: ${roomUrl(old.room_id)}`,
            ]
                .filter((line): line is string => line !== null)
                .join('\n');
        }
        case 'title_changed':
        case 'offline_title_changed': {
            if (!latest) return null;
            const { averageOnline } =
                event.type === 'title_changed'
                    ? computeOnlineStats(event, roomStore)
                    : { averageOnline: null };
            return [
                firstLine,
                // 未直播变化附加状态说明行
                event.type === 'offline_title_changed'
                    ? '状态: 未开播'
                    : null,
                durationLine(latest.live_time, nowSec),
                `标题: ${latest.title}`,
                `分区: ${formatArea(latest.parent_area_name, latest.area_name)}`,
                onlineLine(averageOnline),
                `链接: ${roomUrl(latest.room_id)}`,
            ]
                .filter((line): line is string => line !== null)
                .join('\n');
        }
        case 'area_changed':
        case 'offline_area_changed': {
            if (!latest) return null;
            const _oldArea = event.oldValue as
                | { parent?: string; area?: string }
                | undefined;
            const _newArea = event.newValue as
                | { parent?: string; area?: string }
                | undefined;
            const { averageOnline } =
                event.type === 'area_changed'
                    ? computeOnlineStats(event, roomStore)
                    : { averageOnline: null };
            return [
                firstLine,
                // 未直播变化附加状态说明行
                event.type === 'offline_area_changed'
                    ? '状态: 未开播'
                    : null,
                durationLine(latest.live_time, nowSec),
                `标题: ${latest.title}`,
                `分区: ${formatArea(latest.parent_area_name, latest.area_name)}`,
                onlineLine(averageOnline),
                `链接: ${roomUrl(latest.room_id)}`,
            ]
                .filter((line): line is string => line !== null)
                .join('\n');
        }
        default:
            return null;
    }
}

/** "同接"行：平均同接数可算时显示（分区之下、看过之上） */
function onlineLine(averageOnline: number | null): string | null {
    if (averageOnline === null) return null;
    return `同接: ${averageOnline}`;
}

/** 时长行（开播时间为 0 或时长异常时返回 null，以便过滤掉） */

/**
 * 平均同接数显示场景
 */
interface OnlineStatResult {
    /** 平均同接数（取整），无可用数据时为 null（不显示） */
    averageOnline: number | null;
}

/**
 * 计算推送所需的同接数据
 *
 * - 改标题/改分区：取上一段直播内容区间的平均同接数
 *   （区间 = liveContents 最后一段, 由事件维护层刚补录的旧内容,
 *   右端取内容结束时刻, 不裁剪尾部）
 * - 下播：取直播全程平均（剪切开播后前 5 分钟, 并去掉最后 3 分钟）
 * - 重新开播：复用下播口径, 结束时刻为新的开播时间
 * - 无快照或剪切后无数据时 averageOnline 为 null（不显示）
 */
function computeOnlineStats(
    event: ChangeEvent,
    roomStore: BiliLiveRoomStore,
): OnlineStatResult {
    const result: OnlineStatResult = { averageOnline: null };
    const info = roomStore.get(event.uid);
    if (!info) return result;

    const snapshots = info.onlineSnapshots ?? [];
    const contents = info.liveContents ?? [];

    if (event.type === 'end_stream') {
        // 直播全程：区间 [开播时间, 下播时间], 剪切开播预热期与结束尾部；
        // 重新开播触发的结束信息以新开播时间为结束时刻
        const old = event.oldRoomInfo;
        const startTime = old?.live_time || 0;
        if (startTime > 0 && snapshots.length > 0) {
            result.averageOnline = calcAverageOnline(
                snapshots,
                startTime,
                event.endTimeSec ?? Math.floor(Date.now() / 1000),
                ONLINE_TRIM_START_SEC,
                ONLINE_TRIM_END_SEC,
            );
        }
        return result;
    }

    if (event.type === 'restart_stream') {
        // 重新开播：复用下播口径统计上一场全程, 结束时刻为新的开播时间
        const old = event.oldRoomInfo;
        const startTime = old?.live_time || 0;
        const endTimeSec =
            (event.newValue as number) ||
            Math.floor(Date.now() / 1000);
        if (startTime > 0 && snapshots.length > 0) {
            result.averageOnline = calcAverageOnline(
                snapshots,
                startTime,
                endTimeSec,
                ONLINE_TRIM_START_SEC,
                ONLINE_TRIM_END_SEC,
            );
        }
        return result;
    }

    if (
        event.type === 'title_changed' ||
        event.type === 'area_changed'
    ) {
        // 上一段内容 = liveContents 最后一段（事件维护层刚补录的旧内容）
        const last = contents[contents.length - 1];
        if (last && snapshots.length > 0) {
            result.averageOnline = calcAverageOnline(
                snapshots,
                last.startTime,
                last.endTime,
            );
        }
    }
    return result;
}

function durationLine(
    liveTimeSec: number,
    nowSec: number,
): string | null {
    if (liveTimeSec <= 0) return null;
    const durationSec = nowSec - liveTimeSec;
    if (durationSec <= 0) return null;
    return `时长: ${formatDuration(durationSec)}`;
}

/**
 * 收集卡片渲染所需的展示数据
 *
 * 时长基准按事件语义取：结束类事件（含重新开播合成的结束信息）取
 * 变更前快照的开播时间，其余事件取最新快照（缺失时回退变更前快照）
 */
export function collectCardConfig(
    event: ChangeEvent,
    type: number,
    latest: BiliLiveRoomInfo | undefined,
    old: BiliLiveRoomInfo | undefined,
    nowSec: number,
    time: string,
    roomStore?: BiliLiveRoomStore,
    fallbackUname?: string,
): CardConfig {
    // 数据源回退链：latest 优先，缺失时回退到变更前快照 old
    // （end_stream 时 latest 已更新为离线数据，live_time 为 0、标题可能为空）
    const avatar = latest?.avatar || old?.avatar || '';
    const cover =
        latest?.cover_from_user ||
        latest?.keyframe ||
        old?.cover_from_user ||
        old?.keyframe ||
        '';
    // UP 名与第一行文本共用同一条回退链（以 uid 收尾, 永不空名）
    const upName = resolveLiveDisplayName(
        event,
        latest,
        old,
        fallbackUname,
    );
    const title = latest?.title || old?.title || '';
    const parentArea =
        latest?.parent_area_name || old?.parent_area_name || '';
    const area = latest?.area_name || old?.area_name || '';
    // 时长基准：结束类事件的 latest 可能已是新场（重新开播合成出来的
    // 结束信息），必须取变更前快照的开播时间，否则时长会被算成几秒
    const liveTimeSec =
        type === LiveType.STOP_LIVE
            ? old?.live_time || latest?.live_time || 0
            : latest?.live_time || old?.live_time || 0;
    const roomId = latest?.room_id || old?.room_id || 0;

    // 直播中判定：开播时间存在且未超过当前时间（离线时 live_time 为 0）
    const isLive = liveTimeSec > 0 && nowSec >= liveTimeSec;

    // 时长终点：重新开播触发的结束信息以新开播时间为结束时刻
    const durationEndSec = event.endTimeSec ?? nowSec;
    let liveDuration = '';
    const durationSec = durationEndSec - liveTimeSec;
    // 开播/重新开播卡片不显示时长（时长由下播或重新开播的结束信息给出）
    const showLiveDuration =
        type !== LiveType.START_LIVE &&
        type !== LiveType.RESTART_LIVE;
    if (isLive && showLiveDuration && durationSec > 0) {
        liveDuration = formatDuration(durationSec);
    }

    // 同接数据（改标题/改分区/下播, 以及重新开播取上一场全程平均）
    const { averageOnline } =
        roomStore &&
        (type === LiveType.CHANGE_LIVE_TITLE ||
            type === LiveType.CHANGE_LIVE_PARTITION ||
            type === LiveType.STOP_LIVE ||
            type === LiveType.RESTART_LIVE)
            ? computeOnlineStats(event, roomStore)
            : { averageOnline: null };

    return {
        roomId,
        cover,
        avatar,
        upName,
        liveTime:
            liveTimeSec > 0 ? formatTime(liveTimeSec * 1000) : '',
        time,
        type,
        title,
        partition: formatArea(parentArea, area),
        liveDuration,
        isLive,
        averageOnline,
    };
}

/** 将项目内变化类型映射为渲染插件约定的枚举值 */
function mapChangeType(type: ChangeType): number | null {
    switch (type) {
        case 'start_stream':
            return LiveType.START_LIVE;
        case 'restart_stream':
            return LiveType.RESTART_LIVE;
        case 'end_stream':
            return LiveType.STOP_LIVE;
        case 'title_changed':
        case 'offline_title_changed':
            return LiveType.CHANGE_LIVE_TITLE;
        case 'area_changed':
        case 'offline_area_changed':
            return LiveType.CHANGE_LIVE_PARTITION;
        default:
            return null;
    }
}

/** 渲染事件副标题 */
function renderSubTitle(type: number): string {
    switch (type) {
        case LiveType.START_LIVE:
            return '开始了直播';
        case LiveType.RESTART_LIVE:
            return '重新开播了';
        case LiveType.STOP_LIVE:
            return '结束了直播';
        case LiveType.CHANGE_LIVE_PARTITION:
            return '修改了直播分区';
        case LiveType.CHANGE_LIVE_TITLE:
            return '修改了直播标题';
        default:
            return '未知直播事件';
    }
}

/** HTML 转义，防止标题/链接中的特殊字符破坏标记结构 */
function escapeHtml(str: string): string {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** 同接数图标（B 站播放量图标双 path，白色填充，原始视口 1024） */
const ONLINE_ICON_PATHS =
    '<path d="M512.3 276.9c-228.4 0-374 178.5-393.8 255.9 19.3 78.2 165.5 256 393.8 256s373.8-176.5 393.9-256c-19.7-78.2-165.6-255.9-393.9-255.9z m0 452.9c-182.3 0-303.2-131.1-331.5-196.7C209.6 467.4 331.2 336 512.3 336c181.9 0 303 131.2 331.5 196.9-28.6 65.6-149.8 196.9-331.5 196.9z" fill="#ffffff"/>' +
    '<path d="M512.3 434.4c-54.4 0-98.4 44.1-98.4 98.5s44.1 98.4 98.4 98.4c54.4 0 98.5-44.1 98.5-98.4 0-54.4-44.1-98.5-98.5-98.5z m0 137.9c-21.7 0-39.4-17.7-39.4-39.4s17.6-39.4 39.4-39.4 39.4 17.7 39.4 39.4-17.7 39.4-39.4 39.4z" fill="#ffffff"/>';

/**
 * 生成卡片片段（HTML + CSS + 目标选择器）
 *
 * 版式与旧 SVG 版逐像素对齐：1px 外框、48 圆形头像、236×134 封面、
 * 叠在封面上的状态标签/时长阴影/同接数，均沿用原坐标。
 * 宽度不再由标题宽度算死，而是 `width:fit-content` + 700/1000 上下限
 * 自适应，超长标题由标题行的 `text-overflow:ellipsis` 截断。
 */
export function buildCardMarkup(config: CardConfig): FragmentMarkup {
    const {
        cover,
        avatar,
        upName,
        liveTime,
        time,
        type,
        title,
        partition,
        liveDuration,
        isLive,
        averageOnline,
    } = config;

    // 未开播时不显示时长
    const showDuration = isLive && liveDuration.length > 0;
    const subTitle = renderSubTitle(type);
    // 开播/重新开播事件显示开播时间, 其它事件显示事件发生时间
    const headerTime =
        type === LiveType.START_LIVE || type === LiveType.RESTART_LIVE
            ? liveTime
            : time;

    // 封面右上角状态标签: 直播结束 56 宽, 直播中/未开播 44 宽
    let statusText = '未开播';
    let statusClass = 'status is-offline';
    if (type === LiveType.STOP_LIVE) {
        statusText = '直播结束';
        statusClass = 'status is-stop';
    } else if (isLive) {
        statusText = '直播中';
        statusClass = 'status is-live';
    }

    // 图片加载失败时隐藏自身, 露出容器底色（片段渲染只等 complete, 不判成败）
    const avatarHtml = avatar
        ? `<img class="avatar-img" src="${escapeHtml(avatar)}" alt="" onerror="this.style.display='none'"/>`
        : '';
    const coverHtml = cover
        ? `<img class="cover-img" src="${escapeHtml(cover)}" alt="" onerror="this.style.display='none'"/>`
        : '';
    const durationHtml = showDuration
        ? `<div class="duration">${escapeHtml(liveDuration)}</div>`
        : '';
    // 封面左下角同接数（有可算平均数时显示）
    const onlineHtml =
        averageOnline !== null
            ? `<div class="online"><svg class="online-icon" viewBox="0 0 1024 1024" aria-hidden="true">${ONLINE_ICON_PATHS}</svg><span class="online-count">${averageOnline}</span></div>`
            : '';

    const html = `<div id="bili-live-card">
    <div class="avatar">${avatarHtml}</div>
    <div class="body">
        <div class="header">
            <div class="up-name">${escapeHtml(upName)}</div>
            <div class="sub-title">${escapeHtml(headerTime)} · ${escapeHtml(subTitle)}</div>
        </div>
        <div class="content-card">
            <div class="cover">
                ${coverHtml}
                <div class="${statusClass}">${statusText}</div>
                <div class="duration-shadow"></div>
                ${durationHtml}
                ${onlineHtml}
            </div>
            <div class="info">
                <div class="title">${escapeHtml(title)}</div>
                <div class="partition">${escapeHtml(partition)}</div>
            </div>
        </div>
    </div>
</div>`;

    const css = `
*{box-sizing:border-box;}
html,body{margin:0;padding:0;}
#bili-live-card{
    display:flex;
    align-items:flex-start;
    width:fit-content;
    min-width:${CARD_MIN_WIDTH + CARD_BORDER_WIDTH * 2}px;
    max-width:${CARD_MAX_WIDTH + CARD_BORDER_WIDTH * 2}px;
    height:${CARD_HEIGHT + CARD_BORDER_WIDTH * 2}px;
    padding:16px 32px 16px 16px;
    border:${CARD_BORDER_WIDTH}px solid #E3E5E7;
    background:#ffffff;
    color:#18191C;
    font-family:${RENDER_FONT_FAMILY};
}
#bili-live-card .avatar{
    flex:0 0 48px;
    width:48px;
    height:48px;
    margin-right:16px;
    border-radius:50%;
    overflow:hidden;
    background:#cccccc;
}
#bili-live-card .avatar-img,
#bili-live-card .cover-img{
    display:block;
    width:100%;
    height:100%;
    object-fit:cover;
}
#bili-live-card .body{
    display:flex;
    flex:1 1 auto;
    flex-direction:column;
    min-width:0;
}
#bili-live-card .header{
    height:52px;
    overflow:hidden;
}
#bili-live-card .up-name{
    font-size:17px;
    font-weight:bold;
    line-height:22px;
}
#bili-live-card .sub-title{
    font-size:13px;
    line-height:22px;
    color:#9499A0;
}
#bili-live-card .content-card{
    position:relative;
    display:flex;
    height:134px;
    border-radius:6px;
    overflow:hidden;
}
#bili-live-card .content-card::after{
    content:'';
    position:absolute;
    inset:0;
    border:1px solid #E3E5E7;
    border-radius:6px;
    pointer-events:none;
}
#bili-live-card .cover{
    position:relative;
    flex:0 0 236px;
    width:236px;
    height:134px;
    overflow:hidden;
    background:linear-gradient(135deg,#e0e0e0 0%,#c0c0c0 100%);
}
#bili-live-card .status{
    position:absolute;
    top:6px;
    right:6px;
    width:44px;
    height:20px;
    border-radius:2px;
    font-size:12px;
    line-height:20px;
    text-align:center;
    color:#ffffff;
}
#bili-live-card .status.is-live{background:#ff6699;}
#bili-live-card .status.is-offline{background:#b9b9b9;}
#bili-live-card .status.is-stop{
    width:56px;
    background:#b9b9b9;
}
#bili-live-card .duration-shadow{
    position:absolute;
    right:0;
    bottom:0;
    left:0;
    height:46px;
    background:linear-gradient(180deg,rgba(0,0,0,0) 0%,rgba(0,0,0,0.5) 99.32%,rgba(0,0,0,0.5) 100%);
}
#bili-live-card .duration{
    position:absolute;
    right:11px;
    bottom:8px;
    font-size:13px;
    line-height:1;
    color:#ffffff;
}
#bili-live-card .online{
    position:absolute;
    bottom:6px;
    left:8px;
    display:flex;
    gap:1.52px;
    align-items:center;
    color:#ffffff;
}
#bili-live-card .online-icon{
    display:block;
    width:20.48px;
    height:20.48px;
}
#bili-live-card .online-count{
    font-size:13px;
    line-height:1;
}
#bili-live-card .info{
    display:flex;
    flex:1 1 auto;
    flex-direction:column;
    justify-content:space-between;
    min-width:0;
    padding:10px 16px 8px 16px;
    background:#ffffff;
}
#bili-live-card .title{
    font-size:${TITLE_FONT_SIZE}px;
    line-height:20px;
    color:#18191C;
    overflow:hidden;
    text-overflow:ellipsis;
    white-space:nowrap;
}
#bili-live-card .partition{
    font-size:13px;
    line-height:20px;
    color:#9499A0;
    overflow:hidden;
    text-overflow:ellipsis;
    white-space:nowrap;
}`;

    return { html, css, selector: '#bili-live-card' };
}

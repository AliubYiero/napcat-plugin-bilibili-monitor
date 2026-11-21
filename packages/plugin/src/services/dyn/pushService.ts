/**
 * 动态推送服务
 *
 * 输入解析后的 ParsedDyn + 目标列表，组装消息段并发送：
 * - 卡片路径 (dynCard 开启): 摘要 + 链接 + 卡片图, 有外层附图时
 *   再补一条纯图片消息; 渲染失败或开关关闭回退纯文本
 * - 普通动态: 单段落，文本段后跟该段配图
 * - 转发动态: 两段落，「转发语 + 其配图」在前，分隔线后接
 *   「原动态文本 + 其配图」
 * - LIVE_RCMD: 逐目标判断，已在 live store 监听该主播的目标跳过
 *   (由直播推送负责)，否则复用 buildChangeMessage 开播卡片
 * - 视频/合集类动态: 推送前先做归属判定 (D18b), 稿件落在受监听的
 *   合集/系列里时整条让位给合集侧, 一个目标都不推
 * - 视频/合集类动态逐目标去重 (D17 / D18): 目标循环内先查该会话是否已
 *   推过该 bvid, 已推则跳过; 发送成功后才登记
 */

import type {
    OB11MessageData,
    OB11PostSendMsg,
} from 'napcat-types/napcat-onebot';
import { pluginState } from '../../core/state';
import type { BiliDynamic } from '../../store/BiliDynamic.type';
import type { BiliDynamicMonitorToInfo } from '../../store/biliDynMonitorStore';
import { BiliDynMonitorStore } from '../../store/biliDynMonitorStore';
import { BiliLiveMonitorStore } from '../../store/biliLiveMonitorStore';
import { BiliLiveRoomStore } from '../../store/biliLiveRoomStore';
import {
    createImageMessage,
    createTextMessage,
    sendReplyByToInfo,
} from '../../utils/messageSend';
import {
    isVideoInMonitoredList,
    OWNERSHIP_MISS,
    type OwnershipResult,
} from '../collection/ownershipService';
import { healthSnapshot } from '../health/healthSnapshot';
import { buildChangeMessage } from '../live/pushCardService';
import {
    extractBvid,
    hasVideoPushed,
    rememberVideoPushed,
    sessionKeyOf,
} from '../videoDedupe';
import { buildDynCardModel, type DynCardModel } from './dynCardModel';
import { renderDynCard } from './dynCardService';
import type { ParsedDyn } from './parserService';

/**
 * 按表情映射切分文本为 [文本, 图片, 文本, ...] 交错序列
 * 映射为空时原样返回单段文本
 */
function splitByEmojiMap(
    text: string,
    emojiMap: Record<string, string>,
): { text: string; image?: string }[] {
    const keys = Object.keys(emojiMap);
    if (keys.length === 0 || !text) return [{ text }];

    // 按 key 长度降序构建正则, 避免短 key 抢占长 key 的匹配
    const pattern = new RegExp(
        keys
            .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            .join('|'),
        'g',
    );
    const parts: { text: string; image?: string }[] = [];
    let last = 0;
    for (const match of text.matchAll(pattern)) {
        const url = emojiMap[match[0]];
        const index = match.index;
        if (!url || index === undefined) continue;
        if (index > last) {
            parts.push({ text: text.slice(last, index) });
        }
        parts.push({ text: '', image: url });
        last = index + match[0].length;
    }
    if (last < text.length) parts.push({ text: text.slice(last) });
    return parts;
}

/** 将切分结果映射为 OB11 消息段（空文本段丢弃） */
function toSegments(
    parts: { text: string; image?: string }[],
): OB11MessageData[] {
    const segments: OB11MessageData[] = [];
    for (const part of parts) {
        if (part.image) {
            segments.push(createImageMessage(part.image));
        } else if (part.text) {
            segments.push(createTextMessage(part.text));
        }
    }
    return segments;
}

/** 图片 URL 列表 → OB11 图片消息段 */
function toImageSegments(urls: string[]): OB11MessageData[] {
    return urls.map((url) => createImageMessage(url));
}

/** 组装普通动态的推送消息（文本 + 表情内嵌图片 + 内容图片） */
export function buildDynMessage(
    dyn: ParsedDyn,
): OB11PostSendMsg['message'] | null {
    const lines: string[] = [dyn.headline];

    if (dyn.kind === 'video' && dyn.jumpUrl) {
        lines.push(...dyn.texts);
        lines.push(`链接: ${dyn.jumpUrl}`);
    } else if (
        [
            'forward',
            'opus',
            'text',
            'fallback',
            'article',
            'music',
            'courses',
            'pgc',
            'ugc_season',
        ].includes(dyn.kind) &&
        dyn.jumpUrl
    ) {
        lines.push(`${dyn.jumpUrl}`);
        lines.push(...dyn.texts);
    }

    // 转发动态: 分隔线 + 原动态卡片
    const origLines: string[] = [];
    if (dyn.separator && dyn.origCard) {
        origLines.push(
            '\n',
            dyn.separator,
            '',
            dyn.origCard.headline,
            ...dyn.origCard.texts,
        );
    }

    const mainText = lines.join('\n');
    const origText = origLines.join('\n');
    const origImages = dyn.origCard?.images ?? [];

    // 文本为空且无图片时无法构成消息
    if (
        !mainText.trim() &&
        !origText.trim() &&
        dyn.images.length === 0 &&
        origImages.length === 0
    )
        return null;

    // 按段落组装: 每段 = 文本段 + 该段配图
    const segments: OB11MessageData[] = [
        ...toSegments(splitByEmojiMap(mainText, dyn.emojiMap)),
        ...toImageSegments(dyn.images),
    ];
    if (dyn.origCard) {
        segments.push(
            ...toSegments(
                splitByEmojiMap(origText, dyn.origCard.emojiMap),
            ),
            ...toImageSegments(origImages),
        );
    }
    return segments;
}

/** 首行摘要: 复用解析结果, 缺内容标题时补「标题」 */
function buildHeadlineLine(
    dyn: ParsedDyn,
    model: DynCardModel,
): string {
    const title = (model.title || model.media?.title || '').trim();
    if (!title || dyn.headline.includes(title)) return dyn.headline;
    return `${dyn.headline} 「${title}」`;
}

/** 卡片消息: 首行摘要 + 链接 + 卡片图 */
function buildCardMessage(
    dyn: ParsedDyn,
    model: DynCardModel,
    imageBase64: string,
): OB11PostSendMsg['message'] {
    const lines = [buildHeadlineLine(dyn, model)];
    if (model.jumpUrl) lines.push(model.jumpUrl);
    return [
        createTextMessage(lines.join('\n')),
        createImageMessage(`base64://${imageBase64}`),
    ];
}

/**
 * 卡片路径的消息列表 (纯函数, 供预览脚本复用)
 *
 * 第一条是「摘要 + 链接 + 卡片图」, 第二条是外层附图 (纯图片段,
 * 无文字); 没有外层附图、或调用方关掉「独立发送附图」时只有一条。
 * @param imageBase64 已渲染好的卡片图
 * @param separateImages 是否额外发一条纯图片消息 (配置 `dynSeparateImages`)
 */
export function buildDynCardMessages(
    dyn: ParsedDyn,
    model: DynCardModel,
    imageBase64: string,
    separateImages = true,
): OB11PostSendMsg['message'][] {
    const messages = [buildCardMessage(dyn, model, imageBase64)];
    if (!separateImages) return messages;

    const urls = model.allImages
        .map((image) => image.url)
        .filter((url) => url.length > 0);
    if (urls.length > 0) {
        messages.push(toImageSegments(urls));
    }
    return messages;
}

/**
 * 组装一条动态的全部投递消息
 *
 * - 卡片路径 (`dynCard` 开启且渲染成功): 卡片消息 + 附图消息段
 *   (外层附图另发一条纯图片消息, 无文字; 转发动态只发外层附图)
 * - 回退路径: 纯文本消息 (`buildDynMessage`), 可能为空数组
 * @param dyn 解析后的动态
 * @param item 原始动态条目, 缺失时无法出卡片, 直接走回退
 */
export async function buildDynDelivery(
    dyn: ParsedDyn,
    item: BiliDynamic | null = null,
): Promise<OB11PostSendMsg['message'][]> {
    if (item && pluginState.config.dynCard === true) {
        try {
            const model = buildDynCardModel(item);
            const imageBase64 = await renderDynCard(model);
            if (imageBase64) {
                return buildDynCardMessages(
                    dyn,
                    model,
                    imageBase64,
                    pluginState.config.dynSeparateImages !== false,
                );
            }
        } catch (err) {
            pluginState.logger.error(
                `(；′⌒\`) 动态卡片构建失败, 回退纯文本 (id=${dyn.id}):`,
                err,
            );
        }
    }

    const fallback = buildDynMessage(dyn);
    return fallback ? [fallback] : [];
}

/**
 * 视频/合集类动态的归属判定 (D18b / D18g)
 *
 * 命中受监听的合集/系列时动态侧整体静默: 记 debug、记一条含 bvid 与
 * 命中列表的告警、累加「因合集归属让位」计数, 由调用方跳过该条动态。
 *
 * 非视频类、取不到 bvid 的动态一律按未命中返回 (零成本, 不发请求)。
 *
 * UGC_SEASON 的 `module_author.mid` 是稿件 aid 而不是 UP 的 mid,
 * 故把它标为不可信, 由判定服务用 view 接口换出 `owner.mid`。
 */
export async function resolveDynOwnership(
    dyn: ParsedDyn,
    hostUid: string,
): Promise<OwnershipResult> {
    if (dyn.kind !== 'video' && dyn.kind !== 'ugc_season') {
        return OWNERSHIP_MISS;
    }
    const bvid = extractBvid(dyn.jumpUrl);
    if (!bvid) return OWNERSHIP_MISS;

    const result = await isVideoInMonitoredList(hostUid, bvid, {
        authorMidTrusted: dyn.kind === 'video',
    });
    if (!result.owned) return result;

    pluginState.logger.debug(
        `动态 ${dyn.id} (bvid=${bvid}) 落在受监听列表 ${result.kind}:${result.listId}, 动态侧让位, 交给合集侧推送`,
    );
    pluginState.logger.warn(
        `(；′⌒\`) 视频归属让位: bvid=${bvid}, 命中列表 ${result.kind}:${result.listId}, 本条动态不由动态侧推送`,
    );
    healthSnapshot.addFeedDedupSkip(1);
    return result;
}

/** pushDynToTargets 的可选项 */
export interface PushDynOptions {
    /**
     * 已经算好的归属判定 (分发前的按条预筛产物)
     *
     * 传入后不再重复判定: 同一稿件推给多个会话时, 让位计数与告警
     * 只应在按条预筛时记一次。
     */
    ownership?: OwnershipResult;
}

/**
 * 将一条解析后的动态推送到目标列表
 * LIVE_RCMD 逐目标判断是否复用直播开播卡片
 * 非 LIVE_RCMD 的卡片每轮只渲染一次, 所有目标复用同一份消息段
 */
export async function pushDynToTargets(
    dyn: ParsedDyn,
    hostUid: string,
    targets: BiliDynamicMonitorToInfo[],
    item: BiliDynamic | null = null,
    options: PushDynOptions = {},
): Promise<void> {
    if (targets.length === 0) return;

    // 归属优先 (D18b): 落在受监听列表里的稿件整条让位给合集侧。
    // 判定在逐目标循环之外, 每条动态只做一次。
    const ownership =
        options.ownership ??
        (await resolveDynOwnership(dyn, hostUid));
    if (ownership.owned) return;

    // 视频/合集类动态才进逐会话去重 (D17 / D18); 其它类型 bvid 恒为空。
    // UGC_SEASON 的 `module_author.mid` 是稿件 aid 而非 UP 的 mid, 旧实现
    // 按 hostUid 分组时动态侧记在 aid 下、合集侧记在真实 mid 下, 两侧的键
    // 永远撞不上, 去重等于失效 —— 按会话键后两侧才共享同一组记录。
    const bvid =
        dyn.kind === 'video' || dyn.kind === 'ugc_season'
            ? extractBvid(dyn.jumpUrl)
            : '';

    // 卡片只渲染一次, 所有目标复用; LIVE_RCMD 用到时才渲染 (多数情况走直播卡)
    let delivered: OB11PostSendMsg['message'][] | null =
        dyn.kind === 'live'
            ? null
            : await buildDynDelivery(dyn, item);
    const getDelivered = async (): Promise<
        OB11PostSendMsg['message'][]
    > => {
        delivered ??= await buildDynDelivery(dyn, item);
        return delivered;
    };

    for (const toInfo of targets) {
        const sessionKey = sessionKeyOf(toInfo.type, toInfo.id);
        try {
            // 该会话已推过这张稿件 → 跳过, 其它会话照常收到
            if (bvid && hasVideoPushed(sessionKey, bvid)) {
                pluginState.logger.debug(
                    `目标 ${sessionKey} 已推送过稿件 ${bvid}, 跳过`,
                );
                continue;
            }
            if (
                dyn.kind === 'live' &&
                isLiveMonitored(hostUid, toInfo)
            ) {
                // 该目标已在 live store 监听该主播 → 由直播推送负责
                pluginState.logger.debug(
                    `目标 ${toInfo.type}:${toInfo.id} 已监听直播, 跳过 LIVE_RCMD 动态 (uid=${hostUid})`,
                );
                continue;
            }
            if (dyn.kind === 'live') {
                // 优先用直播开播卡片; 缺房间基线时退回动态卡片 (直播载体卡)
                const message = await buildLiveCardForDyn(hostUid);
                if (message) {
                    await sendReplyByToInfo(
                        pluginState.ctx,
                        toInfo,
                        message,
                    );
                    continue;
                }
            }

            let deliveredToTarget = false;
            for (const message of await getDelivered()) {
                const ok = await sendReplyByToInfo(
                    pluginState.ctx,
                    toInfo,
                    message,
                );
                if (ok) deliveredToTarget = true;
            }
            // 与合集推送共享同一张表: 发送成功才登记, 提前登记会让另一侧
            // 在该目标失败后彻底收不到 (D18)
            if (bvid && deliveredToTarget) {
                rememberVideoPushed(sessionKey, bvid);
            }
        } catch (err) {
            pluginState.logger.error(
                `推送动态到 ${toInfo.type}:${toInfo.id} 失败:`,
                err,
            );
        }
    }
}

/** 判断某目标是否在 live store 中监听了该主播 */
function isLiveMonitored(
    uid: string,
    toInfo: BiliDynamicMonitorToInfo,
): boolean {
    return BiliLiveMonitorStore.getInstance().has(uid, toInfo);
}

/**
 * 为 LIVE_RCMD 动态构建开播卡片消息
 * 复用 live 的 buildChangeMessage（卡片渲染失败自动回退纯文本）
 */
async function buildLiveCardForDyn(
    uid: string,
): Promise<OB11PostSendMsg['message'] | null> {
    const roomInfo = BiliLiveRoomStore.getInstance().get(uid);
    if (!roomInfo) {
        pluginState.logger.debug(
            `LIVE_RCMD 动态推送时无房间基线数据 (uid=${uid}), 跳过`,
        );
        return null;
    }
    return buildChangeMessage(
        { uid, type: 'start_stream', newValue: 'streaming' },
        BiliLiveRoomStore.getInstance(),
        // 兜底名取动态监听记录里的 UP 名
        BiliDynMonitorStore.getInstance().getByUid(uid)?.uname,
    );
}

/**
 * 合集稿件推送服务
 *
 * 与动态推送同源: 卡片走 `buildArchiveCardModel` + `renderDynCard`
 * (受 `dynCard` 开关控制), 渲染失败或开关关闭时回退纯文本。
 *
 * 与动态侧共享按会话分组的视频去重表 (design D17 / D18): 目标循环内先查
 * 该会话是否已推过这张稿件, 已推则跳过; 发送成功后才登记。这样同一会话
 * 两侧互为可见, 不同会话互不影响。
 */

import type { OB11PostSendMsg } from 'napcat-types/napcat-onebot';
import type { CollectionArchive } from '../../api/collectionApi';
import { pluginState } from '../../core/state';
import type { BiliCollectionMonitorToInfo } from '../../store/biliCollectionMonitorStore';
import {
    createImageMessage,
    createTextMessage,
    sendReplyByToInfo,
} from '../../utils/messageSend';
import { buildArchiveCardModel } from '../dyn/dynCardModel';
import { renderDynCard } from '../dyn/dynCardService';
import {
    hasVideoPushed,
    rememberVideoPushed,
    sessionKeyOf,
} from '../videoDedupe';
import {
    archiveUrl,
    buildArchiveMessageText,
    toArchiveCardInput,
} from './archive';

/** 卡片消息: 首行 (时间 + 作者 + 动作) + 链接 + 卡片图 */
export function buildArchiveCardMessages(
    archive: CollectionArchive,
    uname: string,
    mid: string,
    avatar: string,
    imageBase64: string,
): OB11PostSendMsg['message'] {
    const card = buildArchiveCardModel(
        toArchiveCardInput(archive, uname, mid, avatar),
    );
    const lines = [card.headline];
    const url = archiveUrl(archive.bvid);
    if (url) lines.push(url);
    return [
        createTextMessage(lines.join('\n')),
        createImageMessage(`base64://${imageBase64}`),
    ];
}

/**
 * 组装一条稿件的消息 (含回退)
 *
 * @returns 失败时返回 null
 */
async function buildArchiveDelivery(
    archive: CollectionArchive,
    uname: string,
    mid: string,
    avatar: string,
): Promise<OB11PostSendMsg['message'] | null> {
    if (pluginState.config.dynCard === true) {
        try {
            const card = buildArchiveCardModel(
                toArchiveCardInput(archive, uname, mid, avatar),
            );
            const image = await renderDynCard(card);
            if (image) {
                return buildArchiveCardMessages(
                    archive,
                    uname,
                    mid,
                    avatar,
                    image,
                );
            }
        } catch (err) {
            pluginState.logger.warn(
                `(；′⌒\`) 合集稿件卡片构建失败, 回退纯文本 (bvid=${archive.bvid}):`,
                err,
            );
        }
    }
    return createTextMessage(
        buildArchiveMessageText(archive, uname, mid),
    );
}

/**
 * 推送一条稿件到全部目标
 *
 * 逐目标「先查该会话是否已推过 → 发送 → 发送成功后才登记」:
 * 同一会话已推过就跳过 (哪怕另一侧登记的), 其它会话照常收到。
 *
 * @returns 实际发送成功的目标数
 */
export async function pushArchiveToTargets(
    archive: CollectionArchive,
    uname: string,
    mid: string,
    avatar: string,
    targets: BiliCollectionMonitorToInfo[],
): Promise<number> {
    const message = await buildArchiveDelivery(
        archive,
        uname,
        mid,
        avatar,
    );
    if (!message) return 0;

    const { bvid } = archive;
    let sent = 0;
    for (const target of targets) {
        const sessionKey = sessionKeyOf(target.type, target.id);
        if (bvid && hasVideoPushed(sessionKey, bvid)) {
            pluginState.logger.debug(
                `稿件 ${bvid} 已推送到会话 ${sessionKey}, 跳过`,
            );
            continue;
        }
        const ok = await sendReplyByToInfo(
            pluginState.ctx,
            target,
            message,
        );
        if (!ok) continue;
        sent += 1;
        // 发送成功才登记: 提前登记会让动态侧在该目标失败后彻底收不到
        if (bvid) rememberVideoPushed(sessionKey, bvid);
    }
    return sent;
}

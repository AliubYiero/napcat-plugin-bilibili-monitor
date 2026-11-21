/**
 * 合集稿件推送服务
 *
 * 与动态推送同源: 卡片走 `buildArchiveCardModel` + `renderDynCard`
 * (受 `dynCard` 开关控制), 渲染失败或开关关闭时回退纯文本。
 * 发送前查共享的视频去重表, 做到「同一条稿件只推一次」。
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
import { claimVideoPush } from '../videoDedupe';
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
 * @returns 除去重跳过外, 实际发出的目标数
 */
export async function pushArchiveToTargets(
    archive: CollectionArchive,
    uname: string,
    mid: string,
    avatar: string,
    targets: BiliCollectionMonitorToInfo[],
): Promise<number> {
    if (!claimVideoPush(mid, archive.bvid)) {
        pluginState.logger.debug(
            `稿件 ${archive.bvid} 已推送过, 跳过 (up=${mid})`,
        );
        return 0;
    }

    const message = await buildArchiveDelivery(
        archive,
        uname,
        mid,
        avatar,
    );
    if (!message) return 0;

    let sent = 0;
    for (const target of targets) {
        const ok = await sendReplyByToInfo(
            pluginState.ctx,
            target,
            message,
        );
        if (ok) sent += 1;
    }
    return sent;
}

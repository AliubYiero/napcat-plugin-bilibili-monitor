/**
 * pushService 的卡片消息组装
 *
 * 合同: 卡片路径第一条永远是「摘要 + 链接 + 卡片图」; 第二条是外层附图,
 * 受「独立发送附图」配置 (`dynSeparateImages`) 控制, 关掉后不再追加。
 */

import { describe, expect, it } from 'vitest';
import { buildDynCardModel } from '../../../src/services/dyn/dynCardModel';
import { parseBiliDynamic } from '../../../src/services/dyn/parserService';
import {
    buildDynCardMessages,
    buildDynMessage,
} from '../../../src/services/dyn/pushService';
import type { BiliDynamic } from '../../../src/store/BiliDynamic.type';
import {
    coursesMajor,
    desc,
    makeDynamic,
    musicMajor,
    opusMajor,
    pgcMajor,
    ugcSeasonMajor,
} from '../../helpers/dynamic';

const IMAGE_BASE64 = 'AAAA';

/** 图文动态: 2 张配图 */
function withTwoPics() {
    const item = makeDynamic({
        type: 'DYNAMIC_TYPE_DRAW',
        major: opusMajor({
            summary: desc('两张图'),
            pics: [
                'https://i0.hdslb.com/bfs/new_dyn/a.jpg',
                'https://i0.hdslb.com/bfs/new_dyn/b.jpg',
            ],
        }),
    });
    return {
        dyn: parseBiliDynamic(item),
        model: buildDynCardModel(item),
    };
}

describe('buildDynCardMessages 附图消息段', () => {
    it('开启独立发送附图时追加一条纯图片消息', () => {
        const { dyn, model } = withTwoPics();
        const messages = buildDynCardMessages(
            dyn,
            model,
            IMAGE_BASE64,
            true,
        );

        expect(messages).toHaveLength(2);
        expect(messages[0]).toHaveLength(2);
        expect(messages[1]).toHaveLength(2);
        for (const segment of messages[1]) {
            expect(segment.type).toBe('image');
        }
    });

    it('关闭独立发送附图时只有卡片消息', () => {
        const { dyn, model } = withTwoPics();
        const messages = buildDynCardMessages(
            dyn,
            model,
            IMAGE_BASE64,
            false,
        );

        expect(messages).toHaveLength(1);
    });

    it('没有配图时只有卡片消息', () => {
        const item = makeDynamic({
            type: 'DYNAMIC_TYPE_WORD',
            desc: desc('纯文字'),
        });
        const messages = buildDynCardMessages(
            parseBiliDynamic(item),
            buildDynCardModel(item),
            IMAGE_BASE64,
            true,
        );

        expect(messages).toHaveLength(1);
    });

    it('缺省按开启处理', () => {
        const { dyn, model } = withTwoPics();
        expect(
            buildDynCardMessages(dyn, model, IMAGE_BASE64),
        ).toHaveLength(2);
    });
});

describe('buildDynMessage 文本回退保留正文与链接', () => {
    /** 取消息里全部文本段, 拼成一段便于断言 */
    function textOf(item: BiliDynamic): string {
        const message = buildDynMessage(parseBiliDynamic(item));
        if (message === null) return '';
        if (typeof message === 'string') return message;
        return message
            .filter(
                (segment: { type: string }) =>
                    segment.type === 'text',
            )
            .map(
                (segment: { data: { text: string } }) =>
                    segment.data.text,
            )
            .join('\n');
    }

    // 这四类在文本回退时代码走 kind 白名单分支, 漏掉它们会让正文与链接
    // 一起消失 (只剩首行摘要), 故逐类锁住。
    it('音频动态回退带上标题与链接', () => {
        const text = textOf(
            makeDynamic({
                type: 'DYNAMIC_TYPE_MUSIC',
                desc: desc('音频正文'),
                major: musicMajor({
                    title: '夜曲',
                    jumpUrl: 'https://www.bilibili.com/audio/1',
                }),
            }),
        );

        expect(text).toContain('标题: 夜曲');
        expect(text).toContain('音频正文');
        expect(text).toContain('https://www.bilibili.com/audio/1');
    });

    it('番剧动态回退带上标题与链接', () => {
        const text = textOf(
            makeDynamic({
                type: 'DYNAMIC_TYPE_PGC_UNION',
                major: pgcMajor({
                    title: '番剧名',
                    badgeText: '番剧',
                    play: '1.2万',
                    jumpUrl:
                        'https://www.bilibili.com/bangumi/play/ep1',
                }),
            }),
        );

        expect(text).toContain('标题: 番剧名');
        expect(text).toContain(
            'https://www.bilibili.com/bangumi/play/ep1',
        );
    });

    it('课程动态回退带上标题与链接', () => {
        const text = textOf(
            makeDynamic({
                type: 'DYNAMIC_TYPE_COURSES_SEASON',
                major: coursesMajor({
                    title: '课程名',
                    subTitle: '课程简介',
                    desc: '已完结 | 共67课时',
                    jumpUrl:
                        'https://www.bilibili.com/cheese/play/ep2',
                }),
            }),
        );

        expect(text).toContain('标题: 课程名');
        expect(text).toContain(
            'https://www.bilibili.com/cheese/play/ep2',
        );
    });

    it('合集动态回退带上标题与链接', () => {
        const text = textOf(
            makeDynamic({
                type: 'DYNAMIC_TYPE_UGC_SEASON',
                major: ugcSeasonMajor({
                    bvid: 'BV1xx411c7mD',
                    title: '合集名',
                    durationText: '05:54',
                }),
            }),
        );

        expect(text).toContain('标题: 合集名');
        expect(text).toContain('时长: 05:54');
        expect(text).toContain(
            'https://www.bilibili.com/video/BV1xx411c7mD',
        );
    });
});

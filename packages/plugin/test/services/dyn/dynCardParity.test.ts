/**
 * 动态卡片模型与文本解析的一致性测试
 *
 * 两条路径 (卡片 / 纯文本) 读的是同一份原始数据, 分裂的表现是
 * 「关了卡片看到的类型/链接与卡片不一致」。这里用同一份语料
 * 同时喂两个模块, 断言它们对类型与跳转链接的判断一致。
 */
import { describe, expect, it } from 'vitest';
import { buildDynCardModel } from '../../../src/services/dyn/dynCardModel';
import { parseBiliDynamic } from '../../../src/services/dyn/parserService';
import type { BiliDynamic } from '../../../src/store/BiliDynamic.type';
import {
    archiveMajor,
    desc,
    liveRcmdMajor,
    makeDynamic,
    opusMajor,
    textNode,
} from '../../helpers/dynamic';

const PUB_TS = 1704067200;

/** 一张专栏载体 (plain article, 无 opus) */
function articleMajor(): BiliDynamic['modules']['module_dynamic']['major'] {
    return {
        type: 'MAJOR_TYPE_ARTICLE',
        none: null,
        blocked: null,
        article: {
            id: '1',
            jump_url: '//www.bilibili.com/read/cv1',
            title: '专栏标题',
            desc: '专栏正文',
            covers: ['http://i0.hdslb.com/bfs/article/cover.jpg'],
            label: '1656阅读',
        },
    };
}

/** 一张音频载体 */
function musicMajor(): BiliDynamic['modules']['module_dynamic']['major'] {
    return {
        type: 'MAJOR_TYPE_MUSIC',
        none: null,
        blocked: null,
        music: {
            id: '1200733368313970694',
            jump_url:
                '//www.bilibili.com/audio/au1200733368313970694',
            cover: 'http://i0.hdslb.com/bfs/music/cover.jpg',
            title: '曲名',
            label: 'UP 名',
        },
    };
}

/** 语料: 每种类型一张, 兼带边界 (无正文 / 原动态缺失 / 无封面) */
function corpus(): BiliDynamic[] {
    return [
        makeDynamic({
            id: '1',
            type: 'DYNAMIC_TYPE_DRAW',
            author: '符瑶koritsu',
            pubTs: PUB_TS,
            desc: desc('图文正文', [textNode('图文正文')]),
            major: opusMajor({
                title: '图文标题',
                summary: desc('图文正文'),
                pics: ['https://x/a.jpg', 'https://x/b.jpg'],
            }),
        }),
        makeDynamic({
            id: '2',
            type: 'DYNAMIC_TYPE_WORD',
            author: '符瑶koritsu',
            pubTs: PUB_TS,
            desc: desc('纯文字动态'),
        }),
        makeDynamic({
            id: '3',
            type: 'DYNAMIC_TYPE_AV',
            author: '栞栞Shiori',
            pubTs: PUB_TS,
            major: archiveMajor({
                bvid: 'BV15gx36xE92',
                title: '视频标题',
                desc: '视频简介',
                durationText: '01:17',
                cover: 'http://i0.hdslb.com/bfs/archive/cover.jpg',
            }),
        }),
        makeDynamic({
            id: '4',
            type: 'DYNAMIC_TYPE_ARTICLE',
            author: '专栏作者',
            pubTs: PUB_TS,
            major: articleMajor(),
        }),
        makeDynamic({
            id: '5',
            type: 'DYNAMIC_TYPE_MUSIC',
            author: '音乐 UP',
            pubTs: PUB_TS,
            desc: desc('音频简介'),
            major: musicMajor(),
        }),
        makeDynamic({
            id: '6',
            type: 'DYNAMIC_TYPE_FORWARD',
            author: '转发的人',
            pubTs: PUB_TS,
            desc: desc('转发语'),
            orig: makeDynamic({
                id: '7',
                type: 'DYNAMIC_TYPE_DRAW',
                author: '原作者',
                pubTs: PUB_TS,
                major: opusMajor({
                    summary: desc('原动态正文'),
                    pics: ['https://x/orig.jpg'],
                }),
            }),
        }),
        makeDynamic({
            id: '8',
            type: 'DYNAMIC_TYPE_FORWARD',
            author: '转发的人',
            pubTs: PUB_TS,
            desc: desc('转发语'),
            orig: null,
        }),
        makeDynamic({
            id: '9',
            type: 'DYNAMIC_TYPE_DRAW',
            author: '空正文',
            pubTs: PUB_TS,
        }),
        makeDynamic({
            id: '10',
            type: 'DYNAMIC_TYPE_LIVE_RCMD',
            author: '直播 UP',
            pubTs: PUB_TS,
            major: liveRcmdMajor({
                roomId: 1234,
                title: '直播标题',
                parentAreaName: '虚拟主播',
                areaName: '虚拟主播',
                cover: 'http://i0.hdslb.com/bfs/live/cover.jpg',
            }),
        }),
    ];
}

describe('卡片模型与文本解析的一致性', () => {
    it('类型判断一致 (含直播推荐: 走直播载体卡)', () => {
        for (const item of corpus()) {
            const parsed = parseBiliDynamic(item);
            const model = buildDynCardModel(item);
            expect(model.kind, `id=${item.id_str}`).toBe(parsed.kind);
        }
    });

    it('跳转链接一致', () => {
        for (const item of corpus()) {
            const parsed = parseBiliDynamic(item);
            const model = buildDynCardModel(item);
            expect(model.jumpUrl, `id=${item.id_str}`).toBe(
                parsed.jumpUrl,
            );
        }
    });

    it('链接始终是绝对 https', () => {
        for (const item of corpus()) {
            expect(buildDynCardModel(item).jumpUrl).toMatch(
                /^https:\/\//,
            );
        }
    });

    it('首行摘要都以时间戳开头', () => {
        for (const item of corpus()) {
            expect(buildDynCardModel(item).headline).toMatch(
                /^\[\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}\]/,
            );
        }
    });

    it('文本路径有配图时, 卡片模型也有图可看', () => {
        for (const item of corpus()) {
            const parsed = parseBiliDynamic(item);
            if (parsed.images.length === 0) {
                continue;
            }
            // 视频/专栏的封面归到媒体卡, 不算网格图
            const model = buildDynCardModel(item);
            const visible =
                model.allImages.length +
                model.images.length +
                (model.media?.cover ? 1 : 0);
            expect(visible, `id=${item.id_str}`).toBeGreaterThan(0);
        }
    });

    it('原动态缺失时文本与卡片都落到转发分支', () => {
        const item = corpus().find((entry) => entry.id_str === '8');
        expect(item).toBeDefined();
        if (!item) {
            return;
        }
        expect(parseBiliDynamic(item).kind).toBe('forward');
        const model = buildDynCardModel(item);
        expect(model.kind).toBe('forward');
        expect(model.forward?.deleted).toBe(true);
    });
});

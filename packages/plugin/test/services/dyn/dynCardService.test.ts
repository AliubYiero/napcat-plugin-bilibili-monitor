/**
 * 动态卡片片段测试
 *
 * 只断言「片段里有什么」: 选择器、外框宽度、边框与底边距、昵称色、
 * 网格列数、+N 角标、转发子卡与已删除文案。不断言整段 HTML 快照,
 * 那样每次微调样式都会碎。
 */
import { describe, expect, it } from 'vitest';
import { buildDynCardModel } from '../../../src/services/dyn/dynCardModel';
import {
    buildDynCardMarkup,
    DYN_CARD_CONTENT_WIDTH,
    DYN_CARD_OUTER_WIDTH,
    DYN_CARD_SELECTOR,
} from '../../../src/services/dyn/dynCardService';
import type { BiliDynamic } from '../../../src/store/BiliDynamic.type';
import {
    desc,
    emojiNode,
    makeDynamic,
    opusMajor,
    reserveAdditional,
    textNode,
    topicInfo,
    ugcSeasonMajor,
} from '../../helpers/dynamic';

/** 出片段的快捷方式 */
function markupOf(item: BiliDynamic) {
    return buildDynCardMarkup(buildDynCardModel(item));
}

/** 带 n 张配图的图文动态 */
function withPics(count: number): BiliDynamic {
    return makeDynamic({
        type: 'DYNAMIC_TYPE_DRAW',
        author: '符瑶koritsu',
        desc: desc('今天也在营业'),
        major: opusMajor({
            pics: Array.from(
                { length: count },
                (_, index) => `https://x/pic-${index}.jpg`,
            ),
        }),
    });
}

describe('buildDynCardMarkup 版式约束', () => {
    it('选择器与卡片根节点一致', () => {
        const markup = markupOf(withPics(1));
        expect(markup.selector).toBe(DYN_CARD_SELECTOR);
        expect(markup.html).toContain(
            `id="${DYN_CARD_SELECTOR.slice(1)}"`,
        );
    });

    it('固定 700 内容宽, 外框含边框共 702', () => {
        expect(DYN_CARD_CONTENT_WIDTH).toBe(700);
        expect(DYN_CARD_OUTER_WIDTH).toBe(702);
        const { css } = markupOf(withPics(1));
        expect(css).toContain('width: 702px');
        expect(css).toContain('border: 1px solid #E3E5E7');
    });

    it('外框不画圆角, 只保留 16px 底边距 (不渲染 footer)', () => {
        const { css, html } = markupOf(withPics(1));
        expect(html).not.toContain('footer');
        // 底部 16px 由外框 padding 提供 (footer 已移除)
        expect(css).toMatch(
            /#bili-dyn-card \{\n\s*width: 702px;\n\s*padding: 16px;/,
        );
        // 外框规则块里不应出现圆角
        const rootRule = css.slice(
            css.indexOf('#bili-dyn-card {'),
            css.indexOf('#bili-dyn-card .dyn-head {'),
        );
        expect(rootRule).not.toContain('border-radius');
    });
});

describe('buildDynCardMarkup 卡头', () => {
    it('大会员昵称按接口色内联染色', () => {
        const item = withPics(1);
        item.modules.module_author.vip = {
            ...item.modules.module_author.vip,
            status: 1,
            nickname_color: '#00AEEC',
        };
        const { html } = markupOf(item);
        expect(html).toContain('color: #00AEEC');
    });

    it('时间行是绝对时间 + 动作文案', () => {
        const item = withPics(1);
        item.modules.module_author.pub_ts = '1704067200';
        const { html } = markupOf(item);
        expect(html).toContain('2024/01/01 08:00:00');
        expect(html).toContain('发送了动态');
    });

    it('正文按富文本节点渲染: AT 染色, 表情出图并带原文兜底', () => {
        const item = makeDynamic({
            type: 'DYNAMIC_TYPE_DRAW',
            desc: desc('看看 @某人 [狗头]', [
                textNode('看看 '),
                {
                    ...textNode('@某人'),
                    type: 'RICH_TEXT_NODE_TYPE_AT',
                },
                textNode(' '),
                emojiNode('[狗头]', 'https://x/doge.gif'),
            ]),
        });
        const { html } = markupOf(item);
        expect(html).toContain('<span class="dyn-link">@某人</span>');
        expect(html).toContain('class="dyn-emoji"');
        expect(html).toContain('alt="[狗头]"');
    });

    it('大表情 (emoji.size=2) 追加 large 类', () => {
        const item = makeDynamic({
            type: 'DYNAMIC_TYPE_DRAW',
            desc: desc('喵 [大狗头]', [
                textNode('喵 '),
                emojiNode(
                    '[大狗头]',
                    'https://x/big.gif',
                    undefined,
                    2,
                ),
            ]),
        });
        const { html, css } = markupOf(item);
        expect(html).toContain('class="dyn-emoji large"');
        expect(css).toContain('.dyn-emoji.large');
    });

    it('表情 size 为 1 时不带 large 类', () => {
        const item = makeDynamic({
            type: 'DYNAMIC_TYPE_DRAW',
            desc: desc('喵 [小表情]', [
                textNode('喵 '),
                emojiNode(
                    '[小表情]',
                    'https://x/small.gif',
                    undefined,
                    1,
                ),
            ]),
        });
        const { html } = markupOf(item);
        expect(html).toContain('class="dyn-emoji"');
        expect(html).not.toContain('dyn-emoji large');
    });

    it('正文里的尖括号被转义', () => {
        const item = makeDynamic({
            type: 'DYNAMIC_TYPE_DRAW',
            desc: desc('<script>alert(1)</script>'),
        });
        const { html } = markupOf(item);
        expect(html).not.toContain('<script>');
        expect(html).toContain('&lt;script&gt;');
    });

    it('has_more 时补省略号', () => {
        const summary = desc('很长很长的正文');
        summary.has_more = true;
        const item = makeDynamic({
            type: 'DYNAMIC_TYPE_DRAW',
            major: opusMajor({ summary }),
        });
        expect(markupOf(item).html).toContain('dyn-ellipsis');
    });
});

describe('buildDynCardMarkup 图片网格', () => {
    it('1 张走单图, 2/4 张两列, 其余三列', () => {
        expect(markupOf(withPics(1)).html).toContain(
            'dyn-grid-single',
        );
        expect(markupOf(withPics(2)).html).toContain('dyn-grid-2');
        expect(markupOf(withPics(4)).html).toContain('dyn-grid-2');
        expect(markupOf(withPics(3)).html).toContain('dyn-grid-3');
        expect(markupOf(withPics(9)).html).toContain('dyn-grid-3');
    });

    it('超过 9 张时第 9 格右下角标 +N', () => {
        const { html } = markupOf(withPics(12));
        expect(html).toContain('dyn-grid-more');
        expect(html).toContain('+3');
        // 只有 9 个格子
        expect(html.split('class="dyn-grid-item"').length - 1).toBe(
            9,
        );
    });

    it('没有配图时不渲染网格', () => {
        const item = makeDynamic({
            type: 'DYNAMIC_TYPE_DRAW',
            desc: desc('纯文字'),
        });
        expect(markupOf(item).html).not.toContain('dyn-grid');
    });
});

describe('buildDynCardMarkup 转发子卡', () => {
    it('原动态已删除时只留一行灰字', () => {
        const item = makeDynamic({
            type: 'DYNAMIC_TYPE_FORWARD',
            desc: desc('转发语'),
            orig: null,
        });
        const { html } = markupOf(item);
        expect(html).toContain('原动态已删除');
        expect(html).toContain('dyn-forward-deleted');
    });

    it('原动态存在时内嵌作者与正文', () => {
        const orig = makeDynamic({
            type: 'DYNAMIC_TYPE_DRAW',
            author: '原作者',
            major: opusMajor({ summary: desc('原动态正文') }),
        });
        const item = makeDynamic({
            type: 'DYNAMIC_TYPE_FORWARD',
            desc: desc('转发语'),
            orig,
        });
        const { html } = markupOf(item);
        expect(html).toContain('原作者');
        expect(html).toContain('原动态正文');
        expect(html).toContain('dyn-forward');
    });

    it('原动态是合集时子卡标签为「合集」', () => {
        const orig = makeDynamic({
            type: 'DYNAMIC_TYPE_UGC_SEASON',
            author: '合集作者',
            major: ugcSeasonMajor({
                bvid: 'BV1xx411c7mD',
                title: '合集标题',
                durationText: '05:54',
            }),
        });
        const item = makeDynamic({
            type: 'DYNAMIC_TYPE_FORWARD',
            desc: desc('转发语'),
            orig,
        });
        const { html } = markupOf(item);

        // 子卡媒体卡与主卡同标签: 只有 archive 才是「视频」
        expect(html).toContain('dyn-media-badge">合集');
        expect(html).not.toContain('dyn-media-badge">视频');
    });
});

describe('buildDynCardMarkup 话题与预约', () => {
    it('话题行插在标题之后、正文之前', () => {
        const item = makeDynamic({
            type: 'DYNAMIC_TYPE_DRAW',
            desc: desc('正文内容'),
            major: opusMajor({
                title: '标题行',
                summary: desc('正文内容'),
            }),
            topic: topicInfo('叽叽喳喳喵喵赛'),
        });
        const { html, css } = markupOf(item);
        expect(html).toContain('dyn-topic');
        expect(html).toContain('叽叽喳喳喵喵赛');
        expect(html.indexOf('dyn-title')).toBeLessThan(
            html.indexOf('dyn-topic'),
        );
        expect(html.indexOf('dyn-topic')).toBeLessThan(
            html.indexOf('dyn-text'),
        );
        expect(css).toContain('#00699D');
    });

    it('无话题时不渲染话题行', () => {
        const { html } = markupOf(withPics(1));
        expect(html).not.toContain('dyn-topic');
    });

    it('预约卡渲染在附图之后', () => {
        const item = makeDynamic({
            type: 'DYNAMIC_TYPE_FORWARD',
            desc: desc('叽叽咕咕'),
            orig: makeDynamic({
                type: 'DYNAMIC_TYPE_DRAW',
                author: '鹿卡上学不迟到',
                major: opusMajor({
                    title: '喵喵争夺赛',
                    summary: desc('原动态正文'),
                    pics: ['https://x/pic-0.jpg'],
                }),
                additional: reserveAdditional({
                    title: '直播预约：喵喵争夺赛',
                    desc1: '今天 18:00 直播',
                    desc2: '287人预约',
                    buttonText: '预约',
                }),
            }),
        });
        const { html } = markupOf(item);
        expect(html).toContain('dyn-reserve');
        expect(html).toContain('直播预约：喵喵争夺赛');
        expect(html).toContain('今天 18:00 直播');
        expect(html).toContain('287人预约');
        expect(html).toContain('预约</button>');
        expect(html.indexOf('dyn-grid')).toBeLessThan(
            html.indexOf('dyn-reserve'),
        );
        // 子卡内用反色底
        expect(html).toContain('dyn-reserve-inverse');
    });

    it('按钮禁用时带 disabled 类', () => {
        const item = makeDynamic({
            desc: desc('正文'),
            additional: reserveAdditional({
                title: '直播预约',
                buttonText: '预约',
                disable: 1,
            }),
        });
        expect(markupOf(item).html).toContain('uncheck disabled');
    });
});

describe('buildDynCardMarkup 媒体卡', () => {
    it('无封面时画占位灰块', () => {
        const item = makeDynamic({
            type: 'DYNAMIC_TYPE_AV',
            major: {
                type: 'MAJOR_TYPE_ARCHIVE',
                none: null,
                blocked: null,
                archive: {
                    type: 0,
                    bvid: 'BV1xx',
                    aid: 1,
                    cover: '',
                    jump_url: '',
                    stat: { danmaku: '', play: '', vt: '' },
                    duration_text: '01:17',
                    title: '标题',
                    desc: '简介',
                    badge: {
                        icon_url: '',
                        text: '',
                        bg_color: '',
                        color: '',
                    },
                    enable_vt: 0,
                    disable_preview: 0,
                    premiere_online: '',
                    stat_hidden: 0,
                },
            },
        });
        const { html } = markupOf(item);
        expect(html).toContain('dyn-media-cover-empty');
        expect(html).toContain('01:17');
    });
});

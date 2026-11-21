/**
 * 动态卡片模型测试
 *
 * 模型是纯函数: 原始 BiliDynamic 进, 卡片数据出。这里断言的是
 * 「卡上最终能看到什么」——昵称色、粉丝牌数字、图片张数、媒体卡
 * 的标题与跳转、转发子卡是否被判定为已删除。
 *
 * 渲染 (HTML/CSS) 不在这里断言, 见 dynCardService.test.ts。
 */
import { describe, expect, it } from 'vitest';
import {
    buildArchiveCardModel,
    buildDynCardModel,
    DEFAULT_VIP_NAME_COLOR,
    DYN_CARD_MAX_IMAGES,
    normalizeImageUrl,
} from '../../../src/services/dyn/dynCardModel';
import type {
    BiliDynamic,
    DecorationCard,
    MajorContent,
} from '../../../src/store/BiliDynamic.type';
import {
    archiveMajor,
    coursesMajor,
    desc,
    liveRcmdMajor,
    makeDynamic,
    opusMajor,
    picNode,
    reserveAdditional,
    textNode,
    topicInfo,
} from '../../helpers/dynamic';

/** 2024-01-01T00:00:00Z, 东八区即 2024/01/01 08:00:00 */
const PUB_TS = 1704067200;
const PUB_TIME = '2024/01/01 08:00:00';

/** 覆盖大会员信息 */
function withVip(
    item: BiliDynamic,
    status: number,
    nicknameColor: string,
): BiliDynamic {
    item.modules.module_author.vip = {
        ...item.modules.module_author.vip,
        status,
        nickname_color: nicknameColor,
    };
    return item;
}

/** 覆盖粉丝牌 */
function withDecoration(item: BiliDynamic): BiliDynamic {
    const card: DecorationCard = {
        id: '1',
        item_id: '1',
        name: '粉丝牌',
        card_url: 'https://i0.hdslb.com/bfs/garb/item/card.png',
        big_card_url: 'https://i0.hdslb.com/bfs/garb/item/card.png',
        card_type: '1',
        expire_time: '0',
        card_type_name: '粉丝牌',
        jump_url: '',
        fan: {
            is_fan: '1',
            number: '3883',
            color: '#5462d3',
            name: '塔克Tako',
            num_desc: '003883',
            num_prefix: '',
            color_format: {
                start_point: '0,0',
                end_point: '0,100',
                colors: ['#5462d3FF', '#5462d3FF'],
                gradients: ['0', '100'],
            },
        },
        image_enhance: 'https://i0.hdslb.com/bfs/garb/item/card.png',
        image_group: null,
    };
    item.modules.module_author.decoration_card = card;
    return item;
}

/** 一张番剧载体 */
function pgcMajor(): MajorContent {
    return {
        type: 'MAJOR_TYPE_PGC',
        none: null,
        blocked: null,
        pgc: {
            type: 1,
            sub_type: 1,
            season_id: '1',
            epid: '2',
            title: '番剧名',
            cover: 'http://i0.hdslb.com/bfs/bangumi/cover.jpg',
            badge: {
                icon_url: '',
                text: '更新至第3话',
                bg_color: '',
                color: '',
            },
            jump_url: '//www.bilibili.com/bangumi/play/ss1',
            stat: { danmaku: '', play: '1000', vt: '' },
            enable_vt: 0,
            stat_hidden: 0,
        },
    };
}

describe('buildDynCardModel 时间与头部', () => {
    it('时间取绝对时间, 月日补零, 不用相对时间', () => {
        const model = buildDynCardModel(
            makeDynamic({
                author: '栞栞Shiori',
                pubTs: PUB_TS,
                type: 'DYNAMIC_TYPE_DRAW',
                major: opusMajor({ summary: desc('正文') }),
            }),
        );
        expect(model.timeText).toBe(PUB_TIME);
        expect(model.headline).toBe(
            `[${PUB_TIME}] 「栞栞Shiori」 发送了动态`,
        );
    });

    it('作者名缺失时头部行与作者位都回退到作者 id', () => {
        const model = buildDynCardModel(
            makeDynamic({
                author: '',
                authorMid: '690608693',
                pubTs: PUB_TS,
                type: 'DYNAMIC_TYPE_DRAW',
                major: opusMajor({ summary: desc('正文') }),
            }),
        );
        expect(model.author.name).toBe('690608693');
        expect(model.headline).toBe(
            `[${PUB_TIME}] 「690608693」 发送了动态`,
        );
    });

    it('转发子卡的作者名回退到原作者 id, 不借外层作者', () => {
        const model = buildDynCardModel(
            makeDynamic({
                type: 'DYNAMIC_TYPE_FORWARD',
                author: '转发者',
                authorMid: '690608693',
                desc: desc('转发语'),
                orig: makeDynamic({
                    type: 'DYNAMIC_TYPE_DRAW',
                    author: '',
                    authorMid: '1550656130',
                    major: opusMajor({ summary: desc('原动态正文') }),
                }),
            }),
        );
        expect(model.forward?.author?.name).toBe('1550656130');
    });

    it('优先用接口给的动作文案', () => {
        const item = makeDynamic({
            type: 'DYNAMIC_TYPE_DRAW',
            major: opusMajor({ summary: desc('正文') }),
        });
        item.modules.module_author.pub_action = '投稿了视频';
        expect(buildDynCardModel(item).actionText).toBe('投稿了视频');
    });
});

describe('buildDynCardModel 大会员', () => {
    it('大会员取接口昵称色', () => {
        const model = buildDynCardModel(
            withVip(makeDynamic({ author: '会员' }), 1, '#00AEEC'),
        );
        expect(model.author.isVip).toBe(true);
        expect(model.author.nameColor).toBe('#00AEEC');
    });

    it('大会员但昵称色为空时回退主题粉', () => {
        const model = buildDynCardModel(
            withVip(makeDynamic({ author: '会员' }), 1, ''),
        );
        expect(model.author.nameColor).toBe(DEFAULT_VIP_NAME_COLOR);
    });

    it('非大会员不染色', () => {
        const model = buildDynCardModel(
            withVip(makeDynamic({ author: '路人' }), 0, '#00AEEC'),
        );
        expect(model.author.isVip).toBe(false);
        expect(model.author.nameColor).toBeNull();
    });
});

describe('buildDynCardModel 粉丝牌', () => {
    it('渲染粉丝牌图片与补零后的数字', () => {
        const model = buildDynCardModel(
            withDecoration(makeDynamic()),
        );
        expect(model.ornament).not.toBeNull();
        expect(model.ornament?.number).toBe('003883');
        expect(model.ornament?.imageUrl).toBe(
            'https://i0.hdslb.com/bfs/garb/item/card.png',
        );
    });

    it('没有粉丝牌时不产出装饰', () => {
        expect(buildDynCardModel(makeDynamic()).ornament).toBeNull();
    });
});

describe('buildDynCardModel 图片', () => {
    it('超过 9 张只留 9 张并记下溢出数, 附图消息仍拿全量', () => {
        const pics = Array.from(
            { length: 12 },
            (_, index) => `http://i0.hdslb.com/bfs/pic/${index}.jpg`,
        );
        const model = buildDynCardModel(
            makeDynamic({
                type: 'DYNAMIC_TYPE_DRAW',
                major: opusMajor({ pics, summary: desc('图集') }),
            }),
        );
        expect(model.images).toHaveLength(DYN_CARD_MAX_IMAGES);
        expect(model.overflow).toBe(3);
        expect(model.allImages).toHaveLength(12);
    });

    it('图片链接归一成 https', () => {
        const model = buildDynCardModel(
            makeDynamic({
                type: 'DYNAMIC_TYPE_DRAW',
                major: opusMajor({
                    pics: ['//i0.hdslb.com/bfs/pic/a.jpg'],
                    summary: desc('图集'),
                }),
            }),
        );
        expect(model.images[0].url).toBe(
            'https://i0.hdslb.com/bfs/pic/a.jpg',
        );
    });

    it('正文里的图片占位节点不算正文', () => {
        const model = buildDynCardModel(
            makeDynamic({
                type: 'DYNAMIC_TYPE_DRAW',
                desc: desc('看这张', [
                    textNode('看这张'),
                    picNode('查看图片(1)', ['https://x/a.jpg']),
                ]),
            }),
        );
        expect(model.body?.text).toBe('看这张');
    });
});

describe('buildDynCardModel 正文', () => {
    it('has_more 转到模型的 hasMore', () => {
        const summary = desc('长文');
        summary.has_more = true;
        const model = buildDynCardModel(
            makeDynamic({
                type: 'DYNAMIC_TYPE_DRAW',
                major: opusMajor({ summary, title: '标题' }),
            }),
        );
        expect(model.title).toBe('标题');
        expect(model.body?.hasMore).toBe(true);
    });

    it('没有正文时 body 为 null', () => {
        expect(buildDynCardModel(makeDynamic()).body).toBeNull();
    });

    it('正文里的 [图片] 占位被剔除 (卡片另有图集)', () => {
        const summary = desc('正文[图片]\n后续', [
            textNode('正文'),
            textNode('[图片]'),
            textNode('\n后续'),
        ]);
        const model = buildDynCardModel(
            makeDynamic({
                type: 'DYNAMIC_TYPE_DRAW',
                major: opusMajor({ summary }),
            }),
        );
        expect(model.body?.text).toBe('正文\n后续');
        expect(model.body?.nodes).toHaveLength(2);
    });
});

describe('buildDynCardModel 转发', () => {
    it('原动态缺失时子卡标记为已删除', () => {
        const model = buildDynCardModel(
            makeDynamic({
                type: 'DYNAMIC_TYPE_FORWARD',
                desc: desc('转发语'),
                orig: null,
            }),
        );
        expect(model.kind).toBe('forward');
        expect(model.forward?.deleted).toBe(true);
    });

    it('原动态存在时子卡带作者与配图', () => {
        const orig = makeDynamic({
            type: 'DYNAMIC_TYPE_DRAW',
            author: '原作者',
            pubTs: PUB_TS,
            major: opusMajor({
                summary: desc('原动态正文'),
                pics: ['https://x/a.jpg'],
            }),
        });
        const model = buildDynCardModel(
            makeDynamic({
                type: 'DYNAMIC_TYPE_FORWARD',
                desc: desc('转发语'),
                orig,
            }),
        );
        expect(model.forward?.deleted).toBe(false);
        expect(model.forward?.author?.name).toBe('原作者');
        expect(model.forward?.images).toHaveLength(1);
    });
});

describe('buildDynCardModel 载体卡', () => {
    it('视频卡带封面/标题/时长/跳转', () => {
        const model = buildDynCardModel(
            makeDynamic({
                type: 'DYNAMIC_TYPE_AV',
                major: archiveMajor({
                    bvid: 'BV15gx36xE92',
                    title: '小栞的だいあるのーと',
                    desc: 'bgm：だいあるのーと',
                    durationText: '01:17',
                    cover: 'http://i0.hdslb.com/bfs/archive/cover.jpg',
                }),
            }),
        );
        expect(model.kind).toBe('video');
        expect(model.media?.cover).toBe(
            'https://i0.hdslb.com/bfs/archive/cover.jpg',
        );
        expect(model.media?.title).toBe('小栞的だいあるのーと');
        expect(model.media?.durationTime).toBe('01:17');
        expect(model.media?.badge).toBe('视频');
        expect(model.media?.jumpUrl).toBe(
            'https://www.bilibili.com/video/BV15gx36xE92',
        );
    });

    it('番剧作者是合成作者; 数据行保留非零播放数', () => {
        const model = buildDynCardModel(
            makeDynamic({
                type: 'DYNAMIC_TYPE_PGC_UNION',
                author: '番剧名',
                major: pgcMajor(),
            }),
        );
        expect(model.kind).toBe('pgc');
        expect(model.author.isSynthetic).toBe(true);
        expect(model.media?.stats[0]?.icon).toBe('play');
        expect(model.media?.stats[0]?.text).toBe('1000');
        expect(model.media?.jumpUrl).toBe(
            'https://www.bilibili.com/bangumi/play/ss1',
        );
    });

    it('真实 UP 不是合成作者', () => {
        const model = buildDynCardModel(
            makeDynamic({
                type: 'DYNAMIC_TYPE_AV',
                major: archiveMajor({ bvid: 'BV1xx' }),
            }),
        );
        expect(model.author.isSynthetic).toBe(false);
    });

    it('课程卡: 标题/简介 + 课堂图标带状态栏', () => {
        const model = buildDynCardModel(
            makeDynamic({
                type: 'DYNAMIC_TYPE_COURSES_SEASON',
                author: '三十的前端课',
                pubAction: '发布了课程',
                major: coursesMajor({
                    title: '企业级AI应用开发实战(js版)',
                    subTitle: '面向前端的AI应用开发实战课',
                    desc: '已完结 | 共67课时',
                }),
            }),
        );
        expect(model.kind).toBe('courses');
        expect(model.actionText).toBe('发布了课程');
        expect(model.media?.badge).toBe('课堂');
        expect(model.media?.title).toBe('企业级AI应用开发实战(js版)');
        expect(model.media?.subtitle).toBe(
            '面向前端的AI应用开发实战课',
        );
        expect(model.media?.stats).toEqual([
            { icon: 'courses', text: '已完结 | 共67课时' },
        ]);
    });

    it('更新课程: 简介可空, 状态栏照常显示', () => {
        const model = buildDynCardModel(
            makeDynamic({
                type: 'DYNAMIC_TYPE_COURSES_BATCH',
                author: '三十的前端课',
                pubAction: '更新了课程',
                major: coursesMajor({
                    title: '6-10热门视频评论缓存',
                    subTitle: '',
                    desc: '给前端的java速通课',
                }),
            }),
        );
        expect(model.kind).toBe('courses');
        expect(model.actionText).toBe('更新了课程');
        expect(model.media?.subtitle).toBe('');
        expect(model.media?.stats).toEqual([
            { icon: 'courses', text: '给前端的java速通课' },
        ]);
    });

    it('课程卡没有状态栏时不画数据行', () => {
        const model = buildDynCardModel(
            makeDynamic({
                type: 'DYNAMIC_TYPE_COURSES_BATCH',
                major: coursesMajor({ title: '无状态栏课程' }),
            }),
        );
        expect(model.media?.stats).toEqual([]);
    });
});

describe('直播推荐载体卡', () => {
    const live = () =>
        makeDynamic({
            type: 'DYNAMIC_TYPE_LIVE_RCMD',
            author: '主播',
            pubTs: PUB_TS,
            major: liveRcmdMajor({
                roomId: 1234,
                title: '直播标题',
                parentAreaName: '虚拟主播',
                areaName: '唱歌',
                watchedText: '420人看过',
                cover: 'http://i0.hdslb.com/bfs/live/cover.jpg',
            }),
        });

    it('live_rcmd 的 JSON 字符串被二次解析成直播卡', () => {
        const model = buildDynCardModel(live());
        expect(model.kind).toBe('live');
        expect(model.actionText).toBe('开始了直播');
        expect(model.media?.kind).toBe('live');
        expect(model.media?.cover).toBe(
            'https://i0.hdslb.com/bfs/live/cover.jpg',
        );
        expect(model.media?.title).toBe('直播标题');
        expect(model.media?.badge).toBe('直播');
        expect(model.media?.subtitle).toBe('');
        expect(
            model.media?.stats.map((item) => item.text).join(' '),
        ).toContain('虚拟主播 - 唱歌 · 420人看过');
    });

    it('跳转到直播间而不是动态页', () => {
        expect(buildDynCardModel(live()).jumpUrl).toBe(
            'https://live.bilibili.com/1234',
        );
    });

    it('live_rcmd 解析失败时只留卡头, 不抛异常', () => {
        const model = buildDynCardModel(
            makeDynamic({
                type: 'DYNAMIC_TYPE_LIVE_RCMD',
                author: '主播',
                pubTs: PUB_TS,
                major: liveRcmdMajor({ rawOverride: '{坏数据' }),
            }),
        );
        expect(model.kind).toBe('live');
        expect(model.media).toBeNull();
    });
});

describe('话题与预约', () => {
    it('话题折叠成名称与跳转', () => {
        const model = buildDynCardModel(
            makeDynamic({
                desc: desc('正文'),
                topic: topicInfo('叽叽喳喳喵喵赛'),
            }),
        );
        expect(model.topic?.name).toBe('叽叽喳喳喵喵赛');
        expect(model.topic?.jumpUrl).toContain('topic-detail');
    });

    it('没有话题时为空', () => {
        const model = buildDynCardModel(
            makeDynamic({ desc: desc('正文') }),
        );
        expect(model.topic).toBeNull();
    });

    it('预约卡收集非空文案 (忽略 visible)', () => {
        const model = buildDynCardModel(
            makeDynamic({
                desc: desc('正文'),
                additional: reserveAdditional({
                    title: '直播预约：叽叽喳喳喵喵争夺赛',
                    desc1: '今天 18:00 直播',
                    desc2: '287人预约',
                    buttonText: '预约',
                }),
            }),
        );
        expect(model.reserve).toEqual({
            title: '直播预约：叽叽喳喳喵喵争夺赛',
            descs: ['今天 18:00 直播', '287人预约'],
            buttonText: '预约',
            disabled: false,
        });
    });

    it('按钮 disable=1 时标记为禁用', () => {
        const model = buildDynCardModel(
            makeDynamic({
                additional: reserveAdditional({
                    title: '直播预约',
                    disable: 1,
                }),
            }),
        );
        expect(model.reserve?.disabled).toBe(true);
    });

    it('没有附加内容时不画预约卡', () => {
        expect(buildDynCardModel(makeDynamic()).reserve).toBeNull();
    });

    it('转发子卡带上原动态的话题与预约', () => {
        const model = buildDynCardModel(
            makeDynamic({
                type: 'DYNAMIC_TYPE_FORWARD',
                desc: desc('叽叽咕咕'),
                orig: makeDynamic({
                    type: 'DYNAMIC_TYPE_DRAW',
                    author: '鹿卡上学不迟到',
                    desc: desc('原动态正文'),
                    major: opusMajor({
                        title: '喵喵争夺赛',
                        summary: desc('原动态正文'),
                    }),
                    topic: topicInfo('叽叽喳喳喵喵赛'),
                    additional: reserveAdditional({
                        title: '直播预约：喵喵争夺赛',
                        desc2: '287人预约',
                    }),
                }),
            }),
        );
        expect(model.forward?.topic?.name).toBe('叽叽喳喳喵喵赛');
        expect(model.forward?.reserve?.title).toBe(
            '直播预约：喵喵争夺赛',
        );
        expect(model.forward?.reserve?.descs).toEqual(['287人预约']);
    });
});

describe('normalizeImageUrl', () => {
    it('协议相对与明文 http 都升到 https', () => {
        expect(normalizeImageUrl('//i0.hdslb.com/a.jpg')).toBe(
            'https://i0.hdslb.com/a.jpg',
        );
        expect(normalizeImageUrl('http://i0.hdslb.com/a.jpg')).toBe(
            'https://i0.hdslb.com/a.jpg',
        );
        expect(normalizeImageUrl('https://i0.hdslb.com/a.jpg')).toBe(
            'https://i0.hdslb.com/a.jpg',
        );
    });

    it('空串保持空串', () => {
        expect(normalizeImageUrl('')).toBe('');
    });
});

describe('buildArchiveCardModel', () => {
    const ARCHIVE = {
        bvid: 'BV1xx411c7mD',
        title: '猫猫争夺赛',
        cover: 'https://i0.hdslb.com/a.jpg',
        durationText: '12:34',
        pubdate: PUB_TS,
        view: 2333,
        danmaku: 12,
        uname: '鹿卡',
        mid: '690608693',
    };

    it('作者位的头像取输入的头像', () => {
        const card = buildArchiveCardModel({
            ...ARCHIVE,
            avatar: 'https://i0.hdslb.com/bfs/face/a.jpg',
        });
        expect(card.author.name).toBe('鹿卡');
        expect(card.author.avatar).toBe(
            'https://i0.hdslb.com/bfs/face/a.jpg',
        );
    });

    it('没有头像时作者位为空串, 不退回其它字段', () => {
        const card = buildArchiveCardModel({
            ...ARCHIVE,
            avatar: '',
        });
        expect(card.author.avatar).toBe('');
    });

    it('名称为空时作者位退回 mid', () => {
        const card = buildArchiveCardModel({
            ...ARCHIVE,
            uname: '',
            avatar: '',
        });
        expect(card.author.name).toBe('690608693');
    });

    it('头像协议相对时升到 https', () => {
        const card = buildArchiveCardModel({
            ...ARCHIVE,
            avatar: '//i0.hdslb.com/bfs/face/a.jpg',
        });
        expect(card.author.avatar).toBe(
            'https://i0.hdslb.com/bfs/face/a.jpg',
        );
    });
});

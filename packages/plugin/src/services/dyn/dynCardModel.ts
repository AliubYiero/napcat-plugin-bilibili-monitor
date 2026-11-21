/**
 * 动态卡片模型（纯函数模块）
 *
 * 把原始 BiliDynamic 折叠成「卡片要画什么」的结构数据, 与
 * `parserService` 的文本解析互不依赖: 后者服务纯文本回退, 前者服务
 * HTML 渲染。两者共享同一份 fixtures 语料并由一致性测试互相校验。
 *
 * 本模块无 IO、不读配置、不拼 HTML。
 */

import type {
    AdditionalContent,
    ArchiveContent,
    BiliDynamic,
    ColorFormat,
    DescInfo,
    LivePlayInfo,
    LiveRcmdContent,
    ModuleAuthor,
    Picture,
    RichTextNode,
    TopicInfo,
} from '../../store/BiliDynamic.type';
import {
    formatArea,
    formatTime,
    resolveAuthorName,
    roomUrl,
} from '../../utils/format';

/** 图片网格最多展示的张数, 超出部分以 +N 标注 */
export const DYN_CARD_MAX_IMAGES = 9;

/** 大会员昵称色的回退值（接口未给 nickname_color 时） */
export const DEFAULT_VIP_NAME_COLOR = '#FB7299';

/** 卡片形态标识（与 parserService 的 kind 集合保持一致） */
export type DynCardKind =
    | 'forward'
    | 'opus'
    | 'text'
    | 'video'
    | 'article'
    | 'music'
    | 'courses'
    | 'pgc'
    | 'ugc_season'
    | 'live'
    | 'fallback';

/** 网格中的一张图 */
export interface DynCardImage {
    url: string;
    /** 原始宽高, 未知时为 0（1 张图时用于保比例） */
    width: number;
    height: number;
}

/** 富文本正文: 节点优先, 文本用于节点缺失时兜底 */
export interface DynCardText {
    text: string;
    nodes: RichTextNode[];
    /** 接口标记正文被折叠（追加省略号） */
    hasMore: boolean;
}

/** 话题行（正文上方的一行话题入口） */
export interface DynCardTopic {
    name: string;
    jumpUrl: string;
}

/** 直播预约卡片 */
export interface DynCardReserve {
    title: string;
    /** 预约时间 / 预约人数等附属文案 */
    descs: string[];
    /** 按钮文案（如「预约」） */
    buttonText: string;
    /** 按钮禁用（接口 disable === 1） */
    disabled: boolean;
}

/** 卡头作者信息 */
export interface DynCardAuthor {
    name: string;
    avatar: string;
    /** 是否大会员（决定昵称是否染色） */
    isVip: boolean;
    /** 大会员昵称色, 非大会员为 null */
    nameColor: string | null;
    /** 合成作者（合集/番剧）: 头像是封面而非人物 */
    isSynthetic: boolean;
}

/** 渐变色标 */
export interface DynCardGradientStop {
    color: string;
    offset: string;
}

/** 粉丝牌渐变色（取接口 color_format 还原） */
export interface DynCardGradient {
    angle: number;
    stops: DynCardGradientStop[];
}

/** 卡头右侧的粉丝牌装饰 */
export interface DynCardOrnament {
    imageUrl: string;
    fanName: string;
    number: string;
    gradient: DynCardGradient | null;
}

/** 内容载体卡（视频/专栏/音频/课程/番剧/合集/直播） */
export interface DynCardMedia {
    kind:
        | 'video'
        | 'article'
        | 'music'
        | 'courses'
        | 'pgc'
        | 'ugc_season'
        | 'live';
    /** 封面 URL, 空串表示画占位灰块 */
    cover: string;
    title: string;
    subtitle: string;
    /** 封面右下角时长（视频 / 合集） */
    durationTime: string;
    /** 封面左上角类型标签（视频 / 直播 / 番剧 / 合集 / 课堂） */
    badge: string;
    /** 数据行（播放 / 弹幕 / 阅读 / 分区 / UP 主） */
    stats: DynCardStat[];
    jumpUrl: string;
}

/** 数据行图标类型, null 表示纯文本项 */
export type DynCardStatIcon =
    | 'play'
    | 'danmaku'
    | 'up'
    | 'courses'
    | null;

/** 数据行的一项: 有图标时 text 只放数值 */
export interface DynCardStat {
    icon: DynCardStatIcon;
    text: string;
}

/** 转发动态内嵌的原动态子卡 */
export interface DynCardForward {
    author: DynCardAuthor | null;
    timeText: string;
    title: string;
    topic: DynCardTopic | null;
    body: DynCardText | null;
    media: DynCardMedia | null;
    images: DynCardImage[];
    /** 超出 9 张的张数 */
    overflow: number;
    reserve: DynCardReserve | null;
    /** 原动态已删除（子卡只画一行灰字） */
    deleted: boolean;
}

/** 一张动态卡片 */
export interface DynCardModel {
    id: string;
    kind: DynCardKind;
    jumpUrl: string;
    author: DynCardAuthor;
    ornament: DynCardOrnament | null;
    /** `YYYY/MM/DD HH:mm:ss` */
    timeText: string;
    /** 动作文案（投稿了视频 …） */
    actionText: string;
    /** 首行摘要: `[时间] 「作者」 动作` */
    headline: string;
    /** 正文上方的加粗标题行, 空串表示不渲染 */
    title: string;
    /** 标题与正文之间的话题行 */
    topic: DynCardTopic | null;
    body: DynCardText | null;
    /** 内嵌网格用图（最多 9 张） */
    images: DynCardImage[];
    /** 外层全部附图（附图消息段用，不设上限） */
    allImages: DynCardImage[];
    /** 超出 9 张的张数 */
    overflow: number;
    media: DynCardMedia | null;
    /** 附图下方的直播预约卡片 */
    reserve: DynCardReserve | null;
    forward: DynCardForward | null;
}

// ==================== 工具 ====================

/** 零宽字符（含 U+200B 等） */
const ZERO_WIDTH_RE = /[\u200b-\u200d\ufeff]/g;

/** 清理零宽字符 */
function cleanText(text: string): string {
    return text.replace(ZERO_WIDTH_RE, '');
}

/** 链接归一: 补全协议相对链接, http 图床统一升到 https */
export function normalizeImageUrl(url: string): string {
    const trimmed = url?.trim() ?? '';
    if (!trimmed) return '';
    if (trimmed.startsWith('//')) return `https:${trimmed}`;
    if (trimmed.startsWith('http://')) {
        return `https://${trimmed.slice('http://'.length)}`;
    }
    return trimmed;
}

/** 六位十六进制色（接口给 RRGGBBAA, 丢掉 alpha） */
const HEX_COLOR_RE = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i;

function toCssColor(raw: string): string {
    const match = HEX_COLOR_RE.exec(raw?.trim() ?? '');
    return match ? `#${match[1]}` : raw;
}

/** `"0,100"` → [0, 100] */
function parsePoint(raw: string | undefined): [number, number] {
    const [x, y] = (raw ?? '').split(',').map(Number);
    return [Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0];
}

/** 接口的起止点+色标 → CSS 渐变（点数不足时返回 null） */
function buildFanGradient(
    format: ColorFormat | null | undefined,
): DynCardGradient | null {
    const colors = format?.colors ?? [];
    if (colors.length === 0) return null;

    const offsets = format?.gradients ?? [];
    const [sx, sy] = parsePoint(format?.start_point);
    const [ex, ey] = parsePoint(format?.end_point);

    const dx = ex - sx;
    const dy = ey - sy;
    let angle = 180;
    if (dx !== 0 || dy !== 0) {
        // CSS 角度: 0deg 朝上, 顺时针为正
        angle = (Math.atan2(dx, -dy) * 180) / Math.PI;
        if (angle < 0) angle += 360;
    }

    const stops: DynCardGradientStop[] = colors.map(
        (color, index) => ({
            color: toCssColor(color),
            offset: offsets[index] ? `${offsets[index]}%` : '',
        }),
    );
    if (stops.some((stop) => !stop.offset)) {
        const step = stops.length > 1 ? 100 / (stops.length - 1) : 0;
        stops.forEach((stop, index) => {
            if (!stop.offset)
                stop.offset = `${Math.round(step * index)}%`;
        });
    }
    return { angle: Math.round(angle), stops };
}

/** 图片字段 → 模型图片 */
function toImage(
    raw: { url?: string; width?: number; height?: number } | null,
): DynCardImage | null {
    const url = normalizeImageUrl(raw?.url ?? '');
    if (!url) return null;
    return {
        url,
        width: raw?.width ?? 0,
        height: raw?.height ?? 0,
    };
}

/** 图片列表截断到 9 张, 返回额外张数 */
function takeImages(images: DynCardImage[]): {
    images: DynCardImage[];
    overflow: number;
} {
    if (images.length <= DYN_CARD_MAX_IMAGES) {
        return { images, overflow: 0 };
    }
    return {
        images: images.slice(0, DYN_CARD_MAX_IMAGES),
        overflow: images.length - DYN_CARD_MAX_IMAGES,
    };
}

/** 一份正文是否有内容 */
function hasContent(desc: DescInfo | null | undefined): boolean {
    return (
        (desc?.text ?? '').length > 0 ||
        (desc?.rich_text_nodes?.length ?? 0) > 0
    );
}

/**
 * B 站把正文里的内嵌图占位成「[图片]」纯文本节点;
 * 卡片本身有图集, 再画这个占位就是重复, 故剔除。
 */
function dropPicturePlaceholder(
    text: string,
    nodes: RichTextNode[],
): [string, RichTextNode[]] {
    const kept = nodes.filter(
        (node) => cleanText(node.text ?? '') !== '[图片]',
    );
    if (kept.length === nodes.length) return [text, nodes];
    return [text.replace(/\[图片\]/g, ''), kept];
}

/**
 * 挑选正文（主源有内容整体采用, 否则整体回落）
 * 文本与节点必须同源, 否则会拿 A 的节点重建 B 的正文。
 */
function pickBody(
    primary: DescInfo | null | undefined,
    secondary?: DescInfo | null,
): DynCardText | null {
    const source = hasContent(primary) ? primary : secondary;
    if (!hasContent(source)) return null;
    const [text, nodes] = dropPicturePlaceholder(
        cleanText(source?.text ?? ''),
        source?.rich_text_nodes ?? [],
    );
    return {
        text,
        nodes,
        hasMore: source?.has_more === true,
    };
}

/** 作者折叠为卡头数据 */
function buildAuthor(
    author: ModuleAuthor | undefined,
    isSynthetic: boolean,
): DynCardAuthor {
    const vip = author?.vip ?? null;
    const isVip = (vip?.status ?? 0) === 1;
    const nameColor = isVip
        ? normalizeImageUrl(vip?.nickname_color ?? '') ||
          DEFAULT_VIP_NAME_COLOR
        : null;
    return {
        // 名字缺失时回退到作者 id, 与文本回退同一口径 (design D20)
        name: resolveAuthorName(author),
        avatar: normalizeImageUrl(author?.face ?? ''),
        isVip,
        nameColor,
        isSynthetic,
    };
}

/** 粉丝牌（头像框与挂件不渲染） */
function buildOrnament(
    author: ModuleAuthor | undefined,
): DynCardOrnament | null {
    const card = author?.decoration_card ?? null;
    const fan = card?.fan ?? null;
    if (!card || !fan) return null;

    const imageUrl = normalizeImageUrl(
        card.image_enhance || card.big_card_url || card.card_url,
    );
    if (!imageUrl) return null;

    const number = `${fan.num_prefix ?? ''}${fan.num_desc || fan.number || ''}`;
    return {
        imageUrl,
        fanName: fan.name ?? '',
        number,
        gradient: buildFanGradient(fan.color_format ?? null),
    };
}

/** 话题折叠: 名称非空才渲染 */
function buildTopic(
    topic: TopicInfo | null | undefined,
): DynCardTopic | null {
    const name = cleanText(topic?.name ?? '').trim();
    if (!name) return null;
    return {
        name,
        jumpUrl: normalizeImageUrl(topic?.jump_url ?? ''),
    };
}

/** 附加内容里的直播预约折叠 */
function buildReserve(
    additional: AdditionalContent | null | undefined,
): DynCardReserve | null {
    const reserve = additional?.reserve ?? null;
    if (!reserve) return null;

    const descs = [reserve.desc1, reserve.desc2, reserve.desc3]
        .map((item) => cleanText(item?.text ?? '').trim())
        .filter((text) => text.length > 0);
    const button = reserve.button?.uncheck ?? null;
    const title = cleanText(reserve.title ?? '');
    const buttonText = cleanText(button?.text ?? '');
    if (!title && descs.length === 0 && !buttonText) return null;

    return {
        title,
        descs,
        buttonText,
        disabled: button?.disable === 1,
    };
}

/** 带图标数据项: 只留数值, 非空才保留（0 也展示, 与 B 站一致） */
function statItem(
    text: string | number | undefined,
    icon: DynCardStatIcon,
): DynCardStat | null {
    const value =
        text === undefined || text === null ? '' : String(text);
    if (!value) return null;
    return { icon, text: value };
}

/** 文本项集合 → 数据行 */
function statTexts(items: string[]): DynCardStat[] {
    return items
        .filter((item) => item.length > 0)
        .map((text) => ({
            icon: null,
            text,
        }));
}

/** 档案类载体（视频 / 合集）→ 媒体卡 */
function archiveMedia(
    kind: 'video' | 'ugc_season',
    archive: ArchiveContent,
): DynCardMedia {
    return {
        kind,
        cover: normalizeImageUrl(archive.cover ?? ''),
        title: archive.title ?? '',
        subtitle: cleanText(archive.desc ?? ''),
        durationTime: archive.duration_text ?? '',
        badge: kind === 'video' ? '视频' : '合集',
        stats: [
            statItem(archive.stat?.play, 'play'),
            statItem(archive.stat?.danmaku, 'danmaku'),
        ].filter((item): item is DynCardStat => item !== null),
        jumpUrl: archive.bvid
            ? `https://www.bilibili.com/video/${archive.bvid}`
            : normalizeImageUrl(archive.jump_url ?? ''),
    };
}

/** 直播推荐的 live_rcmd 是 JSON 字符串, 解析出直播播放信息 */
function parseLivePlayInfo(
    raw: string | null | undefined,
): LivePlayInfo | null {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as LiveRcmdContent;
        return parsed.live_play_info ?? null;
    } catch {
        return null;
    }
}

/** 直播推荐 → 媒体卡（复用载体卡横卡版式） */
function liveMedia(info: LivePlayInfo): DynCardMedia {
    const area = formatArea(info.parent_area_name, info.area_name);
    const popular =
        info.watched_show?.text_large ||
        (info.online ? `${info.online} 人气` : '');
    // 分区与人气合并到数据行, 副标题留空
    const summary = [area, popular]
        .filter((part) => part.length > 0)
        .join(' · ');
    return {
        kind: 'live',
        cover: normalizeImageUrl(info.cover ?? ''),
        title: info.title ?? '',
        subtitle: '',
        durationTime: '',
        badge: '直播',
        stats: statTexts([summary]),
        jumpUrl: info.room_id
            ? roomUrl(info.room_id)
            : normalizeImageUrl(info.link ?? ''),
    };
}

/** opus 里的图片 → 模型图片 */
function opusImages(
    pics: Picture[] | null | undefined,
): DynCardImage[] {
    return (pics ?? [])
        .map((pic) =>
            toImage({
                url: pic.url,
                width: pic.width,
                height: pic.height,
            }),
        )
        .filter((image): image is DynCardImage => image !== null);
}

/** 封面图（单张）→ 模型图片 */
function coverImages(cover: string | undefined): DynCardImage[] {
    const image = toImage({ url: cover });
    return image ? [image] : [];
}

// ==================== 分形态折叠 ====================

/** 一种形态折叠出的中间结果 */
interface CardParts {
    kind: DynCardKind;
    action: string;
    title: string;
    body: DynCardText | null;
    images: DynCardImage[];
    media: DynCardMedia | null;
    forward: DynCardForward | null;
    jumpUrl: string;
}

/** 子卡（原动态）折叠 */
function buildForwardCard(orig: BiliDynamic): DynCardForward {
    const author = orig.modules.module_author;
    const major = orig.modules.module_dynamic?.major ?? null;
    const pubTs = Number(author?.pub_ts ?? 0);

    const shared: Omit<
        DynCardForward,
        'title' | 'body' | 'images' | 'media'
    > = {
        author: buildAuthor(author, false),
        timeText: formatTime(pubTs * 1000),
        topic: buildTopic(orig.modules.module_dynamic?.topic),
        overflow: 0,
        reserve: buildReserve(
            orig.modules.module_dynamic?.additional,
        ),
        deleted: false,
    };

    // 原动态为视频 / 合集: 画子媒体卡
    if (
        orig.type === 'DYNAMIC_TYPE_AV' ||
        major?.type === 'MAJOR_TYPE_ARCHIVE' ||
        major?.type === 'MAJOR_TYPE_UGC_SEASON'
    ) {
        const archive = major?.archive ?? major?.ugc_season ?? null;
        if (archive) {
            // 合集子卡与主卡同标签: 只有 archive 才是「视频」
            const kind = major?.archive ? 'video' : 'ugc_season';
            return {
                ...shared,
                title: '',
                body: null,
                images: [],
                media: archiveMedia(kind, archive),
            };
        }
    }

    // 其余按图文处理
    const opus = major?.opus ?? null;
    const body = pickBody(
        opus?.summary,
        orig.modules.module_dynamic?.desc,
    );
    return {
        ...shared,
        title: opus?.title ?? '',
        body,
        images: opusImages(opus?.pics),
        media: null,
    };
}

/** 把原始动态折叠成卡片中间结果 */
function buildParts(item: BiliDynamic): CardParts {
    const author = item.modules.module_author;
    const upName = resolveAuthorName(author);
    const dynamicModule = item.modules.module_dynamic;
    const major = dynamicModule?.major ?? null;
    const pubAction = author?.pub_action ?? '';
    const jumpUrl = normalizeImageUrl(item.basic?.jump_url ?? '');

    // 转发动态
    if (item.type === 'DYNAMIC_TYPE_FORWARD') {
        const body = pickBody(dynamicModule?.desc);
        return {
            kind: 'forward',
            action: pubAction || '转发了动态',
            title: '',
            body,
            images: opusImages(
                dynamicModule?.major?.opus?.pics ?? null,
            ),
            media: null,
            forward: item.orig
                ? buildForwardCard(item.orig)
                : {
                      author: null,
                      timeText: '',
                      title: '',
                      topic: null,
                      body: null,
                      media: null,
                      images: [],
                      overflow: 0,
                      reserve: null,
                      deleted: true,
                  },
            jumpUrl:
                jumpUrl || `https://t.bilibili.com/${item.id_str}`,
        };
    }

    // 直播推荐: live_rcmd 是 JSON 字符串, 需二次解析后转成直播载体卡
    if (
        item.type === 'DYNAMIC_TYPE_LIVE_RCMD' ||
        major?.type === 'MAJOR_TYPE_LIVE_RCMD'
    ) {
        const playInfo = parseLivePlayInfo(major?.live_rcmd?.content);
        const media = playInfo ? liveMedia(playInfo) : null;
        return {
            kind: 'live',
            action:
                pubAction ||
                (playInfo?.live_status === 1
                    ? '开始了直播'
                    : '直播了'),
            title: '',
            body: pickBody(dynamicModule?.desc),
            images: [],
            media,
            forward: null,
            jumpUrl:
                (media?.jumpUrl ?? '') ||
                jumpUrl ||
                `https://t.bilibili.com/${item.id_str}`,
        };
    }

    // 投稿视频
    if (
        item.type === 'DYNAMIC_TYPE_AV' ||
        major?.type === 'MAJOR_TYPE_ARCHIVE'
    ) {
        const archive = major?.archive ?? null;
        return {
            kind: 'video',
            action: pubAction || '投稿了视频',
            title: '',
            body: pickBody(dynamicModule?.desc),
            images: [],
            media: archive ? archiveMedia('video', archive) : null,
            forward: null,
            jumpUrl:
                (archive
                    ? archiveMedia('video', archive).jumpUrl
                    : '') ||
                jumpUrl ||
                `https://t.bilibili.com/${item.id_str}`,
        };
    }

    // 合集更新
    if (
        item.type === 'DYNAMIC_TYPE_UGC_SEASON' ||
        major?.type === 'MAJOR_TYPE_UGC_SEASON'
    ) {
        const season = major?.ugc_season ?? null;
        return {
            kind: 'ugc_season',
            action: pubAction || '更新了合集',
            title: '',
            body: pickBody(dynamicModule?.desc),
            images: [],
            media: season ? archiveMedia('ugc_season', season) : null,
            forward: null,
            jumpUrl:
                (season
                    ? archiveMedia('ugc_season', season).jumpUrl
                    : '') ||
                jumpUrl ||
                `https://t.bilibili.com/${item.id_str}`,
        };
    }

    // 番剧/影视更新
    if (
        item.type === 'DYNAMIC_TYPE_PGC_UNION' ||
        major?.type === 'MAJOR_TYPE_PGC'
    ) {
        const pgc = major?.pgc ?? null;
        return {
            kind: 'pgc',
            action: pubAction || '更新了番剧',
            title: '',
            body: pickBody(dynamicModule?.desc),
            images: [],
            media: pgc
                ? {
                      kind: 'pgc',
                      cover: normalizeImageUrl(pgc.cover ?? ''),
                      title: pgc.title ?? '',
                      subtitle: '',
                      durationTime: '',
                      badge: '番剧',
                      stats: [
                          statItem(pgc.stat?.play, 'play'),
                          statItem(pgc.stat?.danmaku, 'danmaku'),
                      ].filter(
                          (item): item is DynCardStat =>
                              item !== null,
                      ),
                      jumpUrl: normalizeImageUrl(pgc.jump_url ?? ''),
                  }
                : null,
            forward: null,
            jumpUrl:
                (pgc ? normalizeImageUrl(pgc.jump_url ?? '') : '') ||
                jumpUrl ||
                `https://t.bilibili.com/${item.id_str}`,
        };
    }

    // 课程上新
    if (
        item.type === 'DYNAMIC_TYPE_COURSES_BATCH' ||
        item.type === 'DYNAMIC_TYPE_COURSES_SEASON' ||
        major?.type === 'MAJOR_TYPE_COURSES'
    ) {
        const courses = major?.courses ?? null;
        const courseJump = courses
            ? normalizeImageUrl(courses.jump_url ?? '')
            : '';
        return {
            kind: 'courses',
            action: pubAction || '上新了课程',
            title: '',
            body: pickBody(dynamicModule?.desc),
            images: [],
            media: courses
                ? {
                      kind: 'courses',
                      cover: normalizeImageUrl(courses.cover ?? ''),
                      title: courses.title ?? '',
                      subtitle: cleanText(courses.sub_title ?? ''),
                      durationTime: '',
                      badge: '课堂',
                      stats: courses.desc
                          ? [
                                {
                                    icon: 'courses' as const,
                                    text: cleanText(courses.desc),
                                },
                            ]
                          : [],
                      jumpUrl: courseJump,
                  }
                : null,
            forward: null,
            jumpUrl:
                courseJump ||
                jumpUrl ||
                `https://t.bilibili.com/${item.id_str}`,
        };
    }

    // 音频投稿
    if (
        item.type === 'DYNAMIC_TYPE_MUSIC' ||
        major?.type === 'MAJOR_TYPE_MUSIC'
    ) {
        const music = major?.music ?? null;
        const musicJump = music
            ? normalizeImageUrl(music.jump_url ?? '')
            : '';
        return {
            kind: 'music',
            action: pubAction || '投稿了音频',
            title: '',
            body: pickBody(dynamicModule?.desc),
            images: [],
            media: music
                ? {
                      kind: 'music',
                      cover: normalizeImageUrl(music.cover ?? ''),
                      title: music.title ?? '',
                      subtitle: '',
                      durationTime: '',
                      badge: '',
                      stats: upName
                          ? [
                                {
                                    icon: 'up' as const,
                                    text: upName,
                                },
                            ]
                          : [],
                      jumpUrl: musicJump,
                  }
                : null,
            forward: null,
            jumpUrl:
                musicJump ||
                jumpUrl ||
                `https://t.bilibili.com/${item.id_str}`,
        };
    }

    // 投稿专栏（opus 承载或 plain article）
    if (item.type === 'DYNAMIC_TYPE_ARTICLE') {
        const opus = major?.opus ?? null;
        if (opus) {
            const summary = pickBody(opus.summary);
            return {
                kind: 'article',
                action: pubAction || '投稿了文章',
                title: opus.title ?? '',
                body: summary,
                images: opusImages(opus.pics),
                // 专栏不画载体卡, 封面直接跟在正文后面
                media: null,
                forward: null,
                jumpUrl:
                    normalizeImageUrl(opus.jump_url ?? '') ||
                    jumpUrl ||
                    `https://t.bilibili.com/${item.id_str}`,
            };
        }

        const article = major?.article ?? null;
        const articleJump = article
            ? normalizeImageUrl(article.jump_url ?? '')
            : '';
        return {
            kind: 'article',
            action: pubAction || '投稿了文章',
            title: article?.title ?? '',
            body: article
                ? {
                      text: cleanText(article.desc ?? ''),
                      nodes: [],
                      hasMore: false,
                  }
                : pickBody(dynamicModule?.desc),
            images: (article?.covers ?? []).flatMap((cover) =>
                coverImages(cover),
            ),
            // 专栏不画载体卡, 封面直接跟在正文后面
            media: null,
            forward: null,
            jumpUrl:
                articleJump ||
                jumpUrl ||
                `https://t.bilibili.com/${item.id_str}`,
        };
    }

    // 图文 / 纯文本动态
    if (
        major?.type === 'MAJOR_TYPE_OPUS' ||
        item.type === 'DYNAMIC_TYPE_DRAW' ||
        item.type === 'DYNAMIC_TYPE_WORD'
    ) {
        const opus = major?.opus ?? null;
        const body = pickBody(opus?.summary, dynamicModule?.desc);
        return {
            kind: opus?.title ? 'opus' : 'text',
            action: pubAction || '发送了动态',
            title: opus?.title ?? '',
            body,
            images: opusImages(opus?.pics),
            media: null,
            forward: null,
            jumpUrl:
                normalizeImageUrl(opus?.jump_url ?? '') ||
                jumpUrl ||
                `https://t.bilibili.com/${item.id_str}`,
        };
    }

    // 兜底: 有什么画什么
    return {
        kind: 'fallback',
        action: pubAction || '发送了动态',
        title: '',
        body: pickBody(dynamicModule?.desc),
        images: [],
        media: null,
        forward: null,
        jumpUrl: jumpUrl || `https://t.bilibili.com/${item.id_str}`,
    };
}

/**
 * 原始动态 → 卡片模型
 * @param item 接口返回的动态条目
 */
export function buildDynCardModel(item: BiliDynamic): DynCardModel {
    const author = item.modules.module_author;
    const major = item.modules.module_dynamic?.major ?? null;
    const dynamicModule = item.modules.module_dynamic;
    const pubTs = Number(author?.pub_ts ?? 0);
    const timeText = formatTime(pubTs * 1000);
    const parts = buildParts(item);
    const cardAuthor = buildAuthor(
        author,
        major?.type === 'MAJOR_TYPE_PGC' ||
            major?.type === 'MAJOR_TYPE_UGC_SEASON',
    );
    const { images, overflow } = takeImages(parts.images);
    const forward = parts.forward
        ? {
              ...parts.forward,
              ...takeImages(parts.forward.images),
          }
        : null;

    return {
        id: item.id_str,
        kind: parts.kind,
        jumpUrl: parts.jumpUrl,
        author: cardAuthor,
        ornament: buildOrnament(author),
        timeText,
        actionText: parts.action,
        headline: `[${timeText}] 「${cardAuthor.name}」 ${parts.action}`,
        title: parts.title,
        topic: buildTopic(dynamicModule?.topic),
        body: parts.body,
        images,
        allImages: parts.images,
        overflow,
        media: parts.media,
        reserve: buildReserve(dynamicModule?.additional),
        forward,
    };
}

/**
 * 稿件类卡片的输入 (与动态实体解耦)
 *
 * 合集监听拿到的只有稿件字段与 UP 名, 没有一个 `BiliDynamic` 可折叠,
 * 因此单独开一个构造入口, 复用同一套媒体折叠与渲染管线。
 */
export interface ArchiveCardInput {
    bvid: string;
    title: string;
    /** 封面 URL */
    cover: string;
    /** 封面右下角时长文案 (如 `12:34`) */
    durationText: string;
    /** 发布时间 (秒) */
    pubdate: number;
    /** 播放量 */
    view: number;
    /** 弹幕数; 上游未提供时传 null */
    danmaku: number | null;
    /** UP 名; 空串时用 mid 兜底 */
    uname: string;
    /** UP 的 uid (uname 缺失时的作者名兜底) */
    mid: string;
    /** UP 头像 URL; 空串时作者位渲染占位圆 */
    avatar: string;
}

/**
 * 稿件 → 卡片模型
 *
 * 产出与动态里的视频卡完全同构: 作者位放 UP 名, 不标列表名,
 * 载体卡是「视频」标签 (见 design D20, 零模板改动)。
 */
export function buildArchiveCardModel(
    input: ArchiveCardInput,
): DynCardModel {
    const timeText = formatTime(input.pubdate * 1000);
    const action = '投稿了视频';
    const author: DynCardAuthor = {
        name: input.uname || input.mid,
        avatar: normalizeImageUrl(input.avatar),
        isVip: false,
        nameColor: null,
        isSynthetic: false,
    };
    const jumpUrl = input.bvid
        ? `https://www.bilibili.com/video/${input.bvid}`
        : '';
    return {
        id: input.bvid,
        kind: 'video',
        jumpUrl,
        author,
        ornament: null,
        timeText,
        actionText: action,
        headline: `[${timeText}] 「${author.name}」 ${action}`,
        title: '',
        topic: null,
        body: null,
        images: [],
        allImages: [],
        overflow: 0,
        media: {
            kind: 'video',
            cover: normalizeImageUrl(input.cover),
            title: input.title,
            subtitle: '',
            durationTime: input.durationText,
            badge: '视频',
            stats: [
                statItem(input.view, 'play'),
                statItem(input.danmaku ?? undefined, 'danmaku'),
            ].filter((item): item is DynCardStat => item !== null),
            jumpUrl,
        },
        reserve: null,
        forward: null,
    };
}

/**
 * 生图测试样本
 *
 * 目标是把线上会出现的卡片形态逐个摊开：每种推送事件类型、以及标题过长/
 * 缺封面/缺头像/缺同接数等边界。素材取 B 站真实 URL（见下方常量），
 * 顺带验证宿主无 Referer 时能否取到图。
 */
import type { FragmentMarkup } from '../../src/services/fragmentRenderService';
import {
    generateOnlineChartMarkup,
    type OnlineChartData,
} from '../../src/services/live/onlineChartService';
import {
    buildCardMarkup,
    CARD_RENDER_VIEWPORT,
    type CardConfig,
} from '../../src/services/live/pushCardService';
import type {
    BiliLiveContent,
    BiliOnlineSnapshot,
} from '../../src/store/biliLiveRoomStore';

/** 主播头像（取自 BilibiliPushCardUI/json/DYNAMIC_TYPE_LIVE_RCMD.json） */
export const AVATAR_URL =
    'https://i0.hdslb.com/bfs/face/80e56b21d83e39cc325692d5b9a81aa5817c9f46.jpg';
/** 直播封面（同上，room 545318） */
export const COVER_URL =
    'https://i0.hdslb.com/bfs/live/new_room_cover/d591148929597be3dde65aadc1217a9f169e3c85.jpg';
/** 外部资源清单：末尾会被逐个无 Referer 探测 */
export const REMOTE_ASSETS = [AVATAR_URL, COVER_URL];

export interface PreviewFixture {
    /** 产物文件名（不含扩展名） */
    name: string;
    /** 一句话说明，便于对着产物找用途 */
    description: string;
    /** 渲染视口，默认 800×600 */
    viewport?: { width: number; height: number };
    /** 构造片段；返回 null 表示该样本本次无产物（如数据不足的图表） */
    build: () => FragmentMarkup | null;
}

/** 卡片样本的公共底稿 */
const BASE_CARD: CardConfig = {
    roomId: 545318,
    cover: COVER_URL,
    avatar: AVATAR_URL,
    upName: '异形火力精英2官方',
    liveTime: '20:12',
    time: '21:30',
    type: 0,
    title: '在异形火力精英2中集结',
    partition: '单机游戏 - 其他单机',
    liveDuration: '',
    isLive: true,
    averageOnline: null,
};

/** 造一张卡片样本 */
function card(
    name: string,
    description: string,
    overrides: Partial<CardConfig>,
): PreviewFixture {
    return {
        name,
        description,
        viewport: CARD_RENDER_VIEWPORT,
        build: () => buildCardMarkup({ ...BASE_CARD, ...overrides }),
    };
}

/** 图表样本的视口：够放 2000 宽的折线 */
const CHART_VIEWPORT = { width: 2100, height: 1000 };

/** 图表基准时间（取自样本 JSON 的 live_start_time） */
const LIVE_START_SEC = 1_788_004_759;

/** 造一段直播内容 */
function content(
    title: string,
    startTime: number,
    endTime: number,
): BiliLiveContent {
    return {
        title,
        parent_area_name: '单机游戏',
        area_name: '其他单机',
        startTime,
        endTime,
    };
}

/** 造同接快照序列 */
function snapshots(
    count: number,
    stepSec: number,
    pick: (index: number) => number,
): BiliOnlineSnapshot[] {
    return Array.from({ length: count }, (_unused, index) => [
        pick(index),
        LIVE_START_SEC + index * stepSec,
    ]);
}

/** 造图表数据 */
function chartData(
    overrides: Partial<OnlineChartData>,
): OnlineChartData {
    return {
        uname: '异形火力精英2官方',
        liveTimeSec: LIVE_START_SEC,
        endTimeSec: LIVE_START_SEC + 3_600,
        title: '在异形火力精英2中集结',
        parentAreaName: '单机游戏',
        areaName: '其他单机',
        liveContents: [],
        onlineSnapshots: snapshots(
            60,
            60,
            (index) =>
                400 +
                Math.round(300 * Math.sin(index / 6) + index * 4),
        ),
        ...overrides,
    };
}

/** 图表样本 */
function chart(
    name: string,
    description: string,
    data: OnlineChartData,
): PreviewFixture {
    return {
        name,
        description,
        viewport: CHART_VIEWPORT,
        build: () => generateOnlineChartMarkup(data),
    };
}

export const CARD_FIXTURES: PreviewFixture[] = [
    card('card-start-live', '开播：有封面/头像，标题正常宽度', {}),
    card(
        'card-start-live-long-title',
        '开播：标题超长，触发省略号与 1000 上限',
        {
            title: '【异形火力精英2】新赛季开荒！双人成行最高难度全流程实况解说，今晚八点不见不散',
        },
    ),
    card(
        'card-start-live-short-title',
        '开播：标题极短，卡片回落 700 下限',
        {
            title: '开播',
        },
    ),
    card(
        'card-start-live-extreme-title',
        '开播：标题极端长，顶到 1002 上限并省略',
        {
            title: '【异形火力精英2】新赛季开荒！双人成行最高难度全流程实况解说，今晚八点不见不散，抽奖送十连，记得点关注和一键三连谢谢大家',
        },
    ),
    card('card-start-live-no-cover', '开播：无封面，只剩占位渐变', {
        cover: '',
    }),
    card('card-start-live-no-avatar', '开播：无头像，只剩灰底圆', {
        avatar: '',
    }),
    card('card-title-changed', '改标题：带时长与同接数', {
        type: 3,
        title: '换图啦！第二关异形巢穴速通',
        liveDuration: '02:13:45',
        averageOnline: 5678,
    }),
    card('card-area-changed', '改分区：带同接数', {
        type: 2,
        title: '在异形火力精英2中集结',
        liveDuration: '00:41:20',
        averageOnline: 892,
    }),
    card(
        'card-restart-live',
        '重新开播：头部为新场开播时间，同接数取上一场平均，不显示时长',
        {
            type: 4,
            liveTime: '21:30',
            time: '21:32',
            averageOnline: 4321,
        },
    ),
    card(
        'card-restart-end',
        '重新开播合成的结束信息：上一场总时长 + 上一场平均同接',
        {
            type: 1,
            // 该卡由 pollingService 用 {...event, type:'end_stream',
            // endTimeSec: 新开播时间} 合成，时长基准回退到上一场开播时间
            liveTime: '20:12',
            time: '21:30',
            liveDuration: '02:41:30',
            averageOnline: 4321,
        },
    ),
    card('card-stop-live', '下播：直播结束标签 + 同接数 + 时长', {
        type: 1,
        // 下播时 latest 的 live_time 已归零，回退到 old 快照，
        // 故 isLive 仍为 true，时长照常显示
        liveDuration: '03:02:11',
        averageOnline: 12345,
    }),
    card(
        'card-stop-live-noduration',
        '下播：无开播时间（如中途重启），只有直播结束标签',
        {
            type: 1,
            isLive: false,
            liveTime: '',
            averageOnline: 321,
        },
    ),
    card(
        'card-offline-title-changed',
        '未开播改标题：未开播标签，无时长',
        {
            type: 3,
            isLive: false,
            liveDuration: '',
        },
    ),
];

export const CHART_FIXTURES: PreviewFixture[] = [
    chart(
        'chart-typical',
        '同接折线：60 个采样点、一次改标题',
        chartData({
            liveContents: [
                content(
                    '在异形火力精英2中集结',
                    LIVE_START_SEC,
                    LIVE_START_SEC + 1_800,
                ),
            ],
        }),
    ),
    chart(
        'chart-two-points',
        '退化边界：只有 2 个采样点',
        chartData({
            endTimeSec: LIVE_START_SEC + 60,
            onlineSnapshots: snapshots(
                2,
                60,
                (index) => 500 + index * 40,
            ),
        }),
    ),
    chart(
        'chart-wide',
        '上限边界：300 个采样点，宽度顶到 2000',
        chartData({
            endTimeSec: LIVE_START_SEC + 18_000,
            onlineSnapshots: snapshots(
                300,
                60,
                (index) =>
                    800 +
                    Math.round(700 * Math.sin(index / 20) + index),
            ),
        }),
    ),
];

export const PREVIEW_FIXTURES: PreviewFixture[] = [
    ...CARD_FIXTURES,
    ...CHART_FIXTURES,
];

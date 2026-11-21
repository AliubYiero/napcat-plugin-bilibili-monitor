import type {
    CollectionMonitorHealthView,
    FeedHealthView,
    LimitSessionView,
    LimitsView,
    LiveMonitorView,
    PollHealthView,
} from 'shared';
import { describe, expect, it } from 'vitest';
import {
    buildOnlinePolyline,
    collectionKindLabel,
    describeCollectionHealth,
    describeFeed,
    describeLogin,
    describePoll,
    describeRender,
    effectiveLimit,
    filterLiveRows,
    formatDateTime,
    formatRelative,
    formatUptime,
    limitText,
    liveStatusLabel,
    sessionKey,
    sessionName,
} from '../../src/utils/monitorView';

const poll = (
    patch: Partial<PollHealthView> = {},
): PollHealthView => ({
    running: false,
    lastRunAt: null,
    lastSuccessAt: null,
    nextRunAt: null,
    lastError: null,
    idle: false,
    skippedNotLoggedIn: false,
    ...patch,
});

describe('会话展示', () => {
    it('优先使用会话名, 缺失时回落类型与 ID', () => {
        const sessions = [
            {
                id: '1',
                type: 'group' as const,
                name: '测试群',
                enabled: true,
            },
        ];
        expect(sessionName(sessions, 'group', '1')).toBe('测试群');
        expect(sessionName(sessions, 'private', '2')).toBe('私聊 2');
        expect(sessionKey('group', '1')).toBe('group:1');
    });
});

describe('时间格式化', () => {
    it('空值与运行时长', () => {
        expect(formatDateTime(null)).toBe('—');
        expect(formatUptime(0)).toBe('0 分钟');
        expect(formatUptime(3_660_000)).toBe('1 小时 1 分');
        expect(formatUptime(90_061_000)).toBe('1 天 1 小时');
    });

    it('相对时间按区间切换单位', () => {
        const now = 1_000_000_000;
        expect(formatRelative(null, now)).toBe('—');
        expect(formatRelative(now - 3_000, now)).toBe('刚刚');
        expect(formatRelative(now - 30_000, now)).toBe('30 秒前');
        expect(formatRelative(now - 120_000, now)).toBe('2 分钟前');
        expect(formatRelative(now - 7_200_000, now)).toBe('2 小时前');
    });

    it('直播状态文案', () => {
        expect(liveStatusLabel('streaming')).toBe('直播中');
        expect(liveStatusLabel('offline')).toBe('未开播');
    });
});

describe('健康视图', () => {
    it('轮询按空闲/跳过/异常/正常优先级展示', () => {
        expect(describePoll('dyn', poll({ idle: true })).label).toBe(
            '空闲（无监听）',
        );
        expect(
            describePoll('dyn', poll({ skippedNotLoggedIn: true }))
                .label,
        ).toBe('跳过（未登录）');
        expect(
            describePoll('live', poll({ lastError: '失败' })).tone,
        ).toBe('error');
        expect(
            describePoll('live', poll({ lastSuccessAt: Date.now() }))
                .tone,
        ).toBe('ok');
    });

    it('登录态与渲染服务', () => {
        expect(describeLogin(false, false).label).toBe('未登录');
        expect(describeLogin(true, true).label).toBe('Cookie 已失效');
        expect(describeLogin(true, false, '测试').detail).toContain(
            '测试',
        );

        expect(
            describeRender({
                probedAt: null,
                available: null,
                message: null,
            }).label,
        ).toBe('未探测');
        expect(
            describeRender({
                probedAt: Date.now(),
                available: false,
                message: '超时',
            }).label,
        ).toBe('不可用');
    });
});

const feed = (
    patch: Partial<FeedHealthView> = {},
): FeedHealthView => ({
    lastCheckAt: null,
    lastUpdateNum: null,
    lastPushed: null,
    lastDropped: null,
    lastOwnershipSkipped: null,
    lastLimitReached: false,
    baselineReady: false,
    lastReconcileAt: null,
    lastError: null,
    ...patch,
});

describe('关注流健康视图', () => {
    const now = 1_700_000_000_000;

    it('异常 / 对账中 / 等待首轮 按优先级展示', () => {
        expect(
            describeFeed(feed({ lastError: '接口失败' }), now).tone,
        ).toBe('error');
        expect(describeFeed(feed(), now).label).toBe('对账中');
        expect(
            describeFeed(feed({ baselineReady: true }), now).label,
        ).toBe('等待首轮');
    });

    it('正常轮次展示更新数、推送数与上次对账时间', () => {
        const badge = describeFeed(
            feed({
                baselineReady: true,
                lastCheckAt: now - 30_000,
                lastUpdateNum: 3,
                lastPushed: 2,
                lastReconcileAt: now - 3_600_000,
            }),
            now,
        );
        expect(badge.tone).toBe('ok');
        expect(badge.label).toBe('正常');
        expect(badge.detail).toContain('更新 3 条');
        expect(badge.detail).toContain('推送 2 条');
        expect(badge.detail).toContain('上次对账');
    });

    it('触到单轮上限时标记截断', () => {
        const dropped = describeFeed(
            feed({
                baselineReady: true,
                lastCheckAt: now,
                lastUpdateNum: 120,
                lastPushed: 20,
                lastDropped: 100,
            }),
            now,
        );
        expect(dropped.label).toBe('正常（已截断）');
        expect(dropped.tone).toBe('warn');
        expect(dropped.detail).toContain('丢弃 100 条');

        // 取流被页数上限截断只置标记, 不产生丢弃计数, 也必须算截断
        const limitOnly = describeFeed(
            feed({
                baselineReady: true,
                lastCheckAt: now,
                lastUpdateNum: 30,
                lastPushed: 20,
                lastLimitReached: true,
            }),
            now,
        );
        expect(limitOnly.label).toBe('正常（已截断）');
        expect(limitOnly.detail).toContain('已达单轮上限');

        // 三个维度同时出现时分别表达, 不并成一个数字
        const threeways = describeFeed(
            feed({
                baselineReady: true,
                lastCheckAt: now,
                lastUpdateNum: 30,
                lastPushed: 20,
                lastDropped: 5,
                lastLimitReached: true,
                lastOwnershipSkipped: 4,
            }),
            now,
        );
        expect(threeways.detail).toContain('超出每会话配额丢弃 5 条');
        expect(threeways.detail).toContain('已达单轮上限');
        expect(threeways.detail).toContain('因合集归属让位 4 条');
    });

    it('归属让位条数单独展示, 不算截断', () => {
        const badge = describeFeed(
            feed({
                baselineReady: true,
                lastCheckAt: now,
                lastUpdateNum: 5,
                lastPushed: 3,
                lastOwnershipSkipped: 2,
            }),
            now,
        );
        expect(badge.label).toBe('正常');
        expect(badge.tone).toBe('ok');
        expect(badge.detail).toContain('因合集归属让位 2 条');
    });

    it('没有让位时不出现让位文案', () => {
        const badge = describeFeed(
            feed({
                baselineReady: true,
                lastCheckAt: now,
                lastOwnershipSkipped: 0,
            }),
            now,
        );
        expect(badge.detail).not.toContain('让位');
    });
});

describe('上限与图表', () => {
    const session: LimitSessionView = {
        type: 'group',
        id: '1',
        used: { live: 1, online: 0, dyn: 0, collection: 0 },
        limits: { live: 3 },
        unlimited: false,
    };
    const limits: LimitsView = {
        meta: {
            min: 0,
            max: 50,
            defaults: {
                live: { group: 5, private: 1 },
                online: { group: 1, private: 0 },
                dyn: { group: 1, private: 0 },
                collection: { group: 1, private: 0 },
            },
        },
        sessions: [session],
    };

    it('显式上限优先, 缺省回落默认, 无上限显示 ∞', () => {
        expect(
            effectiveLimit(session, 'live', limits.meta.defaults),
        ).toBe(3);
        expect(
            effectiveLimit(session, 'online', limits.meta.defaults),
        ).toBe(1);
        expect(limitText(null)).toBe('∞');
        expect(
            effectiveLimit(
                { ...session, unlimited: true },
                'live',
                limits.meta.defaults,
            ),
        ).toBeNull();
    });

    it('少于两个采样点不生成折线', () => {
        expect(buildOnlinePolyline([], 100, 50)).toBe('');
        expect(buildOnlinePolyline([[10, 100]], 100, 50)).toBe('');
        const points = buildOnlinePolyline(
            [
                [10, 100],
                [20, 200],
            ],
            100,
            50,
        );
        expect(points.split(' ')).toHaveLength(2);
    });
});

describe('直播筛选', () => {
    const row = (
        uid: string,
        status: 'streaming' | 'offline',
        target: { type: 'group' | 'private'; id: string },
    ): LiveMonitorView => ({
        uid,
        uname: `主播${uid}`,
        avatar: '',
        status,
        title: `标题${uid}`,
        parentAreaName: '',
        areaName: '',
        liveTime: 0,
        durationSec: 0,
        onlineCurrent: null,
        onlinePeak: null,
        targets: [
            {
                ...target,
                mentionCount: 0,
                onlineEnabled: false,
            },
        ],
        liveContents: [],
        onlineSnapshots: [],
    });

    const rows = [
        row('1', 'streaming', { type: 'group', id: '100' }),
        row('2', 'offline', { type: 'private', id: '200' }),
    ];

    it('按状态、会话与关键词组合筛选', () => {
        expect(
            filterLiveRows(rows, {
                search: '',
                status: 'streaming',
                session: '',
            }),
        ).toHaveLength(1);
        expect(
            filterLiveRows(rows, {
                search: '',
                status: 'all',
                session: 'private:200',
            })[0].uid,
        ).toBe('2');
        expect(
            filterLiveRows(rows, {
                search: '标题2',
                status: 'all',
                session: '',
            })[0].uid,
        ).toBe('2');
        expect(
            filterLiveRows(rows, {
                search: '不存在',
                status: 'all',
                session: '',
            }),
        ).toHaveLength(0);
    });
});

const collectionHealth = (
    patch: Partial<CollectionMonitorHealthView> = {},
): CollectionMonitorHealthView => ({
    lastCheckAt: null,
    lastSuccessAt: null,
    lastError: null,
    consecutiveFailures: 0,
    backoffUntil: null,
    ...patch,
});

describe('合集健康视图', () => {
    const now = 1_700_000_000_000;

    it('列表类型标签', () => {
        expect(collectionKindLabel('series')).toBe('系列');
        expect(collectionKindLabel('season')).toBe('合集');
    });

    it('冷却中优先展示退避与原因', () => {
        const view = describeCollectionHealth(
            collectionHealth({
                lastCheckAt: now - 60_000,
                lastError: '风控: 上游返回 -352',
                consecutiveFailures: 4,
                backoffUntil: now + 120_000,
            }),
            now,
        );
        expect(view.label).toBe('退避中');
        expect(view.tone).toBe('warn');
        expect(view.detail).toContain('风控');
    });

    it('连续失败但未冷却显示失败次数', () => {
        const view = describeCollectionHealth(
            collectionHealth({
                lastCheckAt: now - 60_000,
                lastError: '网络: timeout',
                consecutiveFailures: 2,
            }),
            now,
        );
        expect(view.label).toBe('失败');
        expect(view.tone).toBe('error');
        expect(view.detail).toContain('2');
    });

    it('未检查过显示等待首轮, 成功显示正常', () => {
        expect(
            describeCollectionHealth(collectionHealth(), now).label,
        ).toBe('等待首轮');
        expect(
            describeCollectionHealth(
                collectionHealth({ lastCheckAt: now - 1_000 }),
                now,
            ).tone,
        ).toBe('ok');
    });
});

import { describe, expect, it } from 'vitest';
import {
    buildCardMarkup,
    type CardConfig,
} from '../../../src/services/live/pushCardService';

/** 渲染插件约定的直播事件类型：0 开播 / 1 下播 / 3 改标题 / 4 重新开播 */
const START_LIVE = 0;
const STOP_LIVE = 1;
const CHANGE_LIVE_TITLE = 3;
const RESTART_LIVE = 4;

function baseConfig(overrides: Partial<CardConfig> = {}): CardConfig {
    return {
        roomId: 12345,
        cover: 'https://i0.hdslb.com/cover.jpg',
        avatar: 'https://i1.hdslb.com/avatar.jpg',
        upName: '测试主播',
        liveTime: '20:00',
        time: '21:30',
        type: START_LIVE,
        title: '今天的直播标题',
        partition: '单机游戏 - 主机游戏',
        liveDuration: '',
        isLive: true,
        averageOnline: null,
        ...overrides,
    };
}

describe('buildCardMarkup', () => {
    it('输出卡片片段与目标选择器', () => {
        const markup = buildCardMarkup(baseConfig());

        expect(markup.selector).toBe('#bili-live-card');
        expect(markup.html).toContain('id="bili-live-card"');
        expect(markup.html).toContain('测试主播');
        expect(markup.html).toContain('今天的直播标题');
        expect(markup.html).toContain('单机游戏 - 主机游戏');
    });

    it('宽度交给 CSS 自适应，并保留 700/1000 上下限', () => {
        const { css } = buildCardMarkup(baseConfig());

        expect(css).toContain('width:fit-content');
        expect(css).toContain('min-width:702px');
        expect(css).toContain('max-width:1002px');
        expect(css).toContain('height:220px');
    });

    it('转义文本里的特殊字符', () => {
        const { html } = buildCardMarkup(
            baseConfig({ title: '<b>A&B</b>', upName: "it's" }),
        );

        expect(html).toContain('&lt;b&gt;A&amp;B&lt;/b&gt;');
        expect(html).toContain('it&#39;s');
        expect(html).not.toContain('<b>');
    });

    it('封面地址在属性里转义 & 且图片失败时隐藏自身', () => {
        const { html } = buildCardMarkup(
            baseConfig({ cover: 'https://a.com/c.jpg?x=1&y=2' }),
        );

        expect(html).toContain('https://a.com/c.jpg?x=1&amp;y=2');
        expect(html).toContain(
            'onerror="this.style.display=\'none\'"',
        );
    });

    it('无封面与无头像时不输出图片标签', () => {
        const { html } = buildCardMarkup(
            baseConfig({ cover: '', avatar: '' }),
        );

        expect(html).not.toContain('<img');
    });

    it('按事件类型选择封面右上角状态标签', () => {
        expect(buildCardMarkup(baseConfig()).html).toContain(
            'class="status is-live"',
        );
        expect(buildCardMarkup(baseConfig()).html).toContain(
            '直播中',
        );
        expect(
            buildCardMarkup(baseConfig({ isLive: false })).html,
        ).toContain('未开播');

        const stop = buildCardMarkup(
            baseConfig({ type: STOP_LIVE, isLive: false }),
        );
        expect(stop.html).toContain('class="status is-stop"');
        expect(stop.html).toContain('直播结束');
    });

    it('未开播时不输出时长', () => {
        expect(
            buildCardMarkup(
                baseConfig({
                    isLive: false,
                    liveDuration: '1:00:00',
                }),
            ).html,
        ).not.toContain('class="duration"');
        expect(
            buildCardMarkup(baseConfig({ liveDuration: '1:00:00' }))
                .html,
        ).toContain('class="duration">1:00:00');
    });

    it('下播卡片仍显示时长（开播时间来自变更前快照）', () => {
        const html = buildCardMarkup(
            baseConfig({
                type: STOP_LIVE,
                liveDuration: '03:02:11',
            }),
        ).html;

        expect(html).toContain('class="status is-stop"');
        expect(html).toContain('class="duration">03:02:11');
    });

    it('重新开播卡片头部时间取新场开播时间', () => {
        const html = buildCardMarkup(
            baseConfig({
                type: RESTART_LIVE,
                liveTime: '22:10',
                time: '23:45',
            }),
        ).html;

        expect(html).toContain('重新开播了');
        expect(html).toContain('22:10');
        expect(html).not.toContain('23:45');
    });

    it('无同接数时不输出同接块', () => {
        expect(buildCardMarkup(baseConfig()).html).not.toContain(
            'online-count',
        );
        expect(
            buildCardMarkup(baseConfig({ averageOnline: 1234 })).html,
        ).toContain('online-count">1234');
    });

    it('开播事件显示开播时间，其它事件显示事件时间', () => {
        expect(buildCardMarkup(baseConfig()).html).toContain('20:00');
        expect(
            buildCardMarkup(
                baseConfig({
                    type: CHANGE_LIVE_TITLE,
                    time: '21:30',
                }),
            ).html,
        ).toContain('21:30');
    });

    it('标题行用省略号截断而不算死宽度', () => {
        const { css } = buildCardMarkup(
            baseConfig({ title: '很长的标题'.repeat(20) }),
        );

        expect(css).toContain('text-overflow:ellipsis');
        expect(css).toContain('white-space:nowrap');
    });
});

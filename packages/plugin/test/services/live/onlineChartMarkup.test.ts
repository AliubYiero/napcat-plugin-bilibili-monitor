import { describe, expect, it } from 'vitest';
import { RENDER_FONT_FAMILY } from '../../../src/services/fragmentRenderService';
import {
    generateOnlineChartMarkup,
    type OnlineChartData,
} from '../../../src/services/live/onlineChartService';

const BASE_SEC = 1_700_000_000;

function snapshots(count: number): Array<[number, number]> {
    return Array.from({ length: count }, (_, index) => [
        100 + index,
        BASE_SEC + index * 10,
    ]);
}

function baseData(
    overrides: Partial<OnlineChartData> = {},
): OnlineChartData {
    return {
        uname: '测试主播',
        liveTimeSec: BASE_SEC,
        endTimeSec: BASE_SEC + 600,
        title: '测试直播',
        parentAreaName: '单机游戏',
        areaName: '主机游戏',
        liveContents: [
            {
                title: '测试直播',
                parent_area_name: '单机游戏',
                area_name: '主机游戏',
                startTime: BASE_SEC,
                endTime: BASE_SEC + 600,
            },
        ],
        onlineSnapshots: [
            [100, BASE_SEC + 10],
            [200, BASE_SEC + 120],
            [150, BASE_SEC + 300],
        ],
        ...overrides,
    };
}

describe('generateOnlineChartMarkup', () => {
    it('快照不足两点时返回 null', () => {
        expect(
            generateOnlineChartMarkup(
                baseData({ onlineSnapshots: [[100, BASE_SEC]] }),
            ),
        ).toBeNull();
        expect(
            generateOnlineChartMarkup(
                baseData({ onlineSnapshots: [] }),
            ),
        ).toBeNull();
    });

    it('输出含 SVG 主体的片段与目标选择器', () => {
        const markup = generateOnlineChartMarkup(baseData());

        expect(markup).not.toBeNull();
        expect(markup?.selector).toBe('#online-chart');
        expect(markup?.html).toContain('id="online-chart"');
        expect(markup?.html).toContain('<svg');
        expect(markup?.html).toContain('同接数变化');
    });

    it('字体与留白移到 CSS，不再写进 SVG 根属性', () => {
        const markup = generateOnlineChartMarkup(baseData());

        expect(markup?.html).not.toContain('font-family=');
        expect(markup?.css).toContain(RENDER_FONT_FAMILY);
        expect(markup?.css).toContain('width:max-content');
    });

    it('宽度随采样点数自适应并夹在 800–2000', () => {
        expect(generateOnlineChartMarkup(baseData())?.html).toContain(
            'width="800"',
        );
        expect(
            generateOnlineChartMarkup(
                baseData({ onlineSnapshots: snapshots(300) }),
            )?.html,
        ).toContain('width="2000"');
        expect(
            generateOnlineChartMarkup(
                baseData({ onlineSnapshots: snapshots(150) }),
            )?.html,
        ).toContain('width="1600"');
    });
});

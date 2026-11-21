/**
 * 每会话配额选择的纯函数测试
 *
 * 一轮新动态很多时, 普通动态与视频/合集类各有一条独立配额 (D15):
 * 合集视频不再被同期大量普通动态挤出窗口, 两类各自有界, 合计仍有界。
 * 被丢弃的条目必须逐条可枚举 (id 与类型), 供调用方逐条告警。
 *
 * 选择规则: 两类各自按发布时间从新到旧取满配额; 保留项按时间先后
 * (旧 → 新) 返回, 与取流顺序一致, 推送仍按时间顺序发生。
 */
import { describe, expect, it } from 'vitest';
import {
    MAX_ALL_PER_SESSION,
    MAX_ALL_VIDEO_PER_SESSION,
    type PreparedItem,
    selectWithinCap,
} from '../../../src/services/dyn/feedService';
import { parseBiliDynamic } from '../../../src/services/dyn/parserService';
import {
    archiveMajor,
    desc,
    makeDynamic,
    ugcSeasonMajor,
} from '../../helpers/dynamic';

/** 普通动态 / 视频动态 / 合集更新三类样本的构造口径 */
type SampleKind = 'normal' | 'video' | 'ugc_season';

/**
 * 造一条待分发条目
 *
 * 走真实 parseBiliDynamic, 让分类判据落在解析出的 kind 上 —— 与生产
 * 路径同源, 不用手搓 ParsedDyn 绕过分类逻辑。
 */
function prepared(
    id: string,
    kind: SampleKind,
    pubTs: number,
): PreparedItem {
    const raw =
        kind === 'video'
            ? makeDynamic({
                  id,
                  type: 'DYNAMIC_TYPE_AV',
                  pubTs,
                  major: archiveMajor({
                      bvid: `BV${id}`,
                      title: `视频 ${id}`,
                  }),
              })
            : kind === 'ugc_season'
              ? makeDynamic({
                    id,
                    type: 'DYNAMIC_TYPE_UGC_SEASON',
                    pubTs,
                    major: ugcSeasonMajor({
                        bvid: `BV${id}`,
                        title: `合集 ${id}`,
                    }),
                })
              : makeDynamic({
                    id,
                    type: 'DYNAMIC_TYPE_WORD',
                    pubTs,
                    desc: desc(`动态 ${id}`),
                });
    return {
        raw,
        parsed: parseBiliDynamic(raw),
        uid: '690608693',
        ownership: {
            owned: false,
            kind: null,
            listId: null,
            mid: null,
        },
    };
}

/** 按类别批量造样本, 发布时间随序号递增 (越晚越新) */
function batch(
    kind: SampleKind,
    count: number,
    prefix: string,
    startTs = 1_700_000_000,
): PreparedItem[] {
    return Array.from({ length: count }, (_, index) =>
        prepared(
            `${prefix}${String(index).padStart(3, '0')}`,
            kind,
            startTs + index,
        ),
    );
}

describe('selectWithinCap 双配额', () => {
    it('合集视频不被普通动态挤出: 30 条普通 + 5 条视频/合集, 视频全保留, 普通切到 20', () => {
        const normals = batch('normal', 30, 'n');
        const videos = batch('video', 3, 'v', 1_700_000_000);
        const seasons = batch('ugc_season', 2, 's', 1_700_000_000);

        const { kept, dropped } = selectWithinCap(
            [...normals, ...videos, ...seasons],
            MAX_ALL_PER_SESSION,
            MAX_ALL_VIDEO_PER_SESSION,
        );

        const keptIds = kept.map((entry) => entry.raw.id_str);
        // 5 条视频/合集一条不少
        for (const entry of [...videos, ...seasons]) {
            expect(keptIds).toContain(entry.raw.id_str);
        }
        // 普通动态保留最新 20 条 (n10..n29)
        const keptNormal = kept.filter(
            (entry) => entry.parsed.kind === 'text',
        );
        expect(keptNormal).toHaveLength(MAX_ALL_PER_SESSION);
        expect(keptNormal.map((entry) => entry.raw.id_str)).toEqual(
            normals.slice(10).map((entry) => entry.raw.id_str),
        );
        // 合计 = 20 普通 + 5 视频/合集; 丢弃的只有最旧的 10 条普通动态
        expect(kept).toHaveLength(25);
        expect(dropped).toHaveLength(10);
        expect(
            dropped.every((entry) => entry.parsed.kind === 'text'),
        ).toBe(true);
    });

    it('两类各自有界: 30 条视频也只留 20 条', () => {
        const videos = batch('video', 30, 'v');
        const { kept, dropped } = selectWithinCap(videos, 20, 20);

        expect(kept).toHaveLength(20);
        expect(dropped).toHaveLength(10);
        // 取最新 20 条 (v010..v029), 最旧 10 条被丢弃
        expect(kept.map((entry) => entry.raw.id_str)).toEqual(
            videos.slice(10).map((entry) => entry.raw.id_str),
        );
        expect(dropped.map((entry) => entry.raw.id_str)).toEqual(
            videos.slice(0, 10).map((entry) => entry.raw.id_str),
        );
    });

    it('丢弃项逐条可枚举且计数正确: 带 id 与 kind, 不重不漏', () => {
        const normals = batch('normal', 25, 'n');
        const videos = batch('video', 3, 'v', 1_700_000_000);
        const seasons = batch('ugc_season', 2, 's', 1_700_000_000);
        const all = [...normals, ...videos, ...seasons];

        const { kept, dropped } = selectWithinCap(all, 20, 20);

        expect(dropped).toHaveLength(5);
        expect(kept).toHaveLength(all.length - dropped.length);
        // 丢弃的正是最旧的 5 条普通动态, 每条都能读出 id 与类型
        expect(
            dropped.map((entry) => [
                entry.raw.id_str,
                entry.parsed.kind,
            ]),
        ).toEqual(
            normals
                .slice(0, 5)
                .map((entry) => [entry.raw.id_str, 'text']),
        );
        // 保留项与丢弃项互补, 合起来正好是输入全集且无重复
        const ids = [...kept, ...dropped].map(
            (entry) => entry.raw.id_str,
        );
        expect(ids.sort()).toEqual(
            all.map((entry) => entry.raw.id_str).sort(),
        );
        expect(new Set(ids).size).toBe(ids.length);
    });

    it('未超配额时一条不丢, 保留全部且保持时间先后', () => {
        // 三类按时间窗口依次排开, 合起来已是旧 → 新
        const all = [
            ...batch('normal', 5, 'n', 1_700_000_000),
            ...batch('video', 3, 'v', 1_700_000_100),
            ...batch('ugc_season', 2, 's', 1_700_000_200),
        ];

        const { kept, dropped } = selectWithinCap(all, 20, 20);

        expect(dropped).toEqual([]);
        expect(kept.map((entry) => entry.raw.id_str)).toEqual(
            all.map((entry) => entry.raw.id_str),
        );
    });
});

describe('每会话配额常量', () => {
    it('普通动态与视频/合集各 20 条 (规格固定值)', () => {
        expect(MAX_ALL_PER_SESSION).toBe(20);
        expect(MAX_ALL_VIDEO_PER_SESSION).toBe(20);
    });
});

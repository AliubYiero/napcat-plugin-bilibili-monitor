/**
 * 合集监听链接解析 (纯函数)
 *
 * 一个链接要同时给出 UP 的 mid 与列表 id, 否则绑定就要额外参数 (design D12)。
 * 只做形状识别: 列表是否存在、是否属于该 UP 由上游校验。
 */

import { describe, expect, it } from 'vitest';
import { parseCollectionLink } from '../../../src/services/collection/linkParse';

describe('系列链接', () => {
    it('从 seriesdetail 链接同时取出 mid 与 sid', () => {
        expect(
            parseCollectionLink(
                'https://space.bilibili.com/109698109/channel/seriesdetail?sid=123456',
            ),
        ).toEqual({
            mid: '109698109',
            kind: 'series',
            listId: '123456',
        });
    });

    it('缺协议头也能解析', () => {
        expect(
            parseCollectionLink(
                'space.bilibili.com/42/channel/seriesdetail?sid=7',
            ),
        ).toEqual({ mid: '42', kind: 'series', listId: '7' });
    });
});

describe('合集链接', () => {
    it('从 collectiondetail 链接取出 season_id', () => {
        expect(
            parseCollectionLink(
                'https://space.bilibili.com/690608693/channel/collectiondetail?sid=91376',
            ),
        ).toEqual({
            mid: '690608693',
            kind: 'season',
            listId: '91376',
        });
    });

    it('支持 series_id / season_id 查询参数', () => {
        expect(
            parseCollectionLink(
                'https://space.bilibili.com/8/channel/collectiondetail?season_id=99',
            ),
        ).toEqual({ mid: '8', kind: 'season', listId: '99' });
    });

    it('识别不了的路径把类型留给探测', () => {
        expect(
            parseCollectionLink(
                'https://space.bilibili.com/5/medialist/play/5?sid=6',
            ),
        ).toEqual({ mid: '5', kind: null, listId: '6' });
    });
});

describe('新版统一列表链接', () => {
    it('从 /lists/ 链接取 mid 与列表 id, 类型来自 type 参数', () => {
        expect(
            parseCollectionLink(
                'https://space.bilibili.com/690608693/lists/91376?type=season',
            ),
        ).toEqual({
            mid: '690608693',
            kind: 'season',
            listId: '91376',
        });
        expect(
            parseCollectionLink(
                'space.bilibili.com/109698109/lists/123456?type=series',
            ),
        ).toEqual({
            mid: '109698109',
            kind: 'series',
            listId: '123456',
        });
    });

    it('不带 type 时把类型留给探测', () => {
        expect(
            parseCollectionLink(
                'https://space.bilibili.com/42/lists/7',
            ),
        ).toEqual({ mid: '42', kind: null, listId: '7' });
    });

    it('多余 query 参数不影响解析', () => {
        expect(
            parseCollectionLink(
                'https://space.bilibili.com/42/lists/7?type=series&share_source=copy&vd_source=abc',
            ),
        ).toEqual({ mid: '42', kind: 'series', listId: '7' });
    });

    it('type 参数与路径冲突时以 type 为准', () => {
        expect(
            parseCollectionLink(
                'https://space.bilibili.com/42/channel/seriesdetail?sid=7&type=season',
            ),
        ).toEqual({ mid: '42', kind: 'season', listId: '7' });
    });

    it('非法的 type 值退回路径特征', () => {
        expect(
            parseCollectionLink(
                'https://space.bilibili.com/42/channel/collectiondetail?sid=7&type=topic',
            ),
        ).toEqual({ mid: '42', kind: 'season', listId: '7' });
    });
});

describe('不合法输入', () => {
    it.each([
        ['空白', ''],
        ['非 URL', '不是链接'],
        [
            '无关站点',
            'https://example.com/1/channel/seriesdetail?sid=2',
        ],
        [
            '缺列表 id',
            'https://space.bilibili.com/1/channel/seriesdetail',
        ],
        [
            '列表 id 非数字',
            'https://space.bilibili.com/1/channel/seriesdetail?sid=abc',
        ],
        [
            '缺 mid',
            'https://space.bilibili.com/channel/seriesdetail?sid=2',
        ],
    ])('%s → null', (_label, input) => {
        expect(parseCollectionLink(input)).toBeNull();
    });
});

/**
 * WBI 签名测试
 *
 * 签名错误的表现是线上请求被风控 (-352) 或静默返回空列表, 本地难以复现,
 * 因此这里用两段公开样例钉住算法: 混排表顺序、参数排序与 md5 拼接方式
 * 任一环节改动都会让期望值失配。
 *
 * 样例来源: B 站开放文档汇总 (bilibili-API-collect) 的 wbi 签名示例 ——
 * 给定 img/sub 两个 key 与一组参数, 其 mixinKey 与 w_rid 是公开值。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    buildMixinKey,
    buildWbiQuery,
    extractWbiKey,
    getWbiKeys,
    resetWbiKeyCache,
} from '../../src/api/wbiSign';

// 重取路径会写日志; 用内存替身替代 pluginState 以免依赖初始化后的 ctx
vi.mock('../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

/** 公开样例里的两个 key */
const IMG_KEY = '7cd084941338484aae1ad9425b84077c';
const SUB_KEY = '4932caff0ff746eab6f01bf08b70ac45';
/** 公开样例算出的 mixinKey */
const MIXIN_KEY = 'ea1db124af3c7062474693fa704f4ff8';
/** 公开样例里的时间戳 (2023-12-10 前后) */
const SAMPLE_WTS = 1702204169;

describe('extractWbiKey', () => {
    it('取地址里的文件名并去掉扩展名', () => {
        expect(
            extractWbiKey(
                `https://i0.hdslb.com/bfs/wbi/${IMG_KEY}.png`,
            ),
        ).toBe(IMG_KEY);
    });

    it('忽略查询串与锚点', () => {
        expect(
            extractWbiKey(
                `https://i0.hdslb.com/bfs/wbi/${SUB_KEY}.png?x=1#y`,
            ),
        ).toBe(SUB_KEY);
    });

    it('没有扩展名时原样返回文件名', () => {
        expect(
            extractWbiKey('https://i0.hdslb.com/bfs/wbi/abc'),
        ).toBe('abc');
    });
});

describe('buildMixinKey', () => {
    it('按混排表重排后取前 32 位', () => {
        expect(buildMixinKey(IMG_KEY, SUB_KEY)).toBe(MIXIN_KEY);
    });

    it('key 不足 64 位时不补位也不抛错', () => {
        // 两个 key 都为空 → 空串
        expect(buildMixinKey('', '')).toBe('');
    });
});

describe('buildWbiQuery', () => {
    it('与公开样例的参数与签名一致', () => {
        expect(
            buildWbiQuery(
                { foo: '114', bar: '514', zab: 1919810 },
                MIXIN_KEY,
                SAMPLE_WTS,
            ),
        ).toBe(
            `bar=514&foo=114&wts=${SAMPLE_WTS}&zab=1919810&w_rid=8f6f2b5b3d485fe1886cec6a0be8c5d4`,
        );
    });

    it('参数顺序不影响签名', () => {
        const first = buildWbiQuery(
            { b: 2, a: 1 },
            MIXIN_KEY,
            SAMPLE_WTS,
        );
        const second = buildWbiQuery(
            { a: 1, b: 2 },
            MIXIN_KEY,
            SAMPLE_WTS,
        );
        expect(first).toBe(second);
        expect(first.startsWith(`a=1&b=2&wts=${SAMPLE_WTS}`)).toBe(
            true,
        );
    });

    it('剔除参数值里的忽略字符', () => {
        expect(
            buildWbiQuery({ q: "a!b(c)'d*" }, MIXIN_KEY, SAMPLE_WTS),
        ).toContain('q=abcd&');
    });

    it('合集稿件列表的业务参数签名稳定', () => {
        expect(
            buildWbiQuery(
                {
                    mid: '109698109',
                    season_id: '91376',
                    page_num: '1',
                    page_size: '30',
                    sort_reverse: 'false',
                },
                MIXIN_KEY,
                SAMPLE_WTS,
            ),
        ).toBe(
            `mid=109698109&page_num=1&page_size=30&season_id=91376&sort_reverse=false&wts=${SAMPLE_WTS}&w_rid=b17bbbc02b23b16855d0faf33c1b80b0`,
        );
    });
});

describe('getWbiKeys', () => {
    const keys = { imgKey: IMG_KEY, subKey: SUB_KEY };

    beforeEach(() => {
        resetWbiKeyCache();
    });

    it('首次拉取后走缓存', async () => {
        const loader = vi.fn(async () => keys);
        await expect(getWbiKeys(loader)).resolves.toEqual(keys);
        await expect(getWbiKeys(loader)).resolves.toEqual(keys);
        expect(loader).toHaveBeenCalledTimes(1);
    });

    it('首次失败重取一次', async () => {
        const loader = vi
            .fn<() => Promise<typeof keys>>()
            .mockRejectedValueOnce(new Error('网络抖动'))
            .mockResolvedValueOnce(keys);
        await expect(getWbiKeys(loader)).resolves.toEqual(keys);
        expect(loader).toHaveBeenCalledTimes(2);
    });

    it('连续失败时抛错且不写缓存', async () => {
        const loader = vi.fn(async () => {
            throw new Error('nav 不可用');
        });
        await expect(getWbiKeys(loader)).rejects.toThrow(
            'nav 不可用',
        );
        expect(loader).toHaveBeenCalledTimes(2);
        // 缓存为空: 下次仍会重试
        await expect(getWbiKeys(loader)).rejects.toThrow(
            'nav 不可用',
        );
        expect(loader).toHaveBeenCalledTimes(4);
    });
});

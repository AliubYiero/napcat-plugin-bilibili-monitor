/**
 * 关注流新颖性判定的纯函数测试
 *
 * 「哪些算新动态」由本地的已推 id 集合判定, 与上游的更新数字段无关
 * (见 docs/adr/0019)。这一层是关注流唯一的判定点: 覆盖它等于同时覆盖
 * 「不重复」与「不漏」两条主诉, 因此全部做成可直接喂输入的纯函数。
 */
import { describe, expect, it } from 'vitest';
import {
    hasFreshId,
    selectFreshItems,
    toUpdateCount,
} from '../../../src/services/dyn/feedService';
import { makeDynamic } from '../../helpers/dynamic';

/** 按 id 快速造一批动态样本 */
function dyns(...ids: string[]) {
    return ids.map((id) => makeDynamic({ id }));
}

describe('selectFreshItems', () => {
    it('滤掉已推 id, 只留下新的', () => {
        const items = dyns('a', 'b', 'c');
        const fresh = selectFreshItems(items, ['b']);
        expect(fresh.map((item) => item.id_str)).toEqual(['a', 'c']);
    });

    it('页内重复条目只保留一份, 且保持首次出现的顺序', () => {
        const fresh = selectFreshItems(dyns('a', 'b', 'a', 'b'), []);
        expect(fresh.map((item) => item.id_str)).toEqual(['a', 'b']);
    });

    it('已推集合为空时全部视为新动态 (冷启动的静默吸收由调用方负责)', () => {
        const fresh = selectFreshItems(dyns('a', 'b'), []);
        expect(fresh).toHaveLength(2);
    });

    it('同一批里既页内重复又已推时, 只留下真正新的', () => {
        const fresh = selectFreshItems(dyns('a', 'b', 'a', 'c'), [
            'b',
        ]);
        expect(fresh.map((item) => item.id_str)).toEqual(['a', 'c']);
    });

    it('空页返回空数组', () => {
        expect(selectFreshItems([], ['a'])).toEqual([]);
    });

    it('不按 visible 过滤: 不可见条目照常算新动态', () => {
        const hidden = {
            ...makeDynamic({ id: 'hidden' }),
            visible: false,
        };
        expect(
            selectFreshItems([hidden], []).map((item) => item.id_str),
        ).toEqual(['hidden']);
    });

    it('不按 module_fold 折叠: 折叠组里的条目逐个产出', () => {
        const folded = makeDynamic({ id: 'folded' });
        folded.modules.module_fold = { ids: ['x', 'y'] };
        expect(
            selectFreshItems([folded], []).map((item) => item.id_str),
        ).toEqual(['folded']);
    });
});

describe('hasFreshId 翻页判据', () => {
    it('页里存在未登记的 id 时继续翻页', () => {
        expect(hasFreshId(dyns('a', 'b'), ['a'])).toBe(true);
    });

    it('整页都已登记时停止翻页', () => {
        expect(hasFreshId(dyns('a', 'b'), ['a', 'b'])).toBe(false);
    });

    it('已知集合包含本页全部 id 时停止 (含之前页已收集的 id)', () => {
        expect(hasFreshId(dyns('a', 'b'), ['a', 'b', 'c'])).toBe(
            false,
        );
    });

    it('空页不构成继续翻页的理由', () => {
        expect(hasFreshId([], ['a'])).toBe(false);
    });

    it('集合为空时首页一定算有未登记 id', () => {
        expect(hasFreshId(dyns('a'), [])).toBe(true);
    });
});

describe('toUpdateCount 更新数归一', () => {
    it('数字原样返回', () => {
        expect(toUpdateCount(3)).toBe(3);
        expect(toUpdateCount(0)).toBe(0);
    });

    it('字符串按整数解析 (上游实测返回 "0")', () => {
        expect(toUpdateCount('0')).toBe(0);
        expect(toUpdateCount('12')).toBe(12);
        expect(toUpdateCount(' 7 ')).toBe(7);
    });

    it('缺失与非法值一律按 0', () => {
        expect(toUpdateCount(undefined)).toBe(0);
        expect(toUpdateCount(null)).toBe(0);
        expect(toUpdateCount('')).toBe(0);
        expect(toUpdateCount('abc')).toBe(0);
        expect(toUpdateCount(Number.NaN)).toBe(0);
        expect(toUpdateCount(Number.POSITIVE_INFINITY)).toBe(0);
    });

    it('负数与小数收敛到非负整数', () => {
        expect(toUpdateCount(-5)).toBe(0);
        expect(toUpdateCount(-1)).toBe(0);
        expect(toUpdateCount(3.9)).toBe(3);
    });
});

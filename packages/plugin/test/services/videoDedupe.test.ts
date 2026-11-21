/**
 * 视频去重表 (内存级, 跨域共享)
 *
 * 合同: 同一条稿件在**同一个会话**里只推一次, 不同会话互不影响。
 * 键由唯一的 `sessionKeyOf(type, id)` 构造, 动态侧与合集侧共用同一张表,
 * 因此一侧登记后另一侧必须查得到 (design D17 / D18)。
 * 重启丢失去重表最多多推一条, 因此不做持久化。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
    extractBvid,
    hasVideoPushed,
    rememberVideoPushed,
    resetVideoDedupe,
    sessionKeyOf,
    VIDEO_DEDUPE_MAX,
} from '../../src/services/videoDedupe';

beforeEach(() => {
    resetVideoDedupe();
});

describe('sessionKeyOf', () => {
    it('群与私聊各带类型前缀', () => {
        expect(sessionKeyOf('group', '123')).toBe('group:123');
        expect(sessionKeyOf('private', '456')).toBe('private:456');
    });

    it('同一会话每次构造结果一致, 两种类型不会撞键', () => {
        expect(sessionKeyOf('group', '123')).toBe(
            sessionKeyOf('group', '123'),
        );
        expect(sessionKeyOf('group', '123')).not.toBe(
            sessionKeyOf('private', '123'),
        );
    });
});

describe('去重表按会话分组', () => {
    it('同一会话登记同一稿件是幂等的', () => {
        rememberVideoPushed('group:123', 'BV1');
        rememberVideoPushed('group:123', 'BV1');
        expect(hasVideoPushed('group:123', 'BV1')).toBe(true);
    });

    it('不同会话互不影响', () => {
        rememberVideoPushed('group:123', 'BV1');

        expect(hasVideoPushed('private:456', 'BV1')).toBe(false);
        expect(hasVideoPushed('group:124', 'BV1')).toBe(false);
    });

    it('动态侧按会话键登记后, 合集侧查到 (反之亦然)', () => {
        // 键格式是两侧的协作契约, 用字面量代表"另一侧"的构造结果
        rememberVideoPushed('group:123', 'BV1');
        expect(
            hasVideoPushed(sessionKeyOf('group', '123'), 'BV1'),
        ).toBe(true);

        rememberVideoPushed(sessionKeyOf('private', '456'), 'BV2');
        expect(hasVideoPushed('private:456', 'BV2')).toBe(true);
    });

    it('同一会话超过容量后淘汰最早的条目', () => {
        const key = sessionKeyOf('group', '123');
        for (let index = 0; index <= VIDEO_DEDUPE_MAX; index += 1) {
            rememberVideoPushed(key, `BV${index}`);
        }

        expect(hasVideoPushed(key, 'BV0')).toBe(false);
        expect(hasVideoPushed(key, `BV${VIDEO_DEDUPE_MAX}`)).toBe(
            true,
        );
    });

    it('容量按会话独立计数, 一个会话挤不掉另一个会话的记录', () => {
        rememberVideoPushed('private:456', 'BVKEEP');
        for (let index = 0; index <= VIDEO_DEDUPE_MAX; index += 1) {
            rememberVideoPushed('group:123', `BV${index}`);
        }

        expect(hasVideoPushed('private:456', 'BVKEEP')).toBe(true);
    });

    it('重置后清空全部会话', () => {
        rememberVideoPushed('group:123', 'BV1');
        rememberVideoPushed('private:456', 'BV2');

        resetVideoDedupe();

        expect(hasVideoPushed('group:123', 'BV1')).toBe(false);
        expect(hasVideoPushed('private:456', 'BV2')).toBe(false);
    });
});

describe('extractBvid', () => {
    it('从视频链接里取出 bvid', () => {
        expect(
            extractBvid(
                'https://www.bilibili.com/video/BV1xx411c7mD',
            ),
        ).toBe('BV1xx411c7mD');
    });

    it('带查询串也能取出', () => {
        expect(
            extractBvid(
                'https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=10',
            ),
        ).toBe('BV1xx411c7mD');
    });

    it('没有 bvid 的链接返回空串', () => {
        expect(
            extractBvid('https://www.bilibili.com/read/cv123456'),
        ).toBe('');
        expect(extractBvid(null)).toBe('');
        expect(extractBvid(undefined)).toBe('');
    });
});

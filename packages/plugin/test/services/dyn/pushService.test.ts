/**
 * pushService 的卡片消息组装
 *
 * 合同: 卡片路径第一条永远是「摘要 + 链接 + 卡片图」; 第二条是外层附图,
 * 受「独立发送附图」配置 (`dynSeparateImages`) 控制, 关掉后不再追加。
 */

import { describe, expect, it } from 'vitest';
import { buildDynCardModel } from '../../../src/services/dyn/dynCardModel';
import { parseBiliDynamic } from '../../../src/services/dyn/parserService';
import { buildDynCardMessages } from '../../../src/services/dyn/pushService';
import { desc, makeDynamic, opusMajor } from '../../helpers/dynamic';

const IMAGE_BASE64 = 'AAAA';

/** 图文动态: 2 张配图 */
function withTwoPics() {
    const item = makeDynamic({
        type: 'DYNAMIC_TYPE_DRAW',
        major: opusMajor({
            summary: desc('两张图'),
            pics: [
                'https://i0.hdslb.com/bfs/new_dyn/a.jpg',
                'https://i0.hdslb.com/bfs/new_dyn/b.jpg',
            ],
        }),
    });
    return {
        dyn: parseBiliDynamic(item),
        model: buildDynCardModel(item),
    };
}

describe('buildDynCardMessages 附图消息段', () => {
    it('开启独立发送附图时追加一条纯图片消息', () => {
        const { dyn, model } = withTwoPics();
        const messages = buildDynCardMessages(
            dyn,
            model,
            IMAGE_BASE64,
            true,
        );

        expect(messages).toHaveLength(2);
        expect(messages[0]).toHaveLength(2);
        expect(messages[1]).toHaveLength(2);
        for (const segment of messages[1]) {
            expect(segment.type).toBe('image');
        }
    });

    it('关闭独立发送附图时只有卡片消息', () => {
        const { dyn, model } = withTwoPics();
        const messages = buildDynCardMessages(
            dyn,
            model,
            IMAGE_BASE64,
            false,
        );

        expect(messages).toHaveLength(1);
    });

    it('没有配图时只有卡片消息', () => {
        const item = makeDynamic({
            type: 'DYNAMIC_TYPE_WORD',
            desc: desc('纯文字'),
        });
        const messages = buildDynCardMessages(
            parseBiliDynamic(item),
            buildDynCardModel(item),
            IMAGE_BASE64,
            true,
        );

        expect(messages).toHaveLength(1);
    });

    it('缺省按开启处理', () => {
        const { dyn, model } = withTwoPics();
        expect(
            buildDynCardMessages(dyn, model, IMAGE_BASE64),
        ).toHaveLength(2);
    });
});

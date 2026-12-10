/**
 * 卡片投递的公共控制流
 *
 * 合同: 开关关闭直接回退 (不渲染); 渲染返回 null 或抛错都回退;
 * 渲染成功则 withCard 收到图片; 回退返回 null 时整体为 null。
 * 回退日志只在渲染抛错时记一次 (返回 null 的失败原因由渲染服务自己记)。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/core/state', async () => {
    const { createFakePluginState } = await import(
        '../helpers/pluginState'
    );
    return { pluginState: createFakePluginState() };
});

import type { PluginConfig } from 'shared';
import { pluginState } from '../../src/core/state';
import {
    deliverCard,
    isDynCardEnabled,
    isDynSeparateImagesEnabled,
} from '../../src/services/cardDelivery';
import { fakeLogger, resetFakeState } from '../helpers/pluginState';

/** 一条纯文本消息 (消息段数组即一条消息) */
function textMessage(text: string) {
    return [{ type: 'text', data: { text } }];
}

/** 全部日志替身, 用于断言"一条都没记" */
function allLogs() {
    return Object.values(fakeLogger);
}

beforeEach(() => {
    resetFakeState();
    const config = pluginState.config as Partial<PluginConfig>;
    config.dynCard = undefined;
    config.dynSeparateImages = undefined;
});

describe('deliverCard 控制流', () => {
    it('开关关闭时不渲染, 直接回退', async () => {
        const render = vi.fn(async () => 'IMG');
        const withCard = vi.fn(() => textMessage('卡片'));
        const fallback = vi.fn(() => textMessage('回退'));

        const messages = await deliverCard({
            label: '测试卡片',
            enabled: false,
            render,
            withCard,
            fallback,
        });

        expect(render).not.toHaveBeenCalled();
        expect(withCard).not.toHaveBeenCalled();
        expect(fallback).toHaveBeenCalledTimes(1);
        expect(messages).toEqual(textMessage('回退'));
        for (const log of allLogs()) {
            expect(log).not.toHaveBeenCalled();
        }
    });

    it('渲染返回 null 时回退, 且不重复渲染', async () => {
        const render = vi.fn(async () => null);
        const withCard = vi.fn(() => textMessage('卡片'));
        const fallback = vi.fn(() => textMessage('回退'));

        const messages = await deliverCard({
            label: '测试卡片',
            enabled: true,
            render,
            withCard,
            fallback,
        });

        expect(render).toHaveBeenCalledTimes(1);
        expect(withCard).not.toHaveBeenCalled();
        expect(messages).toEqual(textMessage('回退'));
        for (const log of allLogs()) {
            expect(log).not.toHaveBeenCalled();
        }
    });

    it('渲染抛错时回退, 并记恰好一次回退日志', async () => {
        const boom = new Error('boom');
        const render = vi.fn(async () => {
            throw boom;
        });
        const withCard = vi.fn(() => textMessage('卡片'));
        const fallback = vi.fn(() => textMessage('回退'));

        const messages = await deliverCard({
            label: '测试卡片',
            enabled: true,
            logLevel: 'error',
            logMessage: '(；′⌒`) 测试卡片构建失败, 回退纯文本 (id=1)',
            render,
            withCard,
            fallback,
        });

        expect(messages).toEqual(textMessage('回退'));
        expect(withCard).not.toHaveBeenCalled();
        expect(fakeLogger.error).toHaveBeenCalledTimes(1);
        expect(fakeLogger.error).toHaveBeenCalledWith(
            '(；′⌒`) 测试卡片构建失败, 回退纯文本 (id=1):',
            boom,
        );
        expect(fakeLogger.warn).not.toHaveBeenCalled();
        expect(fakeLogger.debug).not.toHaveBeenCalled();
        expect(fakeLogger.info).not.toHaveBeenCalled();
    });

    it('渲染成功时 withCard 收到图片, 不走回退', async () => {
        const render = vi.fn(async () => 'IMG');
        const withCard = vi.fn((image: string) => textMessage(image));
        const fallback = vi.fn(() => textMessage('回退'));

        const messages = await deliverCard({
            label: '测试卡片',
            enabled: true,
            render,
            withCard,
            fallback,
        });

        expect(render).toHaveBeenCalledTimes(1);
        expect(withCard).toHaveBeenCalledWith('IMG');
        expect(fallback).not.toHaveBeenCalled();
        expect(messages).toEqual(textMessage('IMG'));
        for (const log of allLogs()) {
            expect(log).not.toHaveBeenCalled();
        }
    });

    it('组装卡片消息抛错时同样回退并记一次日志', async () => {
        const boom = new Error('assemble');
        const render = vi.fn(async () => 'IMG');
        const withCard = vi.fn(() => {
            throw boom;
        });
        const fallback = vi.fn(() => textMessage('回退'));

        const messages = await deliverCard({
            label: '测试卡片',
            enabled: true,
            logLevel: 'warn',
            render,
            withCard,
            fallback,
        });

        expect(messages).toEqual(textMessage('回退'));
        expect(fakeLogger.warn).toHaveBeenCalledTimes(1);
    });

    it('回退返回 null 时整体为 null', async () => {
        const messages = await deliverCard({
            label: '测试卡片',
            enabled: true,
            render: async () => null,
            withCard: () => textMessage('卡片'),
            fallback: () => null,
        });

        expect(messages).toBeNull();
    });
});

describe('卡片开关的取值语义', () => {
    it('dynCard 未配置时不走卡片 (与业务层严格开启一致)', () => {
        expect(isDynCardEnabled()).toBe(false);

        pluginState.config.dynCard = true;
        expect(isDynCardEnabled()).toBe(true);

        pluginState.config.dynCard = false;
        expect(isDynCardEnabled()).toBe(false);
    });

    it('dynSeparateImages 未配置时按开启处理', () => {
        expect(isDynSeparateImagesEnabled()).toBe(true);

        pluginState.config.dynSeparateImages = false;
        expect(isDynSeparateImagesEnabled()).toBe(false);

        pluginState.config.dynSeparateImages = true;
        expect(isDynSeparateImagesEnabled()).toBe(true);
    });
});

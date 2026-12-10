/**
 * 卡片投递
 *
 * 直播 / 动态 / 合集三处的卡片路径同构: 开关 → 建模型 → 渲染 →
 * 失败回退纯文本。控制流收在这里, 业务模块只提供 render / withCard /
 * fallback; 本模块不认识卡片形态, 不 import 任何业务模型。
 *
 * 回退日志的级别与文案由投递点决定 (各投递点保留自己的措辞): 渲染返回 null
 * 视为渲染服务已记过失败原因, 本模块只在渲染或组装抛错时记一次。
 */

import type { OB11PostSendMsg } from 'napcat-types/napcat-onebot';
import { pluginState } from '../core/state';

/** 一条投递消息 (纯文本或消息段数组) */
export type CardMessage = OB11PostSendMsg['message'];

/** 回退日志级别 (沿用各投递点既有级别) */
export type CardFallbackLogLevel = 'debug' | 'warn' | 'error';

/** 一次卡片投递的输入 */
export interface CardDeliveryOptions {
    /** 投递点名称, 用作缺省回退日志的区分前缀 */
    label: string;
    /** 卡片开关: 关闭时直接回退, 不渲染也不记日志 */
    enabled: boolean;
    /**
     * 渲染一张卡片
     *
     * 返回 null 表示本次渲染失败 (失败原因由渲染服务记), 抛错同样回退。
     */
    render: () => Promise<string | null>;
    /** 渲染成功后的消息段组装 */
    withCard: (image: string) => CardMessage[];
    /** 回退消息; 返回 null 表示交给上层继续回退 */
    fallback: () => CardMessage[] | null;
    /** 抛错回退日志的级别, 缺省 debug */
    logLevel?: CardFallbackLogLevel;
    /** 抛错回退日志的文案 (不含结尾冒号), 缺省按 label 生成 */
    logMessage?: string;
}

/** 按级别分发回退日志 (避免把 logger 方法摘出来后丢失 this) */
function logFallback(
    level: CardFallbackLogLevel,
    message: string,
    error: unknown,
): void {
    switch (level) {
        case 'error':
            pluginState.logger.error(message, error);
            break;
        case 'warn':
            pluginState.logger.warn(message, error);
            break;
        default:
            pluginState.logger.debug(message, error);
    }
}

/**
 * 投递一条卡片消息
 *
 * 开关关闭 → 直接回退; 渲染返回 null 或抛错 → 回退; 成功 →
 * withCard(渲染结果)。一次调用至多渲染一次。
 */
export async function deliverCard(
    options: CardDeliveryOptions,
): Promise<CardMessage[] | null> {
    if (!options.enabled) return options.fallback();

    let image: string | null = null;
    try {
        image = await options.render();
        if (image) return options.withCard(image);
    } catch (error) {
        const level = options.logLevel ?? 'debug';
        const message =
            options.logMessage ??
            `(；′⌒\`) ${options.label} 卡片构建失败, 回退纯文本`;
        logFallback(level, `${message}:`, error);
    }
    return options.fallback();
}

/** 动态卡片开关 (dynCard): 严格开启才走卡片, 与清洗后的配置等价 */
export function isDynCardEnabled(): boolean {
    return pluginState.config.dynCard === true;
}

/** 独立发送附图 (dynSeparateImages): 未配置按开启处理 */
export function isDynSeparateImagesEnabled(): boolean {
    return pluginState.config.dynSeparateImages !== false;
}

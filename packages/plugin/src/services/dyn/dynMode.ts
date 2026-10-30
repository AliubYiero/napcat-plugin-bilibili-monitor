/**
 * 动态监听模式与间隔的读取 (pluginState.config 的唯一读取口)
 *
 * 模式判定原本散落在轮询 / 预取 / 指令 / 状态四处各写一遍
 * `config.dynMonitorMode === 'followFeed'`, 新增一种模式就要改四遍;
 * 间隔与默认值的兜底同理 —— 默认值只允许在 `shared` 的 FIELDS 里声明。
 */

import { type DynMonitorMode, getDefaultConfig } from 'shared';
import { pluginState } from '../../core/state';

/** FIELDS 派生出的默认配置 (模块加载期求值, ctx-free 纯数据) */
const DEFAULTS = getDefaultConfig();

/** 当前监听模式 (配置缺省时回落到 FIELDS 的默认值) */
export function getDynMonitorMode(): DynMonitorMode {
    return (
        pluginState.config.dynMonitorMode ?? DEFAULTS.dynMonitorMode
    );
}

/** 当前是否处于关注流模式 (V2) */
export function isFollowFeedMode(): boolean {
    return getDynMonitorMode() === 'followFeed';
}

/** 当前模式的检测间隔 (秒), 缺省值同样取 FIELDS */
export function getDynIntervalSeconds(): number {
    return isFollowFeedMode()
        ? (pluginState.config.dynFeedCheckIntervalSeconds ??
              DEFAULTS.dynFeedCheckIntervalSeconds)
        : (pluginState.config.dynPollIntervalSeconds ??
              DEFAULTS.dynPollIntervalSeconds);
}

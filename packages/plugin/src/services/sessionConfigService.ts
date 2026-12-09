/**
 * 会话配置服务
 *
 * 会话级配置的唯一读写入口 (业务代码不得直接触碰 store 或散落判定 enabled)。
 * 默认开启: 仅显式 `enabled === false` 才禁用 (缺记录视为启用),
 * 使旧版本升级时不会静默停掉监听。
 *
 * 范式: docs/store-pattern.md (延迟实例化)、docs/config-pattern.md 的"单一查询入口"
 * 【必须】store 实例在方法内惰性获取, 不在模块加载期触碰 (此时 ctx / dataPath 尚不可用)。
 */

import { parsePushTypes } from 'shared';
import { pluginState } from '../core/state';
import { SessionConfigStore } from '../store/sessionConfigStore';
import type { PushType, SessionConfig, SessionType } from '../types';

class SessionConfigService {
    private _store: SessionConfigStore | null = null;

    /** 惰性获取存储实例 (避免模块加载期触达未初始化的全局状态) */
    private get store(): SessionConfigStore {
        if (!this._store) {
            this._store = SessionConfigStore.getInstance();
        }
        return this._store;
    }

    /** 某会话是否启用 (单一查询入口; 默认开启, 仅显式 enabled === false 才禁用) */
    isSessionEnabled(id: string, type: SessionType): boolean {
        return this.store.find(id, type)?.enabled !== false;
    }

    /** 群是否启用 (便捷入口, 等价于 isSessionEnabled(id, 'group')) */
    isGroupEnabled(id: string): boolean {
        return this.isSessionEnabled(id, 'group');
    }

    /** 群是否开启开播 @全体成员提醒 (默认关闭, 仅显式 true 才生效) */
    isLiveMentionAllEnabled(id: string): boolean {
        return this.store.find(id, 'group')?.liveMentionAll === true;
    }

    /** 取某会话的完整配置 (缺记录时返回默认形态) */
    getConfig(id: string, type: SessionType): SessionConfig {
        return this.store.getConfig(id, type);
    }

    // ==================== 会话推送类型 ====================

    /** 全局推送类型清单 (未单独设置的会话沿用它) */
    private getGlobalPushTypes(): PushType[] {
        return parsePushTypes(pluginState.config.pushTypes) ?? [];
    }

    /** 取某会话自己的推送类型清单; null = 跟随全局 */
    getPushTypeOverride(
        id: string,
        type: SessionType,
    ): PushType[] | null {
        return parsePushTypes(this.store.find(id, type)?.pushTypes);
    }

    /** 取某会话生效的推送类型清单 (会话清单 ?? 全局清单) */
    getPushTypes(id: string, type: SessionType): PushType[] {
        return (
            this.getPushTypeOverride(id, type) ??
            this.getGlobalPushTypes()
        );
    }

    /** 某会话是否接收指定推送类型 */
    isPushTypeEnabled(
        id: string,
        type: SessionType,
        pushType: PushType,
    ): boolean {
        return this.getPushTypes(id, type).includes(pushType);
    }

    /**
     * 筛选出接收指定推送类型的目标 (返回新数组, 不改输入)。
     * 唯一查询入口仍是 isPushTypeEnabled, 业务侧不自行拼筛选条件。
     */
    filterPushTargets<T extends { id: string; type: SessionType }>(
        targets: readonly T[],
        pushType: PushType,
    ): T[] {
        return targets.filter((target) =>
            this.isPushTypeEnabled(target.id, target.type, pushType),
        );
    }

    /**
     * 设置某会话的推送类型清单 (null = 恢复跟随全局)。
     *
     * 与当前全局清单等价时落"删除该字段", 与"只持久化非默认值"纪律一致;
     * 等价按归一化后的清单比较, 顺序不敏感。
     */
    setSessionPushTypes(
        id: string,
        type: SessionType,
        types: PushType[] | null,
    ): void {
        if (types === null) {
            this.clearPushTypeOverride(id, type);
            return;
        }
        const next = parsePushTypes(types);
        // 非法清单不落盘 (API 已先校验); 不能把坏数据静默写成静音或跟随
        if (next === null) return;
        const global = this.getGlobalPushTypes();
        const sameAsGlobal =
            next.length === global.length &&
            next.every(
                (pushType, index) => pushType === global[index],
            );
        if (sameAsGlobal) {
            this.clearPushTypeOverride(id, type);
            return;
        }
        this.store.upsert([
            { id, type, config: { pushTypes: next } },
        ]);
    }

    /** 删除会话自己的清单 (恢复跟随全局) */
    private clearPushTypeOverride(
        id: string,
        type: SessionType,
    ): void {
        this.store.clearPushTypes(id, type);
    }

    /** 全部会话记录 (供 WebUI/API 列举) */
    getAll(): Record<string, SessionConfig> {
        return this.store.getAll();
    }

    /** 设置某会话的启用状态 (upsert, 显式写入 enabled, 保留其它业务字段) */
    setSessionEnabled(
        id: string,
        type: SessionType,
        enabled: boolean,
    ): void {
        this.store.upsert([{ id, type, config: { enabled } }]);
    }

    /** 批量设置同一类型下多个会话的启用状态, 一次落盘 */
    setSessionsEnabled(
        ids: string[],
        type: SessionType,
        enabled: boolean,
    ): void {
        this.store.upsert(
            ids.map((id) => ({ id, type, config: { enabled } })),
        );
    }

    /** 设置某群的开播 @全体成员提醒 (仅群会话) */
    setLiveMentionAll(id: string, enabled: boolean): void {
        this.store.upsert([
            {
                id,
                type: 'group',
                config: { liveMentionAll: enabled },
            },
        ]);
    }

    /** 某会话是否开启全量动态订阅 (默认关闭, 仅显式 true 才生效) */
    isDynAllEnabled(id: string, type: SessionType): boolean {
        return this.store.find(id, type)?.dynAll === true;
    }

    /** 设置某会话的全量动态订阅 (群与私聊都有效; 关闭即由归一化删除该字段) */
    setDynAllEnabled(
        id: string,
        type: SessionType,
        enabled: boolean,
    ): void {
        this.store.upsert([
            { id, type, config: { dynAll: enabled } },
        ]);
    }

    /** 全部开启全量动态订阅的会话 (关注流推送的接收方) */
    listDynAllSessions(): Array<{ id: string; type: SessionType }> {
        return Object.values(this.store.getAll())
            .filter((config) => config.dynAll === true)
            .map((config) => ({ id: config.id, type: config.type }));
    }
}

export const sessionConfigService = new SessionConfigService();

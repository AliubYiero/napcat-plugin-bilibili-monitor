/** WebUI 前端类型定义 */
import type { PluginConfig, PushType } from 'shared';

export type {
    ApiResponse,
    Cmd,
    ContentHelp,
    ContentHelpMethod,
    Instruction,
    InstructionSet,
    PluginConfig,
    PushType,
    Role,
    SessionConfig,
    SessionConfigBase,
    SessionType,
} from 'shared';

export interface PluginStatus {
    pluginName: string;
    uptime: number;
    uptimeFormatted: string;
    config: PluginConfig;
    stats: {
        processed: number;
        todayProcessed: number;
        lastUpdateDay: string;
    };
}

/**
 * 会话信息（群或好友），对应后端 GET /sessions 的归一化返回
 */
export interface SessionInfo {
    /** 群号或用户 QQ 号 */
    id: string;
    type: 'group' | 'private';
    /** 群名 / 好友备注（无备注时取昵称） */
    name: string;
    enabled: boolean;
    /** 是否已开启全量动态订阅（仅关注流模式 V2 下有意义） */
    dynAll?: boolean;
    /** 会话自己的推送类型清单; null = 跟随全局 (未单独设置) */
    pushTypes?: PushType[] | null;
    /** 当前生效的推送类型清单 (会话清单 ?? 全局清单) */
    effectivePushTypes?: PushType[];
    /** 仅群会话提供 */
    memberCount?: number;
    maxMemberCount?: number;
}

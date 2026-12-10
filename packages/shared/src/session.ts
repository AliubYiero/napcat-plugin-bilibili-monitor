/**
 * 会话身份
 *
 * 会话由「类型 + 群号/QQ 号」定位。会话键只允许从这里拼出,
 * 插件的会话配置、监听状态、视频去重与 WebUI 共用同一份拼法。
 */

import type { SessionType } from './index';

/** 当前会话的定位: 群聊为群号, 私聊为发送者 QQ 号 */
export interface SessionRef {
    /** 群号或用户 QQ 号 */
    id: string;
    /** 会话类型 */
    type: SessionType;
}

/**
 * 会话键 (`<type>:<id>`)
 *
 * 不吞空值: 空 id/type 如何兜底由调用方决定 (如视频去重要求返回空串)。
 */
export function sessionRefKey(ref: SessionRef): string {
    return `${ref.type}:${ref.id}`;
}

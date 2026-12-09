import { PUSH_TYPE_OPTIONS } from 'shared';
import type { PushType } from '../types';

/** 候选类型总数 (由 shared 的单源候选项派生) */
const TOTAL = PUSH_TYPE_OPTIONS.length;

/**
 * 会话推送类型摘要 (纯函数, 供会话页表格展示)
 *
 * 三种状态必须可区分:
 * - `override === null`: 跟随全局 (全局全选时说"全部", 否则报生效数量)
 * - `override` 为空数组: 该会话不接收任何变化
 * - `override` 非空: 自定义, 显示自己的数量
 */
export function describePushTypes(
    override: PushType[] | null,
    effective: PushType[],
): string {
    if (override === null) {
        if (effective.length === TOTAL) {
            return `跟随全局 · 全部 ${TOTAL} 类`;
        }
        return `跟随全局 · ${effective.length} 类`;
    }
    if (override.length === 0) return '不接收任何变化';
    return `自定义 · ${override.length}/${TOTAL}`;
}

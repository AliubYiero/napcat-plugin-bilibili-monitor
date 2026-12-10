/**
 * 监听写入的通用解析与结果工具
 *
 * 直播 / 动态 / 合集 / WebUI 的写入链路共享同一套外部输入校验与
 * 写入结果构造; 这里不涉及任何具体 kind 的写入语义。
 */

import type {
    MonitorLimitKind,
    MonitorSessionType,
    MonitorTargetInput,
    MonitorTargetResult,
    MonitorWriteCode,
} from 'shared';
import { sessionRefKey } from 'shared';
import { LIMIT_KINDS, LIMIT_MAX, LIMIT_MIN } from './limitService';

const SESSION_TYPES: MonitorSessionType[] = ['private', 'group'];

function isNumericId(value: unknown): value is string {
    return typeof value === 'string' && /^\d+$/.test(value);
}

/** 主播 UID 是否合法 */
export function isMonitorUid(value: unknown): value is string {
    return isNumericId(value);
}

/** 校验并规范化目标输入 */
export function parseMonitorTarget(
    value: unknown,
): MonitorTargetInput | null {
    if (!value || typeof value !== 'object') return null;
    const { type, id } = value as {
        type?: unknown;
        id?: unknown;
    };
    if (!SESSION_TYPES.includes(type as MonitorSessionType)) {
        return null;
    }
    if (!isNumericId(id)) return null;
    return { type: type as MonitorSessionType, id };
}

/** 校验上限类别 */
export function parseLimitKind(
    value: unknown,
): MonitorLimitKind | null {
    return LIMIT_KINDS.includes(value as MonitorLimitKind)
        ? (value as MonitorLimitKind)
        : null;
}

/** 上限值是否合法 (整数 0~50) */
export function isLimitValue(value: unknown): value is number {
    return (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= LIMIT_MIN &&
        value <= LIMIT_MAX
    );
}

export function result(
    target: MonitorTargetInput,
    ok: boolean,
    message: string,
    code?: MonitorWriteCode,
): MonitorTargetResult {
    return {
        type: target.type,
        id: target.id,
        ok,
        ...(code ? { code } : {}),
        message,
    };
}

export function invalidResult(message: string): MonitorTargetResult {
    return {
        type: 'group',
        id: '',
        ok: false,
        code: 'invalid',
        message,
    };
}

export function dedupeTargets(
    targets: MonitorTargetInput[],
): MonitorTargetInput[] {
    const seen = new Set<string>();
    const out: MonitorTargetInput[] = [];
    for (const target of targets) {
        const key = sessionRefKey(target);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(target);
    }
    return out;
}

/** 单个目标的写入判定: done 已定结果, null 表示仍待写入 */
export interface TargetDecision {
    target: MonitorTargetInput;
    done: MonitorTargetResult | null;
}

/** 把尚未写入的目标统一标成失败 (已定结果保持不变) */
export function fillFailures(
    decisions: TargetDecision[],
    message: string,
    code: MonitorWriteCode,
): MonitorTargetResult[] {
    return decisions.map(
        (decision) =>
            decision.done ??
            result(decision.target, false, message, code),
    );
}

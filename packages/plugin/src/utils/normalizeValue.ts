/**
 * 外部值的兜底归一 (纯函数)
 *
 * 上游常把 id 写成数字、可选字符串写成缺失: 取字符串字段统一走这里,
 * 非字符串且非有限数字一律归空串, 不抛错。
 */
export function toStringValue(value: unknown): string {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
    }
    return '';
}

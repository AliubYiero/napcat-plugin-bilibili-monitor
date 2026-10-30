/** 睡眠工具 (推送节流的公共实现) */
export function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

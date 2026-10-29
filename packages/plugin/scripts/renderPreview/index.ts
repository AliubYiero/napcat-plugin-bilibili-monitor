/**
 * 卡片/图表生图测试
 *
 * 起一个本地 `/render/fragment` 模拟宿主（playwright-core 驱动系统 Chrome），
 * 插件侧照常发 HTTP，把每张产物落成三件套到 `.scratch/render-preview/`：
 *
 * - `{name}.html`          自包含页面（外壳 + css + html），双击可看排版
 * - `{name}.png`           实际渲染结果，可直接对着调样式
 * - `{name}.request.json`  发给宿主的请求体，排查请求侧问题用
 *
 * 末尾还会无 Referer 探测一次外部图片，确认宿主取图不会被拒。
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    buildFragmentRequestBody,
    FRAGMENT_RENDER_TIMEOUT_MS,
    type FragmentRenderOptions,
    FragmentRenderService,
} from '../../src/services/fragmentRenderService';
import { PREVIEW_FIXTURES, REMOTE_ASSETS } from './fixtures';
import { startMockRenderServer } from './mockServer';
import { buildShellHtml } from './shell';

/** 仓库根目录（本文件位于 packages/plugin/scripts/renderPreview/） */
const REPO_ROOT = fileURLToPath(
    new URL('../../../../', import.meta.url),
);
/** 产物目录（已在 .gitignore 的 .scratch 下） */
const OUTPUT_DIR = join(REPO_ROOT, '.scratch', 'render-preview');

interface RunResult {
    name: string;
    ok: boolean;
    note: string;
}

async function main(): Promise<void> {
    await rm(OUTPUT_DIR, { recursive: true, force: true });
    await mkdir(OUTPUT_DIR, { recursive: true });

    const port = Number(process.env.RENDER_PREVIEW_PORT ?? 6099);
    const server = await startMockRenderServer({ port });
    const service = new FragmentRenderService(server.url);
    const results: RunResult[] = [];

    console.log(`模拟宿主: ${server.url}`);
    console.log(`产物目录: ${OUTPUT_DIR}\n`);

    try {
        for (const fixture of PREVIEW_FIXTURES) {
            const markup = fixture.build();
            if (!markup) {
                results.push({
                    name: fixture.name,
                    ok: false,
                    note: '数据不足，无产物',
                });
                continue;
            }

            const options: FragmentRenderOptions = {
                ...fixture.viewport,
                timeoutMs: FRAGMENT_RENDER_TIMEOUT_MS,
            };

            const startedAt = Date.now();
            const result = await service.renderFragment(
                markup,
                options,
            );
            const elapsedMs = Date.now() - startedAt;

            // 不管成败都留 html 与请求体，失败时正好用来对照排查
            await writeFile(
                join(OUTPUT_DIR, `${fixture.name}.html`),
                buildShellHtml(markup),
                'utf8',
            );
            await writeFile(
                join(OUTPUT_DIR, `${fixture.name}.request.json`),
                `${JSON.stringify(buildFragmentRequestBody(markup, options), null, 2)}\n`,
                'utf8',
            );

            if (result.success && result.imageBase64) {
                const png = Buffer.from(result.imageBase64, 'base64');
                await writeFile(
                    join(OUTPUT_DIR, `${fixture.name}.png`),
                    png,
                );
                results.push({
                    name: fixture.name,
                    ok: true,
                    note: `${elapsedMs}ms / ${(png.byteLength / 1024).toFixed(1)}KB`,
                });
            } else {
                results.push({
                    name: fixture.name,
                    ok: false,
                    note: result.message ?? '未知原因',
                });
            }
        }
    } finally {
        await server.close();
    }

    printSummary(results);
    await writeIndexPage(results);
    await probeRemoteAssets();

    if (results.some((item) => !item.ok)) {
        process.exitCode = 1;
    }
}

/** 打印产物汇总 */
function printSummary(results: RunResult[]): void {
    console.log('生图结果:');
    for (const item of results) {
        const mark = item.ok ? 'OK  ' : 'FAIL';
        console.log(`  ${mark} ${item.name.padEnd(30)} ${item.note}`);
    }
    const passed = results.filter((item) => item.ok).length;
    console.log(`\n共 ${results.length} 个样本，成功 ${passed} 个\n`);
}

/** 无 Referer 探测外部图片（宿主渲染同理，不会带 Referer） */
async function probeRemoteAssets(): Promise<void> {
    console.log('外部资源探测（无 Referer）:');
    for (const url of REMOTE_ASSETS) {
        try {
            const response = await fetch(url);
            const body = await response.arrayBuffer();
            const type = response.headers.get('content-type') ?? '?';
            console.log(
                `  ${String(response.status).padEnd(4)} ${type.padEnd(24)} ${(body.byteLength / 1024).toFixed(1).padStart(7)}KB  ${url}`,
            );
        } catch (error) {
            const message =
                error instanceof Error
                    ? error.message
                    : String(error);
            console.log(`  失败 ${message}  ${url}`);
        }
    }
}

/** 生成浏览入口页，把 PNG 与 HTML 并排列出来 */
async function writeIndexPage(results: RunResult[]): Promise<void> {
    const descriptions = new Map(
        PREVIEW_FIXTURES.map((item) => [item.name, item.description]),
    );

    const sections = results.map((item) => {
        const name = escapeHtml(item.name);
        const description = escapeHtml(
            descriptions.get(item.name) ?? '',
        );
        const body = item.ok
            ? `<img src="${name}.png" alt="${name}">`
            : `<p class="fail">${escapeHtml(item.note)}</p>`;

        return [
            '<section>',
            `  <h2>${name}</h2>`,
            `  <p>${description}</p>`,
            `  <p class="links"><a href="${name}.html">html</a>`,
            `    <a href="${name}.request.json">request</a></p>`,
            `  ${body}`,
            '</section>',
        ].join('\n');
    });

    const page = [
        '<!doctype html>',
        '<html lang="zh-CN"><head><meta charset="utf-8">',
        '<title>生图预览</title>',
        '<style>',
        'body{margin:0;padding:24px;background:#f4f5f7;',
        'font-family:"Noto Sans CJK SC","Microsoft YaHei",',
        'sans-serif;color:#18191C}',
        'h1{font-size:20px;margin:0 0 4px}',
        '.hint{color:#9499A0;font-size:13px;margin:0 0 24px}',
        'section{background:#fff;border:1px solid #E3E5E7;',
        'border-radius:6px;padding:16px;margin-bottom:16px}',
        'h2{font-size:14px;margin:0 0 6px}',
        'p{font-size:13px;color:#9499A0;margin:0 0 8px}',
        '.links a{font-size:13px;color:#FB7299;',
        'text-decoration:none;margin-right:12px}',
        'img{display:block;max-width:100%;border:1px dashed #E3E5E7}',
        '.fail{color:#ff6699}',
        '</style></head><body>',
        '<h1>卡片 / 图表生图预览</h1>',
        `<p class="hint">${results.length} 个样本 · 点击 html 查看原始片段</p>`,
        ...sections,
        '</body></html>',
        '',
    ].join('\n');

    const file = join(OUTPUT_DIR, 'index.html');
    await writeFile(file, page, 'utf8');
    console.log(`浏览入口: ${file}\n`);
}

/** HTML 转义（样本名与描述来自固定配置，仍统一转义） */
function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

await main();

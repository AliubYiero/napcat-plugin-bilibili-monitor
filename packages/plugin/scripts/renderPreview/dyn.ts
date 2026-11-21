/**
 * 动态卡片生图测试
 *
 * 与直播卡片预览 (`index.ts`) 同一套路, 但样本来自真实动态接口:
 *
 * 1. 首次 (或 `--refresh`) 联网抓 `feed/all` 第一页 + 7 条固定 id 的
 *    `detail`, 落快照 `.scratch/render-preview-dyn/feed.json`
 * 2. 之后默认离线, 直接读快照重渲, 调样式不需要再打接口
 *
 * 末尾另附一条**固定的合集稿件样本** (不依赖快照), 用同一套卡片管线渲染,
 * 用于目检合集卡的作者位头像与名字 (票 01-collection-avatar)。
 *
 * 每个样本落五件套:
 * - `{name}.html`           自包含页面, 双击看排版
 * - `{name}.png`            实际渲染结果
 * - `{name}.request.json`   发给宿主的请求体
 * - `{name}.messages.txt`   卡片路径实际发出的消息列表 (文字 + 图片)
 * - `{name}.fallback.txt`   纯文本回退内容
 *
 * 用法:
 *   pnpm render:preview:dyn              # 用快照离线重渲
 *   pnpm render:preview:dyn --refresh    # 重新抓接口再渲
 *   pnpm render:preview:dyn --cookie <path>  # 指定 Cookie 文件
 */
import {
    mkdir,
    readdir,
    readFile,
    writeFile,
} from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type {
    OB11MessageData,
    OB11PostSendMsg,
} from 'napcat-types/napcat-onebot';
import type { CollectionArchive } from '../../src/api/collectionApi';
import {
    buildArchiveMessageText,
    toArchiveCardInput,
} from '../../src/services/collection/archive';
import { buildArchiveCardMessages } from '../../src/services/collection/pushService';
import {
    buildArchiveCardModel,
    buildDynCardModel,
} from '../../src/services/dyn/dynCardModel';
import {
    buildDynCardMarkup,
    DYN_CARD_RENDER_VIEWPORT,
} from '../../src/services/dyn/dynCardService';
import { parseBiliDynamic } from '../../src/services/dyn/parserService';
import {
    buildDynCardMessages,
    buildDynMessage,
} from '../../src/services/dyn/pushService';
import {
    buildFragmentRequestBody,
    type FragmentMarkup,
    type FragmentRenderOptions,
    type FragmentRenderResult,
    FragmentRenderService,
} from '../../src/services/fragmentRenderService';
import type { BiliDynamic } from '../../src/store/BiliDynamic.type';
import { AVATAR_URL, COVER_URL } from './fixtures';
import { startMockRenderServer } from './mockServer';
import { buildShellHtml } from './shell';

/** 仓库根目录（本文件位于 packages/plugin/scripts/renderPreview/） */
const REPO_ROOT = fileURLToPath(
    new URL('../../../../', import.meta.url),
);
/** 产物根目录（已在 .gitignore 的 .scratch 下） */
const BASE_OUTPUT_DIR = join(
    REPO_ROOT,
    '.scratch',
    'render-preview-dyn',
);
/** 本次运行的产物目录, 形如 `<base>/20261030-021530` */
let OUTPUT_DIR = BASE_OUTPUT_DIR;
/** 快照文件名 */
const SNAPSHOT_FILE = 'feed.json';

/** 默认 Cookie 文件（`.scratch/bilibiliCookie.json`） */
const DEFAULT_COOKIE_FILE = join(
    REPO_ROOT,
    '.scratch',
    'bilibiliCookie.json',
);

/** 固定样本: 生产动态流里收不到的少见图形态 */
const FIXED_DYNAMIC_IDS = [
    '1263887276100812821', // 专栏
    '1264194417844027432', // 番剧
    '1200733368313970694', // 音频
    '1264514435831037959', // 课程 (BATCH)
    '1184425592294998022', // 课程 (SEASON)
    '1264594906383384596', // 合集
    '1264548563685212165', // 转发 (原动态带话题 + 直播预约)
];

const FEED_ALL_URL =
    'https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/all';
const DETAIL_URL =
    'https://api.bilibili.com/x/polymer/web-dynamic/v1/detail';

const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const REFERER = 'https://www.bilibili.com/';

/**
 * 预览用的渲染超时
 *
 * 生产走 `FRAGMENT_RENDER_TIMEOUT_MS` (15s); 预览要连外网拉 B 站图片,
 * CDN 偶发慢速, 这里放宽并允许重试一次, 避免整批样本假失败。
 */
const PREVIEW_RENDER_TIMEOUT_MS = 30_000;

/** 预览截图放大倍数: 1.25 倍, 便于看清正文小字与图标 */
const PREVIEW_DEVICE_SCALE_FACTOR = 1.25;

/** 每次运行的缓存标记: 让浏览器不再复用上一轮的 PNG */
const RUN_TOKEN = Date.now().toString(36);

/**
 * 合集稿件固定样本
 *
 * 合集监听拿到的只有稿件字段与 UP 身份, 没有动态实体可折叠; 这里手写一份
 * 真实感数据, 离线也能看清作者位 (头像 + 名字) 与视频卡版式。
 */
const ARCHIVE_SAMPLE: {
    archive: CollectionArchive;
    uname: string;
    mid: string;
    avatar: string;
} = {
    archive: {
        bvid: 'BV1xs411Q7an',
        title: '【4K】合集样本: 一张卡片看清作者位的头像与名字',
        cover: COVER_URL,
        durationSeconds: 12 * 60 + 34,
        pubdate: 1_764_000_000,
        view: 123_456,
        danmaku: 789,
    },
    uname: '小栞',
    mid: '690608693',
    avatar: AVATAR_URL,
};

interface Snapshot {
    fetchedAt: string;
    items: BiliDynamic[];
}

interface RunResult {
    name: string;
    ok: boolean;
    note: string;
    headline: string;
    kind: string;
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    const refresh = args.includes('--refresh');
    const cookieFile =
        readFlag(args, '--cookie') ?? DEFAULT_COOKIE_FILE;

    // 每轮产物落到独立的时间目录, 旧目录原样保留
    OUTPUT_DIR = join(BASE_OUTPUT_DIR, formatRunStamp(new Date()));
    await mkdir(OUTPUT_DIR, { recursive: true });

    const snapshot = await loadSnapshot(refresh, cookieFile);

    const port = Number(process.env.RENDER_PREVIEW_DYN_PORT ?? 6100);
    const server = await startMockRenderServer({ port });
    const service = new FragmentRenderService(server.url);
    const results: RunResult[] = [];

    console.log(`模拟宿主: ${server.url}`);
    console.log(`产物目录: ${OUTPUT_DIR}`);
    console.log(
        `样本数: ${snapshot.items.length} 条动态 + 1 条合集稿件\n`,
    );

    try {
        for (const [index, item] of snapshot.items.entries()) {
            const result = await renderSample(service, item, index);
            results.push(result);
        }
        results.push(await renderArchiveSample(service));
    } finally {
        await server.close();
    }

    printSummary(results);
    await writeIndexPage(results);

    if (results.some((item) => !item.ok)) {
        process.exitCode = 1;
    }
}

/** 读取 `--flag value` 形式的参数 */
function readFlag(args: string[], flag: string): string | null {
    const index = args.indexOf(flag);
    if (index < 0) return null;
    const value = args[index + 1];
    return value && !value.startsWith('--') ? value : null;
}

/** 运行目录名: 本地时间 `yyyyMMdd-HHmmss` */
function formatRunStamp(date: Date): string {
    const pad = (value: number): string =>
        String(value).padStart(2, '0');
    return [
        `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`,
        `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`,
    ].join('-');
}

/** 从历史运行目录里找最新的一份快照（按目录名倒序） */
async function findLatestSnapshot(): Promise<{
    dir: string;
    raw: string;
} | null> {
    const entries = await readdir(BASE_OUTPUT_DIR, {
        withFileTypes: true,
    }).catch(() => []);
    const dirs = entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
        .reverse();
    for (const name of dirs) {
        const dir = join(BASE_OUTPUT_DIR, name);
        const raw = await readFile(
            join(dir, SNAPSHOT_FILE),
            'utf8',
        ).catch(() => null);
        if (raw) return { dir, raw };
    }
    return null;
}

/** 读快照; `--refresh` 或缺快照时重新抓取 */
async function loadSnapshot(
    refresh: boolean,
    cookieFile: string,
): Promise<Snapshot> {
    if (!refresh) {
        const latest = await findLatestSnapshot();
        if (latest) {
            // 快照抄进本轮目录, 让每个时间目录自包含
            if (latest.dir !== OUTPUT_DIR) {
                await writeFile(
                    join(OUTPUT_DIR, SNAPSHOT_FILE),
                    latest.raw,
                    'utf8',
                );
            }
            const snapshot = JSON.parse(latest.raw) as Snapshot;
            console.log(
                `离线重渲: 复用 ${basename(latest.dir)}/${SNAPSHOT_FILE} (抓取于 ${snapshot.fetchedAt})\n`,
            );
            return snapshot;
        }
        console.log('未找到历史快照, 本次联网抓取\n');
    }

    const cookie = await loadCookieHeader(cookieFile);
    const items = [
        ...(await fetchFeedAll(cookie)),
        ...(await fetchDetails(cookie)),
    ];
    // 同一 id 在多来源出现时只留一份
    const seen = new Set<string>();
    const deduped = items.filter((item) => {
        if (seen.has(item.id_str)) return false;
        seen.add(item.id_str);
        return true;
    });

    const snapshot: Snapshot = {
        fetchedAt: new Date().toISOString(),
        items: deduped,
    };
    await writeFile(
        join(OUTPUT_DIR, SNAPSHOT_FILE),
        `${JSON.stringify(snapshot, null, 2)}\n`,
        'utf8',
    );
    console.log(`已抓取 ${deduped.length} 条动态\n`);
    return snapshot;
}

/** 从 Cookie store 文件拼 Cookie 头 */
async function loadCookieHeader(cookieFile: string): Promise<string> {
    const raw = await readFile(cookieFile, 'utf8').catch(() => null);
    if (!raw) {
        throw new Error(
            `读取 Cookie 文件失败: ${cookieFile} (先用 --cookie 指定路径)`,
        );
    }
    const parsed = JSON.parse(raw) as {
        cookies?: Record<string, unknown>;
    } & Record<string, unknown>;
    const jar = (parsed.cookies ?? parsed) as Record<string, unknown>;
    const header = Object.entries(jar)
        .filter(
            ([key, value]) =>
                typeof value === 'string' &&
                value.length > 0 &&
                key !== 'loginTime' &&
                key !== 'cookieExpired',
        )
        .map(([key, value]) => `${key}=${String(value)}`)
        .join('; ');
    if (!header) throw new Error('Cookie 文件里没有可用的键值对');
    return header;
}

/** 抓动态首页第一页 */
async function fetchFeedAll(cookie: string): Promise<BiliDynamic[]> {
    const params = new URLSearchParams({
        type: 'all',
        page: '1',
        timezone_offset: '-480',
        features: 'itemOpusStyle',
    });
    const data = await getJson<{ items?: BiliDynamic[] }>(
        `${FEED_ALL_URL}?${params.toString()}`,
        cookie,
    );
    return data.items ?? [];
}

/** 抓固定 id 的少见形态动态 */
async function fetchDetails(cookie: string): Promise<BiliDynamic[]> {
    const items: BiliDynamic[] = [];
    for (const id of FIXED_DYNAMIC_IDS) {
        const params = new URLSearchParams({
            id,
            timezone_offset: '-480',
            features: 'itemOpusStyle',
        });
        try {
            const data = await getJson<{ item?: BiliDynamic }>(
                `${DETAIL_URL}?${params.toString()}`,
                cookie,
            );
            if (data.item) items.push(data.item);
            else console.log(`  detail 无数据: ${id}`);
        } catch (err) {
            console.log(`  detail 抓取失败 (${id}): ${String(err)}`);
        }
    }
    return items;
}

/** GET 一个 B 站接口, 取出 `data` */
async function getJson<T>(url: string, cookie: string): Promise<T> {
    const response = await fetch(url, {
        headers: {
            Cookie: cookie,
            'User-Agent': UA,
            Referer: REFERER,
        },
    });
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
    }
    const payload = (await response.json()) as {
        code: number;
        message?: string;
        data?: T;
    };
    if (payload.code !== 0 || !payload.data) {
        throw new Error(
            `code=${payload.code} ${payload.message ?? ''}`.trim(),
        );
    }
    return payload.data;
}

/** 一次渲染尝试的结果 */
interface RenderAttempt {
    result: FragmentRenderResult;
    elapsedMs: number;
}

/** 渲染一次, 失败重试一次（慢图会让宿主等 load 超时） */
async function renderWithRetry(
    service: FragmentRenderService,
    markup: FragmentMarkup,
    options: FragmentRenderOptions,
): Promise<RenderAttempt> {
    let result: FragmentRenderResult = { success: false };
    let elapsedMs = 0;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const startedAt = Date.now();
        result = await service.renderFragment(markup, options);
        elapsedMs = Date.now() - startedAt;
        if (result.success && result.imageBase64) break;
    }
    return { result, elapsedMs };
}

/** 渲染一个样本 */
async function renderSample(
    service: FragmentRenderService,
    item: BiliDynamic,
    index: number,
): Promise<RunResult> {
    const parsed = parseBiliDynamic(item);
    const model = buildDynCardModel(item);
    const markup = buildDynCardMarkup(model);
    const name = `${String(index + 1).padStart(2, '0')}-${model.kind}-${model.id}`;
    const options: FragmentRenderOptions = {
        ...DYN_CARD_RENDER_VIEWPORT,
        timeoutMs: PREVIEW_RENDER_TIMEOUT_MS,
        deviceScaleFactor: PREVIEW_DEVICE_SCALE_FACTOR,
    };

    await writeFile(
        join(OUTPUT_DIR, `${name}.html`),
        buildShellHtml(markup),
        'utf8',
    );
    await writeFile(
        join(OUTPUT_DIR, `${name}.request.json`),
        `${JSON.stringify(buildFragmentRequestBody(markup, options), null, 2)}\n`,
        'utf8',
    );

    // 宿主等图片 load 才截图, B 站 CDN 偶发慢速, 预览侧允许重试一次
    const rendered = await renderWithRetry(service, markup, options);
    const elapsedMs = rendered.elapsedMs;
    let imageBase64 = 'BASE64';
    let ok = false;
    let note = rendered.result.message ?? '未知原因';
    if (rendered.result.success && rendered.result.imageBase64) {
        imageBase64 = rendered.result.imageBase64;
        const png = Buffer.from(imageBase64, 'base64');
        await writeFile(join(OUTPUT_DIR, `${name}.png`), png);
        ok = true;
        note = `${elapsedMs}ms / ${(png.byteLength / 1024).toFixed(1)}KB`;
    }

    // 卡片路径的实际消息列表 (图片段用占位表示, 避免把 base64 写进文本)
    // 预览按配置默认值走: dynSeparateImages = true, 有附图就多一条图片消息
    await writeFile(
        join(OUTPUT_DIR, `${name}.messages.txt`),
        `${describeMessages(buildDynCardMessages(parsed, model, imageBase64, true))}\n`,
        'utf8',
    );

    // 纯文本回退内容
    const fallback = buildDynMessage(parsed);
    await writeFile(
        join(OUTPUT_DIR, `${name}.fallback.txt`),
        `${describeMessages(fallback ? [fallback] : [])}\n`,
        'utf8',
    );

    return {
        name,
        ok,
        note,
        headline: model.headline,
        kind: model.kind,
    };
}

/**
 * 渲染固定的合集稿件样本
 *
 * 走生产同一条链路: toArchiveCardInput → buildArchiveCardModel →
 * buildDynCardMarkup, 产出的消息与纯文本回退也直接复用生产函数。
 */
async function renderArchiveSample(
    service: FragmentRenderService,
): Promise<RunResult> {
    const { archive, uname, mid, avatar } = ARCHIVE_SAMPLE;
    const model = buildArchiveCardModel(
        toArchiveCardInput(archive, uname, mid, avatar),
    );
    const markup = buildDynCardMarkup(model);
    const name = `00-archive-${archive.bvid}`;
    const options: FragmentRenderOptions = {
        ...DYN_CARD_RENDER_VIEWPORT,
        timeoutMs: PREVIEW_RENDER_TIMEOUT_MS,
        deviceScaleFactor: PREVIEW_DEVICE_SCALE_FACTOR,
    };

    await writeFile(
        join(OUTPUT_DIR, `${name}.html`),
        buildShellHtml(markup),
        'utf8',
    );
    await writeFile(
        join(OUTPUT_DIR, `${name}.request.json`),
        `${JSON.stringify(buildFragmentRequestBody(markup, options), null, 2)}\n`,
        'utf8',
    );

    const rendered = await renderWithRetry(service, markup, options);
    const elapsedMs = rendered.elapsedMs;
    let imageBase64 = 'BASE64';
    let ok = false;
    let note = rendered.result.message ?? '未知原因';
    if (rendered.result.success && rendered.result.imageBase64) {
        imageBase64 = rendered.result.imageBase64;
        const png = Buffer.from(imageBase64, 'base64');
        await writeFile(join(OUTPUT_DIR, `${name}.png`), png);
        ok = true;
        note = `${elapsedMs}ms / ${(png.byteLength / 1024).toFixed(1)}KB`;
    }

    await writeFile(
        join(OUTPUT_DIR, `${name}.messages.txt`),
        // buildArchiveCardMessages 返回的是同一条消息的多个消息段
        `${describeMessages([buildArchiveCardMessages(archive, uname, mid, avatar, imageBase64)])}\n`,
        'utf8',
    );

    await writeFile(
        join(OUTPUT_DIR, `${name}.fallback.txt`),
        `${describeMessages([buildArchiveMessageText(archive, uname, mid)])}\n`,
        'utf8',
    );

    return {
        name,
        ok,
        note,
        headline: model.headline,
        kind: 'archive',
    };
}

/** 把消息段列表格式化成可读文本 */
function describeMessages(
    messages: OB11PostSendMsg['message'][],
): string {
    if (messages.length === 0) return '(空, 不推送)';

    const blocks = messages.map((message, index) => {
        const segments = Array.isArray(message)
            ? (message as OB11MessageData[])
            : [
                  {
                      type: 'text',
                      data: { text: String(message) },
                  } as OB11MessageData,
              ];
        const lines = [`# 消息 ${index + 1}/${messages.length}`];
        for (const segment of segments) {
            const data = (segment.data ?? {}) as {
                text?: string;
                file?: string;
            };
            if (segment.type === 'text') {
                lines.push('[text]');
                lines.push(data.text ?? '');
                continue;
            }
            if (segment.type === 'image') {
                const file = data.file ?? '';
                lines.push(
                    `[image] ${file.startsWith('base64://') ? describeBase64(file) : file}`,
                );
                continue;
            }
            lines.push(`[${segment.type}] ${JSON.stringify(data)}`);
        }
        return lines.join('\n');
    });

    return blocks.join('\n\n');
}

/** base64 图片段只留大小, 不打印整段 */
function describeBase64(file: string): string {
    const payload = file.slice('base64://'.length);
    const kb = (payload.length * 0.75) / 1024;
    return `base64://<${kb.toFixed(1)}KB>`;
}

/** 打印产物汇总 */
function printSummary(results: RunResult[]): void {
    console.log('生图结果:');
    for (const item of results) {
        const mark = item.ok ? 'OK  ' : 'FAIL';
        console.log(`  ${mark} ${item.name.padEnd(34)} ${item.note}`);
        console.log(`       ${item.headline}`);
    }
    const passed = results.filter((item) => item.ok).length;
    console.log(`\n共 ${results.length} 个样本，成功 ${passed} 个\n`);
}

/** 生成浏览入口页 */
async function writeIndexPage(results: RunResult[]): Promise<void> {
    const sections = results.map((item) => {
        const name = escapeHtml(item.name);
        const body = item.ok
            ? `<img src="${name}.png?v=${RUN_TOKEN}" alt="${name}">`
            : `<p class="fail">${escapeHtml(item.note)}</p>`;

        return [
            '<section>',
            `  <h2>${name}</h2>`,
            `  <p>${escapeHtml(item.headline)}</p>`,
            `  <p class="links"><a href="${name}.html">html</a>`,
            `    <a href="${name}.request.json">request</a>`,
            `    <a href="${name}.messages.txt">messages</a>`,
            `    <a href="${name}.fallback.txt">fallback</a></p>`,
            `  ${body}`,
            '</section>',
        ].join('\n');
    });

    const page = [
        '<!doctype html>',
        '<html lang="zh-CN"><head><meta charset="utf-8">',
        '<meta http-equiv="Cache-Control" content="no-store">',
        '<title>动态与合集卡片生图预览</title>',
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
        '<h1>动态与合集卡片生图预览</h1>',
        `<p class="hint">${results.length} 个样本 (含 1 条合集稿件) · 卡片宽 702px (含边框) · 点击 messages 看实际消息</p>`,
        ...sections,
        '</body></html>',
        '',
    ].join('\n');

    await writeFile(join(OUTPUT_DIR, 'index.html'), page, 'utf8');
    console.log(`浏览入口: ${join(OUTPUT_DIR, 'index.html')}\n`);
}

/** HTML 转义 */
function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

await main();

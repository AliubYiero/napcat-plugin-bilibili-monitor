/**
 * 片段渲染的外壳页面
 *
 * 与 napcat-plugin-browser-center 的外壳保持一致:
 * 固定 doctype/meta, css 进 head, html 进 body, 两侧都不加额外包裹。
 */
export function buildShellHtml(markup: {
    html: string;
    css: string;
}): string {
    return [
        '<!doctype html><html><head>',
        '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        `<style>${markup.css}</style>`,
        '</head><body>',
        markup.html,
        '</body></html>',
    ].join('');
}

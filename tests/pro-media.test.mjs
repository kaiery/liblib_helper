// Adapted from Civitai Image Saver 1.2.2 tests by kaiery. SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { browser, Element, trpc, response } from './browser.mjs';

const script = readFileSync(new URL('../civitai_helper_pro_last.js', import.meta.url), 'utf8')
    .replace(/\}\)\(\);\s*$/, 'globalThis.api = { getMediaInfo, fetchMediaBlob }; })();');
const storageKey = 'civitai_saved_images_v1';

function setup({ video = true, metadataFails = false, mediaFails = false, page, history, model } = {}) {
    const downloads = [], requests = [], records = new Map();
    if (history) records.set(storageKey, JSON.stringify(history));
    const anchor = new Element('a');
    anchor.attributes.href = '/images/118846725';
    const media = new Element(video ? 'video' : 'img');
    anchor[video ? 'video' : 'img'] = media;
    const base = 'https://image.civitai.com/token/uuid';
    if (video) {
        media.source = [
            { src: `${base}/transcode=true,width=450/sample.webm`, type: 'video/webm' },
            { src: `${base}/transcode=true,width=450/sample.mp4?token=keep`, type: 'video/mp4' }
        ];
        media.poster = `${base}/anim=false/poster.jpeg`;
    } else media.src = `${base}/width=450/sample.jpeg`;
    anchor.querySelector = selector => anchor[selector] || null;
    anchor.classList = { add() {}, remove() {} };
    media.querySelectorAll = selector => media[selector] || [];
    media.getAttribute = name => media[name] || null;
    let context;
    const b = browser({ page: page || 'https://civitai.red/images/118846725', proScript: script,
        beforeStart(ctx) {
            context = ctx;
            ctx.localStorage = { getItem: key => records.get(key), setItem: (key, value) => records.set(key, value) };
            ctx.getComputedStyle = () => ({ position: 'static' });
            ctx.Blob = Blob;
            ctx.setTimeout = () => {};
            delete ctx.GM_xmlhttpRequest;
            const { document } = ctx;
            const query = document.querySelectorAll;
            document.querySelectorAll = selector => {
                if (selector === 'a[href*="/images/"]') return [anchor];
                if (selector.startsWith('.chp-badge')) return anchor.children;
                return query(selector);
            };
            const create = document.createElement;
            document.createElement = tag => {
                const element = create(tag);
                if (tag === 'a') element.click = () => downloads.push({ filename: element.download, href: element.href });
                return element;
            };
            ctx.fetch = async url => {
                requests.push(url);
                if (url.includes('/api/v1/models/')) return response(model);
                if (url.includes('/api/trpc/')) return metadataFails ? response({}, 403) : trpc({
                    type: 'txt2img', meta: { prompt: 'first\nsecond', fps: 24, duration: 5 },
                    resources: [{ modelId: 10, versionId: 20 }]
                });
                return { status: mediaFails ? 404 : 200, blob: async () => new Blob(['media'], { type: video ? 'video/mp4' : 'image/png' }) };
            };
        }
    });
    return { ...b, context, anchor, media, requests, downloads, records };
}

test('MEDIA ONLY 只补 JSON，刷新后保留原始文件名前缀', async () => {
    const history = [{ id: '118846725', mediaType: 'video', metadataSaved: false, stem: 'old_118846725' }];
    const fixture = setup({ history });
    assert.equal(fixture.anchor.children[0].textContent, 'MEDIA ONLY');
    assert.equal((await save(fixture)).textContent, 'SAVED');
    assert.deepEqual(fixture.downloads.map(d => d.filename), ['old_118846725.json']);
    assert.equal(fixture.requests.length, 1);
});

test('JSON 成功后媒体失败，重试不重复请求参数或重复下载 JSON', async () => {
    const fixture = setup({ mediaFails: true });
    assert.equal((await save(fixture)).textContent, 'RETRY');
    fixture.context.fetch = async url => {
        assert.match(url, /mp4/);
        return { status: 200, blob: async () => new Blob(['video'], { type: 'video/mp4' }) };
    };
    assert.equal((await save(fixture)).textContent, 'SAVED');
    assert.deepEqual(fixture.downloads.map(d => d.filename), ['civitai_video_118846725.json', 'civitai_video_118846725.mp4']);
});

test('模型页核对当前版本的 CDN 媒体 ID，其他作品及归属冲突使用通用命名', async () => {
    const page = 'https://civitai.com/models/10/name?modelVersionId=20';
    for (const [id, prefix, version] of [['118846725', 'Demo_v1', 20], ['99', 'civitai_image', 20], ['118846725', 'civitai_image', 30]]) {
        const fixture = setup({ page, video: false, model: { id: 10, modelVersions: [{ id: version,
            images: [{ url: 'https://image.civitai.com/a/b/original=true/' + id + '.jpeg', type: 'image' }],
            files: [{ name: 'Demo v1.safetensors', primary: true }, { name: 'training.zip' }]
        }] } });
        await save(fixture);
        assert.deepEqual(fixture.downloads.map(d => d.filename), [prefix + '_118846725.json', prefix + '_118846725.png']);
    }
});

test('超大 seed、资源 ID 原样保存，多资源不推测所属模型', async () => {
    const fixture = setup();
    const original = fixture.context.fetch;
    fixture.context.fetch = url => !url.includes('/api/trpc/') ? original(url) :
        response('{"result":{"data":{"json":{"type":"video","id":118846725,"meta":{"seed":18446744073709551613},"resources":[{"modelId":1234567890123456789},{"modelId":3}]}}}}');
    await save(fixture);
    const metadata = await (await fetch(fixture.downloads[0].href)).json();
    assert.equal(metadata.meta.seed, '18446744073709551613');
    assert.equal(metadata.resources[0].modelId, '1234567890123456789');
    assert.equal(metadata.modelId, null);
    assert.equal(metadata.versionId, null);
});

test('参数 ID 不匹配时仅下载媒体，不把错误参数写进 JSON', async () => {
    const fixture = setup();
    const original = fixture.context.fetch;
    fixture.context.fetch = url => url.includes('/api/trpc/') ? trpc({ imageId: 999, meta: { prompt: 'wrong' } }) : original(url);
    assert.equal((await save(fixture)).textContent, 'MEDIA ONLY');
    assert.deepEqual(fixture.downloads.map(d => d.filename), ['civitai_video_118846725.mp4']);
});

test('取消挂起的 GM 请求，不新增收藏记录', async () => {
    const fixture = setup();
    let started, aborted = false;
    const ready = new Promise(resolve => { started = resolve; });
    fixture.context.GM_xmlhttpRequest = () => {
        started();
        return { abort() { aborted = true; } };
    };
    const saving = save(fixture);
    await ready;
    fixture.panel.all().find(el => el.textContent.startsWith('取消收藏下载')).click();
    await saving;
    assert.equal(aborted, true);
    assert.equal(fixture.records.has(storageKey), false);
    assert.equal(fixture.downloads.length, 1);
});

test('206 分片按顺序接收并合成一个文件，禁用签名地址持久化', async () => {
    const fixture = setup();
    fixture.context.GM_xmlhttpRequest = args => {
        if (args.responseType === 'blob') return args.onload({ status: 206, response: new Blob(['a'], { type: 'video/mp4' }) });
        const i = Number(args.headers.Range.match(/bytes=(\d+)/)[1]);
        args.onload({ status: 206, response: Uint8Array.of(i + 10).buffer,
            responseHeaders: 'Content-Type: video/mp4\r\nContent-Range: bytes ' + i + '-' + i + '/3' });
    };
    assert.equal((await save(fixture)).textContent, 'SAVED');
    assert.deepEqual([...new Uint8Array(await (await fetch(fixture.downloads[1].href)).arrayBuffer())], [10, 11, 12]);
    assert.doesNotMatch(fixture.records.get(storageKey), /token/);
});

test('兼容旧记录，非法文件及空数组不覆盖原记录', async () => {
    const history = [{ id: 118846725, ts: 1 }];
    const f = setup({ history });
    assert.equal(f.anchor.children[0].textContent, 'SAVED');
    const picker = f.panel.all().find(el => el.type === 'file');
    for (const text of ['[]', '[{"bad":1}]', '[{"id":42},{"id":"../"}]', 'not JSON']) {
        picker.files = [{ text: async () => text }];
        await picker.onchange();
        assert.equal(f.records.get(storageKey), JSON.stringify(history));
        assert.equal(f.panel.all().find(el => el.textContent === '覆盖').parentElement.parentElement.hidden, true);
    }
});

test('视频 source 优先 MP4，保留签名参数且不选择 poster', () => {
    const { context, anchor } = setup();
    const info = context.api.getMediaInfo(anchor, '118846725');
    assert.equal(info.type, 'video');
    assert.equal(info.ext, 'mp4');
    assert.equal(info.originalUrl, 'https://image.civitai.com/token/uuid/transcode=true,original=true/sample.mp4?token=keep');
});

test('支持 WebM、直接 src、blob currentSrc 的 HTTP source 回退及懒加载', () => {
    const { context, anchor, media } = setup();
    media.source.pop();
    media.currentSrc = 'blob:https://civitai.red/local';
    assert.equal(context.api.getMediaInfo(anchor, '1').ext, 'webm');
    media.source = [];
    assert.equal(context.api.getMediaInfo(anchor, '1'), null);
    media.src = 'https://example.org/movie.mp4?signature=123';
    assert.equal(context.api.getMediaInfo(anchor, '1').originalUrl, media.src);
});

test('图片原图地址回归', () => {
    const { context, anchor } = setup({ video: false });
    assert.equal(context.api.getMediaInfo(anchor, '118846725').originalUrl,
        'https://image.civitai.com/token/uuid/original=true/118846725.jpeg');
});

test('拒绝 HTTP 错误、HTML、视频封面、空文件；按 MIME 修正扩展名', async () => {
    const { context } = setup();
    for (const [ok, body, type] of [[false, 'error', 'video/mp4'], [true, '<html>', 'text/html'], [true, 'poster', 'image/jpeg'], [true, '', 'video/mp4']]) {
        context.fetch = async () => ({ ok, status: 404, blob: async () => new Blob([body], { type }) });
        await assert.rejects(context.api.fetchMediaBlob('https://example.org/a', 'video', 'mp4'));
    }
    context.fetch = async () => ({ ok: true, status: 200, blob: async () => new Blob(['video'], { type: 'video/webm' }) });
    assert.equal((await context.api.fetchMediaBlob('https://example.org/a', 'video', 'mp4')).ext, 'webm');
});

async function save(fixture) {
    const badge = fixture.anchor.children[0];
    await badge.listeners.click({ preventDefault() {}, stopPropagation() {} });
    return badge;
}

for (const video of [true, false]) {
    test(`${video ? '视频' : '图片'}完整点击流程下载 JSON 和媒体并保存状态`, async () => {
        const fixture = setup({ video });
        const badge = await save(fixture);
        assert.equal(badge.textContent, 'SAVED');
        assert.equal(fixture.downloads.length, 2);
        assert.match(fixture.downloads[0].filename, /\.json$/);
        assert.ok(fixture.downloads[1].filename.endsWith(video ? '.mp4' : '.png'));
        const metadata = await (await fetch(fixture.downloads[0].href)).json();
        assert.equal(metadata.mediaType, video ? 'video' : 'image');
        assert.equal(metadata.meta.prompt, 'first second');
        assert.equal(metadata.meta.fps, 24);
        assert.equal(metadata.resources[0].modelId, '10');
        assert.match(fixture.requests[0], /^https:\/\/civitai.red\/api\/trpc\//);
        const record = JSON.parse(fixture.records.get('civitai_saved_images_v1'))[0];
        assert.equal(record.metadataSaved, true);
        assert.equal(record.mediaType, video ? 'video' : 'image');
    });
}

test('元数据失败仍下载媒体，明确显示 MEDIA ONLY', async () => {
    const fixture = setup({ metadataFails: true });
    const badge = await save(fixture);
    assert.equal(badge.textContent, 'MEDIA ONLY');
    assert.equal(fixture.downloads.length, 1);
    assert.equal(JSON.parse(fixture.records.get('civitai_saved_images_v1'))[0].metadataSaved, false);
});

test('视频直接使用播放地址，不先请求推测的高清地址', async () => {
    const fixture = setup();
    const originalFetch = fixture.context.fetch;
    fixture.context.fetch = url => url.includes('original=true')
        ? Promise.resolve({ ok: false, status: 404 }) : originalFetch(url);
    assert.equal((await save(fixture)).textContent, 'SAVED');
    assert.equal(JSON.parse(fixture.records.get('civitai_saved_images_v1'))[0].url, ''); // 签名不写入历史
});

test('MP4 失败会尝试页面 WebM source', async () => {
    const fixture = setup();
    const originalFetch = fixture.context.fetch;
    fixture.context.fetch = url => url.includes('.mp4')
        ? Promise.resolve({ ok: false, status: 404 })
        : url.includes('.webm')
            ? Promise.resolve({ ok: true, status: 200, blob: async () => new Blob(['webm'], { type: 'video/webm' }) })
            : originalFetch(url);
    assert.equal((await save(fixture)).textContent, 'SAVED');
    assert.ok(fixture.downloads[1].filename.endsWith('.webm'));
    assert.match(JSON.parse(fixture.records.get('civitai_saved_images_v1'))[0].url, /\.webm$/);
});

test('跨域媒体走 GM 请求，元数据继续使用同源 fetch', async () => {
    const fixture = setup();
    const gmRequests = [];
    fixture.context.GM_xmlhttpRequest = options => {
        gmRequests.push(options);
        options.onload({ status: 200, response: new Blob(['video'], { type: 'video/mp4' }) });
    };
    assert.equal((await save(fixture)).textContent, 'SAVED');
    assert.equal(gmRequests.length, 1);
    assert.equal(gmRequests[0].responseType, 'blob');
    assert.equal(gmRequests[0].timeout, 180000);
    assert.equal(fixture.requests.length, 1);
    assert.match(fixture.requests[0], /\/api\/trpc\//);
});

test('GM HTTP、网络、超时、取消及非 Blob 错误均正确失败', async () => {
    const { context } = setup();
    const outcomes = [
        options => options.onload({ status: 403 }),
        options => options.onerror({}),
        options => options.ontimeout(),
        options => options.onabort(),
        options => options.onload({ status: 200, response: 'not a blob' }),
        options => options.onload({ status: 200, response: new Blob(['html'], { type: 'text/html' }) })
    ];
    for (const outcome of outcomes) {
        context.GM_xmlhttpRequest = outcome;
        await assert.rejects(context.api.fetchMediaBlob('https://image.civitai.com/test.mp4', 'video', 'mp4',
            new AbortController().signal), /HTTP|网络|超时|取消|媒体/);
    }
});

test('媒体下载失败不记录 SAVED，允许重试', async () => {
    const fixture = setup({ mediaFails: true });
    const badge = await save(fixture);
    assert.equal(badge.textContent, 'RETRY');
    assert.equal(fixture.records.has(storageKey), false);
    assert.equal(badge.dataset.saving, undefined);
    assert.match(badge.title, /HTTP 404/);
    assert.equal(fixture.downloads.length, 1); // 仅 JSON，不再自动弹出视频标签页。
    const panel = fixture.panel;
    assert.equal(panel.style.display, 'flex');
});

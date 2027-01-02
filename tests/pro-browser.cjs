// Optional offline Chromium acceptance test. No site requests leave the browser.
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

// 使用临时浏览器配置的私有文件系统，走完整的写入、校验、回读流程。
async function testModelFeedback(page) {
    const panel = page.locator('[data-helper-panel]');
    const save = panel.locator('[data-helper-action="download-civitai"]');
    const assertIdle = async () => {
        await page.getByRole('button', { name: '保存模型信息', exact: true }).waitFor();
        assert(await save.isEnabled());
        assert.deepEqual(await save.evaluate(el => {
            const style = getComputedStyle(el);
            return [style.backgroundColor, style.backgroundImage];
        }), ['rgb(25, 113, 194)', 'none']);
    };
    const receipt = panel.locator('.chp-receipt');
    const name = panel.locator('.chp-version');
    const change = id => page.evaluate(id => {
        document.querySelector('#version-link').href = '/api/download/models/' + id;
    }, id);
    const long = 'Aurora XL Photorealistic Portrait Edition 2027 V3.';
    await page.evaluate(long => {
        const card = document.createElement('div');
        card.className = 'mantine-Card-root';
        card.dataset.withBorder = 'true';
        card.style.width = '280px';
        const link = document.createElement('a');
        link.id = 'version-link';
        link.href = '/api/download/models/101';
        card.appendChild(link);
        document.body.appendChild(card);
        window.showDirectoryPicker = () => navigator.storage.getDirectory();
        const other = window.fetch;
        window.fetch = (url, init) => String(url).includes('/api/v1/models/') ? Response.json({
            id: 10, name: 'Aurora', modelVersions: [101, 102].map(id => ({
                id, modelId: 10, name: long + (id - 100), files: window.modelFiles || [], images: [], trainedWords: []
            }))
        }) : other(url, init);
        window.alert = message => { throw new Error('Unexpected alert: ' + message); };
    }, long);
    await page.evaluate(() => { window.modelFiles = [{ name: 'a.safetensors', primary: true }, { name: 'b.safetensors' }]; });
    await save.click();
    await page.getByRole('heading', { name: /选择模型文件/ }).waitFor();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await save.innerText(), '已取消');
    await assertIdle();
    assert.equal(await receipt.isVisible(), false);
    await page.evaluate(() => { window.modelFiles = []; });
    await save.click();
    await receipt.waitFor();
    assert.equal(await save.innerText(), '✓ 已保存');
    await page.waitForFunction(() => document.querySelector('.chp-version').textContent.includes('…'));
    assert.match(await name.innerText(), /^Aur.*….*V3\.1$/);
    assert.equal(await name.getAttribute('title'), long + '1');
    assert.match(await receipt.innerText(), /已保存[\s\S]*\d\d:\d\d/);
    await page.waitForFunction(() => {
        const el = document.querySelector('[data-helper-panel]');
        return el.scrollHeight <= el.clientHeight;
    });
    if (process.env.PRO_RESULT_SCREENSHOT) await panel.screenshot({ path: process.env.PRO_RESULT_SCREENSHOT });
    await name.click();
    assert.equal(await panel.locator('.chp-full-version').innerText(), long + '1');
    assert.equal((await panel.boundingBox()).width, 238);
    assert(await panel.evaluate(el => el.scrollWidth === el.clientWidth));
    await name.click();
    await assertIdle();
    assert(await receipt.isVisible());
    await panel.getByRole('button', { name: '收起' }).click();
    await panel.getByRole('button', { name: '展开' }).click();
    await page.waitForFunction(() => document.querySelector('.chp-version').textContent.includes('…'));
    assert(await receipt.isVisible());
    await change(102);
    await receipt.getByText('✓ 上次成功').waitFor();
    await page.evaluate(() => {
        window.showDirectoryPicker = () => new Promise(resolve => {
            window.finishPicker = () => resolve(navigator.storage.getDirectory());
        });
    });
    await save.click();
    await change(101);
    await page.evaluate(() => window.finishPicker());
    await page.waitForFunction(() => !document.querySelector('[data-helper-action="download-civitai"]').disabled);
    assert.equal(await name.getAttribute('title'), long + '1');
    assert.equal(await save.innerText(), '保存模型信息');
    await change(102);
    await page.waitForFunction(() => document.querySelector('.chp-version').title.endsWith('V3.2'));
    assert.match(await receipt.innerText(), /已保存/);
    assert((await panel.locator('.chp-log').inputValue()).includes(long + '2'));
    await page.evaluate(() => { window.showDirectoryPicker = async () => { throw new DOMException('', 'AbortError'); }; });
    await save.click();
    assert.equal(await save.innerText(), '已取消');
    assert(await receipt.isVisible());
    await page.evaluate(() => { window.showDirectoryPicker = async () => { throw new DOMException('', 'NotAllowedError'); }; });
    await save.click();
    await panel.locator('.chp-issue').getByText(/重新授权/).waitFor();
    assert.equal(await receipt.isVisible(), false);
    await assertIdle();
    await change(101);
    await receipt.waitFor();
    assert.equal(await name.getAttribute('title'), long + '1');
    assert.equal(await panel.locator('.chp-issue').isVisible(), false);
    await change(102);
    await panel.locator('.chp-issue').getByText(/重新授权/).waitFor();
    await change(101);
    await receipt.waitFor();
    await page.evaluate(() => history.pushState({}, '', '/models/11/another?modelVersionId=101'));
    await receipt.waitFor({ state: 'hidden' });
}

// 模型介绍内有其他模型的下载链接，评论链接可能仍显示前一个版本。
async function testMossVersion(page) {
    await page.evaluate(() => {
        document.body.insertAdjacentHTML('afterbegin',
            '<a rel="ugc" href="/api/download/models/3407259">GGUF</a>' +
            '<div class="mantine-Spoiler-content"><a href="/api/download/models/3407259">相关资料</a></div>' +
            '<div style="display:none"><a href="/api/download/models/3537627">旧版</a></div>' +
            '<a href="/models/3007993/reviews?modelVersionId=3537627">评论</a>' +
            '<a class="mantine-Button-root" data-block="true" href="/api/download/models/3436921">Download</a>');
        window.showDirectoryPicker = () => navigator.storage.getDirectory();
        const files = ['int8c', 'fp8', 'edit', 'w6a8', 'bf16'].map((type, index) => ({
            id: [3334156, 3334155, 3334057, 3334215, 3334093][index],
            name: index === 2 ? 'edit.json' : 'Fineview-REDMOSSv3-' + type + '-ComfyMCP.safetensors'
        }));
        window.fetch = async () => Response.json({ id: 3007993, name: 'FineView', modelVersions: [
            { id: 3537627, name: 'MOSS 6 TURBO', files: [], images: [] },
            { id: 3436921, name: 'MOSS 3 DEEPSICK', files, images: [] }
        ] });
    });
    await page.locator('[data-helper-action="download-civitai"]').click();
    await page.getByRole('heading', { name: /MOSS 3 DEEPSICK/ }).waitFor();
    assert.equal(await page.getByRole('radio').count(), 5);
    await page.getByRole('radio', { name: /fp8/ }).check();
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await page.locator('.chp-receipt').waitFor();
    assert.equal(await page.locator('.chp-version').getAttribute('title'), 'MOSS 3 DEEPSICK');
    const model = await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle('Fineview-REDMOSSv3-fp8-ComfyMCP');
        const file = await dir.getFileHandle('model.json');
        return JSON.parse(await (await file.getFile()).text());
    });
    assert.equal(model.modelVersionId, '3436921');
    assert.equal(model.modelUrl, page.url());
    // 没有主下载按钮时，正文直链、CSS 隐藏的下载入口和旧评论也不能覆盖地址栏。
    await page.locator('a[data-block="true"]').evaluate(link => link.remove());
    await page.locator('[data-helper-action="download-civitai"]').click();
    await page.getByRole('heading', { name: /MOSS 3 DEEPSICK/ }).waitFor();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await page.locator('.chp-version').getAttribute('title'), 'MOSS 3 DEEPSICK');
}

async function testLegacyImages(page) {
    await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle('BlackRose V1', { create: true });
        const write = async (folder, name, content) => {
            const file = await folder.getFileHandle(name, { create: true });
            const stream = await file.createWritable();
            await stream.write(content);
            await stream.close();
        };
        await write(dir, 'BlackRose.txt', 'modelId: 2818910\nmodelFile: BlackRose V1.safetensors\nmodelVersionId: 3179704');
        // 旧版缺少首图的目录内副本，只有外部封面。文件名为 JPEG，字节是 PNG。
        const canvas = new OffscreenCanvas(32, 48);
        canvas.getContext('2d').fillRect(0, 0, 32, 48);
        const png = await canvas.convertToBlob({ type: 'image/png' });
        await write(root, 'BlackRose V1.jpeg', png);
        const images = [];
        for (let i = 0; i < 20; i++) {
            const id = 138192937 + i;
            images.push({ id, width: 32, height: 48, type: 'image', url: 'https://media.example.org/' + id + '.jpeg' });
            if (i) await write(dir, id + '.jpeg', png);
        }
        window.showDirectoryPicker = () => Promise.resolve(root);
        const fetchOther = window.fetch;
        window.fetch = (url, init) => String(url).includes('/api/v1/models/') ? Response.json({
            id: 2818910, name: 'BlackRose', modelVersions: [{ id: 3179704, name: 'Krea2 - V1', images,
                files: [{ name: 'BlackRose V1.safetensors' }] }]
        }) : fetchOther(url, init);
        window.GM_xmlhttpRequest = args => {
            calls.push(args.url);
            png.arrayBuffer().then(response => args.onload({ status: 200, response }));
            return { abort() {} };
        };
    });
    const save = page.locator('[data-helper-action="download-civitai"]');
    await save.click();
    await page.locator('.chp-receipt').waitFor();
    assert.match(await page.locator('.chp-log').inputValue(), /复用旧版示例图片 19 张/);
    const checkFiles = () => page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle('BlackRose V1');
        const read = async name => JSON.parse(await (await (await dir.getFileHandle(name)).getFile()).text());
        const rows = (await read('example.json')).examples;
        return { calls, cover: (await read('model.json')).cover.fileName, count: rows.length,
            complete: rows.every(r => r.fileName === r.imageId + '.jpeg' && r.prompt && r.mediaStatus === 'local') };
    });
    const expected = { calls: ['https://media.example.org/138192937.jpeg'], cover: 'BlackRose V1.jpeg', count: 20, complete: true };
    assert.deepEqual(await checkFiles(), expected);
    await save.click();
    await page.waitForFunction(() => !document.querySelector('[data-helper-action="download-civitai"]').disabled);
    assert.deepEqual(await checkFiles(), expected);
}

async function testLiblibFeedback(page) {
    await page.evaluate(() => {
        const data = document.createElement('script');
        data.id = '__NEXT_DATA__';
        data.type = 'application/json';
        data.textContent = JSON.stringify({ query: { uuid: 'demo' } });
        document.body.appendChild(data);
        const tab = document.createElement('div');
        tab.className = 'ant-tabs-tab ant-tabs-tab-active';
        tab.dataset.nodeKey = 'version-a';
        tab.textContent = '测试版';
        document.body.appendChild(tab);
        window.showDirectoryPicker = () => navigator.storage.getDirectory();
        window.fetch = async () => Response.json({ code: 0, data: { uuid: 'demo', name: 'Demo', versions: [
            { uuid: 'version-a', name: '测试版', imageGroup: { images: [] } }
        ] } });
    });
    const receipt = page.locator('.chp-receipt');
    await page.locator('[data-helper-action="download-liblib"]').click();
    await receipt.getByText('✓ 已保存').waitFor();
    assert.equal(await page.locator('.chp-version').innerText(), '测试版');
    await page.locator('.ant-tabs-tab').evaluate(tab => tab.dataset.nodeKey = 'version-b');
    await receipt.getByText('✓ 上次成功').waitFor();
    await page.locator('.ant-tabs-tab').evaluate(tab => tab.dataset.nodeKey = 'version-a');
    await receipt.getByText('✓ 已保存').waitFor();
}

(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 960, height: 680 }, acceptDownloads: true });
        const errors = [], downloads = [];
        page.setDefaultTimeout(4000);
        page.on('pageerror', error => errors.push(error.message));
        page.on('download', file => downloads.push(file));
        await page.route('**/*', route => {
            if (route.request().resourceType() === 'image' && route.request().url().includes('/portrait/')) {
                return route.fulfill({ contentType: 'image/svg+xml', body:
                    '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="500"><rect width="300" height="500" fill="#436785"/></svg>' });
            }
            if (/\/images\/(151876978|147040059)$/.test(route.request().url()) && route.request().resourceType() === 'document') {
                return route.fulfill({ contentType: 'text/html', body:
                    '<style>body{background:#141518}#main{position:fixed;left:20px;top:80px;width:720px;height:500px;object-fit:contain}</style>' +
                    '<img src="https://image.civitai.com/portrait/avatar.jpeg" width="36" height="36">' +
                    '<img aria-hidden="true" style="position:fixed;inset:0;width:100vw;height:100vh" src="https://image.civitai.com/portrait/background.jpeg">' +
                    '<img id="main" src="https://image.civitai.com/portrait/width=900/art.jpeg">' });
            }
            if (route.request().resourceType() !== 'document') return route.abort();
            return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
                '<style>body{background:#141518}a{display:block;width:250px;height:170px;background:#343a40;margin:20px}</style>' +
                '<a href="/images/101"><img src="https://image.civitai.com/a/width=450/file.jpg?token=PRIVATE"></a>' +
                '<a href="/images/101"><img src="https://image.civitai.com/a/width=450/file.jpg"></a>' +
                '<a href="/images/202"><video poster="poster.jpg"></video></a>' });
        });
        async function inject() {
            await page.evaluate(() => {
                window.calls = [];
                window.fetch = async url => {
                    const id = JSON.parse(new URL(url).searchParams.get('input')).json.id;
                    if (id === 404) return new Response('{}', { status: 404 });
                    return Response.json({ result: { data: { json: { id, meta: { prompt: 'day\nlight' } } } } });
                };
                window.GM_xmlhttpRequest = args => {
                    calls.push(args.url);
                    const timer = setTimeout(() => args.onload({ status: 200,
                        response: new Blob(['payload'], { type: 'image/png' }) }), 80);
                    return { abort() { clearTimeout(timer); args.onabort(); } };
                };
            });
            await page.addScriptTag({ path: path.join(__dirname, '..', 'civitai_helper_pro_last.js') });
            await page.locator('[data-helper-panel]').waitFor();
        }
        await page.goto('https://civitai.red/models/10/demo');
        await inject();
        const badge = page.locator('.chp-badge');
        const button = name => page.getByRole('button', { name, exact: true });
        const section = page.locator('[data-section="model"]');
        assert.equal(await badge.count(), 2);
        assert(await button('隐藏').isVisible());
        assert.equal(await section.isVisible(), true);
        assert(await button('保存模型信息').isVisible());
        assert.equal(await page.locator('.chp-toolbar svg').count(), 2);
        assert.equal(await page.locator('.chp-log').isVisible(), false);
        assert.equal(await button('导入记录').isVisible(), false);
        assert.equal(await page.locator('input[type=checkbox]').isVisible(), false);
        if (process.env.PRO_SCREENSHOT) await page.screenshot({ path: process.env.PRO_SCREENSHOT });
        const compact = await page.locator('[data-helper-panel]').boundingBox();
        await button('日志').click();
        assert(await page.locator('input[type=checkbox]').isVisible());
        assert((await page.locator('[data-helper-panel]').boundingBox()).height > compact.height + 100);
        await button('日志').click();
        assert.equal(await badge.count(), 2);
        await page.evaluate(() => history.pushState({}, '', '/posts/777'));
        await section.waitFor({ state: 'hidden' });
        await page.evaluate(() => {
            const source = document.createElement('source');
            source.src = 'https://image.civitai.com/clip.mp4';
            document.querySelector('video').append(source);
        });
        await badge.nth(2).waitFor();
        await button('收起').click();
        await badge.evaluateAll(b => { b[0].click(); b[1].click(); });
        await page.waitForFunction(() => document.querySelectorAll('[data-state="SAVED"]').length === 2);
        assert.equal(await page.evaluate(() => calls.length), 1);
        for (let i = 0; i < 40 && downloads.length < 2; i++) await page.waitForTimeout(25);
        assert.deepEqual(downloads.map(d => d.suggestedFilename()).sort(), ['civitai_image_101.json', 'civitai_image_101.png']);
        for (const file of downloads) {
            const data = await fs.readFile(await file.path(), 'utf8');
            if (file.suggestedFilename().endsWith('.json')) assert.equal(JSON.parse(data).meta.prompt, 'day light');
            else assert.equal(data, 'payload');
        }
        await button('展开').click();
        await button('隐藏').click();
        assert.equal(await badge.count(), 0);
        await button('显示').click();
        assert.equal(await badge.count(), 3);
        await page.evaluate(() => document.querySelector('a').href = '/images/404');
        await page.locator('[data-media-id="404"]').click();
        await page.locator('[data-state="MEDIA ONLY"]').waitFor();
        assert.equal(await page.locator('.chp-log').isVisible(), false);
        await button('日志').click();
        assert(await page.locator('.chp-log').isVisible());
        assert.doesNotMatch(await page.locator('.chp-log').inputValue(), /PRIVATE/);
        const history = () => page.evaluate(() => JSON.parse(localStorage.civitai_saved_images_v1));
        assert.equal((await history()).length, 2);
        assert.doesNotMatch(JSON.stringify(await history()), /PRIVATE/);
        const upload = () => page.locator('input[type=file]').setInputFiles({
            name: 'history.json', mimeType: 'application/json',
            buffer: Buffer.from('[{"id":202,"ts":1},{"id":101,"ts":1,"metadataSaved":false}]')
        });
        await upload();
        await button('取消').click();
        assert.equal((await history()).length, 2);
        await upload();
        await button('合并').click();
        assert.equal((await history()).length, 3);
        assert.equal((await history()).find(r => r.id === '101').metadataSaved, true);
        await upload();
        page.once('dialog', d => d.dismiss());
        await button('覆盖').click();
        assert.equal((await history()).length, 3);
        page.once('dialog', d => d.accept());
        await button('覆盖').click();
        assert.equal((await history()).length, 2);
        const exported = page.waitForEvent('download');
        await button('导出记录').click();
        assert.deepEqual(JSON.parse(await fs.readFile(await (await exported).path(), 'utf8')), await history());
        await page.evaluate(() => history.pushState({}, '', '/models/11/model'));
        await section.waitFor();
        await button('隐藏').click();
        await button('收起').click();
        await page.reload();
        await inject();
        await button('展开').click();
        assert(await button('显示').isVisible());
        assert.equal(await page.locator('.chp-log').isVisible(), false);
        assert.equal(await badge.count(), 0);
        await button('显示').click();
        assert.equal(await page.locator('[data-state="MEDIA ONLY"]').count(), 2);
        assert.equal(await page.locator('[data-helper-panel]').count(), 1);
        await page.goto('https://civitai.red/images/151876978');
        await inject();
        const detail = page.locator('.chp-detail-badge');
        await detail.waitFor();
        assert.equal(await badge.count(), 1);
        assert.equal(await section.isVisible(), false);
        assert.equal(await detail.getAttribute('data-media-id'), '151876978');
        const bounds = await detail.boundingBox();
        assert.equal(bounds.x, 238);
        assert.equal(bounds.y, 88);
        await button('隐藏').click();
        assert.equal(await badge.count(), 0);
        await button('显示').click();
        const firstDownload = downloads.length;
        await detail.click();
        await page.locator('.chp-detail-badge[data-state=SAVED]').waitFor();
        await page.waitForFunction(() => calls.length === 1);
        assert.equal(await page.evaluate(() => calls[0]), 'https://image.civitai.com/portrait/original=true/151876978.jpeg');
        for (let i = 0; i < 40 && downloads.length < firstDownload + 2; i++) await page.waitForTimeout(25);
        assert.deepEqual(downloads.slice(firstDownload).map(d => d.suggestedFilename()).sort(),
            ['civitai_image_151876978.json', 'civitai_image_151876978.png']);
        const json = downloads.slice(firstDownload).find(d => d.suggestedFilename().endsWith('.json'));
        assert.equal(JSON.parse(await fs.readFile(await json.path(), 'utf8')).mediaId, '151876978');
        await page.evaluate(() => history.pushState({}, '', '/images/151876979'));
        await detail.waitFor({ state: 'detached' });
        await page.evaluate(() => document.getElementById('main').src = 'https://image.civitai.com/portrait/width=900/next.jpeg');
        await detail.waitFor();
        assert.equal(await detail.getAttribute('data-media-id'), '151876979');
        assert.equal(await detail.innerText(), 'SAVE');
        await detail.click();
        await page.locator('.chp-detail-badge[data-state=SAVED]').waitFor();
        assert.equal(await page.evaluate(() => calls[1]), 'https://image.civitai.com/portrait/original=true/151876979.jpeg');
        await page.evaluate(() => document.getElementById('main').remove());
        await detail.waitFor({ state: 'detached' });
        await page.evaluate(() => history.pushState({}, '', '/images'));
        await page.evaluate(() => {
            const img = document.createElement('img');
            img.id = 'main';
            img.src = 'https://image.civitai.com/portrait/width=900/other.jpeg';
            document.body.append(img);
        });
        await page.waitForTimeout(100);
        assert.equal(await detail.count(), 0);

        // 详情查看器禁止背景点击，翻译扩展在 SAVE 内插入中文文本。
        await page.goto('https://civitai.red/images/147040059');
        await inject();
        await detail.waitFor();
        await page.evaluate(() => {
            document.body.style.pointerEvents = 'none';
            document.getElementById('main').style.pointerEvents = 'auto';
        });
        assert.equal(await detail.evaluate(el => getComputedStyle(el).pointerEvents), 'auto');
        await detail.evaluate(el => {
            const translation = document.createElement('span');
            translation.textContent = ' 保存';
            el.appendChild(translation);
        });
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        assert.equal(await detail.textContent(), 'SAVE 保存');
        await page.evaluate(() => {
            window.viewerEvents = [];
            for (const name of ['pointerdown', 'mousedown', 'click']) {
                document.addEventListener(name, e => {
                    if (!e.target.closest('.chp-detail-badge')) return;
                    window.viewerEvents.push(name);
                    e.stopImmediatePropagation();
                }, true);
            }
        });
        const previousDownloads = downloads.length;
        await detail.locator('span').click();
        await page.locator('.chp-detail-badge[data-state=SAVED]').waitFor();
        assert.deepEqual(await page.evaluate(() => window.viewerEvents), []);
        assert.deepEqual(await page.evaluate(() => calls), ['https://image.civitai.com/portrait/original=true/147040059.jpeg']);
        for (let i = 0; i < 40 && downloads.length < previousDownloads + 2; i++) await page.waitForTimeout(25);
        assert.deepEqual(downloads.slice(previousDownloads).map(d => d.suggestedFilename()).sort(),
            ['civitai_image_147040059.json', 'civitai_image_147040059.png']);
        assert.equal(await detail.getAttribute('translate'), 'no');
        assert.equal(await page.evaluate(() => document.body.style.pointerEvents), 'none');
        // 切图瞬间点到旧角标不能下载上一张。新图在原生模态层内也应可用。
        await page.evaluate(() => {
            history.pushState({}, '', '/images/147040060');
            document.querySelector('.chp-detail-badge').click();
        });
        await detail.waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => calls.length), 1);
        await page.evaluate(() => {
            const dialog = document.createElement('dialog');
            dialog.style.cssText = 'width:90vw;height:90vh;pointer-events:auto';
            const img = document.getElementById('main');
            img.src = 'https://image.civitai.com/portrait/width=900/modal.jpeg';
            dialog.appendChild(img);
            document.body.appendChild(dialog);
            dialog.showModal();
        });
        await page.locator('dialog[open] .chp-detail-badge').waitFor();
        await detail.press('Enter');
        await page.locator('.chp-detail-badge[data-state=SAVED]').waitFor();
        assert.equal(await page.evaluate(() => calls[1]), 'https://image.civitai.com/portrait/original=true/147040060.jpeg');
        await page.goto('https://civitai.red/models/3007993/fineview-or-moss6-16bit?modelVersionId=3436921');
        await inject();
        await testMossVersion(page);
        await page.goto('https://civitai.red/models/10/demo?modelVersionId=101');
        await inject();
        await testModelFeedback(page);
        await page.goto('https://civitai.red/models/2818910/blackrose-anime-style-krea2?modelVersionId=3179704');
        await inject();
        await testLegacyImages(page);
        await page.goto('https://www.liblib.ai/modelinfo/demo');
        await inject();
        await testLiblibFeedback(page);
        assert.deepEqual(errors, []);
        console.log('Chromium passed: Civitai and Liblib save results, version switches, long names, toolbar, log drawer, detail viewer, badges, downloads, history and preferences.');
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });

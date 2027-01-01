// Optional offline Chromium acceptance test. No site requests leave the browser.
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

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
        assert.deepEqual(errors, []);
        console.log('Chromium passed: SVG toolbar, log drawer, SPA, detail viewer, lazy video, shared badges, download bytes, retry state, history, import/export, preferences.');
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });

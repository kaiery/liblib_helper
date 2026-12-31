// 离线验证三个油猴脚本在同一页面上的加载顺序和停更通知。
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const path = require('node:path');
const assert = require('node:assert/strict');
const helper = path.resolve(__dirname, '../civitai_helper_last.js');
const pro = path.resolve(__dirname, '../civitai_helper_pro_last.js');
const cis = process.env.CIS_SCRIPT || path.resolve(__dirname, '../../civitai_image_saver/civitai_image_saver.js');
const link = 'https://greasyfork.org/scripts/614024-civitai-helper-pro';
const model = 'https://civitai.red/models/10/demo';
const images = 'https://civitai.com/images';
const liblib = 'https://www.liblib.art/modelinfo/demo';
const history = '[{"id":"101","metadataSaved":true,"ts":123}]';

(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1080, height: 780 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('dialog', dialog => { errors.push(dialog.message()); dialog.dismiss(); });
        page.setDefaultTimeout(4000);
        await page.route('**/*', route => route.request().resourceType() === 'document'
            ? route.fulfill({ contentType: 'text/html', body:
                '<main style="margin:100px"><a href="/images/101" style="display:block;width:220px;height:200px"><img src="https://image.civitai.com/a/width=450/101.jpeg"></a></main><div class="ModelActionCard_modelActionCard"></div>' })
            : route.abort());
        const load = file => page.addScriptTag({ path: file });
        const notice = page.locator('[data-retired-script]');
        const oldPanel = page.locator('#kaiery-liblib-helper-panel');
        const proPanel = page.locator('#kaiery-civitai-helper-pro-panel');
        const cisButton = page.getByRole('button', { name: 'CIS', exact: true });
        const oldBadge = page.locator('[data-poc-badge-element]');
        async function open(url, clear = true) {
            await page.goto(url);
            await page.evaluate(({ clear, history }) => {
                if (clear) localStorage.clear();
                localStorage.civitai_saved_images_v1 = history;
                window.fetch = async () => Response.json({ id: 10, name: 'demo', modelVersions: [] });
                window.initialPush = window.history.pushState;
            }, { clear, history });
        }
        for (const [url, file] of [[model, helper], [liblib, helper], [images, cis]]) {
            await open(url);
            await load(file);
            await notice.waitFor();
            assert.equal(await notice.locator('a').getAttribute('href'), link);
            assert.equal(await notice.locator('a').getAttribute('target'), '_blank');
            assert.match(await notice.innerText(), /已停止维护/);
            await notice.getByTitle('本页关闭').click();
            await page.evaluate(() => document.body.appendChild(document.createElement('div')));
            await page.waitForTimeout(150);
            assert.equal(await notice.count(), 0);
            await open(url, false);
            await load(file);
            await notice.locator('input').click();
            await notice.waitFor({ state: 'detached' });
            await open(url, false);
            await load(file);
            await (file === cis ? cisButton : oldPanel).waitFor();
            assert.equal(await notice.count(), 0);
            assert.equal(page.url(), url);
            assert.equal(await page.evaluate(() => localStorage.civitai_saved_images_v1), history);
        }
        for (const proFirst of [false, true]) {
            await open(model);
            if (proFirst) {
                await load(pro);
                await proPanel.waitFor();
            }
            await load(helper);
            await load(cis);
            if (!proFirst) {
                await oldBadge.waitFor();
                assert.equal(await notice.count(), 2);
                await oldPanel.waitFor();
                await cisButton.click();
                await page.getByText('导入数据 (JSON)', { exact: true }).waitFor();
                await cisButton.click();
                await load(pro);
            }
            await proPanel.waitFor();
            await page.evaluate(() => {
                window.dispatchEvent(new Event('resize'));
                document.body.appendChild(document.createElement('article'));
            });
            await page.waitForTimeout(proFirst ? 200 : 2350);
            for (const element of [oldBadge, oldPanel, notice, cisButton]) assert.equal(await element.count(), 0);
            assert.equal(await page.locator('[data-helper-panel]').count(), 1);
            assert.equal(await page.locator('.chp-badge').innerText(), 'SAVED');
            assert.equal(await page.locator('.chp-badge').evaluate(el => el.offsetParent === el.parentElement), true);
            assert(await page.evaluate(() => history.pushState === window.initialPush));
            assert.equal(await page.evaluate(() => localStorage.civitai_saved_images_v1), history);
        }
        await open(liblib);
        await load(helper);
        await oldPanel.waitFor();
        await load(pro);
        await proPanel.waitFor();
        await oldPanel.waitFor({ state: 'detached' });
        assert.equal(await page.locator('[data-helper-placeholder]').count(), 1);
        assert.equal(await notice.count(), 0);
        assert.deepEqual(errors, []);
        console.log('Passed: dismissal, opt-out, legacy controls, Pro startup order, badge layout, history, Liblib placeholder.');
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });

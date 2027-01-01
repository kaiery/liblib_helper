import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser, civitai, image, response } from './browser.mjs';

const red = 'https://civitai.red/models/1/';
const com = 'https://civitai.com/models/1/';

// 从面板走到最终的 model.json，避免仅测试 URL 构造函数。
async function saved(options, expected) {
    const b = browser(options);
    await b.save();
    assert.match(b.status(), /保存完整成功/);
    const dir = b.root.get('demo.v1');
    const model = dir.json('model.json');
    assert.equal(model.modelUrl, expected);
    assert.equal(model.schemaVersion, 2);
    assert.equal(model.modelVersionId, new URL(expected).searchParams.get('modelVersionId'));
    assert.equal(dir.json('example.json').modelUrl, undefined);
    assert.deepEqual(dir.temp(), []);
    return b;
}

test('Civitai 优先保留当前页面完整 slug，使用已核实的模型和版本 ID', async () => {
    const page = 'https://civitai.red/models/2850880/krea-2-turbo-18-for-character-loras?modelVersionId=3439549';
    const model = civitai({
        id: 3439549, modelId: 2850880,
        files: [{ name: 'demo.v1.safetensors', modelVersionId: 3439549 }]
    }, { id: 2850880 });
    const b = await saved({ page, model, canonical: '/models/2850880/second', ogUrl: '/models/2850880/third' }, page);
    assert.deepEqual(b.requests.map(r => r.u.href), ['https://civitai.red/api/v1/models/2850880']);
});

test('Civitai 补齐缺少的版本号，保留尾斜杠和已编码字符，不重复编码', async () => {
    const page = com + 'v1%20%26%20蓝色%2B50%25/';
    await saved({ page }, com + 'v1%20%26%20%E8%93%9D%E8%89%B2%2B50%25/?modelVersionId=12');
});

test('Civitai 当前下载入口和 API 核实的版本优先于地址栏残留版本，冲突的下载入口仍拒绝', async () => {
    const model = civitai();
    model.modelVersions.unshift({ id: 11, modelId: 1, files: [], trainedWords: ['旧版'] });
    const options = { model, page: red + 'active?modelVersionId=11', links: ['/api/download/models/12'] };
    const b = await saved(options, red + 'active?modelVersionId=12');
    assert.deepEqual(b.root.get('demo.v1').json('model.json').triggerWords, ['c2n0n']);
    const conflict = browser({ ...options, links: [...options.links, '/api/download/models/11'] });
    await conflict.save();
    assert.match(conflict.status(), /保存失败/);
    if (process.env.HELPER_EDITION !== 'classic') assert.match(conflict.status(), /下载按钮指向多个版本（12、11）/);
    assert.equal(conflict.requests.length, 0);
    assert.equal(conflict.root.entries.size, 0);
});

test('Pro 的旧评论链接不覆盖下载按钮或明确的地址栏版本', { skip: process.env.HELPER_EDITION === 'classic' }, async () => {
    const model = civitai();
    model.modelVersions.unshift({ id: 11, modelId: 1, name: '旧版', files: [] });
    const reviews = ['/models/1/reviews?modelVersionId=11', '/models/1/reviews?modelVersionId=12'];
    const expected = red + 'active?modelVersionId=12';
    await saved({ model, page: expected, links: reviews }, expected);
    await saved({ model, page: red + 'active?modelVersionId=11', links: [
        ...reviews, '/api/download/models/12?type=Model', '/api/download/models/12?type=Workflow'
    ] }, expected);
    for (const options of [
        { page: red, links: reviews },
        { page: expected + '&modelVersionId=11' },
        { page: red + '?modelVersionId=PRIVATE' }
    ]) {
        const b = browser({ ...options, model });
        await b.save();
        assert.match(b.status(), /保存失败/);
        assert.doesNotMatch(b.status(), /PRIVATE/);
        assert.equal(b.root.entries.size, 0);
        assert.equal(b.requests.length, 0);
    }
});

test('Civitai 清除追踪、签名、锚点和重复版本参数，图片、封面、视频共用干净的 Referer', async () => {
    const page = red + 'my-model?utm_source=x&ref=y&modelVersionId=12&token=PRIVATE&modelVersionId=12&utm_medium=z#PRIVATE';
    const model = civitai({ images: [image(101), image(102, { type: 'video', url: 'https://media.example.org/102.mp4' })] });
    const expected = red + 'my-model?modelVersionId=12';
    const b = await saved({ page, model }, expected);
    assert.equal(b.media.length, 3);
    assert.ok(b.media.some(r => r.headers.Range));
    assert.ok(b.media.every(r => r.headers.Referer === expected));
    assert.doesNotMatch(JSON.stringify(b.root.get('demo.v1').group()), /PRIVATE|utm_source|utm_medium/);
});

test('Civitai 规范地址只提供路径，跨支持域名保留访问域名，切页后不重读 DOM', async () => {
    const options = {
        page: red + '?modelVersionId=12',
        canonical: com + 'original?modelVersionId=94&X-Amz-Signature=PRIVATE#part',
        ogUrl: red + 'other',
        onPicker({ location }) {
            location.href = 'https://civitai.com/models/999/different?modelVersionId=90';
            options.canonical = '/models/1/changed';
        }
    };
    const b = await saved(options, red + 'original?modelVersionId=12');
    assert.equal(b.requests.length, 1);
});

test('Civitai canonical 缺失、格式异常、域名或 ID 不符时读取 og:url', async () => {
    for (const canonical of [undefined, 'https://[', red, '/models/10/wrong-id', 'https://civitai.red.example.org/models/1/wrong',
        'https://user:secret@civitai.com/models/1/private', 'http://civitai.red/models/1/insecure', 'https://civitai.com:9000/models/1/wrong']) {
        await saved({ page: com, canonical, ogUrl: '/models/1/og-slug?modelVersionId=77&ref=x#anchor' },
            com + 'og-slug?modelVersionId=12');
    }
});

test('Civitai 无有效完整模型路径时回退原短地址，不从标题或其他路由猜测', async () => {
    for (const ogUrl of [undefined, '/models/99/other', 'https://example.org/models/1/x', '/models/1/reviews',
        '/models/1/invalid/route', '/models/1/%ZZ', '/models/1/encoded%2Froute', '/models/1/slug%3Ftoken%3DPRIVATE']) {
        await saved({ page: red.slice(0, -1) + '?ref=x#section', canonical: '/models/2/bad', ogUrl },
            red + '?modelVersionId=12');
    }
});

test('Civitai 异步响应期间切换模型和版本，保留原任务的地址及版本', async () => {
    const page = red + 'initial?modelVersionId=12';
    const b = browser({ page, async onModel() {
        await Promise.resolve();
        b.location.href = com + 'changed?modelVersionId=88';
        return response(civitai());
    } });
    await b.save();
    assert.equal(b.root.get('demo.v1').json('model.json').modelUrl, page);
});

test('Civitai 旧短地址可正常校验，用户再次保存时只改变 modelUrl 和批次号', async () => {
    const first = await saved({ page: red }, red + '?modelVersionId=12');
    const dir = first.root.get('demo.v1');
    const old = dir.json('model.json');
    const updated = red + 'verified?modelVersionId=12';
    await saved({ page: updated, root: first.root }, updated);
    const current = dir.json('model.json');
    assert.notEqual(current.generationId, old.generationId);
    assert.deepEqual(current, { ...old, modelUrl: updated, generationId: current.generationId });
    assert.equal(dir.json('example.json').generationId, current.generationId);
});

test('Civitai 切页后补下载失败的媒体，重试仍使用原始规范路径和最初域名', async () => {
    let fail = true;
    const b = browser({
        page: red, canonical: com + 'stable?ref=x', model: civitai({ images: [image(101)] }),
        binary(args) {
            if (fail) args.onerror({});
            else args.onload({ status: 200, response: Uint8Array.of(1, 2).buffer });
        }
    });
    await b.save();
    assert.match(b.status(), /下载失败/);
    const before = b.media.length;
    b.location.href = 'https://civitai.com/models/9/new?modelVersionId=88';
    fail = false;
    await b.retry.click();
    const expected = red + 'stable?modelVersionId=12';
    assert.match(b.status(), /保存完整成功/);
    assert.equal(b.root.get('demo.v1').json('model.json').modelUrl, expected);
    assert.equal(b.media.length, before + 2);
    assert.ok(b.media.slice(before).every(r => r.headers.Referer === expected));
});

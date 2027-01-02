import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser, Directory, names, image, civitai, liblib, noPermission, trpc, response } from './browser.mjs';

const marker = '.liblib-helper-v2.pending.json';
const folder = 'demo.v1';
const initial = () => civitai({ images: [image(101), image(102)], description: '<p>第一批说明</p>' });
const update = () => civitai({ images: [image(101), image(102)], trainedWords: ['新词'], description: '<p>第二批说明</p>' });
const conflict = () => civitai({ files: [{ name: 'demo.v1.safetensors', id: 999 }] });

async function fixture() {
    const b = browser({ model: initial() });
    const root = b.root;
    root.put('demo.v1.safetensors', '用户权重');
    await b.save();
    assert.match(b.status(), /保存完整成功/);
    const dir = root.get(folder);
    dir.put('example.txt', '用户编辑示例');
    dir.put('样例模型.txt', '作者字段\n用户手写说明');
    dir.put('user.jpeg', '用户已有文件');
    dir.put('other.metadata.json', '第三方文件');
    dir.put('.liblib-helper-v2.other.tmp', '其他任务的文件');
    const snapshot = dir.group();
    const checkUserFiles = () => {
        assert.equal(root.text('demo.v1.safetensors'), '用户权重');
        assert.equal(dir.text('example.txt'), '用户编辑示例');
        assert.equal(dir.text('样例模型.txt'), '作者字段\n用户手写说明');
        assert.equal(dir.text('user.jpeg'), '用户已有文件');
        assert.equal(dir.text('other.metadata.json'), '第三方文件');
        assert.equal(dir.text('.liblib-helper-v2.other.tmp'), '其他任务的文件');
        assert.deepEqual([...dir.get('101.jpeg')], [1, 2, 3, 4]);
        assert.ok(!root.state.events.some(e => e.name.endsWith('.metadata.json') || e.name.endsWith('.safetensors')));
    };
    return { root, dir, snapshot, checkUserFiles };
}

test('T08 默认双写和独立开关，主 TXT 及示例首行、连续 JSON 和旧字段均可读', async () => {
    const b = browser({ model: initial() });
    assert.equal(b.compat.checked, true);
    await b.save();
    const dir = b.root.get(folder);
    assert.match(dir.text('样例模型.txt'), /^modelType: LORA\ndescription: [\s\S]*关于此版本[\s\S]*第一批说明[\s\S]*模型介绍[\s\S]*其他参数[\s\S]*modelName: 样例模型\nmodelVer: 第一版\nmodelId: 1\nmodelFile: demo.v1.safetensors\nmodelVersionId: 12\ntriggerWord: 触发词：c2n0n$/);
    const [words, first, second] = dir.text('example.txt').trimEnd().split('\n\n');
    assert.equal(words, '触发词：c2n0n');
    assert.deepEqual([first, second].map(raw => JSON.parse(raw).prompt), ['prompt-101', 'prompt-102']);
    for (const source of ['civitai', 'liblib']) {
        const off = browser({ source, compat: false });
        await off.save();
        const target = off.root.get(source === 'civitai' ? folder : '浮光_测试版');
        assert.deepEqual([...target.entries.keys()], names);
    }
    const reserved = browser({ model: civitai({}, { name: 'example' }) });
    await reserved.save();
    assert.match(reserved.root.get(folder).text('example.txt'), /^触发词：/);
    assert.match(reserved.root.get(folder).text('example_model.txt'), /^modelType:/);
});

test('T08 用户编辑的旧 TXT、原媒体、第三方文件和权重均不覆盖，未发布前不写 TXT', async () => {
    const { root, dir, checkUserFiles } = await fixture();
    const b = browser({ root, model: update() });
    await b.save();
    assert.match(b.status(), /保留已有 example.txt/);
    assert.deepEqual(dir.json('model.json').triggerWords, ['新词']);
    assert.equal(b.media.length, 0);
    checkUserFiles();
    const legacy = new Directory();
    const old = await legacy.getDirectoryHandle(folder, { create: true });
    old.put('样例模型.txt', '用户笔记\nmodelId: 1\nmodelVersionId: 35\nmodelFile: demo.v1.safetensors');
    const another = browser({ root: legacy });
    await another.save();
    assert.match(another.status(), /保存失败[\s\S]*旧 TXT/);
    assert.equal(old.entries.size, 1);
});

test('Pro 接管旧版 Civitai 目录，仅补缺图、坏图和尺寸不符的图片，保留用户封面', { skip: process.env.HELPER_EDITION === 'classic' }, async () => {
    const root = new Directory();
    const dir = await root.getDirectoryHandle(folder, { create: true });
    dir.put('样例模型.txt', 'modelId: 1\r\nmodelVersionId: 12\r\nmodelFile: demo.v1.safetensors');
    dir.put('101.jpeg', 'good');
    dir.put('102.jpeg', '');
    dir.put('103.jpeg', 'broken');
    dir.put('104.jpeg', 'wrong size');
    root.put('demo.v1.jpeg', 'custom cover');
    const model = civitai({ images: [101, 102, 103, 104, 105].map(id => image(id, { width: 800, height: 600 })) });
    const b = browser({ root, model, beforeStart(ctx) {
        ctx.createImageBitmap = async file => {
            const data = Buffer.from(await file.arrayBuffer()).toString();
            if (data === 'broken') throw new Error('decode failed');
            return { width: data === 'good' ? 800 : 320, height: 600, close() {} };
        };
    } });
    await b.save();
    assert.match(b.status(), /复用旧版示例图片 1 张/);
    assert.deepEqual(b.media.map(r => r.url.split('/').pop()), ['102.jpeg', '103.jpeg', '104.jpeg', '105.jpeg']);
    assert.deepEqual(b.parameterIds, ['101','102','103','104','105']);
    assert.deepEqual(dir.json('example.json').examples.map(r => r.fileName),
        ['101.jpeg','102_2.jpeg','103_2.jpeg','104_2.jpeg','105.jpeg']);
    assert.equal(dir.text('103.jpeg'), 'broken');
    assert.equal(root.text('demo.v1.jpeg'), 'custom cover');
    assert.equal(root.text('demo.v1_2.jpeg'), 'good');
    assert.equal(dir.json('model.json').cover.fileName, 'demo.v1_2.jpeg');
    await b.save();
    assert.equal(b.media.length, 4);
    assert.equal(root.get('demo.v1_3.jpeg'), undefined);
});

test('Pro 不凭相同的文件名或缺失的版本信息认领旧图片', { skip: process.env.HELPER_EDITION === 'classic' }, async () => {
    for (const [txt, item] of [
        ['modelId: 1\nmodelFile: demo.v1.safetensors', image(101)],
        ['modelId: 1\nmodelVersionId: 12\nmodelFile: demo.v1.safetensors', image(102, { url: 'https://media.example.org/101.jpeg' })],
        ['modelId: 1\nmodelVersionId: 12\nmodelFile: demo.v1.safetensors', { url: 'https://media.example.org/101.jpeg' }]
    ]) {
        const root = new Directory();
        const dir = await root.getDirectoryHandle(folder, { create: true });
        dir.put('样例模型.txt', txt);
        dir.put('101.jpeg', 'unverified');
        const b = browser({ root, model: civitai({ images: [item] }), beforeStart(ctx) {
            ctx.createImageBitmap = async () => ({ width: 10, height: 10, close() {} });
        } });
        await b.save();
        assert.equal(dir.text('101.jpeg'), 'unverified');
        assert.equal(dir.json('example.json').examples[0].fileName, '101_2.jpeg');
    }
});

test('T08 同目录其他版本、文件、平台、损坏资料、未知 schema、文件名或状态异常一律停止', async () => {
    const { root, dir, snapshot, checkUserFiles } = await fixture();
    for (const options of [
        { model: conflict() },
        { model: civitai({ id: 13 }), page: 'https://civitai.com/models/1/?modelVersionId=13' },
        { model: civitai({ files: [{ name: 'demo.v1.bin', id: 18 }] }) },
        { model: civitai({ id: 13, files: [{ name: 'demo.v1.safetensors' }] }), page: 'https://civitai.com/models/1/?modelVersionId=13' }
    ]) {
        const b = browser({ root, ...options });
        await b.save();
        assert.match(b.status(), /保存失败/);
        assert.deepEqual(dir.group(), snapshot);
    }
    function mutate(name, change) {
        const data = dir.json(name);
        change(data);
        dir.put(name, JSON.stringify(data));
    }
    for (const damage of [
        () => dir.put('model.json', '{bad'),
        () => dir.put('model.md', '# 其他模型'),
        () => dir.entries.delete('example.json'),
        () => mutate('model.json', data => data.schemaVersion = 8),
        () => mutate('example.json', data => data.generationId = 'other'),
        () => mutate('example.json', data => data.triggerWords = ['冲突']),
        () => mutate('example.json', data => data.examples[0].fileName = '../user.jpeg'),
        () => mutate('example.json', data => data.examples[1].imageId = data.examples[0].imageId),
        () => mutate('example.json', data => data.examples[1].mediaStatus = 'missing'),
        () => mutate('example.json', data => data.examples[1].generationStatus = 'absent'),
        () => mutate('model.json', data => data.cover.imageId = '102'),
        () => mutate('model.json', data => data.cover.fileName = 'abc.metadata.json'),
        () => names.filter(name => name.endsWith('.json')).forEach(name => mutate(name, data => data.source = 'liblib'))
    ]) {
        for (const name of names) dir.put(name, snapshot[name]);
        damage();
        const damaged = dir.group();
        const b = browser({ root, model: update() });
        await b.save();
        assert.match(b.status(), /保存失败/);
        assert.equal(b.media.length, 0);
        assert.equal(b.parameterIds.length, 0);
        assert.deepEqual(dir.group(), damaged);
        checkUserFiles();
    }
});

test('T08 非法文件名拒绝，恶意标题、媒体路径和同名保留文件不会越界', async () => {
    for (const name of ['../unsafe.bin', 'a\\b.safetensors', 'C:\\x.safetensors', '/x.safetensors', 'NUL.bin',
        'con.bin', 'a?.bin', 'file.', '...', 'x.metadata.json', '.bin', 'file.bin ']) {
        const b = browser({ model: civitai({ files: [{ name }] }) });
        await b.save();
        assert.match(b.status(), /保存失败/, name);
        assert.equal(b.root.entries.size, 0);
    }
    const b = browser({ source: 'liblib', tabName: '..\\版本', model: liblib({ name: '..\\版本', fileName: '../bad.safetensors',
        imageGroup: { images: [
            { id: 1, imageUrl: 'https://media.example.org/%2E%2E%2Fparent.jpg' },
            { id: 2, imageUrl: 'https://media.example.org/model.json' },
            { id: 3, imageUrl: 'https://media.example.org/test.metadata.json' }
        ] }
    }, { name: '../作者' }) });
    await b.save();
    const dir = b.root.get('..-作者_..-版本');
    assert.ok(dir, b.status());
    assert.equal(dir.json('model.json').sourceFile, null);
    assert.deepEqual(dir.json('example.json').examples.map(row => row.fileName), ['1.jpg', 'model.jpg', '3.jpg']);
    assert.ok(!b.root.state.events.some(e => /[/\\]/.test(e.name)));
});

test('T08 采集不全按同一 ID 保留旧参数、触发词、正文和缺项，明确报告沿用', async () => {
    const { root, dir, checkUserFiles } = await fixture();
    const b = browser({ root, model: civitai({ trainedWords: undefined, images: [image(102), image(103)] }, { description: null }),
        generation(id) { return id === '102' ? response({}, 429) : trpc({ id, meta: { prompt: '新增提示词' } }); } });
    await b.save();
    const model = dir.json('model.json');
    const rows = dir.json('example.json').examples;
    assert.deepEqual(model.triggerWords, ['c2n0n']);
    assert.equal(model.description.modelHtml, '<p>模型正文</p>');
    assert.equal(model.description.versionHtml, '<p>第一批说明</p>');
    assert.match(dir.text('model.md'), /第一批说明/);
    assert.equal(model.cover.imageId, '102');
    assert.deepEqual(rows.map(r => [r.imageId, r.prompt]), [['102', 'prompt-102'], ['103', '新增提示词'], ['101', 'prompt-101']]);
    assert.match(b.status(), /102.*沿用/);
    assert.match(b.status(), /101.*沿用/);
    checkUserFiles();
});

test('T09 面板取消、写入失败、替换第二项时中断和最后回读失败，均回退原组三文件', async () => {
    for (const fault of ['cancel', 'backup', 'publish', 'final-read']) {
        const { root, dir, snapshot, checkUserFiles } = await fixture();
        const b = browser({ root, model: update() });
        let fired = false, published = false;
        root.state.hook = e => {
            if (fired) return;
            if (e.op === 'saved' && e.name === 'model.json') published = true;
            if (fault === 'cancel' && e.op === 'saved' && e.name === 'example.json') {
                fired = true;
                b.cancel.click();
            } else if ((fault === 'backup' && e.op === 'close' && e.name.endsWith('.model.json.bak')) ||
                (fault === 'publish' && e.op === 'close' && e.name === 'model.json') ||
                (fault === 'final-read' && published && e.op === 'read' && e.name === 'example.json')) {
                fired = true;
                throw new DOMException('Injected failure', 'QuotaExceededError');
            }
        };
        await b.save();
        assert.ok(fired, fault);
        assert.match(b.status(), fault === 'cancel' ? /已取消/ : /保存失败/);
        assert.match(b.status(), /已恢复上一组/);
        assert.doesNotMatch(b.status(), /保存完整成功/);
        assert.deepEqual(dir.group(), snapshot);
        assert.deepEqual(dir.temp(), ['.liblib-helper-v2.other.tmp']);
        checkUserFiles();
    }
});

test('T09 写第二个文件后权限失效，下次重新授权先恢复，再拒绝其他目标；随后重试无重复', async () => {
    const { root, dir, snapshot, checkUserFiles } = await fixture();
    const interrupted = browser({ root, model: update() });
    root.state.hook = e => {
        if (e.op === 'saved' && e.name === 'example.json') {
            root.state.allowed = false;
            throw noPermission();
        }
    };
    await interrupted.save();
    assert.match(interrupted.status(), /保存失败[\s\S]*回退未完成[\s\S]*下次授权/);
    assert.ok(dir.get(marker));
    assert.notEqual(dir.text('example.json'), snapshot['example.json']);
    assert.equal(dir.text('model.json'), snapshot['model.json']);
    assert.equal(dir.temp().filter(n => n.endsWith('.bak')).length, 3);
    const denied = browser({ root, model: update() });
    await denied.save();
    assert.match(denied.status(), /缺少写入权限/);
    assert.ok(dir.get(marker));
    root.state.allowed = true;
    root.state.hook = null;
    const other = browser({ root, model: conflict() });
    await other.save();
    assert.match(other.status(), /保存失败[\s\S]*改选目录[\s\S]*已恢复上一组/);
    assert.deepEqual(dir.group(), snapshot);
    assert.deepEqual(dir.temp(), ['.liblib-helper-v2.other.tmp']);
    const again = browser({ root, model: update() });
    for (let i = 0; i < 2; i++) {
        await again.save();
        assert.match(again.status(), /保存完整成功/);
        assert.deepEqual(dir.json('example.json').examples.map(r => r.imageId), ['101', '102']);
        assert.equal(dir.json('model.json').generationId, dir.json('example.json').generationId);
    }
    assert.equal(again.media.length, 0);
    checkUserFiles();
});

test('T09 首次保存失去权限，下次先识别并只回退新建 V2 文件，保留媒体、TXT 和权重', async () => {
    const root = new Directory();
    const dir = await root.getDirectoryHandle(folder, { create: true });
    root.put('demo.v1.safetensors', '用户文件');
    dir.put('example.txt', '用户编辑');
    const interrupted = browser({ root, model: initial() });
    root.state.hook = e => {
        if (e.op === 'saved' && e.name === 'example.json') root.state.allowed = false;
    };
    await interrupted.save();
    assert.match(interrupted.status(), /保存失败[\s\S]*回退未完成/);
    assert.equal(dir.json(marker).previous, null);
    assert.ok(dir.get('101.jpeg'));
    assert.equal(dir.get('样例模型.txt'), undefined);
    assert.equal(dir.get('model.json'), undefined);
    root.state.allowed = true;
    const removed = [];
    root.state.hook = e => {
        if (e.op === 'remove' && !e.name.startsWith('.liblib-helper-v2.')) removed.push(e.name);
    };
    const next = browser({ root, model: initial() });
    await next.save();
    assert.deepEqual(removed, ['model.md', 'example.json']);
    assert.match(next.status(), /已回退未完成的首批/);
    assert.equal(dir.text('example.txt'), '用户编辑');
    assert.equal(root.text('demo.v1.safetensors'), '用户文件');
    assert.ok(dir.get('101.jpeg'));
    assert.equal(dir.json('example.json').examples.length, 2);
    assert.equal(dir.json('model.json').generationId, dir.json('example.json').generationId);
    assert.deepEqual(dir.temp(), []);
});

test('T09 已提交后清理失败保留已提交标记，重新进入时只清理，不回退已核实资料', async () => {
    const { root, dir, checkUserFiles } = await fixture();
    const b = browser({ root, model: update() });
    root.state.hook = e => {
        if (e.op === 'remove' && e.name.endsWith('.tmp')) throw noPermission();
    };
    await b.save();
    const committed = dir.group();
    assert.equal(dir.json(marker).committed, true);
    assert.match(b.status(), /临时文件待下次授权/);
    assert.deepEqual(dir.json('model.json').triggerWords, ['新词']);
    root.state.hook = null;
    const other = browser({ root, model: conflict() });
    await other.save();
    assert.match(other.status(), /已核验上次提交/);
    assert.deepEqual(dir.group(), committed);
    assert.deepEqual(dir.temp(), ['.liblib-helper-v2.other.tmp']);
    checkUserFiles();
});

test('T09 恢复标记、旧备份或正式文件被外部修改时拒绝混批，不误删其他内容', async () => {
    for (const caseName of ['marker', 'backup', 'external']) {
        const { root, dir, checkUserFiles } = await fixture();
        const interrupted = browser({ root, model: update() });
        root.state.hook = e => {
            if (e.op === 'saved' && e.name === 'example.json') root.state.allowed = false;
        };
        await interrupted.save();
        root.state.allowed = true;
        root.state.hook = null;
        if (caseName === 'marker') dir.put(marker, '{"name":"user.jpeg"}');
        if (caseName === 'backup') dir.put(dir.temp().find(n => n.endsWith('example.json.bak')), '损坏');
        if (caseName === 'external') dir.put('model.md', '其他人新改的介绍');
        const snapshot = dir.group();
        const b = browser({ root });
        await b.save();
        assert.match(b.status(), /保存失败[\s\S]*恢复/);
        assert.deepEqual(dir.group(), snapshot);
        assert.ok(dir.get(marker));
        checkUserFiles();
    }
});

test('T09 同目录并发由浏览器锁阻止，重试时发现目标已被其他任务更新即停止', async () => {
    const blocked = browser({ navigator: { locks: { request: (_key, options, cb) => {
        assert.equal(options.ifAvailable, true);
        return cb(null);
    } } } });
    await blocked.save();
    assert.match(blocked.status(), /正在运行/);
    assert.equal(blocked.root.entries.size, 0);
    const b = browser({ model: initial(), generation: () => response({}, 500) });
    await b.save();
    const other = browser({ root: b.root, model: update() });
    await other.save();
    const snapshot = b.root.get(folder).group();
    await b.retry.click();
    assert.match(b.status(), /其他任务更新/);
    assert.deepEqual(b.root.get(folder).group(), snapshot);
});

test('H-04 无 ID 旧媒体发生采集缺失时保留完整原组，绝不按旧文件名补图', async () => {
    const imageUrl = 'https://media.example.org/photo.png';
    const data = generateInfo => liblib({ imageGroup: { images: [{ imageUrl, generateInfo }] } });
    const b = browser({ source: 'liblib', model: data({ prompt: '同一对象直接给出的提示词' }) });
    await b.save();
    const dir = b.root.get('浮光_测试版');
    const snapshot = dir.group();
    const other = browser({ root: b.root, source: 'liblib', model: data(null) });
    await other.save();
    assert.match(other.status(), /保存失败[\s\S]*无法安全合并/);
    assert.deepEqual(dir.group(), snapshot);
    assert.equal(other.media.length, 0);
});

test('H-04 后续采集只缺部分旧字段时保留精确值和扩展参数，错误归属或敏感旧字段停止替换', async () => {
    const data = civitai({
        images: [image(101)], files: [{ name: 'demo.v1.safetensors', id: 18, hashes: { SHA256: '5678' }, sizeBytes: 456 }],
        recommendedWeight: 0, descriptionText: '作者的 **原文**'
    });
    const b = browser({ model: data, generation: id => trpc({ id, meta: {
        prompt: '旧值', width: 512, height: 768, cfgScale: 0, seed: '9223372036854775808', tiling: false
    } }) });
    await b.save();
    const root = b.root, dir = root.get(folder);
    const newJob = browser({ root, model: civitai({ images: [image(101)] }) });
    await newJob.save();
    const [record] = dir.json('example.json').examples;
    assert.deepEqual([record.width, record.height, record.cfgScale, record.seed, record.extra.tiling], [512, 768, 0, '9223372036854775808', false]);
    const model = dir.json('model.json');
    assert.equal(model.recommendedWeight, 0);
    assert.equal(model.fileSize, 456);
    assert.equal(model.hashes.SHA256, '5678');
    assert.ok(dir.text('model.md').includes('作者的 \\*\\*原文\\*\\*'));
    assert.match(newJob.status(), /沿用旧文件摘要/);
    const current = dir.group();
    for (const [name, change] of [
        ['model.json', model => model.modelUrl = 'https://civitai.red/models/2/?modelVersionId=12'],
        ['model.json', model => model.modelUrl = 'https://civitai.red/models/1/?modelVersionId=13'],
        ['model.json', model => model.sourceExtra.fileId = 18],
        ['example.json', ex => ex.examples[0].resources = [{ modelId: 29 }]],
        ['example.json', ex => ex.examples[0].extra = { access_token: 'PRIVATE' }]
    ]) {
        const changed = JSON.parse(current[name]);
        change(changed);
        dir.put(name, JSON.stringify(changed));
        const snapshot = dir.group();
        const rejected = browser({ root });
        await rejected.save();
        assert.match(rejected.status(), /保存失败/);
        assert.doesNotMatch(rejected.status(), /PRIVATE/);
        assert.deepEqual(dir.group(), snapshot);
        dir.put(name, current[name]);
    }
});

test('H-04 缺少版本触发词时只提示参数读取失败，重试成功后恢复正常提示', async () => {
    let tries = 0;
    const b = browser({ model: civitai({ images: [image(109)], trainedWords: null }),
        generation(id) { return tries++ ? trpc({ id, meta: { prompt: '补到参数' } }) : response({}, 504); } });
    await b.save();
    assert.match(b.status(), /^1 个示例的生成参数读取失败[\s\S]*109.*504/);
    await b.retry.click();
    assert.match(b.status(), /^保存完整成功/);
    assert.doesNotMatch(b.status(), /触发词|旧词|文件下载不完整/);
    assert.doesNotMatch(b.status(), /504/);
    assert.equal(b.root.get(folder).json('example.json').examples[0].prompt, '补到参数');
});

test('H-04 取消进行中的 GM 请求和取消目录选择均不写 V2 或兼容 TXT', async () => {
    let aborted = 0, wake;
    const started = new Promise(resolve => { wake = resolve; });
    const b = browser({ model: initial(), binary(args) {
        wake();
        return { abort() { aborted++; args.onabort(); } };
    } });
    const pending = b.save();
    await started;
    b.cancel.click();
    await pending;
    assert.match(b.status(), /取消/);
    assert.equal(aborted, 1);
    assert.equal(b.root.get(folder).entries.size, 0);
    assert.equal(b.cancel.hidden, true);
    assert.equal(b.compat.disabled, false);
    const picker = browser({ onPicker() { throw new DOMException('Cancelled', 'AbortError'); } });
    await picker.save();
    assert.match(picker.status(), /取消/);
    assert.equal(picker.requests.length, 0);
    assert.equal(picker.root.entries.size, 0);
});

test('H-04 暂存回读校验 Markdown 和逐条媒体绑定，整组被一致篡改也不发布', async () => {
    for (const fault of ['markdown', 'media', 'public']) {
        const { root, dir, snapshot, checkUserFiles } = await fixture();
        root.state.hook = e => {
            if (e.op !== 'saved' || !e.name.endsWith('.tmp')) return;
            if (fault === 'markdown' && e.name.endsWith('model.md.tmp')) dir.put(e.name, dir.text(e.name) + '外部文字');
            if (fault === 'media' && e.name.endsWith('example.json.tmp')) {
                const data = dir.json(e.name);
                [data.examples[0].prompt, data.examples[1].prompt] = [data.examples[1].prompt, data.examples[0].prompt];
                dir.put(e.name, JSON.stringify(data, null, 4));
            }
            if (fault === 'public' && e.name.endsWith('.json.tmp')) {
                const data = dir.json(e.name);
                data.triggerWords = ['同时篡改了两份'];
                dir.put(e.name, JSON.stringify(data, null, 4));
            }
        };
        const b = browser({ root, model: update() });
        await b.save();
        assert.match(b.status(), /保存失败[\s\S]*暂存校验/);
        assert.deepEqual(dir.group(), snapshot);
        checkUserFiles();
    }
});

test('H-04 最终正式文件被外部改写时拒绝成功提示，保留可恢复现场', async () => {
    const { root, dir, checkUserFiles } = await fixture();
    root.state.hook = e => {
        if (e.op === 'saved' && e.name === 'model.json') {
            const value = dir.json('example.json');
            value.examples[0].prompt = '发布时外部编辑的新文字';
            dir.put('example.json', JSON.stringify(value, null, 4));
        }
    };
    const b = browser({ root, model: update() });
    await b.save();
    assert.match(b.status(), /保存失败[\s\S]*最终回读[\s\S]*保留现场/);
    assert.ok(dir.get(marker));
    assert.equal(dir.temp().filter(n => n.endsWith('.bak')).length, 3);
    assert.match(dir.text('example.json'), /外部编辑/);
    checkUserFiles();
});

test('H-04 上一组存在时，在标记、3 次暂存、3 次备份、3 次正式写入和提交标记后逐一模拟断电', async () => {
    for (let cutoff = 1; cutoff <= 11; cutoff++) {
        const { root, dir, snapshot, checkUserFiles } = await fixture();
        let count = 0;
        root.state.hook = e => {
            if (e.op === 'saved' && ++count === cutoff) {
                root.state.allowed = false;
                throw noPermission();
            }
        };
        const b = browser({ root, model: update() });
        await b.save();
        assert.equal(count, cutoff);
        assert.match(b.status(), /保存失败/);
        assert.equal(dir.json(marker).committed, cutoff === 11);
        root.state.allowed = true;
        root.state.hook = null;
        const resume = browser({ root, model: conflict() });
        await resume.save();
        assert.match(resume.status(), /请改选目录/);
        if (cutoff < 11) {
            assert.deepEqual(dir.group(), snapshot, '断点 ' + cutoff);
        } else {
            assert.deepEqual(dir.json('model.json').triggerWords, ['新词']);
            assert.equal(dir.json('model.json').generationId, dir.json('example.json').generationId);
            assert.match(dir.text('model.md'), /第二批说明/);
        }
        assert.deepEqual(dir.temp(), ['.liblib-helper-v2.other.tmp']);
        checkUserFiles();
    }
});

test('H-04 回退过程中再次失去权限，下次仅恢复尚未回退的文件', async () => {
    const { root, dir, snapshot, checkUserFiles } = await fixture();
    for (const name of ['example.json', 'model.md']) {
        root.state.hook = e => {
            if (e.op === 'saved' && e.name === name) {
                root.state.allowed = false;
                throw noPermission();
            }
        };
        const b = browser({ root, model: update() });
        await b.save();
        assert.match(b.status(), /保存失败/);
        assert.ok(dir.get(marker));
        root.state.allowed = true;
    }
    assert.equal(dir.text('model.md'), snapshot['model.md']);
    assert.notEqual(dir.text('example.json'), snapshot['example.json']);
    root.state.hook = null;
    const end = browser({ root, model: conflict() });
    await end.save();
    assert.match(end.status(), /已恢复上一组/);
    assert.deepEqual(dir.group(), snapshot);
    checkUserFiles();
});

test('H-04 断电后首批暂存不再完整时提示处理，拒绝猜测性删除', async () => {
    const b = browser();
    b.root.state.hook = e => {
        if (e.op === 'saved' && e.name === 'example.json') b.root.state.allowed = false;
    };
    await b.save();
    const dir = b.root.get(folder);
    b.root.state.hook = null;
    b.root.state.allowed = true;
    const original = dir.group();
    dir.put(dir.temp().find(name => name.endsWith('model.md.tmp')), '已改动');
    await b.save();
    assert.match(b.status(), /首批暂存内容无法核实/);
    assert.deepEqual(dir.group(), original);
    assert.ok(dir.get(marker));
});

test('H-04 发布期间媒体丢失，不能把不存在的媒体写成 local 或显示完整成功', async () => {
    const b = browser({ model: initial() });
    b.root.state.hook = e => {
        if (e.op === 'saved' && e.name === 'model.json') e.dir.entries.delete('102.jpeg');
    };
    await b.save();
    assert.match(b.status(), /保存失败[\s\S]*102.*丢失/);
    const dir = b.root.get(folder);
    assert.ok(dir.get('101.jpeg'));
    assert.ok(names.every(name => dir.get(name) === undefined));
    assert.deepEqual(dir.temp(), []);
});

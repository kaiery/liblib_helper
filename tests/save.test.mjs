import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser, civitai, liblib, image, names, response, trpc, Directory } from './browser.mjs';

const common = ['schemaVersion', 'generationId', 'source', 'modelId', 'modelVersionId', 'modelName',
    'modelVersionName', 'modelFile', 'triggerWords', 'triggerStatus'];
const entryKeys = ['imageId', 'fileName', 'type', 'isCover', 'mediaStatus', 'generationStatus', 'prompt', 'negativePrompt',
    'sampler', 'scheduler', 'cfgScale', 'steps', 'width', 'height', 'seed', 'model', 'resources', 'extra'];

function read(b, name = 'demo.v1') {
    const dir = b.root.get(name);
    assert(dir, b.status());
    assert.deepEqual(dir.temp(), [], b.status());
    const model = dir.json('model.json');
    const example = dir.json('example.json');
    for (const key of common) {
        assert(Object.hasOwn(model, key), key);
        assert.deepEqual(example[key], model[key], key);
    }
    assert.equal(model.schemaVersion, 2);
    for (const item of example.examples) assert.deepEqual(Object.keys(item).sort(), [...entryKeys].sort());
    assert.equal(dir.text('model.json'), JSON.stringify(model, null, 4));
    assert.equal(dir.text('example.json'), JSON.stringify(example, null, 4));
    return { dir, model, rows: example.examples, markdown: dir.text('model.md') };
}

test('T01 选择同名版本的第二个同名文件，切页后依旧使用最初页面、正文、文件和媒体', async () => {
    const data = civitai({
        name: '同名版', images: [image(101)], files: [
            { primary: true, id: 30, name: 'selected.1.2.safetensors', fileSize: 1 },
            { id: 31, name: 'selected.1.2.safetensors', sizeBytes: 1234, hashes: { SHA256: 'abc123' }, modelVersionId: 12 }
        ], baseModel: 'Krea2', description: null
    }, { name: '保留/标题', description: '<p>接口模型正文</p>', creator: { username: 'author' } });
    data.modelVersions.unshift({ id: 13, name: '同名版', images: [image(9000)], trainedWords: ['错误版本'], files: [] });
    const b = browser({
        model: data, versionHtml: '<p>原版本说明</p>', modelHtml: '<p>次选正文</p>', select: 1,
        onDialog(radios) { assert.deepEqual(radios.map(r => r.checked), [true, false]); },
        onPicker({ location, folded }) {
            location.href = 'https://civitai.com/models/99/?modelVersionId=98';
            folded.innerHTML = '<strong>切页后的文字</strong>';
        }
    });
    await b.save();
    assert.match(b.status(), /完整成功/);
    const { dir, model, rows, markdown } = read(b, 'selected.1.2');
    assert.equal(model.modelId, '1');
    assert.equal(model.modelVersionId, '12');
    assert.equal(model.modelName, '保留/标题');
    assert.equal(model.modelFile, 'selected.1.2.safetensors');
    assert.equal(model.sourceExtra.fileId, '31');
    assert.equal(model.fileSize, 1234);
    assert.equal(model.hashes.SHA256, 'abc123');
    assert.equal(model.baseModel, 'Krea2');
    assert.deepEqual(model.triggerWords, ['c2n0n']);
    assert.deepEqual(model.sourceExtra.descriptionSources, { model: 'api', version: 'dom' });
    assert.equal(model.description.versionHtml, '<p>原版本说明</p>');
    assert.match(markdown, /原版本说明[\s\S]*接口模型正文/);
    assert.doesNotMatch(markdown, /次选|切页/);
    assert.deepEqual(rows.map(row => row.imageId), ['101']);
    assert.ok(b.requests.every(r => r.u.hostname === 'civitai.red'));
    assert.ok(b.media.every(r => r.headers.Referer === model.modelUrl));
    assert.equal(b.requests[0].init.method, 'GET');
    assert.match(dir.text('保留-标题.txt'), /modelVersionId: 12/);
    assert.deepEqual(b.root.state.events.filter(e => e.op === 'saved' && names.includes(e.name)).map(e => e.name), names);
});

test('T01 拒绝模型、版本、文件及页面标识冲突，不改写旧目录，不自动选最新版', async () => {
    const b = browser();
    await b.save();
    const snapshot = read(b).dir.group();
    const cases = [
        { model: civitai({}, { id: 2 }) },
        { model: civitai({ id: 13 }) },
        { model: civitai({ modelId: 22 }) },
        { model: civitai({ files: [{ name: 'demo.v1.safetensors', modelVersionId: 100 }] }) },
        { model: civitai({ images: [image(101, { modelVersionId: 21 })] }) },
        { model: civitai({}, { modelVersions: [{ id: 15 }, { id: 16 }] }), page: 'https://civitai.com/models/1' },
        { links: ['/api/download/models/13'] },
        { source: 'liblib', model: liblib({}, { uuid: 'other' }) },
        { source: 'liblib', model: liblib({ uuid: 'wrong' }) },
        { source: 'liblib', model: liblib({ modelUuid: 'other' }) }
    ];
    for (const item of cases) {
        const other = browser({ ...item, root: b.root });
        await other.save();
        assert.match(other.status(), /保存失败/, JSON.stringify(item));
        assert.deepEqual(read(b).dir.group(), snapshot);
        assert.equal(other.media.length, 0);
    }
});

test('T01 单一版本、主文件默认选择、无权重、取消及独立并行任务', async () => {
    const a = browser({ page: 'https://civitai.com/models/1/', model: civitai({ files: [
        { name: 'a.bin' }, { name: 'primary.safetensors', primary: true }
    ] }) });
    const b = browser({ model: civitai({ files: [], trainedWords: ['独立任务'] }) });
    const c = browser({ model: civitai({ files: [{ name: 'a.bin' }, { name: 'b.bin' }] }), select: 'cancel' });
    await Promise.all([a.save(), b.save(), c.save()]);
    assert.equal(read(a, 'primary').model.modelFile, 'primary.safetensors');
    assert.equal(read(b, '样例模型_第一版').model.modelFile, null);
    assert.deepEqual(read(b, '样例模型_第一版').model.triggerWords, ['独立任务']);
    assert.match(c.status(), /取消/);
    assert.equal(c.root.entries.size, 0);
});

test('T02 Liblib 仅 UUID、无介绍、无本地权重；同对象参数、缺失参数、视频和无 ID 保留', async () => {
    const b = browser({ source: 'liblib', model: liblib({
        baseModel: 'Krea-2/lora', triggerWord: '触发词：云 海，云 海,无, Cloud',
        imageGroup: { images: [
            { imageId: 'photo-a', imageUrl: 'https://media.example.org/aa.jpeg', generateInfo: { prompt: '中文\n提示词', seed: 0 } },
            { imageUrl: 'https://media.example.org/1700000000000.png', width: 1024, height: 900 },
            { id: 'clip-a', type: 'video', imageUrl: 'https://media.example.org/clip.mp4', generateInfo: null },
            { imageUrl: 'https://media.example.org/404.jpeg', generateInfo: { prompt: '同一对象' } },
            { id: 'missing', generateInfo: { prompt: '没有地址' } }
        ] }
    }), onPicker({ tab }) { tab.attributes['data-node-key'] = 'another'; } });
    await b.save();
    const { dir, rows, model, markdown } = read(b, '浮光_测试版');
    assert.equal(model.modelId, 'model-abc');
    assert.equal(model.modelVersionId, 'version-xyz');
    assert.equal(model.modelFile, null);
    assert.equal(model.sourceFile, null);
    assert.equal(model.baseModel, 'Krea-2/lora');
    assert.equal(model.description.source, 'none');
    assert.equal(markdown, '# 浮光\n\n## 关于此版本\n\n测试版\n');
    assert.deepEqual(model.triggerWords, ['云 海', 'Cloud']);
    assert.deepEqual(rows.map(r => [r.imageId, r.generationStatus]), [
        ['photo-a', 'available'], [null, 'absent'], ['clip-a', 'absent'], [null, 'available'], ['missing', 'available']
    ]);
    assert.equal(rows[0].seed, '0');
    assert.equal(rows[1].width, 1024);
    assert.equal(rows[2].type, 'video');
    assert.equal(rows[3].prompt, '同一对象');
    assert.equal(rows[4].mediaStatus, 'missing');
    assert.equal(rows[4].fileName, null);
    assert.match(dir.text('浮光.txt'), /uuid: model-abc\nbuildId: example-build\nwebid: mock-webid\ntriggerWord: 触发词：云 海,Cloud/);
    assert.equal(dir.text('example.txt'), '触发词：云 海,Cloud\n\n中文\n提示词\n\n同一对象\n\n没有地址\n\n');
    assert.match(b.status(), /^文件下载不完整（缺 1 个文件）[\s\S]*missing.*缺少下载地址/);
});

test('T02 Liblib 数字选项卡核对 UUID，版本原名和原文件名独立保存，切页不串正文', async () => {
    const data = liblib({ id: 42, fileName: 'original.v1.bin', name: '版本/一', description: '<p>版本专属</p>' },
        { id: 88, name: '标题:一' });
    data.data.versions.unshift({ id: 99, name: '版本/一', triggerWord: '错误的词' });
    const b = browser({ source: 'liblib', model: data, tab: '42', tabName: '当前/标签', modelHtml: '<p>最初正文</p>',
        onPicker({ model }) { model.innerHTML = '<p>新正文</p>'; } });
    await b.save();
    const { model, markdown } = read(b, '标题-一_当前-标签');
    assert.equal(model.modelName, '标题:一');
    assert.equal(model.modelVersionName, '版本/一');
    assert.equal(model.modelId, '88');
    assert.equal(model.modelVersionId, '42');
    assert.equal(model.sourceExtra.versionUuid, 'version-xyz');
    assert.equal(model.modelFile, null);
    assert.equal(model.sourceFile, 'original.v1.bin');
    assert.match(markdown, /版本专属[\s\S]*最初正文/);
    assert.doesNotMatch(markdown, /新正文/);
});

test('T03 正式触发词分隔、占位语、大小写、不拆数组短语，两个 JSON 完全相同', async () => {
    const cases = [
        [['触发词： c2n0n', 'c2n0n', '无'], 'present', ['c2n0n']],
        [['a,b c', 'a,b c', 'A,b c', '无色', 'None required', 'None / 无需触发词'], 'present', ['a,b c', 'A,b c', '无色']],
        ['Trigger words: a B, c，A\n a B', 'present', ['a B', 'c', 'A']],
        [[], 'empty', []], ['   ', 'empty', []], ['None required', 'empty', []], ['None / 无需触发词', 'empty', []],
        [null, 'unknown', []], [undefined, 'unknown', []], ['触发词：无', 'unknown', []], [['None', ''], 'unknown', []]
    ];
    for (const [value, status, words] of cases) {
        const b = browser({ model: civitai({ trainedWords: value }) });
        await b.save();
        if (process.env.HELPER_EDITION === 'classic') assert.deepEqual(b.alerts, ['保存完整成功']);
        else {
            assert.deepEqual(b.alerts, []);
            assert.match(b.status(), /^保存完整成功\n模型版本 · 第一版$/);
        }
        const { model, dir } = read(b);
        assert.equal(model.triggerStatus, status);
        assert.deepEqual(model.triggerWords, words);
        assert.deepEqual(dir.json('example.json').triggerWords, words);
    }
});

test('T03 篡改一份暂存文件后拒绝发布，unknown 不冲掉旧词，明确 empty 可替换', async () => {
    const root = new Directory();
    const first = browser({ root });
    await first.save();
    const { dir } = read(first);
    const old = dir.group();
    root.state.hook = e => {
        if (e.op === 'saved' && e.name.endsWith('example.json.tmp')) {
            const tampered = dir.json(e.name);
            tampered.triggerWords = ['伪造'];
            dir.put(e.name, JSON.stringify(tampered));
        }
    };
    const conflict = browser({ root, model: civitai({ trainedWords: ['替换'] }) });
    await conflict.save();
    assert.match(conflict.status(), /保存失败[\s\S]*triggerWords[\s\S]*已恢复/);
    assert.deepEqual(dir.group(), old);
    assert.deepEqual(dir.temp(), []);
    root.state.hook = null;
    const lost = browser({ root, model: civitai({ trainedWords: null }) });
    await lost.save();
    assert.match(lost.status(), /^保存完整成功/);
    assert.doesNotMatch(lost.status(), /触发词|旧词/);
    assert.deepEqual(read(lost).model.triggerWords, ['c2n0n']);
    const empty = browser({ root, model: civitai({ trainedWords: [] }) });
    await empty.save();
    assert.equal(read(empty).model.triggerStatus, 'empty');
    assert.deepEqual(read(empty).model.triggerWords, []);
    assert.match(dir.text('example.txt'), /^触发词：c2n0n/);
});

test('T04 十个媒体 110→101 逆序返回，每项独立；切页后重试只请求 103', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => String(101 + i));
    const pending = new Map(), finished = [];
    const empty = new Set(['105', '107', '108']);
    let retry = false;
    const b = browser({ model: civitai({ images: ids.map(id => image(id)) }), generation(id) {
        if (retry) return trpc({ id, meta: { prompt: 'prompt-' + id } });
        return new Promise(resolve => {
            pending.set(id, resolve);
            if (pending.size === 10) {
                for (const key of [...ids].reverse()) {
                    finished.push(key);
                    pending.get(key)(key === '103' ? response({}, 503) : trpc({
                        id: key, type: 'image', meta: empty.has(key) ? null : { prompt: 'prompt-' + key }
                    }));
                }
            }
        });
    } });
    await b.save();
    const { rows, model, dir } = read(b);
    assert.deepEqual(finished, [...ids].reverse());
    assert.equal(rows.length, 10);
    assert.deepEqual(rows.map(r => r.imageId), ids);
    for (const id of ids) {
        const row = rows.find(r => r.imageId === id);
        const status = id === '103' ? 'failed' : empty.has(id) ? 'absent' : 'available';
        assert.equal(row.generationStatus, status, id);
        assert.equal(row.prompt, status === 'available' ? 'prompt-' + id : null, id);
        assert.equal(row.mediaStatus, 'local');
        assert.equal(row.fileName, id + '.jpeg');
    }
    assert.match(b.status(), /^1 个示例的生成参数读取失败[\s\S]*103.*503/);
    assert.doesNotMatch(b.status(), /文件下载不完整/);
    if (process.env.HELPER_EDITION !== 'classic') {
        assert.equal(b.retry.parentElement.children[0].textContent, '1 个示例参数读取失败');
        assert.equal(b.panel.all().find(el => el.title === '操作日志、收藏记录与保存选项').dataset.unread, 'true');
        assert.deepEqual(b.alerts, []);
    }
    const oldTxt = dir.text('example.txt');
    const oldDownloadCount = b.media.length;
    b.location.href = 'https://civitai.com/models/9?modelVersionId=191';
    retry = true;
    await b.retry.click();
    const after = read(b);
    assert.notEqual(model.generationId, after.model.generationId);
    assert.equal(after.rows.length, 10);
    assert.deepEqual(b.parameterIds, [...ids, '103']);
    assert.equal(b.requests.at(-1).u.hostname, 'civitai.red');
    assert.equal(b.media.length, oldDownloadCount);
    assert.equal(dir.text('example.txt'), oldTxt);
    for (const row of after.rows) {
        const old = rows.find(r => r.imageId === row.imageId);
        assert.deepEqual(row, row.imageId === '103' ? { ...old, prompt: 'prompt-103', generationStatus: 'available' } : old);
    }
    assert.match(b.status(), /保存完整成功/);
    assert.equal(b.retry.hidden, true);
});

test('T04 不信任时间戳、冲突后缀、普通主机数字名、批量或错误 ID；按单条请求和同一对象回填', async () => {
    const images = [
        image(11), image(12), image(13), image(14), image(15), image(16),
        { url: 'https://image.civitai.com/x/width=1024/136870227.jpeg' },
        { url: 'https://image.civitai.com/x/original=true/1711111111000.jpeg' },
        { url: 'https://image.civitai.com/x/original=true/124_2.jpeg' },
        { url: 'https://example.org/123.jpeg' },
        { url: 'https://example.org/local.jpeg', meta: { prompt: '同对象' } }
    ];
    const b = browser({ model: civitai({ images }), generation(id) {
        if (id === '11') return trpc({ id: 12, meta: { prompt: '绝不串图' } });
        if (id === '12') return trpc({ meta: { prompt: '单请求' } });
        if (id === '13') return response([{ result: { data: { json: { id: 13, meta: { prompt: '批量' } } } } }]);
        if (id === '14') return trpc({ id, meta: { Size: '512x512' } });
        if (id === '15') return response('not-json');
        if (id === '16') return trpc({ id, type: 'video', meta: { prompt: '类型不符' } });
        return trpc({ id, meta: { prompt: 'CDN-已核实' } });
    } });
    await b.save();
    const { rows, dir } = read(b);
    assert.deepEqual(b.parameterIds, ['11', '12', '13', '14', '15', '16', '136870227']);
    assert.deepEqual(rows.map(r => r.generationStatus),
        ['unverified', 'available', 'unverified', 'absent', 'failed', 'unverified', 'available', 'unverified', 'unverified', 'unverified', 'available']);
    assert.equal(rows[1].prompt, '单请求');
    assert.equal(rows[3].width, 512);
    assert.equal(rows[6].fileName, '136870227.jpeg');
    assert.equal(rows[6].imageId, '136870227');
    assert.equal(rows[10].prompt, '同对象');
    assert.ok(rows.slice(7).every(row => row.imageId === null && row.mediaStatus === 'local'));
    assert.doesNotMatch(dir.text('example.json'), /绝不串图|批量|类型不符/);
    assert.match(b.status(), /11.*已隔离/);
});

test('T05 重复封面只计一条、视频分片、重名消歧、下载失败仍保留参数，重试不重取参数', async () => {
    const url = 'https://media.example.org/same.jpeg';
    const root = new Directory();
    root.put('demo.v1.jpeg', '用户封面');
    const existing = await root.getDirectoryHandle('demo.v1', { create: true });
    existing.put('same.jpeg', '用户媒体');
    const images = [
        image(101, { url }), image(101, { url }), image(102, { url }),
        image(103, { url: 'https://media.example.org/movie.mp4', type: 'video' }),
        image(104, { url: 'https://media.example.org/fail.jpg?token=PRIVATE_REQUEST' })
    ];
    let failing = true;
    const b = browser({ root, model: civitai({ images }), binary(args) {
        if (args.url.includes('fail.jpg') && failing) return args.onerror({ message: 'PRIVATE_EXCEPTION' });
        if (args.url.endsWith('mp4')) {
            const start = Number(args.headers.Range.match(/^bytes=(\d+)/)[1]);
            assert(start === 0 || start === 2);
            args.onload({ status: 206, response: Uint8Array.of(start, start + 1).buffer,
                responseHeaders: 'Content-Range: bytes ' + start + '-' + (start + 1) + '/4' });
        } else args.onload({ status: 200, response: Uint8Array.of(1, 2).buffer });
    } });
    await b.save();
    const { dir, model, rows } = read(b);
    assert.equal(rows.length, 4);
    assert.equal(rows.filter(row => row.isCover).length, 1);
    assert.deepEqual(model.cover, { imageId: '101', fileName: 'demo.v1_2.jpeg', mediaFileName: 'same_2.jpeg' });
    assert.equal(rows[1].fileName, 'same_3.jpeg');
    assert.equal(rows[2].type, 'video');
    assert.deepEqual([...dir.get('movie.mp4')], [0, 1, 2, 3]);
    assert.equal(rows[3].mediaStatus, 'failed');
    assert.equal(rows[3].fileName, null);
    assert.equal(rows[3].generationStatus, 'available');
    assert.equal(rows[3].prompt, 'prompt-104');
    assert.equal(root.text('demo.v1.jpeg'), '用户封面');
    assert.equal(dir.text('same.jpeg'), '用户媒体');
    assert.match(b.status(), /^文件下载不完整（缺 1 个文件）[\s\S]*示例图片（ID 104）.*下载失败/);
    assert.doesNotMatch(JSON.stringify([b.status(), b.logs, dir.group()]), /PRIVATE/);
    assert.equal(dir.get('fail.jpg'), undefined);
    const before = b.media.length;
    failing = false;
    await b.retry.click();
    assert.equal(read(b).rows[3].mediaStatus, 'local');
    assert.equal(b.media.length, before + 1);
    assert.deepEqual(b.parameterIds, ['101', '102', '103', '104']);
});

test('T05 无触发词时只报告未下载的封面和示例，重试后按实际文件更新提示', async () => {
    const b = browser({ source: 'liblib', model: liblib({ triggerWord: null,
        imageGroup: { images: [{ id: 7, imageUrl: 'https://media.example.org/7.jpeg' }] }
    }) });
    let coverOnly = false;
    b.root.state.hook = ({ op, dir, name }) => {
        if (op === 'create' && name.endsWith('.jpeg') && (!coverOnly || dir === b.root)) {
            throw new DOMException('denied', 'NotAllowedError');
        }
    };
    await b.save();
    assert.match(b.status(), /^文件下载不完整（缺 2 个文件）\n外部封面下载失败.*ID 7.*\n示例图片（ID 7）.*下载失败/);
    if (process.env.HELPER_EDITION !== 'classic') {
        assert.equal(b.retry.parentElement.children[0].textContent, '2 个文件下载失败');
        assert.equal(b.panel.all().find(el => el.className === 'chp-receipt').style.display, 'none');
    }
    coverOnly = true;
    await b.retry.click();
    assert.match(b.status(), /^文件下载不完整（缺 1 个文件）\n外部封面下载失败/);
    if (process.env.HELPER_EDITION !== 'classic') assert.equal(b.retry.parentElement.children[0].textContent, '1 个文件下载失败');
    assert.equal(read(b, '浮光_测试版').rows[0].mediaStatus, 'local');
    b.root.state.hook = null;
    await b.retry.click();
    assert.match(b.status(), /^保存完整成功/);
    assert.doesNotMatch(b.status(), /触发词|旧词/);
    assert.equal(b.retry.hidden, true);
    if (process.env.HELPER_EDITION !== 'classic') {
        assert.equal(b.saveButton.textContent, '✓ 已补齐失败项');
        assert.equal(b.panel.all().find(el => el.className === 'chp-receipt').style.display, 'flex');
        assert.deepEqual(b.alerts, []);
    }
});

test('T05 封面自身的备用地址，绝不拿第二张代替；重复运行不添加重复记录', async () => {
    const first = 'https://image.civitai.com/x/original=true/100.jpeg';
    const b = browser({ model: civitai({ images: [image(100, { url: first }), image(101)] }), binary(args) {
        if (args.url === first) args.onerror({});
        else args.onload({ status: 200, response: Uint8Array.of(1).buffer });
    } });
    await b.save();
    const { model, rows } = read(b);
    assert.ok(b.media.some(args => args.url.includes('width=1024/100.jpeg')));
    assert.equal(model.cover.imageId, '100');
    assert.equal(model.cover.fileName, 'demo.v1.jpeg');
    assert.equal(model.cover.mediaFileName, null);
    assert.equal(rows[0].mediaStatus, 'failed');
    assert.equal(rows[1].isCover, false);
    await b.save();
    const after = read(b);
    assert.equal(after.rows.length, 2);
    assert.equal(after.model.cover.fileName, model.cover.fileName);
    assert.equal(after.rows[1].fileName, rows[1].fileName);
});

test('T06 原始 JSON 中超大整数和 seed 不经浮点转换，CFG=0、false、多行标点、UTF-8 全部回读', async () => {
    const id = '900719925474099312345';
    const versionId = '900719925474099312346';
    const fileId = '900719925474099312347';
    const imageId = '900719925474099312348';
    const seed = '18446744073709551615';
    const prompt = '中文，第一行。\n第二行 "id":123, 42:7 [光]';
    const raw = JSON.rawJSON;
    const b = browser({
        page: 'https://civitai.com/models/' + id + '?modelVersionId=' + versionId,
        model: civitai({ id: raw(versionId), modelId: raw(id),
            files: [{ id: raw(fileId), name: 'demo.v1.safetensors' }], images: [image(imageId, { id: raw(imageId) })] },
        { id: raw(id) }),
        generation(key) {
            assert.equal(key, imageId);
            return trpc({ imageId: raw(imageId), meta: { seed: raw(seed), cfgScale: 0, steps: 0, prompt, Size: '1024x768',
                scheduler: 'Karras', clipSkip: 0, tiling: false, resources: [{ id: raw(fileId), weight: 0, type: 'lora', apiKey: 'secret' }],
                cookie: 'secret', token: 'secret', extra: { variationSeed: raw(seed), password: 'secret' } } });
        }
    });
    await b.save();
    const { model, rows: [row], dir } = read(b);
    assert.equal(model.modelId, id);
    assert.equal(model.modelVersionId, versionId);
    assert.equal(model.sourceExtra.fileId, fileId);
    assert.equal(row.imageId, imageId);
    assert.equal(row.seed, seed);
    assert.equal(row.prompt, prompt);
    assert.equal(row.scheduler, 'Karras');
    assert.equal(row.width, 1024);
    assert.equal(row.height, 768);
    assert.equal(row.cfgScale, 0);
    assert.equal(row.steps, 0);
    assert.deepEqual(row.extra, { clipSkip: 0, tiling: false, variationSeed: seed });
    assert.deepEqual(row.resources, [{ id: fileId, weight: 0, type: 'lora' }]);
    assert.doesNotMatch(dir.text('example.json'), /secret/);
    for (const name of names) assert.deepEqual(dir.get(name), Buffer.from(new TextDecoder('utf-8', { fatal: true }).decode(dir.get(name))));
    assert.match(dir.text('example.json'), /中文，第一行/);
});

test('T06 已解析的不安全整数拒绝伪造精确值，保留警告', () => {
    const { unit } = browser({ unit: true });
    const warnings = [];
    assert.equal(unit.identifier(Number.MAX_SAFE_INTEGER + 1, s => warnings.push(s)), null);
    const fields = unit.generation({ seed: Number.MAX_SAFE_INTEGER + 1, prompt: '已知' }, {}, {}, s => warnings.push(s));
    assert.equal(fields.seed, null);
    assert.match(warnings.join('\n'), /seed 已丢失精度/);
});

test('T04 尺寸来自当前媒体，远端无参数、失败和身份冲突均不丢失宽高', async () => {
    const images = [101, 102, 103].map(id => image(id, { meta: { Size: '512x640' } }));
    const b = browser({ model: civitai({ images }), generation(id) {
        if (id === '102') return response({}, 429);
        if (id === '103') return trpc({ id: 999, meta: { width: 1, prompt: '错图' } });
        return trpc({ id, meta: null });
    } });
    await b.save();
    assert.deepEqual(read(b).rows.map(r => [r.generationStatus, r.width, r.height, r.prompt]),
        [['absent', 512, 640, null], ['failed', 512, 640, null], ['unverified', 512, 640, null]]);
});

test('T01 模型页无版本参数时核对下载或评论链接，Liblib 保留已核对的页面版本参数', async () => {
    const model = civitai();
    model.modelVersions.unshift({ id: 11, trainedWords: ['不应选取'] });
    for (const link of ['/api/download/models/12?type=Model', '/models/1/reviews?modelVersionId=12']) {
        const b = browser({ page: 'https://civitai.com/models/1/title', model, links: ['/models/3/reviews?modelVersionId=11', link] });
        await b.save();
        assert.equal(read(b).model.modelVersionId, '12');
        assert.deepEqual(read(b).model.triggerWords, ['c2n0n']);
    }
    const page = 'https://www.liblib.art/modelinfo/model-abc?modelVersionUuid=version-xyz&versionId=42';
    const b = browser({ page: page + '&token=PRIVATE', source: 'liblib', tab: '42', model: liblib({ id: 42 }) });
    await b.save();
    assert.equal(read(b, '浮光_测试版').model.modelUrl, page);
    assert.ok(b.requests.every(r => r.init.method === 'POST'));
    const other = browser({ page: page + '&versionUuid=stale', source: 'liblib', tab: '42', model: liblib({ id: 42 }) });
    await other.save();
    assert.match(other.status(), /保存失败[\s\S]*版本标识/);
});

test('T05 过滤伪成功的 HTML、错误媒体类型与长度，Liblib 视频使用视频地址', async () => {
    const b = browser({ source: 'liblib', model: liblib({ imageGroup: { images: [
        { id: 1, imageUrl: 'https://media.example.org/thumbnail.jpg', videoUrl: 'https://media.example.org/right.mp4' },
        { id: 2, imageUrl: 'https://media.example.org/login.jpeg' },
        { id: 3, imageUrl: 'https://media.example.org/short.jpeg' },
        { id: 4, imageUrl: 'https://media.example.org/wrong.jpeg' }
    ] } }), binary(args) {
        let responseHeaders = 'Content-Type: video/mp4';
        if (args.url.endsWith('login.jpeg')) responseHeaders = 'Content-Type: text/html';
        if (args.url.endsWith('short.jpeg')) responseHeaders = 'Content-Length: 20';
        args.onload({ status: 200, responseHeaders, response: Uint8Array.of(1, 2, 3).buffer });
    } });
    await b.save();
    const { rows, model } = read(b, '浮光_测试版');
    assert.equal(model.cover.mediaFileName, 'right.mp4');
    assert.equal(rows[0].type, 'video');
    assert.ok(!b.media.some(args => args.url.includes('thumbnail')));
    assert.ok(rows.slice(1).every(row => row.mediaStatus === 'failed' && row.fileName === null));
    assert.match(b.status(), /^文件下载不完整（缺 3 个文件）/);
});

test('H-04 双平台悬浮面板可移动、复位，保存时有进度且操作完成后解除禁用', async () => {
    for (const source of ['liblib', 'civitai']) {
        let b;
        b = browser({ source, onPicker() {
            b.frame();
            assert.equal(b.saveButton.disabled, true);
            assert.match(b.saveButton.textContent, /0%$/);
            assert.match(b.saveButton.style.background, /linear-gradient/);
            assert.equal(b.compat.disabled, true);
            assert.equal(b.cancel.hidden, false);
        } });
        const { panel } = b;
        const drag = panel.querySelector('[data-helper-drag-handle]');
        drag.listeners.keydown({ key: 'ArrowRight', preventDefault() {} });
        assert.equal(panel.dataset.helperPositionMode, 'manual');
        assert.equal(panel.style.left, '50px');
        panel.querySelector('[data-helper-reset-position]').click();
        assert.equal(panel.dataset.helperPositionMode, 'auto');
        await b.save();
        assert.equal(b.saveButton.disabled, false);
        assert.equal(b.saveButton.textContent, process.env.HELPER_EDITION === 'classic' ? '下载封面+生成信息' : '✓ 已保存');
        assert.equal(b.compat.disabled, false);
        assert.equal(b.cancel.hidden, true);
    }
});

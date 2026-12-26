import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser, civitai, liblib } from './browser.mjs';

const base = 'https://example.org/models/1/';
const sample = '<p><strong>用法</strong> <a href="/guide">指南</a></p>';

test('T07 给定用例、层级及折叠作者正文；无外部库、无活动 DOM、无远程资源请求', () => {
    const { unit, media, requests } = browser({ unit: true });
    const raw = sample +
        '<h1>作者章节</h1><p><em>重点</em> 第一行<br>第二行</p>' +
        '<ol><li>A<ul><li>B</li></ul></li><li>C</li></ol><blockquote><p>引用<br>换行</p></blockquote>' +
        '<table><tr><th>参数</th><th>值</th></tr><tr><td>型号|版本</td><td>Krea2</td></tr></table>' +
        '<p><code>inline</code></p><pre><code>a &lt; b\n```</code></pre>' +
        '<figure><img src="/image.jpg" alt="示意图"><figcaption>图片说明</figcaption></figure>' +
        '<button>Show more</button><div class="Comments">无关回复</div><div class="recommendation">无关推荐</div>';
    const part = unit.descriptionPart(raw, 'api', base, assert.fail);
    assert.ok(part.html.startsWith(sample));
    assert.ok(part.markdown.startsWith('**用法** [指南](https://example.org/guide)'));
    assert.match(part.markdown, /### 作者章节/);
    assert.match(part.markdown, /\*重点\* 第一行  \n第二行/);
    assert.ok(part.markdown.includes('1. A\n   - B\n2. C'));
    assert.ok(part.markdown.includes('> 引用  \n> 换行'));
    assert.ok(part.markdown.includes('| 参数 | 值 |\n| --- | --- |\n| 型号\\|版本 | Krea2 |'));
    assert.ok(part.markdown.includes('`inline`'));
    assert.ok(part.markdown.includes('````\na < b\n```\n````'));
    assert.ok(part.markdown.includes('[示意图](https://example.org/image.jpg)'));
    assert.ok(part.markdown.includes('图片说明'));
    assert.doesNotMatch(part.html + part.markdown, /Show more|无关/);
    assert.deepEqual([requests.length, media.length], [0, 0]);
});

test('T07 允许规范化颜色和安全链接，危险链接、表单、事件、脚本、隐私参数剔除，保留文字', () => {
    const { unit } = browser({ unit: true });
    const html = sample + '<p style="display:none"><span onclick="EXEC()" style="color:#AbC;background-color: rgb(5,10,0);url(EXEC)">颜色</span>' +
        '<span style="color:expression(EXEC);font-size:9px;background-image:url(EXEC)">文字</span>' +
        '<a href="JaVa&#x73;cript:EXEC()">危险</a><a href="file:///tmp/test">本地</a>' +
        '<a href="data:text/html,<script>EXEC()</script>">数据</a>' +
        '<a href="/x?token=PRIVATE">令牌</a><a href="https://u:PRIVATE@example.org/">口令</a>' +
        '<a href="/x?x-amz-signature=PRIVATE">签名</a>' +
        '<img src="https://example.org/test?sig=PRIVATE" onerror="EXEC()" alt="封面文字"></p>' +
        '<form><input value="PRIVATE"><b>表单</b></form><style>EXEC</style><script>EXEC()</script>' +
        '<p><a href="../docs?a=1&amp;b=2">参考</a> &amp; &#x4E2D;文</p>';
    const result = unit.descriptionPart(html, 'dom', base, assert.fail);
    for (const text of [result.markdown, result.html]) {
        assert.doesNotMatch(text, /PRIVATE|EXEC|javascript:|data:text|file:|onerror|onclick|display:|<script|表单/i);
        for (const word of ['颜色', '文字', '危险', '本地', '数据', '口令', '令牌', '签名', '封面文字']) assert.ok(text.includes(word));
    }
    assert.match(result.markdown, /<span style="color: #aabbcc; background-color: #050a00">颜色<\/span>/);
    assert.ok(result.markdown.includes('[参考](https://example.org/models/docs?a=1&b=2)'));
    assert.ok(result.markdown.includes('&amp; 中文'));
});

test('T07 纯文本按字面转义、无库运行；转换异常可降级并记录来源', async () => {
    const value = '# 这是正文\n**星号** [点击](javascript:boom) <svg onload="x">文字</svg>';
    const b = browser({ model: civitai({ descriptionText: value }, { description: null }) });
    await b.save();
    const dir = b.root.get('demo.v1');
    const markdown = dir.text('model.md');
    assert.equal(dir.json('model.json').description.source, 'plainText');
    assert.ok(markdown.includes('\\# 这是正文'));
    assert.ok(markdown.includes('\\*\\*星号\\*\\* \\[点击\\]'));
    assert.ok(markdown.includes('&lt;svg'));
    assert.doesNotMatch(markdown, /<svg/);
    const deep = '<div>'.repeat(180) + '保留降级正文' + '</div>'.repeat(180);
    const bad = browser({ source: 'liblib', model: liblib({ description: deep }) });
    await bad.save();
    assert.match(bad.status(), /已降级为转义纯文本/);
    assert.equal(bad.root.get('浮光_测试版').json('model.json').description.source, 'plainText');
    assert.match(bad.root.get('浮光_测试版').text('model.md'), /保留降级正文/);
});

test('T07 API 缺介绍时，从已核对的折叠版本、模型正文取各一个，排除评论、按钮和重复副本', async () => {
    const b = browser({ model: civitai({}, { description: '' }), versionHtml: '<p>版本说明</p><button>Show less</button>',
        modelHtml: '<p>作者说明</p><p><a href="/guide">说明</a></p>' });
    await b.save();
    const dir = b.root.get('demo.v1');
    const md = dir.text('model.md');
    assert.equal(md, '# 样例模型\n\n## 关于此版本\n\n第一版\n\n版本说明\n\n## 模型介绍\n\n作者说明\n\n[说明](https://civitai.red/guide)\n');
    assert.deepEqual(dir.json('model.json').description, {
        modelHtml: '<p>作者说明</p><p><a href="/guide">说明</a></p>', versionHtml: '<p>版本说明</p>', markdownFile: 'model.md', source: 'dom'
    });
});

test('H-01 只记录可核对的权重推荐，按正文归属区分候选值和范围，不映射基础模型', async () => {
    const b = browser({ model: civitai({
        baseModel: 'Krea-2/lora', description: '<p>建议权重：0.5 至 0.9</p><p>V2 权重 0.1</p><p>步数 24, CFG 4.5, 焦距 35mm</p>',
        recommendedWeight: '0.4-0.6', publishedAt: '2026-08-05T08:30:00+08:00', updatedAt: '2026-08-07'
    }, { description: '<p>Recommended weight: 0.7.</p><p>模型介绍中说 50mm；CFG 6</p>' }) });
    await b.save();
    const model = b.root.get('demo.v1').json('model.json');
    assert.equal(model.baseModel, 'Krea-2/lora');
    assert.equal(model.recommendedWeight, null);
    assert.deepEqual(model.weightCandidates, [
        { value: 0.7, source: 'modelDescription', versionConfirmed: false },
        { min: 0.5, max: 0.9, source: 'versionDescription', versionConfirmed: true }
    ]);
    assert.equal(model.publishedAt, '2026-08-05T08:30:00+08:00');
    assert.equal(model.updatedAt, null);
    const second = browser({ model: civitai({ recommendedWeight: 0 }) });
    await second.save();
    assert.equal(second.root.get('demo.v1').json('model.json').recommendedWeight, 0);
});

test('H-01 过滤 CFG、提示词、焦距、其他版本、残缺范围和多值歧义', () => {
    const { unit } = browser({ unit: true });
    const text = [
        'CFG weight: 7', 'weight 1.5 (CFG)', '控制提示词权重 0.85', 'focal length weight 35mm',
        '旧版推荐权重 0.3', 'weight 0.3 for V2', 'recommended weight 0.8 / 1.0', 'LoRA weight: 0.7-',
        '权重 0.4，0.8', 'weight 0.5 to 0.3', 'weight: 80%', 'lightweight 5'
    ].join('\n');
    assert.equal(unit.weightCandidates({ version: { text } }).length, 0);
});

test('H-03 代码围栏内部空行和缩进原样保留', () => {
    const { unit } = browser({ unit: true });
    const code = 'const value = 1;\n\n\n    return value;';
    const part = unit.descriptionPart('<p>示例</p><pre><code>' + code + '</code></pre><p>结束</p>', 'api', base, assert.fail);
    assert.equal(part.markdown, '示例\n\n```\n' + code + '\n```\n\n结束');
});

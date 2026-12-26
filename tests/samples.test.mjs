import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { browser, civitai, liblib, image, trpc, names } from './browser.mjs';

// 此处只提供站点输入。输出从实际按钮保存的内存目录逐字节取回，使用测试时钟和固定的 UUID 序列。
const cases = [
    {
        source: 'civitai', folder: 'morning.mist.v1', select: 1,
        versionHtml: '<p><strong>用法</strong> <a href="/guide">指南</a></p><p>建议权重：0.6 至 0.8</p>',
        model: civitai({
            name: 'v1.0 Krea2', trainedWords: ['c2n0n', 'c2n0n'], baseModel: 'Krea2',
            files: [
                { id: 17, name: 'other.bin', primary: true },
                { id: 18, name: 'morning.mist.v1.safetensors', sizeBytes: 12345678, hashes: { AutoV2: 'A1B2C3D4E5' } }
            ],
            images: [image(101), image(102, { type: 'video', url: 'https://media.example.org/102.mp4' })],
            publishedAt: '2026-12-01T09:00:00+08:00', updatedAt: '2026-12-03T10:00:00+08:00'
        }, {
            name: '晨雾手记', creator: { username: 'sample-artist' }, tags: ['雾景', '自然光'],
            description: '<p>用于表现清晨的雾气、远山和低对比度光线。</p><ul><li>保留近景的树枝。</li><li>远景留白。</li></ul>'
        }),
        generation(id) {
            return trpc({ id, type: id === '101' ? 'image' : 'video', meta: id === '101' ? {
                prompt: '晨雾，山谷里的一座石桥\n远处的松树，柔和的逆光', negativePrompt: '过曝，文字',
                sampler: 'Euler', scheduler: 'normal', cfgScale: 0, steps: 24, Size: '960x640',
                seed: JSON.rawJSON('18446744073709551615'), model: '示例基础模型',
                resources: [{ modelVersionId: 12, type: 'LORA', name: '晨雾手记', weight: 0.7 }], clipSkip: 1
            } : { width: 1280, height: 720 } });
        }
    },
    {
        source: 'liblib', folder: '浮光_测试版',
        model: liblib({
            baseModel: 'Krea-2/lora', triggerWord: '触发词：浮光, river light，浮光', recommendedWeight: 0.65,
            description: '<p>本版适合<span style="color:#258">傍晚的水面</span>。</p><p><a href="/guide">查看使用说明</a></p>',
            imageGroup: { images: [
                { imageId: 'sample-a', imageUrl: 'https://media.example.org/ripples.png',
                    generateInfo: { prompt: '河面粼粼，晚霞倒影', negativePrompt: '文字', sampler: 'Euler', steps: 20,
                        cfgScale: 4.5, width: 768, height: 1024, seed: '9007199254740993', tiling: false } },
                { type: 'video', imageUrl: 'https://media.example.org/reflections.mp4',
                    generateInfo: { prompt: '细碎的光点缓缓飘散', fps: 24, frames: 96 } }
            ] }
        }, { description: '<p>水面反光练习。</p><blockquote>保留明暗交界处的细节。</blockquote>', tags: ['水面', '晚霞'] })
    }
];

for (const scenario of cases) {
    test('样例 ' + scenario.source + ' · 由生产入口生成三文件并逐字节核对', async () => {
        const b = browser(scenario);
        await b.save();
        assert.match(b.status(), /保存完整成功/);
        const dir = b.root.get(scenario.folder);
        const destination = new URL('../samples/' + scenario.source + '/', import.meta.url);
        if (process.argv.includes('--write')) await mkdir(destination, { recursive: true });
        for (const name of names) {
            const data = dir.get(name);
            const path = new URL(name, destination);
            if (process.argv.includes('--write')) await writeFile(path, data);
            assert.deepEqual(await readFile(path), data, name + ' 与当前生产输出不同');
        }
    });
}

import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
import assert from 'node:assert/strict';

const scriptName = process.env.HELPER_EDITION === 'classic' ? 'civitai_helper_last.js' : 'civitai_helper_pro_last.js';
const userscript = readFileSync(new URL('../' + scriptName, import.meta.url), 'utf8');
const notFound = () => new DOMException('absent', 'NotFoundError');
export const noPermission = () => new DOMException('denied', 'NotAllowedError');
export const names = ['model.md', 'example.json', 'model.json'];

// 只模拟本脚本用到的文件接口。写流 close 前，读者始终看到旧字节。
export class Directory {
    constructor(name = 'isolated', state = { allowed: true, events: [], id: 0 }) {
        this.name = name;
        this.state = state;
        this.entries = new Map();
    }
    event(op, name, data) {
        assert(!/[/\\]|\.\.\/|\.metadata\.json$/i.test(name), '脚本试图访问不允许的路径 ' + name);
        const event = { op, dir: this, name, data };
        this.state.events.push(event);
        if (!this.state.allowed) throw noPermission();
        this.state.hook?.(event);
    }
    key(name) { return name.toLowerCase(); }
    put(name, data) { this.entries.set(this.key(name), Buffer.from(data)); }
    get(name) { return this.entries.get(this.key(name)); }
    text(name) { return this.get(name)?.toString('utf8'); }
    json(name) { return JSON.parse(this.text(name)); }
    group() { return Object.fromEntries(names.map(name => [name, this.text(name)])); }
    temp() { return [...this.entries.keys()].filter(n => n.startsWith('.liblib-helper-v2.')); }
    async queryPermission() { return this.state.allowed ? 'granted' : 'denied'; }
    async requestPermission() { return this.queryPermission(); }
    async getDirectoryHandle(name, { create = false } = {}) {
        this.event('directory', name);
        if (!this.get(name) && create) this.entries.set(this.key(name), new Directory(name, this.state));
        const child = this.get(name);
        if (!child) throw notFound();
        if (!(child instanceof Directory)) throw new DOMException('file', 'TypeMismatchError');
        return child;
    }
    async getFileHandle(name, { create = false } = {}) {
        this.event(create ? 'create' : 'open', name);
        if (!this.get(name) && create) this.put(name, '');
        if (!this.get(name)) throw notFound();
        if (this.get(name) instanceof Directory) throw new DOMException('dir', 'TypeMismatchError');
        const dir = this;
        return {
            name,
            async getFile() {
                dir.event('read', name);
                const bytes = dir.get(name);
                return { size: bytes.length, async arrayBuffer() { return Uint8Array.from(bytes).buffer; } };
            },
            async createWritable() {
                dir.event('writable', name);
                const chunks = [];
                return {
                    async write(data) { dir.event('write', name); chunks.push(Buffer.from(data)); },
                    async close() {
                        const bytes = Buffer.concat(chunks);
                        dir.event('close', name, bytes);
                        dir.put(name, bytes);
                        dir.event('saved', name, bytes);
                    },
                    async abort() { dir.event('abort', name); }
                };
            }
        };
    }
    async removeEntry(name) {
        this.event('remove', name);
        if (!this.entries.delete(this.key(name))) throw notFound();
    }
}

export class Element {
    constructor(tag, config = {}) {
        Object.assign(this, {
            tag, textContent: '', innerHTML: '', style: { setProperty(k, v) { this[k] = v; } },
            dataset: {}, attributes: {}, children: [], listeners: {}
        }, config);
    }
    addEventListener(type, handler) { this.listeners[type] = handler; }
    appendChild(el) { this.children.push(el); el.parentElement = this; this.onAppend?.(el); }
    remove() { this.parentElement.children = this.parentElement.children.filter(el => el !== this); }
    getAttribute(key) { return this.attributes[key] ?? null; }
    setAttribute(key, value) { this.attributes[key] = value; }
    removeAttribute(key) { delete this.attributes[key]; }
    all() { return [this, ...this.children.flatMap(el => el.all())]; }
    querySelectorAll(selector) {
        if (selector === 'button, input, label') return this.all().filter(el => /^(button|input|label)$/.test(el.tag));
        return [];
    }
    querySelector(selector) {
        if (selector === 'input[name="objectOption"]:checked') return this.all().find(el => el.name === 'objectOption' && el.checked);
        if (selector === '[data-helper-drag-handle]') return this.all().find(el => el.dataset.helperDragHandle);
        if (selector === '[data-helper-reset-position]') return this.all().find(el => el.dataset.helperResetPosition);
        return null;
    }
    contains(el) { return this.all().includes(el); }
    closest() { return null; }
    getBoundingClientRect() { return { left: 40, top: 100, width: 240, height: 180, bottom: 280, right: 280 }; }
    click() {
        assert(!this.disabled && !this.hidden, '不能点击已禁用或隐藏的控件');
        return (this.onclick || this.listeners.click)({ target: this });
    }
}

export const image = (id, options = {}) => ({
    type: 'image', id, url: 'https://media.example.org/examples/' + id + '.jpeg', ...options
});
export const civitai = (version = {}, model = {}) => ({
    id: 1, name: '样例模型', type: 'LORA', description: '<p>模型正文</p>',
    modelVersions: [{ id: 12, name: '第一版', modelId: 1, trainedWords: ['c2n0n'], images: [],
        files: [{ id: 18, name: 'demo.v1.safetensors', primary: true, modelVersionId: 12 }], ...version }],
    ...model
});
export const liblib = (version = {}, model = {}) => ({
    code: 0, data: { name: '浮光', modelType: 5, uuid: 'model-abc', versions: [
        { uuid: 'version-xyz', name: '测试版', triggerWord: '浮光', imageGroup: { images: [] }, ...version }
    ], ...model }
});
export const response = (object, status = 200) => ({
    ok: status >= 200 && status < 300, status, async text() { return typeof object === 'string' ? object : JSON.stringify(object); }
});
export const trpc = value => response({ result: { data: { json: value } } });

export function browser(options = {}) {
    const source = options.source ?? 'civitai';
    const root = options.root ?? new Directory();
    const alerts = [], requests = [], media = [], logs = [], parameterIds = [];
    const body = new Element('body');
    const location = new URL(options.page || (source === 'liblib'
        ? 'https://www.liblib.ai/modelinfo/model-abc?versionUuid=version-xyz'
        : 'https://civitai.red/models/1/short-slug?modelVersionId=12'));
    const tab = new Element('div', { attributes: { 'data-node-key': options.tab || 'version-xyz' }, innerText: options.tabName || '测试版' });
    const heading = new Element('span', { textContent: 'About this version' });
    const button = new Element('button', { attributes: { 'aria-controls': 'collapsed-description' } });
    heading.closest = selector => selector.includes('aria-controls') ? button : null;
    const folded = new Element('div', { innerHTML: options.versionHtml || '' });
    const panel = new Element('div');
    panel.appendChild(folded);
    panel.querySelector = selector => selector.includes('mantine-Spoiler-content') ? folded : null;
    const model = new Element('div', { innerHTML: options.modelHtml || '' });
    const comment = new Element('div', { innerHTML: '<p>评论不应保存</p>', className: 'UserComments' });
    const nextData = options.next || { query: { uuid: 'model-abc' }, buildId: 'example-build', props: { webid: 'mock-webid' } };
    const document = {
        body, documentElement: new Element('html'), addEventListener() {}, createElementNS: (_, tag) => new Element(tag),
        createElement: tag => new Element(tag), createTextNode: textContent => new Element('#text', { textContent }),
        getElementById(id) {
            if (id === '__NEXT_DATA__') return { textContent: JSON.stringify(nextData) };
            if (id === 'collapsed-description') return panel;
            return body.all().find(el => el.id === id);
        },
        querySelector(selector) {
            if (selector === 'link[rel="canonical"]' && options.canonical) return new Element('link', { attributes: { href: options.canonical } });
            if (selector === 'meta[property="og:url"]' && options.ogUrl) return new Element('meta', { attributes: { content: options.ogUrl } });
            if (selector === '.ant-tabs-tab.ant-tabs-tab-active') return tab;
            if (selector.includes('ModelVersionDescription_desc')) return options.versionHtml ? folded : null;
            return null;
        },
        querySelectorAll(selector) {
            if (selector.includes('/api/download/models/')) return (options.links || []).map(href => new Element('a', { attributes: { href } }));
            if (selector.includes('mantine-Accordion-label')) return options.versionHtml ? [heading] : [];
            if (selector === '.mantine-Spoiler-content') return [comment, folded, model];
            if (selector === '[class*="ModelDescription_desc"]') return options.modelHtml ? [model] : [];
            return [];
        }
    };
    body.onAppend = el => {
        const form = el.children.find(node => node.tag === 'form');
        if (!form) return;
        const radios = form.all().filter(node => node.type === 'radio');
        options.onDialog?.(radios);
        if (options.select === 'cancel') return form.children.at(-1).click();
        if (options.select !== undefined) radios.forEach((radio, i) => { radio.checked = i === options.select; });
        form.listeners.submit({ preventDefault() {} });
    };
    const win = {
        location, innerWidth: 1280, innerHeight: 900, addEventListener() {},
        async showDirectoryPicker() {
            await options.onPicker?.({ location, model, folded, tab });
            return root;
        }
    };
    const fetch = async (url, init = {}) => {
        const u = new URL(url);
        requests.push({ u, init });
        if (init.mode === 'no-cors') return { url };
        if (u.pathname === '/api/www/log/acceptor/f') return response({});
        if (u.pathname.startsWith('/api/v1/models/') || u.pathname.startsWith('/api/www/model/getByUuid/')) {
            if (options.onModel) return options.onModel(u, init);
            return response(options.model ?? (source === 'liblib' ? liblib() : civitai()));
        }
        if (u.pathname === '/api/trpc/image.getGenerationData') {
            const id = u.searchParams.get('input').match(/"id":(\d+),/)[1];
            parameterIds.push(id);
            if (options.generation) return options.generation(id, init);
            return trpc({ id, meta: { prompt: 'prompt-' + id } });
        }
        throw Error('未模拟的请求');
    };
    const gm = args => {
        media.push(args);
        if (options.binary) return options.binary(args);
        queueMicrotask(() => {
            args.onprogress?.({ loaded: 2, total: 4 });
            args.onload({ status: 200, response: Uint8Array.of(1, 2, 3, 4).buffer, responseHeaders: 'content-length: 4' });
        });
        return { abort: () => args.onabort() };
    };
    const callbacks = [];
    const context = {
        document, window: win, navigator: options.navigator || {}, URL, DOMException, AbortController, TextEncoder, TextDecoder,
        localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
        console: { log: (...args) => logs.push(args), warn: (...args) => logs.push(args), error: (...args) => logs.push(args) },
        alert: message => alerts.push(message), fetch, GM_xmlhttpRequest: gm,
        MutationObserver: class { observe() {} },
        requestAnimationFrame(fn) { callbacks.push(fn); return callbacks.length; },
        cancelAnimationFrame(id) { callbacks[id - 1] = null; },
        setTimeout(fn, delay) { if (delay >= 600 && delay % 600 === 0) queueMicrotask(fn); },
        clearTimeout() {},
        crypto: { subtle: webcrypto.subtle, randomUUID() {
            const id = ++root.state.id + (source === 'liblib' ? 1000 : 0);
            return '00000000-0000-4000-8000-' + String(id).padStart(12, '0');
        } },
        Date: class extends Date {
            constructor(...args) { super(...(args.length ? args : ['2026-12-26T00:00:00.000Z'])); }
            static now() { return 1798243200000; }
        }
    };
    // 端到端测试直接运行原始 IIFE。只有纯函数的边界测试在内存中增加只读引用。
    options.beforeStart?.(context);
    const sourceCode = options.proScript || userscript;
    const script = options.unit ? sourceCode.replace(/\}\)\(\);\s*$/, 'globalThis.unit = { triggers, descriptionPart, validateGroup, parseResponse, generation, weightCandidates, validName, mediaId, identifier }; })();') : sourceCode;
    runInNewContext(script, context, { filename: options.proScript ? 'civitai_helper_pro_last.js' : scriptName });
    function frame() {
        const pending = callbacks.splice(0);
        for (const callback of pending) callback?.();
    }
    frame();
    const elements = body.all();
    const save = elements.find(el => el.dataset.helperAction === 'download-' + source);
    const retry = elements.find(el => el.textContent === '重试失败项');
    const cancel = elements.find(el => el.textContent === '取消保存');
    const compat = elements.find(el => el.type === 'checkbox' && !el.dataset.muteNotice);
    const report = elements.find(el => el.className === 'chp-log' || el.className === 'chp-report');
    const status = () => report
        ? (report.value || report.textContent).replace(/^\[[^\]]+\] /, '').split(/\n\[\d[^\]]*\] /)[0].trimEnd()
        : alerts.at(-1);
    assert(save && retry && cancel && compat, '面板必须包含全部操作');
    if (options.compat === false) compat.checked = false;
    return { root, alerts, requests, media, logs, parameterIds, save: () => save.click(), retry, cancel, compat,
        panel: elements.find(el => el.dataset.helperPanel), saveButton: save, frame,
        location, status, unit: context.unit, snapshot: { model, folded, tab } };
}

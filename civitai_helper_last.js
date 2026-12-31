// ==UserScript==
// @name         civitai|liblib助手-封面+模型信息
// @namespace    http://tampermonkey.net/
// @version      4.0.3.20261231
// @description  【已停止维护】保存 Civitai、Liblib 模型封面、示例与生成参数。推荐使用 Civitai Helper Pro，面板提供可关闭的安装提示。
// @author       kaiery
// @match        https://www.liblib.ai/modelinfo/*
// @match        https://www.liblib.art/modelinfo/*
// @match        https://civitai.com/models/*
// @match        https://civitai.red/models/*
// @grant        GM_xmlhttpRequest
// @connect      *
// @license      MIT License
// @downloadURL https://update.greasyfork.org/scripts/508360/liblib%7Ccivitai%E5%8A%A9%E6%89%8B-%E5%B0%81%E9%9D%A2%2B%E6%A8%A1%E5%9E%8B%E4%BF%A1%E6%81%AF.user.js
// @updateURL https://update.greasyfork.org/scripts/508360/liblib%7Ccivitai%E5%8A%A9%E6%89%8B-%E5%B0%81%E9%9D%A2%2B%E6%A8%A1%E5%9E%8B%E4%BF%A1%E6%81%AF.meta.js
// ==/UserScript==

(function () {
    'use strict';

    // 获取当前站点
    const currentSite = () => {
        if (window.location.hostname.includes('liblib')) {
            return 'liblib';
        } else if (window.location.hostname.includes('civitai')) {
            return 'civitai';
        } else {
            return 'unknown';
        }
    };

    // 保存过程只使用任务自己的页面快照和响应。对外只显示可控的错误说明。
    class SaveError extends Error {}
    function requireValue(condition, message) {
        if (!condition) throw new SaveError(message);
    }

    function checkCancelled(signal) {
        if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
    }

    function reason(error) {
        if (error instanceof SaveError) return error.message;
        return ({
            AbortError: '已取消',
            NotAllowedError: '写入权限丢失，请重新授权',
            SecurityError: '访问被拒绝，请重新授权',
            NotFoundError: '文件或目录不存在，请重新选择',
            TypeMismatchError: '同名文件与目录冲突，请改选目录',
            QuotaExceededError: '磁盘空间不足，释放空间后重试',
            SyntaxError: '响应或文件格式错误',
            NoModificationAllowedError: '文件正在使用，请稍后重试'
        })[error?.name] || '读取、网络或写入异常，请检查后重试';
    }

    const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const str = value => typeof value === 'string' && value.trim() ? value : null;
    const number = value => {
        if (typeof value === 'string' && /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(value.trim())) value = Number(value);
        return Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER ? value : null;
    };
    const integer = (value, min = 0) => {
        const n = number(value);
        return Number.isSafeInteger(n) && n >= min ? n : null;
    };
    const same = (a, b) => a === b || (
        a !== null && b !== null && typeof a === 'object' && typeof b === 'object' &&
        Array.isArray(a) === Array.isArray(b) && Object.keys(a).length === Object.keys(b).length &&
        Object.keys(a).every(key => Object.hasOwn(b, key) && same(a[key], b[key]))
    );
    const tokenPattern = /^[\w-]{1,160}$/;
    function identifier(value, warn, label = 'ID') {
        if (typeof value === 'number' && !Number.isSafeInteger(value)) {
            warn?.(label + ' 已丢失精度，留空');
            return null;
        }
        if (!['string', 'number', 'bigint'].includes(typeof value)) return null;
        const text = String(value).trim();
        return tokenPattern.test(text) ? text : null;
    }

    // 在 JSON.parse 之前识别完整字符串和数字词法单元。避免修改提示词里的引号、数字和转义。
    function parseResponse(text, warn) {
        const lossless = text.replace(/"(?:[^"\\]|\\.)*"(?:\s*:\s*(-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?))?/g,
            (field, numeric) => {
                if (numeric === undefined) return field;
                const key = JSON.parse(field.slice(0, field.lastIndexOf(':')));
                if (!/(?:id|uuid|seed)$/i.test(key)) return field;
                const prefix = field.slice(0, -numeric.length);
                if (!/^-?(?:0|[1-9]\d*)$/.test(numeric)) {
                    warn?.('ID 或 seed 格式无法核实，留空');
                    return prefix + 'null';
                }
                return prefix + '"' + numeric + '"';
            });
        return JSON.parse(lossless);
    }

    async function requestJson(url, options, job) {
        checkCancelled(job.signal);
        const response = await fetch(url, { ...options, signal: job.signal });
        requireValue(response.ok, 'HTTP ' + Number(response.status) + '，请稍后重试');
        return parseResponse(await response.text(), job.warn);
    }

    function checkRelation(value, expected, label) {
        if (value != null) requireValue(expected && identifier(value) === expected, label + '不符，已停止写入');
    }

    function timestamp(value) {
        if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/i.test(value)
            && Number.isFinite(Date.parse(value))) return value;
        return null;
    }

    function triggers(value) {
        const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,，\r\n]+/) : [];
        let empty = Array.isArray(value) ? !value.length : typeof value === 'string' && !value.trim();
        const words = new Set();
        for (const entry of items) {
            if (typeof entry !== 'string') continue;
            const word = entry.trim().replace(/^(?:触发词|trigger\s*words?|trained\s*words?)\s*[:：]\s*/i, '').trim();
            if (!word || /^(?:无|none|null|n\/a|-+)$/i.test(word)) continue;
            if (/^(?:none\s+required|(?:none\s*\/\s*)?无需触发词|不需要触发词|no trigger words? (?:needed|required))$/i.test(word)) {
                empty = true;
            } else {
                words.add(word);
            }
        }
        return { triggerWords: [...words], triggerStatus: words.size ? 'present' : empty ? 'empty' : 'unknown' };
    }

    // 来源名称不能充当路径。所有用户可见文件（包括回读和重试）都必须通过单文件名检查。
    function validName(name, withExtension = true) {
        return typeof name === 'string' && name.length > 0 && name.length <= 255 &&
            !/[<>:"/\\|?*\x00-\x1f\x7f]|[. ]$|^\s|^\.\.?$|\.metadata\.json$/i.test(name) &&
            !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(name) &&
            (!withExtension || /^.+\.[^.]+$/.test(name));
    }

    function safeStem(title) {
        const stem = sanitizeFilename(String(title || '').replace(/[/\\?%*:|"<>~]/g, '-')).slice(0, 210).trim().replace(/\.+$/, '');
        return validName(stem, false) ? stem : '_' + (stem || 'model');
    }

    const imageExtension = /^(?:jpe?g|png|gif|webp|avif|bmp|heic|jfif)$/i;
    function mediaFilename(url, type, imageId) {
        let last = '';
        try {
            last = decodeURIComponent(new URL(url).pathname.split('/').pop());
        } catch (_) {}
        const parts = splitFilename(last);
        const ext = type === 'video' ? (isVideoExt(parts.extension) ? parts.extension : 'mp4')
            : (imageExtension.test(parts.extension) ? parts.extension : 'jpg');
        const stem = validName(last, false) && !last.startsWith('.') && parts.name.length <= 210
            ? parts.name : imageId || 'media';
        const name = stem + '.' + ext;
        return validName(name) ? name : 'media.' + ext;
    }

    function normalizeUrl(value) {
        let url;
        try {
            url = new URL(String(value || '').trim().replace(/^`|`$/g, ''));
        } catch (_) {}
        requireValue(url && /^https?:$/.test(url.protocol) && !url.username && !url.password, '媒体地址无效');
        return url.href;
    }

    const secretKey = /^(?:access[_-]?key(?:id)?|awsaccesskeyid|api[_-]?key|.*token|auth(?:orization|[_-]?key)?|password|cookie|credential|.*secret|signature|sig|sign|expires?|policy|jwt|session(?:id)?|key-pair-id|x-(?:amz|goog|oss)-.+)$/i;
    function publicUrl(value, base) {
        if (!str(value) || /[\u0000-\u001f\u007f\\]/.test(value)) return null;
        try {
            const url = new URL(value.trim(), base);
            if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
            const params = decodeURIComponent(url.search + url.hash).split(/[?#&;]/);
            if (params.some(part => secretKey.test(part.split('=')[0]))) return null;
            return url.href;
        } catch (_) {
            return null;
        }
    }

    function displayText(value) {
        if (!str(value)) return null;
        return value.replace(/https?:\/\/[^\s"'<>]+/gi, url => publicUrl(url) ? url : '[临时地址已移除]')
            .replace(/\b(?:cookie|authorization)\s*[:=][^\r\n]*/gi, '[已移除]')
            .replace(/\b(?:(?:access[_-]?)?token|api[_-]?key|auth[_-]?key|password|signature|sessionid)\s*[:=]\s*[^\s,;]+/gi, '[已移除]');
    }

    // 处理文件名中的非法字符，避免 Windows 写文件失败
    function sanitizeFilename(name) {
        let out = String(name || '');
        out = out.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_');
        out = out.replace(/\s+/g, ' ').trim();
        out = out.replace(/[. ]+$/g, '');
        return out;
    }

    function getCivitaiImageUrlCandidates(url) {
        const urls = [];
        try {
            const cleanUrl = normalizeUrl(url);
            urls.push(cleanUrl);
            const u = new URL(cleanUrl);
            if (u.hostname === 'image.civitai.com' && u.pathname.includes('/original=true/')) {
                for (const width of ['width=1024', 'width=768', 'width=450']) {
                    const candidate = new URL(cleanUrl);
                    candidate.pathname = candidate.pathname.replace('/original=true/', `/${width}/`);
                    urls.push(candidate.toString());
                }
            }
        } catch (_) {
            urls.push(url);
        }
        return Array.from(new Set(urls));
    }

    function parseHeaderValue(responseHeaders, headerName) {
        const match = String(responseHeaders || '').match(new RegExp(`^\\s*${headerName}\\s*:\\s*([^\\r\\n;]+)`, 'im'));
        return match?.[1]?.trim() || '';
    }

    // 判断是否为视频扩展名（用于选择 Range 分片下载策略）
    function isVideoExt(ext) {
        return /^(mp4|webm|mov|m4v)$/i.test(String(ext || '').trim());
    }

    // 把按钮当作进度条：用背景渐变显示 0~100%，并在完成后恢复原样
    function createButtonProgressController(buttonEl) {
        if (!buttonEl) return null;
        const originalText = buttonEl.textContent || '';
        const originalStyle = buttonEl.getAttribute('style') || '';
        const originalDisabled = !!buttonEl.disabled;
        let targetPercent = 0;
        let targetText = originalText;
        let rafId = 0;

        const render = () => {
            rafId = 0;
            const pct = Math.max(0, Math.min(100, Math.round(Number(targetPercent) || 0)));
            const fill = '#4CAF50';
            const base = '#1E88E5';
            buttonEl.style.background = `linear-gradient(90deg, ${fill} ${pct}%, ${base} ${pct}%)`;
            buttonEl.textContent = `${targetText} ${pct}%`;
        };

        const scheduleRender = () => {
            if (rafId) return;
            rafId = requestAnimationFrame(render);
        };

        const api = {
            start() {
                buttonEl.disabled = true;
                api.setProgress(0, originalText);
            },
            setProgress(percent, text) {
                targetPercent = percent;
                if (typeof text === 'string' && text.length > 0) {
                    targetText = text;
                }
                scheduleRender();
            },
            reset() {
                if (rafId) cancelAnimationFrame(rafId);
                rafId = 0;
                if (originalStyle) buttonEl.setAttribute('style', originalStyle);
                else buttonEl.removeAttribute('style');
                buttonEl.textContent = originalText;
                buttonEl.disabled = originalDisabled;
            },
            resetAfter(ms) {
                const delay = Number(ms) || 0;
                if (delay <= 0) {
                    api.reset();
                    return;
                }
                setTimeout(() => api.reset(), delay);
            }
        };

        return api;
    }

    // 二进制请求保留 GM 进度、备用请求头和视频 Range。取消时中止请求和未提交的写流。
    function gmRequestArrayBuffer(url, options, headers = {}, omitReferer = false) {
        const { signal, referer, onProgress } = options;
        checkCancelled(signal);
        return new Promise((resolve, reject) => {
            let handle;
            const abort = () => {
                reject(new DOMException('已取消', 'AbortError'));
                handle?.abort?.();
            };
            signal.addEventListener('abort', abort, { once: true });
            const finish = fn => value => {
                signal.removeEventListener('abort', abort);
                fn(value);
            };
            const fail = finish(reject);
            handle = GM_xmlhttpRequest({
                method: 'GET', url, responseType: 'arraybuffer', timeout: 60000,
                headers: { Accept: '*/*', ...(!omitReferer && { Referer: referer }), ...headers },
                withCredentials: true, anonymous: false,
                onprogress: event => {
                    if (!headers.Range && event.total) onProgress(event.loaded / event.total);
                },
                onload: finish(resolve),
                onerror: () => fail(new SaveError('网络错误，可重试')),
                ontimeout: () => fail(new SaveError('请求超时，可重试')),
                onabort: () => fail(new DOMException('已取消', 'AbortError'))
            });
        });
    }

    function binaryBody(response, type) {
        requireValue(response.status === 200 || response.status === 206, 'HTTP ' + Number(response.status) + '，可重试');
        const contentType = parseHeaderValue(response.responseHeaders, 'content-type');
        requireValue(response.response?.byteLength > 0 && !/^(?:text\/|application\/(?:json|xml))/i.test(contentType) &&
            (!/^(?:image|video)\//i.test(contentType) || contentType.toLowerCase().startsWith(type + '/')),
            '媒体内容为空或返回格式异常，可重试');
        const length = integer(parseHeaderValue(response.responseHeaders, 'content-length'));
        if (length !== null && !parseHeaderValue(response.responseHeaders, 'content-encoding')) {
            requireValue(response.response.byteLength === length, '媒体长度不完整，可重试');
        }
        return new Uint8Array(response.response);
    }

    async function writeStream(file, write) {
        const stream = await file.createWritable();
        try {
            await write(stream);
            await stream.close();
        } catch (error) {
            try { await stream.abort(); } catch (_) {}
            throw error;
        }
    }

    async function gmDownloadToFile(url, file, options) {
        let response;
        try {
            response = await gmRequestArrayBuffer(url, options);
        } catch (_) {
            response = await gmRequestArrayBuffer(url, options, {}, true);
        }
        const bytes = binaryBody(response, options.type);
        requireValue(response.status === 200, '媒体返回分片，可重试');
        checkCancelled(options.signal);
        await writeStream(file, stream => stream.write(bytes));
    }

    async function gmDownloadRangeToFile(url, file, options) {
        const size = options.chunkSize || 4 * 1024 * 1024;
        await writeStream(file, async stream => {
            let total = Infinity;
            let offset = 0;
            while (offset < total) {
                const end = Math.min(total, offset + size) - 1;
                let bytes;
                for (let attempt = 1; ; attempt++) {
                    try {
                        const response = await gmRequestArrayBuffer(url, options, { Range: 'bytes=' + offset + '-' + end });
                        bytes = binaryBody(response, options.type);
                        if (response.status === 200) {
                            requireValue(!offset, '视频分片响应不连续');
                            total = bytes.byteLength;
                        } else {
                            const range = parseHeaderValue(response.responseHeaders, 'content-range').match(/^bytes (\d+)-(\d+)\/(\d+)$/i);
                            requireValue(range && Number(range[1]) === offset && Number(range[2]) === offset + bytes.byteLength - 1 &&
                                integer(range[3], offset + bytes.byteLength) && (total === Infinity || total === Number(range[3])),
                            '分片长度或位置异常，可重试');
                            total = Number(range[3]);
                        }
                        break;
                    } catch (error) {
                        checkCancelled(options.signal);
                        if (attempt >= (options.maxRetries || 3)) throw error;
                        await new Promise(resolve => setTimeout(resolve, 600 * attempt));
                    }
                }
                checkCancelled(options.signal);
                await stream.write(bytes);
                offset += bytes.byteLength;
                options.onProgress(offset / total);
            }
        });
    }

    async function downloadOne(url, type, file, options) {
        let target = normalizeUrl(url);
        if (/^(?:image\.civitai\.com|civitai\.red)$/i.test(new URL(target).hostname)) {
            try {
                const result = await fetch(target, { mode: 'no-cors', credentials: 'include', redirect: 'follow', signal: options.signal });
                if (result.url) target = normalizeUrl(result.url);
            } catch (_) {
                checkCancelled(options.signal);
            }
        }
        if (type === 'video') {
            await gmDownloadRangeToFile(target, file, options);
        } else {
            try {
                await gmDownloadToFile(target, file, options);
            } catch (error) {
                checkCancelled(options.signal);
                if (error?.name === 'NotAllowedError') throw error;
                await gmDownloadRangeToFile(target, file, { ...options, chunkSize: 1024 * 1024, maxRetries: 5 });
            }
        }
        requireValue((await file.getFile()).size > 0, '下载后未找到有效文件，可重试');
    }

    // 只处理字符串，不把站点片段交给活动 DOM、图片加载器或外部转换服务。
    const entities = {
        amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', colon: ':', sol: '/',
        ndash: '–', mdash: '—', hellip: '…', bull: '•', middot: '·', laquo: '«', raquo: '»',
        ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', copy: '©', reg: '®', times: '×'
    };
    function decodeHtml(text) {
        return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
            if (code[0] !== '#') return Object.hasOwn(entities, code) ? entities[code] : whole;
            const n = code[1].toLowerCase() === 'x' ? Number('0' + code.slice(1)) : Number(code.slice(1));
            return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '\ufffd';
        });
    }
    const escapeHtml = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    function escapeMarkdown(text) {
        return escapeHtml(text).replace(/[\\`*_{}\[\]|~]/g, '\\$&')
            .replace(/^(\s*)([#+=-]|\d+[.)])(?=\s|$)/gm, '$1\\$2');
    }

    function hexColor(color) {
        const value = color.trim().toLowerCase();
        const named = { red: '#ff0000', green: '#008000', blue: '#0000ff', black: '#000000',
            white: '#ffffff', yellow: '#ffff00', orange: '#ffa500', purple: '#800080', gray: '#808080', pink: '#ffc0cb' };
        if (Object.hasOwn(named, value)) return named[value];
        if (/^#[a-f0-9]{6}$/.test(value)) return value;
        if (/^#[a-f0-9]{3}$/.test(value)) return '#' + [...value.slice(1)].map(x => x + x).join('');
        const rgb = value.match(/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/);
        if (rgb && rgb.slice(1).every(n => Number(n) <= 255)) {
            return '#' + rgb.slice(1).map(n => Number(n).toString(16).padStart(2, '0')).join('');
        }
        return null;
    }

    function colorStyle(style) {
        const colors = {};
        for (const declaration of (style || '').split(';')) {
            const match = declaration.trim().match(/^(color|background-color)\s*:\s*(.+)$/i);
            const hex = match && hexColor(match[2]);
            if (hex) colors[match[1].toLowerCase()] = hex;
        }
        return Object.entries(colors).map(([key, value]) => key + ': ' + value).join('; ');
    }

    const blocks = /^(?:p|div|section|article|figure|figcaption|h[1-6]|li|ul|ol|pre|blockquote|table|tr|hr)$/;
    const voidTags = /^(?:br|hr|img|area|base|col|embed|input|link|meta|param|source|track|wbr)$/;
    const hiddenTags = /^(?:script|style|iframe|svg|math|template|object|noscript|form|button|select|textarea|nav|aside|audio|video)$/;
    const authorTags = /^(?:p|div|section|article|span|h[1-6]|strong|b|em|i|del|s|u|mark|ul|ol|li|blockquote|pre|code|a|br|hr|img|figure|figcaption|table|thead|tbody|tfoot|tr|td|th)$/;

    function readFragment(html, base) {
        const root = { tag: '', children: [] };
        const stack = [root];
        const tokens = /<!--[\s\S]*?(?:-->|$)|<\/?[a-zA-Z][\w:-]*(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+|</g;
        for (const [part] of html.matchAll(tokens)) {
            if (part.startsWith('<!--')) continue;
            const parent = stack.at(-1);
            const tagMatch = part.match(/^<(\/?)([a-z][\w:-]*)/i);
            if (!tagMatch) {
                if (!parent.skip) {
                    const value = decodeHtml(part);
                    parent.children.push({ text: displayText(value) ?? value });
                }
                continue;
            }
            const tag = tagMatch[2].toLowerCase();
            if (tagMatch[1]) {
                for (let i = stack.length - 1; i > 0; i--) {
                    if (stack[i].tag === tag) { stack.length = i; break; }
                }
                continue;
            }
            requireValue(stack.length < 128, '介绍层级过深');
            const attrs = Object.create(null);
            for (const match of part.matchAll(/\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/g)) {
                attrs[match[1].toLowerCase()] = decodeHtml(match[2] ?? match[3] ?? match[4]);
            }
            const skip = parent.skip || hiddenTags.test(tag) || attrs.role === 'button' ||
                /(?:comment|review|recommendation|related-model|spoiler-control|show-more)/i.test([attrs.class, attrs.id, attrs['data-testid']].join(' '));
            const node = { tag, skip, children: [] };
            if (!skip) {
                const rawUrl = tag === 'a' ? attrs.href : tag === 'img' ? attrs.src : null;
                node.url = publicUrl(rawUrl, base);
                node.originalUrl = node.url ? rawUrl : null;
                node.style = colorStyle(attrs.style);
                node.alt = tag === 'img' ? displayText(attrs.alt || attrs.title) : null;
                parent.children.push(node);
            }
            if (!voidTags.test(tag) && !/\/>$/.test(part)) stack.push(node);
        }
        return root;
    }

    // JSON 内保留惰性的作者片段。只序列化白名单属性，Markdown 单独生成。
    function fragmentHtml(node) {
        if (node.text !== undefined) return escapeHtml(node.text);
        const { tag, style, originalUrl, alt } = node;
        const body = node.children.map(fragmentHtml).join('');
        if (!authorTags.test(tag)) return body;
        const attr = (key, val) => val ? ' ' + key + '="' + escapeHtml(val).replace(/"/g, '&quot;') + '"' : '';
        const start = '<' + tag + attr(tag === 'img' ? 'src' : 'href', originalUrl) + attr('alt', alt) + attr('style', style) + '>';
        return voidTags.test(tag) ? start : start + body + '</' + tag + '>';
    }

    function fragmentText(node) {
        if (node.text !== undefined) return node.text;
        if (node.tag === 'img') return node.alt || '';
        if (node.tag === 'br') return '\n';
        return node.children.map(fragmentText).join('') + (blocks.test(node.tag) ? '\n' : /^(?:td|th)$/.test(node.tag) ? '\t' : '');
    }

    function markdownTable(node) {
        const rows = [];
        const visit = element => {
            if (element.tag === 'tr') {
                const cells = element.children.filter(child => /^(td|th)$/.test(child.tag))
                    .map(cell => markdownNode(cell).trim().replace(/\s*\n+\s*/g, ' '));
                if (cells.length) rows.push(cells);
            } else element.children?.forEach(visit);
        };
        visit(node);
        if (!rows.length) return '';
        const width = Math.max(...rows.map(row => row.length));
        rows.splice(1, 0, Array(width).fill('---'));
        return '\n\n' + rows.map(row => '| ' + row.concat(Array(width - row.length).fill('')).join(' | ') + ' |').join('\n') + '\n\n';
    }

    function markdownNode(node) {
        if (node.text !== undefined) return escapeMarkdown(node.text.replace(/[\s\u00a0]+/g, ' '));
        const { tag, url, style, children } = node;
        if (tag === 'pre' || tag === 'code') {
            const code = children.map(fragmentText).join('');
            const ticks = Math.max(...(code.match(/`+/g) || ['']).map(x => x.length)) + 1;
            const fence = '`'.repeat(Math.max(tag === 'pre' ? 3 : 1, ticks));
            if (tag === 'pre') return '\n\n' + fence + '\n' + code.replace(/\n$/, '') + '\n' + fence + '\n\n';
            const pad = /^`|`$/.test(code) ? ' ' : '';
            return fence + pad + code + pad + fence;
        }
        if (tag === 'table') return markdownTable(node);
        if (tag === 'ul' || tag === 'ol') {
            const items = children.filter(child => child.tag === 'li');
            return '\n\n' + items.map((li, i) => {
                const marker = tag === 'ul' ? '- ' : (i + 1) + '. ';
                return marker + markdownNode(li).trim().replace(/\n{2,}/g, '\n').replace(/\n/g, '\n' + ' '.repeat(marker.length));
            }).join('\n') + '\n\n';
        }
        if (tag === 'br') return '  \n';
        if (tag === 'hr') return '\n\n---\n\n';
        let body = children.map(markdownNode).join('');
        if (tag === 'img') body = escapeMarkdown(node.alt || '图片');
        if (!body.trim()) return body;
        if (tag === 'a' || tag === 'img') {
            const target = url?.replace(/[()<>\\]/g, c => '%' + c.charCodeAt(0).toString(16));
            if (target) body = '[' + body.trim() + '](' + target + ')';
        }
        if (tag === 'strong' || tag === 'b') body = '**' + body.trim() + '**';
        if (tag === 'em' || tag === 'i') body = '*' + body.trim() + '*';
        if (tag === 's' || tag === 'del') body = '~~' + body.trim() + '~~';
        if (style) body = '<span style="' + style + '">' + body + '</span>';
        if (/^h[1-6]$/.test(tag)) body = '#'.repeat(Math.min(6, Number(tag[1]) + 2)) + ' ' + body.trim();
        if (tag === 'blockquote') body = body.trim().replace(/^/gm, '> ');
        return blocks.test(tag) ? '\n\n' + body.trim() + '\n\n' : body;
    }

    function descriptionPart(raw, source, base, warn) {
        if (!str(raw)) return { html: null, markdown: '', text: '', source: 'none' };
        if (source !== 'plainText' && /<\/?[a-z][\w-]*(?:\s[^>]*|\/?)>/i.test(raw)) {
            try {
                const tree = readFragment(raw, base);
                const text = fragmentText(tree).trim().replace(/\n{3,}/g, '\n\n');
                // 合并块元素之间的空行，同时原样保留代码围栏内部的缩进和空行。
                const markdown = markdownNode(tree).trim().replace(/^(`{3,})\n[\s\S]*?^\1$|\n{3,}/gm,
                    (match, fence) => fence ? match : '\n\n');
                if (markdown) return { html: fragmentHtml(tree), markdown, text, source };
                return descriptionPart('', 'none', base, warn);
            } catch (_) {
                warn('介绍转换异常，已降级为转义纯文本');
                raw = raw.replace(/<(script|style|form|button)\b[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<[^>]*>/g, '');
            }
        }
        const text = displayText(raw)?.trim() || '';
        return { html: null, text, markdown: escapeMarkdown(text), source: text ? 'plainText' : 'none' };
    }

    const heading = title => escapeMarkdown(title || '').replace(/[\r\n]+/g, ' ');
    function modelMarkdown(common, parts) {
        const lines = ['# ' + heading(common.modelName)];
        if (common.modelVersionName || parts.version.markdown) {
            lines.push('## 关于此版本', heading(common.modelVersionName), parts.version.markdown);
        }
        if (parts.model.markdown) lines.push('## 模型介绍', parts.model.markdown);
        return lines.filter(Boolean).join('\n\n') + '\n';
    }

    function weightCandidates(parts) {
        const results = [];
        for (const [key, part] of Object.entries(parts)) {
            const pattern = /(?:推荐|建议|使用|参考)?(?:LoRA\s*)?权重(?:建议|推荐)?|\b(?:recommended\s+|suggested\s+)?(?:lora\s+)?weight\b/gi;
            for (const clause of part.text.split(/[\n。！？;；]/)) {
                if (/(?:其他版本|旧版|新版|版本\s*\d|(?:version|v)\s*\d|other versions?)/i.test(clause)) continue;
                for (const match of clause.matchAll(pattern)) {
                    const left = clause.slice(0, match.index);
                    if (/(?:cfg(?:\s*scale)?|guidance|steps?|步数|焦距|镜头|focal\s*length|controlnet|prompt|提示词|采样|seed)\s*[:：=-]?\s*$/i.test(left)) continue;
                    const tail = clause.slice(match.index + match[0].length);
                    const values = tail.match(/^\s*(?:[:：=为]|is\b|use\b)?\s*(-?(?:\d+(?:\.\d+)?|\.\d+))(?:\s*(?:~|～|-|–|—|至|到|to)\s*(-?(?:\d+(?:\.\d+)?|\.\d+)))?/i);
                    if (!values || /^\s*(?:%|％|mm\b|毫米|步|steps?\b|[(（]?\s*cfg\b|\/|\d|[~～\-–—至到]|to\b|[.,，]\s*\d|[a-z]\d)/i.test(tail.slice(values[0].length))) continue;
                    const first = number(values[1]);
                    const second = number(values[2]);
                    if (first === null || (values[2] && (second === null || second < first))) continue;
                    results.push({ ...(second === null ? { value: first } : { min: first, max: second }),
                        source: key + 'Description', versionConfirmed: key === 'version' });
                }
            }
        }
        return results;
    }

    // 页面信息在打开目录选择器之前一次读取，后续请求和重试不再查询当前 DOM。
    function authorBody(element) {
        if (!element) return null;
        const body = element.querySelector('[class*="RenderHtml_htmlRenderer"]') ||
            element.querySelector('.mantine-Spoiler-content') || element;
        return str(body.innerHTML) || str(body.textContent);
    }

    function civitaiDescriptions() {
        const heading = Array.from(document.querySelectorAll('p, span, div, h2, h3, h4, [role="heading"], .mantine-Accordion-label'))
            .find(el => /^(?:about this version|关于此版本)$/i.test(getTextContentNormalized(el)) &&
                !el.closest('[class*="comment" i], [class*="review" i], [class*="recommend" i]'));
        const control = heading?.closest('button[aria-controls]');
        const versionScope = (control && document.getElementById(control.getAttribute('aria-controls'))) ||
            heading?.closest('.mantine-Accordion-item')?.querySelector('.mantine-Accordion-panel') ||
            heading?.closest('[data-with-border="true"]');
        const header = heading?.closest('[data-first-section="true"]') || heading;
        const version = versionScope?.querySelector('.mantine-Spoiler-content, [class*="RenderHtml_htmlRenderer"], .mantine-Accordion-content') ||
            versionScope?.querySelector('[data-last-section="true"]') || (versionScope && !versionScope.contains(heading)
                ? versionScope : versionScope?.contains(header?.nextElementSibling) ? header.nextElementSibling : null);
        const bodies = Array.from(document.querySelectorAll('.mantine-Spoiler-content')).filter(element =>
            !versionScope?.contains(element) && !element.closest('.mantine-Accordion-panel') && !isCivitaiNonModelDescriptionSpoiler(element));
        const main = bodies.filter(element => element.closest('[class*="ModelVersionDetails_mainSection"]'));
        const candidates = [...new Set((main.length ? main : bodies).map(authorBody).filter(Boolean))];
        return { model: candidates.length === 1 ? candidates[0] : null, version: authorBody(version) };
    }

    const isCivitaiOrigin = url => url.protocol === 'https:' && /^(?:civitai\.com|civitai\.red)$/.test(url.host);

    function getCivitaiIdsFromPage(url) {
        const modelId = url.pathname.match(/^\/models\/(\d+)(?:\/|$)/)?.[1];
        requireValue(modelId && isCivitaiOrigin(url), '无法确认当前模型');
        const hints = new Set();
        let hasDownload = false;
        for (const link of document.querySelectorAll('a[href*="/api/download/models/"], a[href*="/reviews?"]')) {
            const href = link.getAttribute('href');
            if (!href || link.closest('[class*="recommend" i], [class*="comment" i], [class*="RenderHtml_htmlRenderer"], [hidden], [aria-hidden="true"]')) continue;
            const target = new URL(href, url);
            if (target.origin !== url.origin) continue;
            const download = target.pathname.match(/^\/api\/download\/models\/(\d+)\/?$/);
            if (download) {
                hints.add(download[1]);
                hasDownload = true;
            }
            if (target.pathname === '/models/' + modelId + '/reviews' && target.searchParams.has('modelVersionId')) {
                hints.add(target.searchParams.get('modelVersionId'));
            }
        }
        // 切换版本时地址栏可能滞后。下载入口仍须唯一、与评论链接一致，并通过后续 API 和文件归属校验。
        if (!hasDownload) {
            for (const value of url.searchParams.getAll('modelVersionId')) hints.add(value);
        }
        if (!hints.size) {
            const codes = Array.from(document.querySelectorAll('.mantine-Code-root'), getTextContentNormalized)
                .filter(value => /^\d+$/.test(value));
            if (codes.length === 2 && codes[0] === modelId) hints.add(codes[1]);
        }
        requireValue(hints.size <= 1 && [...hints].every(value => /^\d+$/.test(value)),
            '页面版本标识不符，请等待版本切换完成后重试');
        return { modelId, version: [...hints][0] || null };
    }

    function snapshotCivitaiModelPath(url, modelId) {
        // 只取已核对的路径。规范地址可能指向另一镜像，不能将其域名、版本号或签名带入任务。
        function modelPath(value) {
            if (!value) return null;
            try {
                const candidate = new URL(value, url.origin);
                if (!isCivitaiOrigin(candidate) || candidate.username || candidate.password) return null;
                const match = candidate.pathname.match(/^\/models\/(\d+)\/([^/]+)\/?$/);
                if (!match || match[1] !== modelId) return null;
                // 解码只用于检查，返回原 pathname，保留已有百分号编码及尾斜杠。
                const slug = decodeURIComponent(match[2]);
                if (!slug.trim() || /^reviews$/i.test(slug) || /[/\\\x00-\x1f\x7f]/.test(slug)) return null;
                if (slug.split(/[?#&;]/).some(part => part.includes('=') && secretKey.test(part.split('=')[0]))) return null;
                return candidate.pathname;
            } catch (_) {
                return null;
            }
        }
        return modelPath(url.pathname) ||
            modelPath(document.querySelector('link[rel="canonical"]')?.getAttribute('href')) ||
            modelPath(document.querySelector('meta[property="og:url"]')?.getAttribute('content')) ||
            '/models/' + modelId + '/';
    }

    function snapshotPage(source, warn) {
        const url = new URL(window.location.href);
        requireValue(url.protocol === 'https:', '来源页面无效');
        if (source === 'civitai') {
            const ids = getCivitaiIdsFromPage(url);
            return {
                source, origin: url.origin, base: url.origin + url.pathname, ...ids,
                modelPath: snapshotCivitaiModelPath(url, ids.modelId), dom: civitaiDescriptions()
            };
        }
        const tab = document.querySelector('.ant-tabs-tab.ant-tabs-tab-active');
        const next = parseResponse(document.getElementById('__NEXT_DATA__')?.textContent || '{}', warn);
        const uuid = identifier(next.query?.uuid, warn);
        const version = identifier(tab?.getAttribute('data-node-key'), warn);
        requireValue(/^www\.liblib\.(art|ai)$/.test(url.hostname) && uuid && url.pathname.split('/')[2] === uuid &&
            url.pathname.startsWith('/modelinfo/'), 'Liblib 页面模型 UUID 不符');
        requireValue(version, '无法确认当前激活的 Liblib 版本');
        const scopes = Array.from(document.querySelectorAll('[class*="ModelDescription_desc"]')).filter(el =>
            !el.closest('.ant-tabs-tabpane-hidden, [class*="comment" i], [class*="recommend" i]'));
        const modelBodies = [...new Set(scopes.filter(el => !el.closest('.ant-tabs-tabpane')).map(authorBody).filter(Boolean))];
        const versionBody = document.querySelector('.ant-tabs-tabpane-active [class*="ModelDescription_desc"], [class*="ModelVersionDescription_desc"]');
        return {
            source, origin: url.origin, base: url.origin + url.pathname, uuid, version,
            tabName: str(tab.innerText) || str(tab.textContent),
            versionParams: [...url.searchParams].filter(([key]) => /^(?:modelVersionId|versionId|versionUuid|modelVersionUuid)$/.test(key)),
            buildId: identifier(next.buildId, warn), webid: identifier(next.props?.webid, warn),
            dom: { model: modelBodies.length === 1 ? modelBodies[0] : null, version: authorBody(versionBody) }
        };
    }

    async function loadCivitai(page, job) {
        const model = await requestJson(page.origin + '/api/v1/models/' + page.modelId, { method: 'GET' }, job);
        requireValue(identifier(model?.id, job.warn) === page.modelId, 'Civitai 响应模型 ID 不符');
        const versions = Array.isArray(model.modelVersions) ? model.modelVersions : [];
        const matches = versions.filter(ver => ver && (page.version ? identifier(ver.id) === page.version : versions.length === 1));
        requireValue(matches.length === 1 && /^\d+$/.test(identifier(matches[0].id, job.warn)), 'Civitai 版本不符或无法唯一确认');
        const ver = matches[0];
        const versionId = identifier(ver.id);
        checkRelation(ver.modelId, page.modelId, '版本所属模型');
        checkRelation(ver.modelVersionId, versionId, '模型版本');
        requireValue(ver.files == null || Array.isArray(ver.files), '模型文件列表格式异常');
        const files = ver.files || [];
        requireValue(files.every(isObject), '模型文件信息不完整');
        const file = files.length > 1 ? await showObjectSelectionDialog(files, job.signal, model.name, ver.name) : files[0] || null;
        if (files.length && !file) throw new DOMException('已取消选择文件', 'AbortError');
        checkRelation(file?.modelId, page.modelId, '文件所属模型');
        checkRelation(file?.modelVersionId, versionId, '文件所属版本');
        if (file) {
            requireValue(validName(file.name), '所选模型文件名非法，已停止写入');
            if (files.some(other => other !== file && other.name === file.name)) {
                const id = identifier(file.id, job.warn, '文件 ID');
                requireValue(id && files.filter(item => identifier(item.id) === id).length === 1, '同名文件无法消歧，请改选文件');
            }
        }
        const modelUrl = new URL(page.modelPath, page.origin);
        modelUrl.searchParams.set('modelVersionId', versionId);
        return {
            model, ver, file, modelFile: file?.name ?? null, modelId: page.modelId, versionId,
            modelUrl: modelUrl.href,
            images: ver.images, extra: {}
        };
    }

    async function loadLiblib(page, job) {
        const api = 'https://www.liblib.art/api/www/';
        const post = () => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ timestamp: Date.now() }), signal: job.signal });
        try {
            await fetch(api + 'log/acceptor/f?timestamp=' + Date.now(), post());
        } catch (_) {
            checkCancelled(job.signal);
        }
        const result = await requestJson(api + 'model/getByUuid/' + page.uuid + '?timestamp=' + Date.now(), post(), job);
        const model = result?.data;
        requireValue(result?.code === 0 && Array.isArray(model?.versions), 'Liblib 模型接口异常，请稍后重试');
        checkRelation(model.uuid, page.uuid, '模型 UUID');
        checkRelation(model.modelUuid, page.uuid, '模型 UUID');
        const modelId = identifier(model.id, job.warn, '模型 ID') || page.uuid;
        const matches = model.versions.filter(ver => ver && [ver.id, ver.versionId, ver.modelVersionId, ver.uuid, ver.versionUuid, ver.modelVersionUuid]
            .some(id => identifier(id) === page.version));
        requireValue(matches.length === 1, 'Liblib 当前版本与响应不符');
        const ver = matches[0];
        const versionUuid = identifier(ver.uuid ?? ver.versionUuid ?? ver.modelVersionUuid, job.warn, '版本 UUID');
        const versionId = identifier(ver.id ?? ver.versionId ?? ver.modelVersionId, job.warn, '版本 ID') || versionUuid;
        requireValue(versionId, '无法确认 Liblib 版本身份');
        checkRelation(ver.versionId, versionId, '版本 ID');
        checkRelation(ver.modelVersionId, versionId, '模型版本 ID');
        checkRelation(ver.modelId, modelId, '版本所属模型');
        checkRelation(ver.modelUuid, page.uuid, '版本所属 UUID');
        for (const [key, value] of page.versionParams) {
            checkRelation(value, key.endsWith('Uuid') ? versionUuid : versionId, '页面版本标识');
        }
        checkRelation(ver.versionUuid, versionUuid, '版本 UUID');
        checkRelation(ver.modelVersionUuid, versionUuid, '版本 UUID');
        const file = isObject(ver.file) ? ver.file : { name: ver.fileName, id: ver.fileId, fileSize: ver.fileSize, hashes: ver.hashes };
        checkRelation(file.modelId, modelId, '文件所属模型');
        checkRelation(file.modelVersionId, versionId, '文件所属版本');
        return {
            model, ver, file, modelFile: null, modelId, versionId,
            modelUrl: page.base + '?' + (page.versionParams.length ? page.versionParams.map(pair => pair.join('=')).join('&') :
                versionUuid ? 'versionUuid=' + versionUuid : 'modelVersionId=' + versionId),
            images: ver.imageGroup?.images,
            extra: { uuid: page.uuid, versionUuid, buildId: page.buildId, webid: page.webid }
        };
    }

    const modelTypes = { 1: 'CheckPoint', 2: 'embedding', 3: 'HYPERNETWORK', 4: 'AESTHETIC GRADIENT', 5: 'Lora', 6: 'LyCORIS', 9: 'WILDCARDS' };
    function hashesOf(hashes) {
        if (!isObject(hashes)) return {};
        return Object.fromEntries(Object.entries(hashes).filter(([key, value]) =>
            /^[\w-]+$/.test(key) && !secretKey.test(key) && typeof value === 'string' && /^[a-zA-Z0-9+/_=-]+$/.test(value)));
    }

    function collectTarget(page, data, job) {
        const { model, ver, file, modelId, versionId, modelFile, modelUrl, images, extra } = data;
        const civitai = page.source === 'civitai';
        const modelName = displayText(model.name);
        const modelVersionName = displayText(ver.name) || displayText(ver.versionName) || displayText(page.tabName);
        requireValue(modelName, '缺少模型标题，无法核对目标');
        const title = safeStem(modelName);
        // Liblib 历来按激活选项卡的显示名建目录，JSON 则优先保留已核对的版本对象原名。
        const versionLabel = (!civitai && displayText(page.tabName)) || modelVersionName || versionId;
        const directory = modelFile ? splitFilename(modelFile).name.trimEnd() : safeStem(title + '_' + versionLabel);
        requireValue(validName(directory, false) && directory.length < 245, '模型目录名非法，请改选文件');
        const sourceFile = validName(file?.name) ? file.name : null;
        if (file?.name && !sourceFile) job.warn('原始文件名非法，已忽略');
        const fileId = identifier(file?.id, job.warn, '文件 ID');
        if (fileId) extra.fileId = fileId;
        const type = model.modelType;
        const account = model.creator || model.author || model.user || {};
        const name = displayText(account.username || account.name || account.nickName || model.authorName || str(account));
        const url = publicUrl(account.url, page.base) || (civitai && str(account.username)
            ? page.origin + '/user/' + encodeURIComponent(account.username) : null);
        const tags = Array.isArray(model.tags) ? model.tags.map(t => displayText(t?.name || t)).filter(Boolean) : [];
        const words = triggers(civitai ? ver.trainedWords : ver.triggerWord);
        function getPart(item, key) {
            const html = str(item.descriptionHtml) || str(item.description) || str(item[key + 'Description']) || str(item.intro);
            const plain = str(item.descriptionText);
            const fromApi = descriptionPart(html || plain, html ? 'api' : 'plainText', page.base, job.warn);
            return fromApi.markdown ? fromApi : descriptionPart(page.dom[key], 'dom', page.base, job.warn);
        }
        const parts = { model: getPart(model, 'model'), version: getPart(ver, 'version') };
        if (!Array.isArray(images)) job.warn('未取得媒体列表，可重新采集');
        const fileSize = integer(file?.sizeBytes) ?? integer(file?.fileSize) ??
            (number(file?.sizeKB) !== null ? integer(number(file.sizeKB) * 1024) : null);
        const common = {
            source: page.source, modelId, modelVersionId: versionId, modelName, modelVersionName, modelFile, ...words
        };
        const details = {
            sourceFile, modelType: Object.hasOwn(modelTypes, type) ? modelTypes[type] : str(model.type) || str(type),
            baseModel: str(ver.baseModel) || str(ver.baseModelName) || str(model.baseModel),
            modelUrl, author: { name, url }, tags,
            recommendedWeight: number(ver.recommendedWeight), fileSize, hashes: hashesOf(file?.hashes),
            publishedAt: timestamp(ver.publishedAt) || timestamp(model.publishedAt),
            updatedAt: timestamp(ver.updatedAt) || timestamp(model.updatedAt),
            sourceExtra: Object.fromEntries(Object.entries(extra).filter(([, value]) => value !== null))
        };
        return {
            common, details, parts, directory, title, origin: page.origin, base: page.base,
            rows: buildMediaRecords(Array.isArray(images) ? images : [], common, job.warn)
        };
    }

    // 每个异步请求闭包持有自己的媒体记录。文件名、返回次序及列表长度都不参与匹配。
    function mediaId(item, source, url, warn) {
        const explicit = item.imageId ?? item.id ?? item.imageUuid ?? item.uuid;
        if (explicit != null) return identifier(explicit, warn, '媒体 ID');
        if (source !== 'civitai') return null;
        try {
            const u = new URL(url);
            // 只信任 Civitai 图片 CDN 的变换路径，不取时间戳、冲突后缀或任意主机的数字文件名。
            if (u.hostname === 'image.civitai.com' && /\/(?:original=true|width=\d+)(?:,[^/]+)?\//i.test(u.pathname)) {
                const id = u.pathname.match(/\/([1-9]\d*)\.(?:jpe?g|png|webp|gif|avif|mp4|webm)$/i)?.[1];
                if (id && !/^(?:1|2)\d{9}(?:\d{3})?$/.test(id)) return id;
            }
        } catch (_) {}
        return null;
    }

    function blankGeneration(width = null, height = null) {
        return { generationStatus: 'unverified', prompt: null, negativePrompt: null, sampler: null, scheduler: null,
            cfgScale: null, steps: null, width, height, seed: null, model: null, resources: [], extra: {} };
    }

    function buildMediaRecords(images, common, warn) {
        const seen = new Map();
        const rows = [];
        for (const item of images) {
            if (!isObject(item)) { warn('忽略无效媒体对象'); continue; }
            if (common.source === 'civitai' && item.type && !['image', 'video'].includes(item.type)) continue;
            checkRelation(item.modelId, common.modelId, '媒体所属模型');
            checkRelation(item.modelVersionId, common.modelVersionId, '媒体所属版本');
            let url = null;
            try { url = normalizeUrl(common.source === 'civitai' ? item.url : item.videoUrl || item.imageUrl); } catch (_) {}
            const imageId = mediaId(item, common.source, url, warn);
            const type = item.type === 'video' || (common.source === 'liblib' && item.videoUrl) || isVideoExt(splitFilename(url && new URL(url).pathname).extension)
                ? 'video' : 'image';
            const key = imageId ?? item;
            if (seen.has(key)) {
                const existing = seen.get(key);
                requireValue(existing.record.type === type, '同一媒体 ID 的类型不一致');
                if (!existing.url) existing.url = url;
                const field = common.source === 'civitai' ? 'meta' : 'generateInfo';
                if (existing.item[field] == null && item[field] != null) existing.item = item;
                continue;
            }
            const record = { imageId, fileName: null, type, isCover: false, mediaStatus: 'missing',
                ...blankGeneration(integer(item.width, 1), integer(item.height, 1)) };
            const row = { item, url, record, queried: false, problem: null };
            rows.push(row);
            seen.set(key, row);
        }
        const cover = rows.find(row => row.url);
        if (cover) cover.record.isCover = true;
        return rows;
    }

    const resourceKeys = ['id', 'modelId', 'modelVersionId', 'versionId', 'uuid', 'type', 'name', 'modelName', 'modelVersionName',
        'versionName', 'baseModel', 'hash', 'weight', 'strength', 'trainedWordsCount'];
    const extraKeys = ['clipSkip', 'Clip skip', 'denoisingStrength', 'Denoising strength', 'denoise', 'hiresSteps', 'hiresUpscale',
        'hiresSampler', 'upscaler', 'hiresFix', 'VAE', 'vae', 'modelHash', 'Model hash', 'variationSeed', 'eta', 'fps', 'frames',
        'duration', 'guidance', 'guidanceScale', 'batchSize', 'aspectRatio', 'tiling', 'noiseSeed', 'seedResizeFrom'];
    function displayFields(data, keys, warn) {
        const out = {};
        for (const key of keys) {
            const value = data?.[key];
            if (value == null) continue;
            const clean = /(?:id|seed)$/i.test(key) ? identifier(value, warn, key) :
                typeof value === 'boolean' ? value : typeof value === 'number' ? number(value) : displayText(value);
            if (clean !== null) out[key] = clean;
        }
        return out;
    }

    function hasGeneration(fields) {
        return ['prompt', 'negativePrompt', 'sampler', 'scheduler', 'cfgScale', 'steps', 'seed', 'model'].some(k => fields[k] !== null) ||
            fields.resources.length > 0 || Object.keys(fields.extra).length > 0;
    }

    function generation(meta, outer, record, warn) {
        requireValue(meta == null || isObject(meta), '生成参数格式错误，可重试');
        const info = meta || {};
        const size = String(info.Size ?? info.size ?? '').match(/^\s*(\d+)\s*[x×X*]\s*(\d+)\s*$/);
        const resources = info.resources ?? info.civitaiResources ?? outer?.resources;
        const fields = {
            prompt: displayText(info.prompt ?? info.positivePrompt),
            negativePrompt: displayText(info.negativePrompt ?? info.negative_prompt),
            sampler: displayText(info.sampler ?? info.samplerName),
            scheduler: displayText(info.scheduler),
            cfgScale: number(info.cfgScale ?? info.cfg ?? info['CFG scale']),
            steps: integer(info.steps),
            width: integer(info.width ?? size?.[1] ?? outer?.width, 1) ?? record.width,
            height: integer(info.height ?? size?.[2] ?? outer?.height, 1) ?? record.height,
            seed: identifier(info.seed ?? info.Seed, warn, 'seed'),
            model: displayText(info.model ?? info.Model ?? info.modelName),
            resources: Array.isArray(resources) ? resources.filter(isObject).map(resource => displayFields(resource, resourceKeys, warn))
                .filter(resource => Object.keys(resource).length > 0) : [],
            extra: { ...displayFields(info, extraKeys, warn), ...displayFields(info.extra, extraKeys, warn) }
        };
        return { generationStatus: hasGeneration(fields) ? 'available' : 'absent', ...fields };
    }

    async function getImageExample(target, record, job) {
        // tRPC 需要数字字面量，先限定十进制词法，再原样写入请求，绝不经过浮点转换。
        requireValue(/^(?:0|[1-9]\d*)$/.test(record.imageId), '无法核实可查询的媒体 ID');
        const input = '{"json":{"id":' + record.imageId + ',"authed":true}}';
        const url = target.origin + '/api/trpc/image.getGenerationData?input=' + encodeURIComponent(input);
        const result = await requestJson(url, {}, job);
        if (Array.isArray(result)) return { unverified: '无法核实批量响应归属' };
        const value = result?.result?.data?.json;
        requireValue(value !== undefined && !result.error, '参数响应无效，可重试');
        if (Array.isArray(value)) return { unverified: '无法核实批量响应归属' };
        if (value == null) return { meta: null };
        requireValue(isObject(value), '参数响应格式错误，可重试');
        const mismatch = [value.id, value.imageId, value.meta?.imageId].some(id => id != null && identifier(id) !== record.imageId);
        if (mismatch || (value.type && value.type !== record.type) ||
            (value.modelId != null && identifier(value.modelId) !== target.common.modelId) ||
            (value.modelVersionId != null && identifier(value.modelVersionId) !== target.common.modelVersionId)) {
            return { unverified: '响应 ID、类型或版本不符，已隔离，可重试' };
        }
        return { meta: value.meta, outer: value };
    }

    function mediaLabel(row) {
        const type = row.record.type === 'video' ? '示例视频' : '示例图片';
        return type + (row.record.imageId ? '（ID ' + row.record.imageId + '）' : '（ID 未知）');
    }

    async function readGeneration(target, row, job) {
        const { record, item } = row;
        const civitai = target.common.source === 'civitai';
        const warn = msg => job.warn(mediaLabel(row) + ' · ' + msg);
        row.problem = null;
        row.queried = true;
        record.generationStatus = 'unverified';
        try {
            let meta = civitai ? item.meta : item.generateInfo;
            if (typeof meta === 'string') meta = meta.trim() ? parseResponse(meta, warn) : null;
            if (meta?.imageId != null && identifier(meta.imageId) !== record.imageId) {
                row.problem = '参数 ID 不符，已隔离';
                return;
            }
            let fields = generation(meta, item, record, warn);
            if (civitai && fields.generationStatus !== 'available') {
                // 尺寸由同一媒体对象提供，单条参数请求失败或返回空值时仍保留。
                record.width = fields.width;
                record.height = fields.height;
                if (!/^(?:0|[1-9]\d*)$/.test(record.imageId)) {
                    row.problem = '无可靠查询 ID，未关联其他参数';
                    return;
                }
                const result = await getImageExample(target, record, job);
                if (result.unverified) {
                    row.problem = result.unverified;
                    return;
                }
                fields = generation(result.meta, result.outer, record, warn);
            }
            Object.assign(record, fields);
        } catch (error) {
            checkCancelled(job.signal);
            record.generationStatus = 'failed';
            row.problem = reason(error);
        } finally {
            if (row.problem) warn('生成参数 · ' + row.problem);
        }
    }

    async function readAllGenerations(target, job) {
        const pending = target.rows.filter(row => !row.queried || row.problem);
        // 限制并发数量。批次只用于调度，请求和响应仍逐条核对。
        for (let i = 0; i < pending.length; i += 10) {
            checkCancelled(job.signal);
            await Promise.all(pending.slice(i, i + 10).map(async row => {
                await readGeneration(target, row, job);
                job.advance('参数');
            }));
        }
    }

    // V2 的固定字段和整组校验。回读使用标准 JSON.parse，拒绝把损坏的数字 ID 自动修成字符串。
    const groupNames = ['model.md', 'example.json', 'model.json'];
    const publicKeys = ['schemaVersion', 'generationId', 'source', 'modelId', 'modelVersionId', 'modelName',
        'modelVersionName', 'modelFile', 'triggerWords', 'triggerStatus'];
    const nullableString = value => value === null || !!str(value);
    const nullableId = value => value === null || (typeof value === 'string' && identifier(value) === value);
    const nullableFile = value => value === null || validName(value);
    const plainStrings = value => Array.isArray(value) && value.every(s => !!str(s));
    const validMediaName = value => validName(value) &&
        (imageExtension.test(splitFilename(value).extension) || isVideoExt(splitFilename(value).extension));
    function validParameterMap(map) {
        return isObject(map) && Object.entries(map).every(([key, value]) => {
            if (secretKey.test(key) || /^(?:url|src|downloadUrl|__proto__|constructor)$/i.test(key)) return false;
            if (/(?:id|seed)$/i.test(key)) return nullableId(value);
            return value === null || typeof value === 'boolean' || Number.isFinite(value) ||
                (typeof value === 'string' && displayText(value) === value);
        });
    }

    function verifyModelUrl(model) {
        if (!model.modelUrl) return;
        const url = new URL(model.modelUrl);
        if (model.source === 'civitai') {
            requireValue(/^(?:civitai\.red|civitai\.com)$/.test(url.hostname) &&
                url.pathname.match(/^\/models\/(\d+)(?:\/|$)/)?.[1] === model.modelId, '模型链接与身份不符');
        } else {
            requireValue(/^www\.liblib\.(?:art|ai)$/.test(url.hostname) && url.pathname.startsWith('/modelinfo/'), 'Liblib 来源链接不符');
            checkRelation(model.sourceExtra.uuid, url.pathname.split('/')[2], '模型链接 UUID');
        }
        for (const [key, value] of url.searchParams) {
            if (key === 'modelVersionId' || key === 'versionId') checkRelation(value, model.modelVersionId, '模型链接版本');
            if (key === 'versionUuid' || key === 'modelVersionUuid') {
                checkRelation(value, model.sourceExtra.versionUuid || model.modelVersionId, '模型链接版本 UUID');
            }
        }
    }

    function validateExample(row) {
        requireValue(isObject(row) && nullableId(row.imageId) && typeof row.isCover === 'boolean' &&
            ['image', 'video'].includes(row.type) && ['local', 'missing', 'failed'].includes(row.mediaStatus) &&
            (row.mediaStatus === 'local' ? validMediaName(row.fileName) && isVideoExt(splitFilename(row.fileName).extension) === (row.type === 'video') :
                row.fileName === null), '示例媒体状态或文件名异常');
        requireValue(['available', 'absent', 'failed', 'unverified'].includes(row.generationStatus) &&
            ['prompt', 'negativePrompt', 'sampler', 'scheduler', 'model'].every(k => nullableString(row[k]) && displayText(row[k]) === row[k]) &&
            nullableId(row.seed) && (row.cfgScale === null || Number.isFinite(row.cfgScale)) &&
            ['steps', 'width', 'height'].every(k => row[k] === null || integer(row[k], k === 'steps' ? 0 : 1) !== null) &&
            Array.isArray(row.resources) && row.resources.every(validParameterMap) && validParameterMap(row.extra) &&
            !Object.hasOwn(row, 'triggerWords') && !Object.hasOwn(row, 'triggerStatus') &&
            (row.generationStatus === 'available') === hasGeneration(row), '示例生成参数或状态异常');
    }

    function validateGroup(files, expected = null) {
        const model = JSON.parse(files['model.json']);
        const example = JSON.parse(files['example.json']);
        const markdown = files['model.md'];
        requireValue(model?.schemaVersion === 2 && example?.schemaVersion === 2, '资料格式版本未知，保留原件');
        for (const key of publicKeys) {
            requireValue(Object.hasOwn(model, key) && Object.hasOwn(example, key) && same(model[key], example[key]), '两份资料公共字段不一致 · ' + key);
        }
        requireValue(str(model.generationId) && ['civitai', 'liblib'].includes(model.source) &&
            nullableId(model.modelId) && nullableId(model.modelVersionId) && str(model.modelName) && nullableString(model.modelVersionName) &&
            nullableFile(model.modelFile) && nullableFile(model.sourceFile), '资料身份或文件名异常');
        requireValue(plainStrings(model.triggerWords) &&
            (model.triggerStatus === 'present' ? model.triggerWords.length && same(triggers(model.triggerWords).triggerWords, model.triggerWords) :
                ['unknown', 'empty'].includes(model.triggerStatus) && !model.triggerWords.length), '触发词与读取状态不符');
        requireValue(nullableString(model.modelType) && nullableString(model.baseModel) &&
            (model.modelUrl === null || publicUrl(model.modelUrl)) &&
            isObject(model.author) && nullableString(model.author.name) && (model.author.url === null || publicUrl(model.author.url)) &&
            plainStrings(model.tags) && (model.recommendedWeight === null || Number.isFinite(model.recommendedWeight)) &&
            Array.isArray(model.weightCandidates) && model.weightCandidates.every(item => isObject(item) &&
                ['modelDescription', 'versionDescription'].includes(item.source) && typeof item.versionConfirmed === 'boolean' &&
                (Number.isFinite(item.value) || (Number.isFinite(item.min) && Number.isFinite(item.max) && item.min <= item.max))) &&
            (model.fileSize === null || integer(model.fileSize) !== null) && isObject(model.hashes) &&
            same(hashesOf(model.hashes), model.hashes) && isObject(model.sourceExtra) &&
            Object.entries(model.sourceExtra).every(([k, v]) => !secretKey.test(k) && (!/id$/i.test(k) || nullableId(v))) &&
            ['publishedAt', 'updatedAt', 'downloadedAt'].every(k => model[k] === null || timestamp(model[k])), '模型字段缺失或格式错误');
        verifyModelUrl(model);
        const { cover, description } = model;
        requireValue(isObject(cover) && nullableId(cover.imageId) && (cover.fileName === null || validMediaName(cover.fileName)) &&
            (cover.mediaFileName === null || validMediaName(cover.mediaFileName)), '封面文件名或 ID 无效');
        requireValue(isObject(description) && nullableString(description.modelHtml) && nullableString(description.versionHtml) &&
            description.markdownFile === 'model.md' && ['api', 'dom', 'mixed', 'plainText', 'legacyText', 'none'].includes(description.source) &&
            (description.source !== 'mixed' || ['model', 'version'].every(k =>
                ['api', 'dom', 'plainText', 'legacyText'].includes(model.sourceExtra.descriptionSources?.[k]))),
        '介绍来源或正文格式错误');
        requireValue(str(markdown) && markdown.split(/\r?\n/)[0] === '# ' + heading(model.modelName) && !markdown.includes('\0'),
            'Markdown 缺失或模型标题不一致');
        if (model.modelVersionName) {
            const version = markdown.replace(/\r\n/g, '\n').split('\n\n## 关于此版本\n\n')[1]?.split('\n')[0];
            requireValue(version === heading(model.modelVersionName), 'Markdown 版本名与资料不一致');
        }
        requireValue(Array.isArray(example.examples), '缺少示例列表');
        const ids = new Set(), names = new Set();
        let coverRow = null;
        for (const row of example.examples) {
            validateExample(row);
            requireValue(!row.imageId || !ids.has(row.imageId), '示例媒体 ID 重复');
            requireValue(!row.fileName || !names.has(row.fileName.toLowerCase()), '不同媒体文件名冲突');
            if (row.imageId) ids.add(row.imageId);
            if (row.fileName) names.add(row.fileName.toLowerCase());
            if (row.isCover) {
                requireValue(!coverRow, '存在重复封面');
                coverRow = row;
            }
        }
        requireValue((coverRow?.imageId ?? null) === cover.imageId && (coverRow?.fileName ?? null) === cover.mediaFileName &&
            (coverRow || !cover.fileName), '封面与示例归属不符');
        // 不只看 generationId，连同正文、每条媒体的完整内容和预期字节一起验证。
        if (expected) requireValue(same(files, expected), '回读内容与本次生成结果不符');
        return { model, example, markdown, files };
    }

    function sameTarget(target, previous) {
        if (!previous) return;
        const { common, details } = target;
        const old = previous.model;
        const conflict = '目录中已存在其他模型、版本或文件，请改选目录';
        requireValue(['source', 'modelId', 'modelVersionId', 'modelFile'].every(k => common[k] === old[k]) &&
            old.modelId && old.modelVersionId, conflict);
        for (const key of ['uuid', 'versionUuid', 'fileId']) {
            const current = details.sourceExtra[key], saved = old.sourceExtra[key];
            if (saved != null && current != null) requireValue(saved === current, conflict);
        }
        if (old.sourceExtra.fileId && !details.sourceExtra.fileId && !common.modelFile) {
            requireValue(old.sourceFile && old.sourceFile === details.sourceFile, '缺少文件身份，无法安全替换');
        }
        for (const key of ['fileSize', 'sourceFile']) {
            if (details[key] != null && old[key] != null) requireValue(details[key] === old[key], conflict);
        }
        const savedHashes = new Map(Object.entries(old.hashes).map(([algorithm, hash]) => [algorithm.toLowerCase(), hash]));
        for (const [algorithm, hash] of Object.entries(details.hashes)) {
            const saved = savedHashes.get(algorithm.toLowerCase());
            if (saved) requireValue(saved === hash, conflict);
        }
        const byId = new Map(previous.example.examples.filter(r => r.imageId).map(r => [r.imageId, r]));
        for (const { record } of target.rows) {
            const prior = byId.get(record.imageId);
            if (prior) requireValue(record.type === prior.type, '已保存媒体类型与本次响应冲突');
        }
    }

    function previousPart(previous, key, base, warn) {
        const { description, sourceExtra } = previous.model;
        const source = description.source === 'mixed' ? sourceExtra.descriptionSources[key] : description.source;
        const html = description[key + 'Html'];
        if (html) return descriptionPart(html, source, base, warn);
        // 纯文本没有 HTML 副本，仅沿用本脚本可定位的独立区块，不推断旧 TXT 内容。
        const blocks = previous.markdown.replace(/\r\n/g, '\n').trimEnd().split('\n\n## 模型介绍\n\n');
        const version = blocks[0].split('\n\n## 关于此版本\n\n')[1] || '';
        const name = heading(previous.model.modelVersionName);
        const markdown = key === 'model' ? blocks[1] || '' :
            name && version.startsWith(name) ? version.slice(name.length).trim() : version;
        if (!markdown || source === 'none') return null;
        requireValue(blocks.length <= 2 && !/<\/?[a-z]/i.test(markdown), '原介绍无法安全合并，保留整组旧资料');
        return { source, html: null, markdown, text: markdown };
    }

    function mergedFields(fresh, old, label, warn) {
        const result = { ...fresh };
        if (!old) return result;
        const kept = [];
        for (const key of Object.keys(fresh)) {
            const missing = value => value == null || (Array.isArray(value) && value.length === 0);
            if (missing(fresh[key]) && !missing(old[key])) {
                result[key] = old[key];
                kept.push(key);
            }
        }
        if (kept.length) warn(label + ' · 沿用已核实旧值 ' + kept.join('、'));
        return result;
    }

    function buildGroup(target, previous, examples, externalCover, job) {
        const old = previous?.model;
        const common = { schemaVersion: 2, generationId: crypto.randomUUID(), ...target.common };
        const parts = { ...target.parts };
        const details = mergedFields(target.details, old, '模型', job.warn);
        if (old) {
            if (common.triggerStatus === 'unknown' && old.triggerStatus !== 'unknown') {
                common.triggerWords = old.triggerWords;
                common.triggerStatus = old.triggerStatus;
            }
            if (!common.modelVersionName && old.modelVersionName) {
                common.modelVersionName = old.modelVersionName;
                job.warn('沿用旧版本名');
            }
            details.author = mergedFields(details.author, old.author, '作者', job.warn);
            if (Object.keys(old.hashes).some(key => !(key in details.hashes))) job.warn('沿用旧文件摘要');
            details.hashes = { ...old.hashes, ...details.hashes };
            details.sourceExtra = { ...details.sourceExtra };
            for (const key of ['fileId', 'versionUuid', 'uuid']) {
                if (!details.sourceExtra[key] && old.sourceExtra[key]) {
                    requireValue(nullableId(old.sourceExtra[key]), '旧平台标识无效');
                    details.sourceExtra[key] = old.sourceExtra[key];
                    job.warn('沿用旧 ' + key);
                }
            }
            for (const key of ['model', 'version']) {
                if (parts[key].markdown) continue;
                const part = previousPart(previous, key, target.base, job.warn);
                if (part?.markdown) {
                    parts[key] = part;
                    job.warn(key === 'model' ? '沿用旧模型介绍' : '沿用旧版本介绍');
                }
            }
        }
        const sources = [...new Set([parts.model.source, parts.version.source].filter(s => s !== 'none'))];
        const source = sources.length === 2 ? 'mixed' : sources[0] || 'none';
        const sourceExtra = { ...details.sourceExtra };
        if (source === 'mixed') sourceExtra.descriptionSources = { model: parts.model.source, version: parts.version.source };
        const cover = examples.find(row => row.isCover);
        const model = {
            ...common, sourceFile: details.sourceFile, modelType: details.modelType, baseModel: details.baseModel,
            modelUrl: details.modelUrl, author: details.author, tags: details.tags, recommendedWeight: details.recommendedWeight,
            weightCandidates: weightCandidates(parts),
            fileSize: details.fileSize, hashes: details.hashes,
            cover: { imageId: cover?.imageId ?? null, fileName: externalCover, mediaFileName: cover?.fileName ?? null },
            description: { modelHtml: parts.model.html, versionHtml: parts.version.html, markdownFile: 'model.md', source },
            publishedAt: details.publishedAt, updatedAt: details.updatedAt, downloadedAt: new Date().toISOString(), sourceExtra
        };
        const example = { ...common, examples };
        const files = { 'model.md': modelMarkdown(common, parts), 'example.json': JSON.stringify(example, null, 4), 'model.json': JSON.stringify(model, null, 4) };
        const result = validateGroup(files);
        return { ...result, parts };
    }

    // File System Access API 没有跨文件事务。固定标记记录新旧摘要，恢复只操作三个固定目标和本批次临时文件。
    const pendingName = '.liblib-helper-v2.pending.json';
    const tempName = (id, name, kind) => '.liblib-helper-v2.' + id + '.' + name + '.' + kind;
    async function checkWritable(handle) {
        const options = { mode: 'readwrite' };
        requireValue(handle, '目标文件在核对期间丢失，请重新检查目录');
        if (!handle.queryPermission) return;
        if (await handle.queryPermission(options) === 'granted') return;
        requireValue(handle.requestPermission && await handle.requestPermission(options) === 'granted', '缺少写入权限，请重新授权');
    }

    async function fileAt(dir, name, create = false) {
        requireValue(validName(name), '禁止使用非法文件名或越界路径');
        try {
            return await dir.getFileHandle(name, { create });
        } catch (error) {
            if (!create && error.name === 'NotFoundError') return null;
            throw error;
        }
    }

    async function readText(dir, name) {
        const handle = await fileAt(dir, name);
        if (!handle) return null;
        const file = await handle.getFile();
        return new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    }

    async function writeText(dir, name, text) {
        const handle = await fileAt(dir, name, true);
        await writeStream(handle, stream => stream.write(new TextEncoder().encode(text)));
    }

    async function readGroup(dir) {
        const files = {};
        for (const name of groupNames) files[name] = await readText(dir, name);
        return files;
    }

    async function inspectExisting(dir) {
        const files = await readGroup(dir);
        if (groupNames.every(name => files[name] === null)) return null;
        requireValue(groupNames.every(name => files[name] !== null), '现有 V2 资料不完整，已停止替换，请检查或改选目录');
        try {
            return validateGroup(files);
        } catch (error) {
            throw new SaveError('现有资料损坏或归属不明，保留原件 · ' + reason(error));
        }
    }

    async function digest(text) {
        if (text === null) return null;
        const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
    }

    async function fingerprints(files) {
        if (!files) return null;
        const hashes = {};
        for (const name of groupNames) hashes[name] = await digest(files[name]);
        return hashes;
    }

    function readJournal(text) {
        let entry;
        try { entry = JSON.parse(text); } catch (_) {}
        const valid = hashes => isObject(hashes) && groupNames.every(name => /^[0-9a-f]{64}$/.test(hashes[name]));
        requireValue(entry?.format === 'liblib-helper-v2/1' && /^[a-f0-9-]{36}$/.test(entry.generationId) &&
            typeof entry.committed === 'boolean' && valid(entry.next) && (entry.previous === null || valid(entry.previous)),
        '恢复标记损坏，已保留现场，请检查未完成的批次');
        return entry;
    }

    async function verifyOwner(dir, journal) {
        requireValue(same(readJournal(await readText(dir, pendingName)), journal), '目录中存在其他写入任务，请稍后重试');
    }

    async function cleanupJournal(dir, journal) {
        await verifyOwner(dir, journal);
        for (const name of groupNames) {
            for (const kind of journal.previous ? ['tmp', 'bak'] : ['tmp']) {
                const temp = tempName(journal.generationId, name, kind);
                if (await fileAt(dir, temp)) await dir.removeEntry(temp);
            }
        }
        await verifyOwner(dir, journal);
        await dir.removeEntry(pendingName);
    }

    async function recoverDirectory(dir, job, expectedId = null) {
        const text = await readText(dir, pendingName);
        if (text === null && !expectedId) return;
        const journal = readJournal(text);
        requireValue(!expectedId || expectedId === journal.generationId, '其他批次正在写入，已停止恢复');
        const current = await readGroup(dir);
        const hashes = await fingerprints(current);
        if (journal.committed) {
            requireValue(same(hashes, journal.next) && validateGroup(current).model.generationId === journal.generationId,
                '已提交文件被更改，请手工核对，已保留恢复资料');
            await cleanupJournal(dir, journal);
            job.info('已核验上次提交并清理临时文件');
            return;
        }
        // 所有旧件都可恢复后才动正式文件。中途再次断电可从已恢复的子集继续。
        const restore = {};
        const changed = [];
        for (const name of groupNames) {
            const oldHash = journal.previous?.[name] ?? null;
            if (hashes[name] === oldHash) {
                restore[name] = current[name];
                continue;
            }
            requireValue(hashes[name] === journal.next[name] || current[name] === '' || current[name] === null,
                '检测到意外的外部改动，已停止恢复并保留现场');
            changed.push(name);
            if (journal.previous) {
                const backup = await readText(dir, tempName(journal.generationId, name, 'bak'));
                requireValue(await digest(backup) === oldHash, '原始备份缺失或损坏，已停止恢复');
                restore[name] = backup;
            }
        }
        if (journal.previous) {
            validateGroup(restore);
        } else if (changed.length) {
            // 首次提交没有可恢复的旧件。删除新件前还须用完整暂存组证明本批次的归属。
            const staged = {};
            for (const name of groupNames) staged[name] = await readText(dir, tempName(journal.generationId, name, 'tmp'));
            requireValue(same(await fingerprints(staged), journal.next) && validateGroup(staged).model.generationId === journal.generationId,
                '首批暂存内容无法核实，保留现场');
        }
        for (const name of changed) {
            await verifyOwner(dir, journal);
            requireValue(await readText(dir, name) === current[name], '恢复期间文件被更改，已停止');
            if (journal.previous) await writeText(dir, name, restore[name]);
            else await dir.removeEntry(name);
        }
        const result = await readGroup(dir);
        requireValue(journal.previous ? same(result, restore) : groupNames.every(name => result[name] === null), '回退校验失败');
        await cleanupJournal(dir, journal);
        job.info(journal.previous ? '已恢复上一组 V2 资料' : '已回退未完成的首批 V2 资料');
    }

    async function publishGroup(root, dir, result, previous, job) {
        const { files, model } = result;
        validateGroup(files);
        const id = model.generationId;
        const journal = { format: 'liblib-helper-v2/1', generationId: id,
            previous: await fingerprints(previous?.files), next: await fingerprints(files), committed: false };
        const temp = (name, kind) => tempName(id, name, kind);
        await checkWritable(dir);
        for (const name of groupNames) {
            requireValue(!await fileAt(dir, temp(name, 'tmp')) && !await fileAt(dir, temp(name, 'bak')), '暂存文件重名，已停止写入');
            requireValue(await readText(dir, name) === (previous?.files[name] ?? null), '目标文件已变化，请重新核对');
        }
        checkCancelled(job.signal);
        requireValue(!await fileAt(dir, pendingName), '已有待恢复或正在运行的批次');
        try {
            job.stage = '写入恢复标记';
            await writeText(dir, pendingName, JSON.stringify(journal));
            await verifyOwner(dir, journal);
            job.stage = '暂存校验';
            const staged = {};
            for (const name of groupNames) {
                checkCancelled(job.signal);
                await writeText(dir, temp(name, 'tmp'), files[name]);
                staged[name] = await readText(dir, temp(name, 'tmp'));
            }
            validateGroup(staged, files);
            job.advance('校验');
            if (previous) {
                job.stage = '备份原件';
                for (const name of groupNames) {
                    checkCancelled(job.signal);
                    await writeText(dir, temp(name, 'bak'), previous.files[name]);
                    requireValue(await readText(dir, temp(name, 'bak')) === previous.files[name], '备份回读失败');
                }
            }
            // model.json 最后发布。中断后凭标记和已核实的备份回退，不能只看最后一个文件。
            for (const name of groupNames) {
                checkCancelled(job.signal);
                job.stage = '发布 ' + name;
                await verifyOwner(dir, journal);
                requireValue(await readText(dir, name) === (previous?.files[name] ?? null), '目标资料在保存中被更改');
                await writeText(dir, name, staged[name]);
                job.advance('写入');
            }
            job.stage = '最终回读';
            validateGroup(await readGroup(dir), files);
            const cover = result.model.cover;
            if (cover.fileName) requireValue(await localFile(root, cover.fileName), '外部封面在保存期间丢失，请重试');
            for (const row of result.example.examples) {
                if (row.mediaStatus === 'local') {
                    checkCancelled(job.signal);
                    requireValue(await localFile(dir, row.fileName), '媒体 ' + (row.imageId || 'ID 未知') + ' 在保存期间丢失，请重试');
                }
            }
            await verifyOwner(dir, journal);
            checkCancelled(job.signal);
            // 只有到达提交点后才禁用取消。后续只清理本批暂存和新建缺少的 TXT。
            if (job.controls.cancel) job.controls.cancel.disabled = true;
            const committed = { ...journal, committed: true };
            await writeText(dir, pendingName, JSON.stringify(committed));
            await verifyOwner(dir, committed);
            try {
                await cleanupJournal(dir, committed);
            } catch (error) {
                job.warn('已提交，临时文件待下次授权后清理 · ' + reason(error));
            }
        } catch (error) {
            try {
                const marker = await readText(dir, pendingName);
                if (marker === null || marker === '') {
                    if (marker === '' && job.stage === '写入恢复标记') await dir.removeEntry(pendingName);
                    job.info('恢复标记未完成，请核对目录');
                } else {
                    await recoverDirectory(dir, job, id);
                }
            } catch (recoveryError) {
                job.info('回退未完成，保留标记，下次授权后先恢复 · ' + reason(recoveryError));
            }
            throw error;
        }
    }

    async function localFile(dir, name) {
        if (!name) return false;
        requireValue(validMediaName(name), '已记录的媒体文件名不合法');
        const handle = await fileAt(dir, name);
        return handle && (await handle.getFile()).size > 0;
    }

    async function freeMediaName(dir, desired) {
        const { name, extension } = splitFilename(desired);
        for (let n = 1; n <= 10000; n++) {
            const candidate = n === 1 ? desired : name + '_' + n + '.' + extension;
            requireValue(validMediaName(candidate), '媒体文件名非法');
            if (!await fileAt(dir, candidate)) return candidate;
        }
        throw new SaveError('同名媒体过多，请改选目录');
    }

    async function saveMediaFile(dir, target, row, external, job) {
        const { url, record } = row;
        const label = external ? '封面' : '媒体下载';
        const desired = mediaFilename(url, record.type, record.imageId);
        const name = await freeMediaName(dir, external ? target.directory + '.' + splitFilename(desired).extension : desired);
        const options = { signal: job.signal, type: record.type, referer: target.details.modelUrl, onProgress: fraction => job.progress(label, fraction) };
        const candidates = external && target.common.source === 'civitai' && record.type === 'image'
            ? getCivitaiImageUrlCandidates(url) : [url];
        let handle;
        // 只有收到有效内容并开始写入时才创建新文件。绝不打开已有媒体的写流。
        const lazyFile = {
            async createWritable() {
                let stream = null;
                return {
                    async write(bytes) {
                        if (!stream) {
                            if (!handle) {
                                requireValue(!await fileAt(dir, name), '同名文件已出现，请重试');
                                const created = await fileAt(dir, name, true);
                                requireValue((await created.getFile()).size === 0, '目标媒体已存在，请重试');
                                handle = created;
                            }
                            stream = await handle.createWritable();
                        }
                        await stream.write(bytes);
                    },
                    async close() { await stream?.close(); },
                    async abort() { await stream?.abort(); }
                };
            },
            async getFile() { return handle.getFile(); }
        };
        for (const candidate of candidates) {
            try {
                await downloadOne(candidate, record.type, lazyFile, options);
                return handle.name || name;
            } catch (error) {
                checkCancelled(job.signal);
                if (candidate === candidates.at(-1) || error?.name === 'NotAllowedError') throw error;
            }
        }
    }

    function mergeGeneration(record, old, job) {
        if (!old) return record;
        for (const key of ['width', 'height']) {
            if (record[key] === null && old[key] !== null) {
                record[key] = old[key];
                job.warn('媒体 ' + record.imageId + ' · 沿用旧尺寸');
            }
        }
        if (old.generationStatus !== 'available') return record;
        const fields = Object.keys(blankGeneration());
        if (record.generationStatus !== 'available') {
            job.warn('媒体 ' + record.imageId + ' · 沿用已核实的旧参数');
            for (const key of fields) {
                if (key !== 'width' && key !== 'height') record[key] = old[key];
            }
        } else {
            const current = Object.fromEntries(fields.map(k => [k, record[k]]));
            Object.assign(record, mergedFields(current, old, '媒体 ' + record.imageId, job.warn));
            if (Object.keys(old.extra).some(key => !(key in record.extra))) job.warn('媒体 ' + record.imageId + ' · 沿用旧扩展参数');
            record.extra = { ...old.extra, ...record.extra };
        }
        return record;
    }

    async function saveAllMedia(root, dir, target, previous, job) {
        const oldRows = previous?.example.examples || [];
        const prior = new Map(oldRows.filter(r => r.imageId).map(r => [r.imageId, r]));
        const anonymous = oldRows.filter(row => !row.imageId);
        const protectAnonymous = !job.retry && anonymous.some(r => r.mediaStatus === 'local' || r.generationStatus === 'available');
        const cannotMerge = '原资料含无 ID 媒体，无法安全合并，保留整组旧资料';
        if (protectAnonymous) {
            // 无身份时只允许以完整的新采集结果整批替换，不把任何一条旧参数或文件名分配给新对象。
            const fresh = target.rows.filter(row => !row.record.imageId);
            requireValue(fresh.length && !target.rows.some(row => row.problem || !row.url), cannotMerge);
            if (anonymous.some(row => row.generationStatus === 'available')) {
                requireValue(fresh.every(row => row.record.generationStatus === 'available'), cannotMerge);
            }
        }
        const examples = [];
        let externalCover = null;
        for (const row of target.rows) {
            checkCancelled(job.signal);
            const { record } = row;
            const old = prior.get(record.imageId);
            prior.delete(record.imageId);
            const label = mediaLabel(row);
            if (record.isCover) {
                const priorCover = old?.isCover ? previous.model.cover.fileName : null;
                const existing = row.externalCover || priorCover;
                try {
                    externalCover = await localFile(root, existing) ? existing : await saveMediaFile(root, target, row, true, job);
                    row.externalCover = externalCover;
                    row.coverFailed = false;
                } catch (error) {
                    checkCancelled(job.signal);
                    row.coverFailed = true;
                    job.warn('外部封面下载失败 · ' + label + ' · ' + reason(error));
                }
                job.advance('封面');
            }
            const name = record.fileName || old?.fileName;
            if (await localFile(dir, name)) {
                record.fileName = name;
                record.mediaStatus = 'local';
            } else if (row.url) {
                try {
                    record.fileName = await saveMediaFile(dir, target, row, false, job);
                    record.mediaStatus = 'local';
                } catch (error) {
                    checkCancelled(job.signal);
                    record.fileName = null;
                    record.mediaStatus = 'failed';
                    job.warn(label + ' · 下载失败 · ' + reason(error));
                }
            } else {
                record.mediaStatus = 'missing';
                record.fileName = null;
                job.warn(label + ' · 缺少下载地址，请重新采集');
            }
            examples.push(mergeGeneration({ ...record }, old, job));
            job.advance('媒体');
        }
        if (protectAnonymous) requireValue(target.rows.every(row => row.record.mediaStatus === 'local' && !row.coverFailed), cannotMerge);
        for (const old of prior.values()) {
            const kept = { ...old, isCover: old.isCover && !examples.some(row => row.isCover) };
            if (kept.isCover && await localFile(root, previous.model.cover.fileName)) externalCover = previous.model.cover.fileName;
            if (old.fileName && !await localFile(dir, old.fileName)) {
                kept.fileName = null;
                kept.mediaStatus = 'missing';
            }
            examples.push(kept);
            job.warn('媒体 ' + old.imageId + ' · 本次列表缺失，沿用旧记录');
        }
        return { examples, externalCover };
    }

    function txtName(target) {
        return (/^example$/i.test(target.title) ? target.title + '_model' : target.title) + '.txt';
    }

    async function checkLegacyIdentity(dir, target) {
        // 仅核对本次确定的主 TXT 已明确声明的身份；不扫描历史目录，也不把 TXT 用作 V2 数据源。
        const text = await readText(dir, txtName(target));
        if (!text) return;
        const otherSite = target.common.source === 'civitai' ? /^uuid:\s*\S+/m : /^modelVersionId:\s*\S+/m;
        requireValue(!otherSite.test(text), '现有 TXT 属于其他平台，请改选目录');
        const identity = target.common.source === 'civitai'
            ? { modelId: target.common.modelId, modelVersionId: target.common.modelVersionId, modelFile: target.common.modelFile }
            : { uuid: target.details.sourceExtra.uuid };
        for (const [key, value] of Object.entries(identity)) {
            const saved = text.match(new RegExp('^' + key + ':[ \\t]*(.+?)[ \\t]*$', 'm'))?.[1];
            requireValue(!saved || saved === value, '旧 TXT 的模型、版本或文件不符，请改选目录');
        }
    }

    function legacyFiles(target, result) {
        const { model, example, parts } = result;
        const civitai = model.source === 'civitai';
        const triggerWord = '触发词：' + (model.triggerWords.join(',') || '无');
        const modelType = model.modelType || '未分类';
        const version = parts.version.text, intro = parts.model.text;
        const fields = civitai ? {
            modelType,
            description: ' \n\n-----关于此版本------\n\n' + (version || '无') +
                '\n\n-----模型介绍------\n\n' + (intro || '无') + '\n\n-----其他参数------\n\n',
            modelName: target.title, modelVer: model.modelVersionName, modelId: model.modelId,
            modelFile: model.modelFile, modelVersionId: model.modelVersionId, triggerWord
        } : {
            modelType, description: [intro, version].filter(Boolean).join('\n\n').replace(/\\n/g, '\n'),
            uuid: model.sourceExtra.uuid, buildId: model.sourceExtra.buildId, webid: model.sourceExtra.webid, triggerWord
        };
        const main = Object.entries(fields).map(([key, value]) => key + ': ' + (value ?? '')).join('\n');
        const prompts = example.examples.filter(row => row.generationStatus === 'available')
            .map(row => civitai ? JSON.stringify({
                prompt: row.prompt, negativePrompt: row.negativePrompt, sampler: row.sampler,
                cfgScale: row.cfgScale, steps: row.steps, Size: row.width && row.height ? row.width + 'x' + row.height : null
            }, null, 4) : row.prompt).filter(Boolean);
        return { [txtName(target)]: main, 'example.txt': [triggerWord, ...prompts].join('\n\n') + '\n\n' };
    }

    async function writeCompatibility(dir, target, result, job) {
        if (!job.compat) return;
        for (const [name, text] of Object.entries(legacyFiles(target, result))) {
            try {
                if (await fileAt(dir, name)) {
                    job.info('保留已有 ' + name);
                    continue;
                }
                const created = await fileAt(dir, name, true);
                requireValue((await created.getFile()).size === 0, '检测到已有 TXT，已跳过写入');
                await writeStream(created, stream => stream.write(new TextEncoder().encode(text)));
                requireValue(await readText(dir, name) === text, '回读不一致');
            } catch (error) {
                job.warn('兼容 TXT 保存失败 · ' + name + ' · ' + reason(error));
            }
        }
    }

    const localWriters = new Set();
    async function withDirectoryLock(directory, action) {
        const key = 'liblib-helper-v2:' + directory.toLowerCase();
        const busy = '此目录有保存任务正在运行，请稍后重试';
        if (navigator.locks?.request) {
            return navigator.locks.request(key, { ifAvailable: true }, lock => {
                requireValue(lock, busy);
                return action();
            });
        }
        requireValue(!localWriters.has(key), busy);
        localWriters.add(key);
        try { return await action(); } finally { localWriters.delete(key); }
    }

    async function saveTarget(root, target, job) {
        job.stage = '核对写权限和目标目录';
        await checkWritable(root);
        checkCancelled(job.signal);
        const dir = await root.getDirectoryHandle(target.directory, { create: true });
        await checkWritable(dir);
        job.stage = '恢复未完成批次';
        await recoverDirectory(dir, job);
        job.stage = '核对已有资料';
        const previous = await inspectExisting(dir);
        sameTarget(target, previous);
        if (previous) {
            for (const name of groupNames) await checkWritable(await fileAt(dir, name));
        }
        if (job.retry) requireValue(previous?.model.generationId === target.publishedId, '资料已由其他任务更新，请重新采集');
        if (!previous) await checkLegacyIdentity(dir, target);
        job.total = target.rows.filter(row => !row.queried || row.problem).length +
            target.rows.length + Number(target.rows.some(row => row.record.isCover)) + 4;
        job.stage = '读取生成参数';
        await readAllGenerations(target, job);
        job.stage = '保存示例与封面';
        const media = await saveAllMedia(root, dir, target, previous, job);
        job.stage = '整组校验';
        const result = buildGroup(target, previous, media.examples, media.externalCover, job);
        await publishGroup(root, dir, result, previous, job);
        target.publishedId = result.model.generationId;
        job.stage = '兼容 TXT';
        await writeCompatibility(dir, target, result, job);
        return result;
    }

    function saveTitle(rows, warnings) {
        // 外部封面和示例是两个独立文件，重试后只统计仍未保存的文件。
        const missingFiles = rows.filter(row => row.coverFailed).length +
            rows.filter(row => row.record.mediaStatus !== 'local').length;
        const missingParams = rows.filter(row => row.problem).length;
        const issues = [];
        if (missingFiles) issues.push('文件下载不完整（缺 ' + missingFiles + ' 个文件）');
        if (missingParams) issues.push(missingParams + ' 个示例的生成参数读取失败');
        return issues.join('，') || (warnings.size ? '保存完成' : '保存完整成功');
    }

    async function startSave(source, button, controls = {}, retry = null) {
        const progress = createButtonProgressController(button);
        const controller = new AbortController();
        const warnings = new Set(retry?.collectionWarnings), notes = new Set();
        const job = {
            controls, signal: controller.signal, stage: '确认当前模型和版本', retry: !!retry,
            compat: retry?.compat ?? controls.compat?.checked ?? true, total: 1, done: 0,
            warn: text => warnings.add(text), info: text => notes.add(text),
            progress(label, fraction = 0) {
                progress?.setProgress(((this.done + fraction) / this.total) * 100, label);
            },
            advance(label) { this.done++; this.progress(label); }
        };
        if (controls.cancel) {
            controls.cancel.hidden = false;
            controls.cancel.disabled = false;
            controls.cancel.onclick = () => controller.abort();
            controls.retry.hidden = true;
            controls.retry.onclick = null;
            controls.compat.disabled = true;
            controls.status.textContent = retry ? '正在重试失败项' : '正在保存资料';
            controls.status.title = '';
        }
        progress?.start();
        let title, result = null;
        try {
            const page = retry ? null : snapshotPage(source, job.warn);
            job.stage = '选择目录';
            const root = retry?.root || await window.showDirectoryPicker({ mode: 'readwrite' });
            job.stage = '核对模型、版本和文件';
            const target = retry?.target ?? collectTarget(page, source === 'civitai'
                ? await loadCivitai(page, job) : await loadLiblib(page, job), job);
            const collectionWarnings = [...warnings];
            checkCancelled(job.signal);
            result = await withDirectoryLock(target.directory, () => saveTarget(root, target, job));
            const retryable = target.rows.some(row => row.coverFailed || row.record.mediaStatus === 'failed' ||
                (row.problem && source === 'civitai' && /^\d+$/.test(row.record.imageId)));
            if (retryable && controls.retry) {
                controls.retry.hidden = false;
                controls.retry.onclick = () => startSave(source, button, controls, { target, root, compat: job.compat, collectionWarnings });
                job.info('可点击“重试失败项”补齐本次任务');
            }
            title = saveTitle(target.rows, warnings);
        } catch (error) {
            title = error?.name === 'AbortError' ? '保存已取消' : '保存失败';
            warnings.add(job.stage + ' · ' + reason(error));
        } finally {
            if (controls.cancel) {
                controls.cancel.hidden = true;
                controls.cancel.onclick = null;
                controls.compat.disabled = false;
            }
            progress?.reset();
        }
        const message = [title, ...warnings, ...notes].join('\n');
        if (controls.status) {
            controls.status.textContent = title;
            controls.status.title = message;
        }
        alert(message);
        return result;
    }

    function saveLibLibAuthImagesInfo(button, controls) {
        return startSave('liblib', button, controls);
    }

    function saveCivitaiModelInfo(button, controls) {
        return startSave('civitai', button, controls);
    }

    function isCivitaiNonModelDescriptionSpoiler(element) {
        const badContextPattern = /(comment|review|discussion|post|feed|thread|reaction|reply|replies|recommend|related-model)/i;
        for (let parent = element; parent && parent !== document.body; parent = parent.parentElement) {
            const className = typeof parent.className === 'string' ? parent.className : '';
            const signature = [
                parent.id,
                className,
                parent.getAttribute?.('aria-label'),
                parent.getAttribute?.('data-testid'),
                parent.getAttribute?.('data-section'),
                parent.getAttribute?.('role')
            ].filter(Boolean).join(' ');
            if (badContextPattern.test(signature)) {
                return true;
            }
        }

        const card = element.closest?.('[data-with-border="true"]');
        if (card) {
            const cardText = getTextContentNormalized(card).toLowerCase();
            if (/^(about this version|download|details|stats|reviews)\b/.test(cardText)) {
                return true;
            }
        }

        const scope = element.closest?.('article, section, [role="region"], [data-with-border="true"]');
        if (scope) {
            const headings = Array.from(scope.querySelectorAll('h1, h2, h3, h4, [role="heading"]'))
                .map((heading) => getTextContentNormalized(heading).toLowerCase())
                .filter(Boolean);
            if (headings.some((heading) => /^(comments?|reviews?|discussions?|posts?)\b/.test(heading))) {
                return true;
            }
        }

        return false;
    }

    function showObjectSelectionDialog(objects, signal, modelName, versionName) {
        checkCancelled(signal);
        return new Promise(resolve => {
            const modal = document.createElement('div');
            Object.assign(modal.style, {
                position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
                backgroundColor: '#fff', color: '#222', border: '1px solid #ccc', padding: '20px',
                zIndex: '2147483647', maxHeight: '80vh', overflow: 'auto', borderRadius: '6px',
                boxShadow: '0 4px 12px rgba(0,0,0,.2)', fontFamily: 'Arial, sans-serif'
            });
            const title = document.createElement('h3');
            title.textContent = ['选择模型文件', modelName, versionName].filter(Boolean).join(' · ');
            modal.appendChild(title);
            const form = document.createElement('form');
            const finish = file => {
                signal.removeEventListener('abort', cancel);
                modal.remove();
                resolve(file);
            };
            const cancel = () => finish(null);
            signal.addEventListener('abort', cancel, { once: true });
            form.addEventListener('submit', event => {
                event.preventDefault();
                const selected = form.querySelector('input[name="objectOption"]:checked');
                if (!selected) return alert('请选择一个文件！');
                finish(objects[selected.value]);
            });
            const primary = objects.find(file => file.primary === true);
            objects.forEach((item, index) => {
                const label = document.createElement('label');
                label.style.display = 'block';
                label.style.marginBottom = '6px';
                const radio = document.createElement('input');
                radio.type = 'radio';
                radio.name = 'objectOption';
                radio.value = String(index);
                radio.checked = item === primary;
                label.appendChild(radio);
                const text = [item.name, item.primary ? '主文件' : '', item.sizeKB != null ? item.sizeKB + ' KB' : '',
                    item.id != null ? 'ID ' + item.id : ''].filter(Boolean).join(' · ');
                label.appendChild(document.createTextNode(text));
                form.appendChild(label);
            });
            const submit = document.createElement('button');
            submit.type = 'submit';
            submit.textContent = '确定';
            Object.assign(submit.style, { backgroundColor: '#4CAF50', color: '#fff', marginRight: '8px', padding: '8px 12px' });
            form.appendChild(submit);
            const close = document.createElement('button');
            close.type = 'button';
            close.textContent = '取消';
            close.addEventListener('click', cancel);
            form.appendChild(close);
            modal.appendChild(form);
            document.body.appendChild(modal);
        });
    }

    function splitFilename(filename) {
        if (!filename || typeof filename !== 'string') {
            return { name: '', extension: null }; // 处理空字符串或无效输入
        }

        const lastDotIndex = filename.lastIndexOf('.');

        if (lastDotIndex === -1) {
            return { name: filename, extension: null }; // 没有扩展名
        }

        const name = filename.substring(0, lastDotIndex);
        const extension = filename.substring(lastDotIndex + 1);

        return { name: name, extension: extension };
    }

    const helperPanelId = 'kaiery-liblib-helper-panel';
    const liblibPlaceholderId = 'kaiery-liblib-helper-placeholder';
    const helperPanelPositionStoragePrefix = 'kaiery-liblib-helper-panel-position-v1';
    const helperPanelViewportMargin = 12;

    function getTextContentNormalized(element) {
        return String(element?.textContent || '').replace(/\s+/g, ' ').trim();
    }

    function getHelperPanelStorageKey(panelEl) {
        const site = panelEl?.dataset?.helperSite || 'unknown';
        return `${helperPanelPositionStoragePrefix}:${site}`;
    }

    function readStoredHelperPanelPosition(panelEl) {
        try {
            const storedValue = localStorage.getItem(getHelperPanelStorageKey(panelEl));
            if (!storedValue) {
                return null;
            }

            const position = JSON.parse(storedValue);
            if (!Number.isFinite(position?.left) || !Number.isFinite(position?.top)) {
                return null;
            }
            return position;
        } catch (_) {
            return null;
        }
    }

    function saveHelperPanelPosition(panelEl, position) {
        try {
            localStorage.setItem(getHelperPanelStorageKey(panelEl), JSON.stringify(position));
        } catch (_) {
        }
    }

    function clearStoredHelperPanelPosition(panelEl) {
        try {
            localStorage.removeItem(getHelperPanelStorageKey(panelEl));
        } catch (_) {
        }
    }

    function clampHelperPanelPosition(panelEl, left, top) {
        const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 1280;
        const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 800;
        const rect = panelEl.getBoundingClientRect();
        const width = Math.max(1, Math.round(rect.width || panelEl.offsetWidth || 260));
        const height = Math.max(1, Math.round(rect.height || panelEl.offsetHeight || 120));
        const maxLeft = Math.max(helperPanelViewportMargin, viewportWidth - width - helperPanelViewportMargin);
        const maxTop = Math.max(helperPanelViewportMargin, viewportHeight - height - helperPanelViewportMargin);

        return {
            left: Math.round(Math.min(Math.max(left, helperPanelViewportMargin), maxLeft)),
            top: Math.round(Math.min(Math.max(top, helperPanelViewportMargin), maxTop))
        };
    }

    function setManualHelperPanelPosition(panelEl, left, top, persist = false) {
        const position = clampHelperPanelPosition(panelEl, left, top);
        panelEl.dataset.helperPositionMode = 'manual';
        panelEl.dataset.helperPositionLeft = String(position.left);
        panelEl.dataset.helperPositionTop = String(position.top);
        panelEl.style.position = 'fixed';
        panelEl.style.left = `${position.left}px`;
        panelEl.style.top = `${position.top}px`;
        panelEl.style.transform = '';
        panelEl.style.maxHeight = `${Math.max(120, (window.innerHeight || 800) - position.top - helperPanelViewportMargin)}px`;
        panelEl.style.overflow = 'auto';

        if (persist) {
            saveHelperPanelPosition(panelEl, position);
        }
        return position;
    }

    function restoreHelperPanelPosition(panelEl) {
        if (panelEl.dataset.helperPositionRestored === 'true') {
            return;
        }

        panelEl.dataset.helperPositionRestored = 'true';
        const position = readStoredHelperPanelPosition(panelEl);
        if (position) {
            panelEl.dataset.helperPositionMode = 'manual';
            panelEl.dataset.helperPositionLeft = String(position.left);
            panelEl.dataset.helperPositionTop = String(position.top);
        }
    }

    function applyManualHelperPanelPosition(panelEl) {
        if (panelEl?.dataset?.helperPositionMode !== 'manual') {
            return false;
        }
        if (panelEl.dataset.helperDragging === 'true') {
            return true;
        }

        const left = Number(panelEl.dataset.helperPositionLeft);
        const top = Number(panelEl.dataset.helperPositionTop);
        if (!Number.isFinite(left) || !Number.isFinite(top)) {
            panelEl.dataset.helperPositionMode = 'auto';
            return false;
        }

        setManualHelperPanelPosition(panelEl, left, top);
        return true;
    }

    function resetHelperPanelPosition(panelEl) {
        clearStoredHelperPanelPosition(panelEl);
        panelEl.dataset.helperPositionMode = 'auto';
        delete panelEl.dataset.helperPositionLeft;
        delete panelEl.dataset.helperPositionTop;
        panelEl.style.transform = '';
        panelEl.style.maxHeight = '';
        panelEl.style.overflow = '';

        if (panelEl.dataset.helperSite === 'liblib') {
            positionLibLibFloatingPanel(panelEl);
        } else if (panelEl.dataset.helperSite === 'civitai') {
            positionCivitaiFloatingPanel(panelEl);
        }
    }

    function enableHelperPanelDragging(panelEl) {
        const dragHandle = panelEl?.querySelector('[data-helper-drag-handle]');
        if (!dragHandle || panelEl.dataset.helperDraggable === 'true') {
            return;
        }

        panelEl.dataset.helperDraggable = 'true';
        let dragState = null;
        let animationFrame = 0;

        const renderDragPosition = () => {
            animationFrame = 0;
            if (!dragState) {
                return;
            }

            const position = clampHelperPanelPosition(panelEl, dragState.nextLeft, dragState.nextTop);
            dragState.renderedLeft = position.left;
            dragState.renderedTop = position.top;
            const translateX = position.left - dragState.startLeft;
            const translateY = position.top - dragState.startTop;
            panelEl.style.transform = `translate3d(${translateX}px, ${translateY}px, 0)`;
        };

        const finishDragging = (event) => {
            if (!dragState || (event.pointerId !== undefined && event.pointerId !== dragState.pointerId)) {
                return;
            }

            if (animationFrame) {
                cancelAnimationFrame(animationFrame);
                renderDragPosition();
            }

            const left = Number.isFinite(dragState.renderedLeft) ? dragState.renderedLeft : dragState.startLeft;
            const top = Number.isFinite(dragState.renderedTop) ? dragState.renderedTop : dragState.startTop;
            const pointerId = dragState.pointerId;
            dragState = null;
            panelEl.dataset.helperDragging = 'false';
            dragHandle.style.cursor = 'grab';
            setManualHelperPanelPosition(panelEl, left, top, true);

            if (dragHandle.hasPointerCapture?.(pointerId)) {
                dragHandle.releasePointerCapture(pointerId);
            }
        };

        dragHandle.addEventListener('pointerdown', (event) => {
            if (event.button !== 0 || event.target.closest('button, input, label, a')) {
                return;
            }

            const rect = panelEl.getBoundingClientRect();
            panelEl.style.left = `${Math.round(rect.left)}px`;
            panelEl.style.top = `${Math.round(rect.top)}px`;
            panelEl.style.transform = '';
            panelEl.dataset.helperDragging = 'true';
            dragHandle.style.cursor = 'grabbing';
            dragState = {
                pointerId: event.pointerId,
                pointerStartX: event.clientX,
                pointerStartY: event.clientY,
                startLeft: Math.round(rect.left),
                startTop: Math.round(rect.top),
                nextLeft: Math.round(rect.left),
                nextTop: Math.round(rect.top),
                renderedLeft: Math.round(rect.left),
                renderedTop: Math.round(rect.top)
            };
            dragHandle.setPointerCapture?.(event.pointerId);
            event.preventDefault();
        });

        dragHandle.addEventListener('pointermove', (event) => {
            if (!dragState || event.pointerId !== dragState.pointerId) {
                return;
            }

            dragState.nextLeft = dragState.startLeft + event.clientX - dragState.pointerStartX;
            dragState.nextTop = dragState.startTop + event.clientY - dragState.pointerStartY;
            if (!animationFrame) {
                animationFrame = requestAnimationFrame(renderDragPosition);
            }
        });

        dragHandle.addEventListener('pointerup', finishDragging);
        dragHandle.addEventListener('pointercancel', finishDragging);
        dragHandle.addEventListener('lostpointercapture', finishDragging);

        dragHandle.addEventListener('keydown', (event) => {
            const direction = {
                ArrowLeft: [-1, 0],
                ArrowRight: [1, 0],
                ArrowUp: [0, -1],
                ArrowDown: [0, 1]
            }[event.key];
            if (!direction) {
                return;
            }

            const rect = panelEl.getBoundingClientRect();
            const step = event.shiftKey ? 1 : 10;
            setManualHelperPanelPosition(
                panelEl,
                rect.left + direction[0] * step,
                rect.top + direction[1] * step,
                true
            );
            event.preventDefault();
        });

        dragHandle.addEventListener('dblclick', (event) => {
            if (!event.target.closest('button, input, label, a')) {
                resetHelperPanelPosition(panelEl);
            }
        });

        const resetButton = panelEl.querySelector('[data-helper-reset-position]');
        resetButton?.addEventListener('click', () => resetHelperPanelPosition(panelEl));
    }

    function ensurePanelInteractive(panelEl) {
        if (!panelEl) {
            return;
        }

        panelEl.style.display = 'flex';
        panelEl.style.zIndex = '2147483647';
        panelEl.style.pointerEvents = 'auto';
        panelEl.style.isolation = 'isolate';

        const parent = panelEl.parentElement;
        if (parent) {
            if (!parent.style.position) {
                parent.style.position = 'relative';
            }
            parent.style.pointerEvents = 'auto';
        }

        panelEl.querySelectorAll('button, input, label').forEach((element) => {
            element.style.pointerEvents = 'auto';
        });
    }

    function findLibLibActionCard() {
        return document.querySelector('[class^="ModelActionCard_modelActionCard"]');
    }

    function ensureLibLibPlaceholder(panelEl) {
        const actionCard = findLibLibActionCard();
        if (!actionCard?.parentElement || !panelEl) {
            return null;
        }

        let placeholder = document.getElementById(liblibPlaceholderId);
        if (!placeholder) {
            placeholder = document.createElement('div');
            placeholder.id = liblibPlaceholderId;
            placeholder.dataset.helperPlaceholder = 'liblib';
        }

        // 占位块仍插在右栏原位置，保持页面布局；真正可点击的面板则挂在 body 下。
        if (placeholder.parentElement !== actionCard.parentElement || placeholder.nextElementSibling !== actionCard) {
            actionCard.parentElement.insertBefore(placeholder, actionCard);
        }

        const actionRect = actionCard.getBoundingClientRect();
        const width = Math.max(220, Math.round(actionRect.width || actionCard.offsetWidth || 260));

        panelEl.style.width = `${width}px`;
        panelEl.style.position = 'fixed';
        panelEl.style.visibility = 'hidden';
        panelEl.style.left = '-9999px';
        panelEl.style.top = '0';

        const panelHeight = Math.max(72, Math.round(panelEl.getBoundingClientRect().height || panelEl.offsetHeight || 96));

        placeholder.style.display = 'block';
        placeholder.style.width = '100%';
        placeholder.style.minHeight = `${panelHeight}px`;
        placeholder.style.pointerEvents = 'none';

        panelEl.style.visibility = '';
        return placeholder;
    }

    function positionLibLibFloatingPanel(panelEl) {
        if (!panelEl) {
            return;
        }
        if (panelEl.dataset.helperDragging === 'true') {
            return;
        }

        const placeholder = ensureLibLibPlaceholder(panelEl);
        if (!placeholder) {
            return;
        }

        if (applyManualHelperPanelPosition(panelEl)) {
            return;
        }

        const rect = placeholder.getBoundingClientRect();
        const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 1280;
        const width = Math.max(220, Math.round(rect.width || panelEl.offsetWidth || 260));
        const left = Math.max(12, Math.min(Math.round(rect.left), viewportWidth - width - 12));
        const top = Math.max(12, Math.round(rect.top));

        panelEl.style.position = 'fixed';
        panelEl.style.left = `${left}px`;
        panelEl.style.top = `${top}px`;
        panelEl.style.width = `${width}px`;
        panelEl.style.maxWidth = `${width}px`;
    }

    function mountLibLibFloatingPanel(panelEl) {
        if (!panelEl) {
            return false;
        }

        if (panelEl.parentElement !== document.body) {
            document.body.appendChild(panelEl);
        }

        restoreHelperPanelPosition(panelEl);
        ensurePanelInteractive(panelEl);
        enableHelperPanelDragging(panelEl);
        positionLibLibFloatingPanel(panelEl);
        return true;
    }

    function positionCivitaiFloatingPanel(panelEl) {
        if (!panelEl) {
            return;
        }
        if (panelEl.dataset.helperDragging === 'true' || applyManualHelperPanelPosition(panelEl)) {
            return;
        }

        // 浮层不再插进右侧栏内部，而是悬浮在 body 下。
        // 这样可避免 Civitai 切换版本后侧栏重渲染，把自定义按钮变成“可见但不可点”。
        const anchorCard = findCivitaiInsertAnchor();
        const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 1280;
        const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 800;
        const gap = 12;

        let width = Math.min(320, Math.max(240, viewportWidth - 32));
        let left = Math.max(12, viewportWidth - width - 16);
        let top = 88;

        if (anchorCard) {
            const rect = anchorCard.getBoundingClientRect();
            const preferredWidth = rect.width > 0
                ? Math.max(220, Math.min(300, Math.round(rect.width * 0.85)))
                : width;
            width = preferredWidth;

            panelEl.style.width = `${width}px`;
            panelEl.style.position = 'fixed';
            panelEl.style.visibility = 'hidden';
            panelEl.style.left = '-9999px';
            panelEl.style.top = '0';
            const panelHeight = Math.max(120, Math.round(panelEl.getBoundingClientRect().height || panelEl.offsetHeight || 220));

            const canPlaceRight = (viewportWidth - rect.right) >= width + gap + 12;
            const canPlaceLeft = rect.left >= width + gap + 12;
            const canPlaceAbove = rect.top >= panelHeight + gap + 72;
            const bottomLimit = Math.max(12, viewportHeight - panelHeight - 12);

            if (canPlaceRight) {
                left = Math.min(Math.round(rect.right + gap), viewportWidth - width - 12);
                top = Math.min(Math.max(72, Math.round(rect.top)), bottomLimit);
            } else if (canPlaceLeft) {
                left = Math.max(12, Math.round(rect.left - width - gap));
                top = Math.min(Math.max(72, Math.round(rect.top)), bottomLimit);
            } else if (canPlaceAbove) {
                left = Math.max(12, Math.min(Math.round(rect.left), viewportWidth - width - 12));
                top = Math.max(72, Math.round(rect.top - panelHeight - gap));
            } else {
                left = Math.max(12, Math.min(Math.round(rect.left), viewportWidth - width - 12));
                top = Math.min(Math.max(72, Math.round(rect.bottom + gap)), bottomLimit);
            }

            panelEl.style.visibility = '';
        }

        panelEl.style.position = 'fixed';
        panelEl.style.left = `${left}px`;
        panelEl.style.top = `${top}px`;
        panelEl.style.width = `${width}px`;
        panelEl.style.maxHeight = `calc(100vh - ${top + 16}px)`;
        panelEl.style.overflow = 'auto';
    }

    function mountCivitaiFloatingPanel(panelEl) {
        if (!panelEl) {
            return false;
        }

        if (panelEl.parentElement !== document.body) {
            document.body.appendChild(panelEl);
        }

        restoreHelperPanelPosition(panelEl);
        ensurePanelInteractive(panelEl);
        enableHelperPanelDragging(panelEl);
        positionCivitaiFloatingPanel(panelEl);
        return true;
    }

    function findCivitaiInsertAnchor() {
        const isCard = (element) => !!element?.matches?.('.mantine-Card-root[data-with-border="true"], [data-with-border="true"].mantine-Card-root');

        // 优先找顶部动作卡片；找不到时回退到 Download 卡片。
        const bidButton = Array.from(document.querySelectorAll('button'))
            .find((button) => getTextContentNormalized(button) === 'Bid');
        const bidCard = bidButton?.closest('[data-with-border="true"]');
        if (isCard(bidCard) && bidCard.parentElement) {
            return bidCard;
        }

        const downloadLink = document.querySelector('a[href*="/api/download/models/"]');
        const downloadCard = downloadLink?.closest('[data-with-border="true"]');
        if (isCard(downloadCard) && downloadCard.parentElement) {
            const previousCard = downloadCard.previousElementSibling;
            if (isCard(previousCard)) {
                return previousCard;
            }
            return downloadCard;
        }

        const downloadTitle = Array.from(document.querySelectorAll('p, span'))
            .find((element) => getTextContentNormalized(element) === 'Download');
        const titleCard = downloadTitle?.closest('[data-with-border="true"]');
        if (isCard(titleCard) && titleCard.parentElement) {
            const previousCard = titleCard.previousElementSibling;
            if (isCard(previousCard)) {
                return previousCard;
            }
            return titleCard;
        }

        return null;
    }

    function tryInsertButtons(site, div1) {
        if (!div1) {
            return false;
        }

        if (site === 'liblib') {
            return mountLibLibFloatingPanel(div1);
        }

        if (site === 'civitai') {
            return mountCivitaiFloatingPanel(div1);
        }

        return false;
    }








    // ---------------------------------------------------------------
    // 创建按钮
    // ---------------------------------------------------------------
    // 保持原脚本身份和授权范围。停更通知仅在当前站点记录关闭偏好。
    function createRetirementNotice() {
        const key = 'kaiery-retired-helper-v1';
        try {
            if (localStorage.getItem(key) === '1') return null;
        } catch (_) { /* 禁用存储时仍可单次关闭 */ }

        const notice = document.createElement('div');
        notice.dataset.retiredScript = 'helper';
        notice.style.cssText = 'box-sizing:border-box;padding:10px 12px;background:#202732;color:#edf2fa;border:1px solid #465469;border-radius:8px;font:13px/1.55 system-ui,sans-serif;text-align:left;white-space:normal';
        const close = document.createElement('button');
        close.type = 'button';
        close.title = '本页关闭';
        close.textContent = '×';
        close.style.cssText = 'float:right;margin:-3px -5px 0 4px;padding:0 5px;background:transparent;color:#ced8e5;border:0;cursor:pointer;font:20px/1.1 system-ui';
        close.onclick = () => notice.remove();
        notice.appendChild(close);

        const title = document.createElement('strong');
        title.textContent = '旧版 Helper 已停止维护';
        title.style.color = '#ffd58a';
        notice.appendChild(title);
        const message = document.createElement('div');
        message.textContent = '现有功能仍可使用，后续更新请使用 Civitai Helper Pro。安装后请停用本脚本。';
        message.style.margin = '5px 0 8px';
        notice.appendChild(message);

        const link = document.createElement('a');
        link.href = 'https://greasyfork.org/scripts/614024-civitai-helper-pro';
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = '前往安装 Pro ↗';
        link.style.cssText = 'display:inline-block;color:#90caf9;font-weight:600;text-decoration:underline;margin-right:12px';
        notice.appendChild(link);
        const label = document.createElement('label');
        label.style.cssText = 'display:inline-flex;align-items:center;gap:4px;color:#d0dae6;font-size:12px;cursor:pointer';
        const mute = document.createElement('input');
        mute.type = 'checkbox';
        mute.dataset.muteNotice = 'true';
        mute.style.margin = '0';
        const caption = document.createElement('span');
        caption.textContent = '不再提示';
        mute.onchange = () => {
            if (!mute.checked) return;
            try {
                localStorage.setItem(key, '1');
                notice.remove();
            } catch (_) {
                mute.checked = false;
                caption.textContent = '无法保存偏好，请点 × 关闭';
            }
        };
        label.appendChild(mute);
        label.appendChild(caption);
        notice.appendChild(label);
        return notice;
    }

    function createButtons(site) {
        // 统一创建控制面板。liblib 走原地插入，Civitai 走浮层模式。
        const div1 = document.createElement('div');
        div1.id = helperPanelId;
        div1.dataset.helperPanel = 'true';
        div1.dataset.helperSite = site;
        div1.style.display = 'flex';
        div1.style.flexDirection = 'column';
        div1.style.justifyContent = "space-between";
        div1.style.alignItems = "stretch";
        div1.style.gap = "6px";
        const brandBlue = '#1E88E5';
        const dragControlColor = site === 'civitai' ? '#64B5F6' : '#1565C0';

        const dragBar = document.createElement('div');
        dragBar.style.display = 'flex';
        dragBar.style.alignItems = 'center';
        dragBar.style.gap = '8px';
        dragBar.style.minHeight = '28px';
        dragBar.style.padding = '3px 6px';
        dragBar.style.borderRadius = '6px';
        dragBar.style.background = site === 'civitai'
            ? 'rgba(37, 38, 43, 0.96)'
            : 'rgba(255, 255, 255, 0.96)';

        const dragHandle = document.createElement('span');
        dragHandle.dataset.helperDragHandle = 'true';
        dragHandle.tabIndex = 0;
        dragHandle.setAttribute('role', 'button');
        dragHandle.setAttribute('aria-label', '拖动悬浮面板');
        dragHandle.title = '拖动面板；双击恢复默认位置；方向键可微调';
        dragHandle.textContent = '拖动面板';
        dragHandle.style.flex = '1';
        dragHandle.style.color = dragControlColor;
        dragHandle.style.fontSize = '12px';
        dragHandle.style.fontWeight = '600';
        dragHandle.style.lineHeight = '22px';
        dragHandle.style.cursor = 'grab';
        dragHandle.style.userSelect = 'none';
        dragHandle.style.touchAction = 'none';
        dragHandle.style.outlineOffset = '2px';

        const resetPositionButton = document.createElement('button');
        resetPositionButton.type = 'button';
        resetPositionButton.dataset.helperResetPosition = 'true';
        resetPositionButton.textContent = '复位';
        resetPositionButton.title = '恢复面板默认位置';
        resetPositionButton.style.padding = '2px 7px';
        resetPositionButton.style.border = `1px solid ${dragControlColor}`;
        resetPositionButton.style.borderRadius = '5px';
        resetPositionButton.style.background = 'transparent';
        resetPositionButton.style.color = dragControlColor;
        resetPositionButton.style.fontSize = '12px';
        resetPositionButton.style.lineHeight = '18px';
        resetPositionButton.style.cursor = 'pointer';

        dragBar.appendChild(dragHandle);
        dragBar.appendChild(resetPositionButton);
        div1.appendChild(dragBar);
        const notice = createRetirementNotice();
        if (notice) div1.appendChild(notice);

        const controls = {
            compat: document.createElement('input'), cancel: document.createElement('button'),
            retry: document.createElement('button'), status: document.createElement('span')
        };
        const options = document.createElement('label');
        options.style.fontSize = '13px';
        options.style.color = site === 'civitai' ? '#eee' : '#333';
        controls.compat.type = 'checkbox';
        controls.compat.checked = true;
        options.appendChild(controls.compat);
        options.appendChild(document.createTextNode(' 同时保存兼容 TXT（已有保留）'));
        controls.cancel.textContent = '取消保存';
        controls.retry.textContent = '重试失败项';
        for (const action of [controls.cancel, controls.retry]) {
            action.type = 'button';
            action.hidden = true;
            action.style.cursor = 'pointer';
            action.style.padding = '6px';
        }
        controls.status.style.fontSize = '12px';
        controls.status.style.color = options.style.color;

        if (site === 'liblib') {
            div1.style.padding = '8px 0';
            div1.style.boxSizing = 'border-box';
            const button1 = document.createElement('button');
            button1.type = 'button';
            button1.dataset.helperAction = 'download-liblib';
            button1.textContent = '下载封面+生成信息';
            button1.addEventListener('click', () => saveLibLibAuthImagesInfo(button1, controls));
            button1.style.padding = '15px';
            button1.style.width = "200px";
            button1.style.backgroundColor = 'red';
            button1.style.color = 'white';
            button1.style.display = 'block';
            button1.style.flex = "1";
            button1.style.borderRadius = '8px'; // 设置圆角半径
            button1.style.cursor = 'pointer';
            button1.style.pointerEvents = 'auto';
            div1.appendChild(button1);
        } else if (site === 'civitai') {
            div1.style.padding = '12px';
            div1.style.background = 'var(--mantine-color-dark-6, #25262b)';
            div1.style.border = '1px solid var(--mantine-color-dark-4, #373a40)';
            div1.style.borderRadius = '8px';
            div1.style.boxSizing = 'border-box';
            div1.style.boxShadow = '0 8px 24px rgba(0, 0, 0, 0.35)';
            div1.style.minWidth = '220px';
            div1.style.maxWidth = '300px';
            const button2 = document.createElement('button');
            button2.type = 'button';
            button2.dataset.helperAction = 'download-civitai';
            button2.textContent = '下载封面+生成信息';
            button2.addEventListener('click', () => saveCivitaiModelInfo(button2, controls));
            button2.style.padding = '15px';
            button2.style.width = "100%";
            button2.style.setProperty('background-color', 'blue', 'important'); // 使用 setProperty
            button2.style.color = 'white';
            button2.style.display = 'block';
            button2.style.flex = "1";
            button2.style.borderRadius = '4px';
            button2.style.marginBottom = '5px';
            button2.style.cursor = 'pointer';
            button2.style.pointerEvents = 'auto';
            div1.appendChild(button2);
        }

        div1.appendChild(options);
        div1.appendChild(controls.cancel);
        div1.appendChild(controls.retry);
        div1.appendChild(controls.status);
        ensurePanelInteractive(div1);

        return div1;
    }

    // ---------------------------------------------------------------
    // 监听器
    // ---------------------------------------------------------------
    function createObserver(site, div1) {
        let scheduled = false;
        let retired = false;

        // Pro 和旧版可能以任意顺序加载。只移除旧面板，Liblib 的占位块仍由 Pro 使用。
        function yieldToPro() {
            if (!retired && document.getElementById('kaiery-civitai-helper-pro-panel')) {
                retired = true;
                observer.disconnect();
                window.removeEventListener('resize', scheduleInsert);
                window.removeEventListener('scroll', scheduleInsert);
                div1.remove();
            }
            return retired;
        }

        // 页面频繁重渲染时，重复执行“挂载 + 修复交互 + 重算位置”。
        const healPanel = () => {
            if (yieldToPro()) return;
            ensurePanelInteractive(div1);
            tryInsertButtons(site, div1);
        };

        const scheduleInsert = () => {
            if (scheduled || yieldToPro()) {
                return;
            }
            scheduled = true;
            requestAnimationFrame(() => {
                scheduled = false;
                healPanel();
                [120, 400, 1000, 2200].forEach((delay) => {
                    setTimeout(healPanel, delay);
                });
            });
        };

        const observer = new MutationObserver(function (mutations) {
            for (const mutation of mutations) {
                if (mutation.type === 'childList') {
                    scheduleInsert();
                    break;
                }
            }
        });

        observer.observe(document.body, { childList: true, subtree: true });
        if (site === 'liblib' || site === 'civitai') {
            window.addEventListener('resize', scheduleInsert, { passive: true });
            window.addEventListener('scroll', scheduleInsert, { passive: true });
        }
        scheduleInsert();
    }

    // ---------------------------------------------------------------
    // 主函数
    // ---------------------------------------------------------------
    (function () {
        const site = currentSite();
        if (document.getElementById('kaiery-civitai-helper-pro-panel')) return;
        const buttonsDiv = createButtons(site);

        if (site === 'liblib' || site === 'civitai') {
            createObserver(site, buttonsDiv);
        } else {
            console.log("Unsupported site.");
        }
    })();
})();

// ==UserScript==
// @name         Civitai Helper Pro
// @namespace    https://github.com/kaiery/liblib_helper/pro
// @version      1.1.6.20270102
// @description  Civitai 图片与视频快捷收藏、生成参数和记录管理，Civitai / Liblib 模型资料 V2
// @author       kaiery
// @homepageURL  https://github.com/kaiery/liblib_helper
// @run-at       document-idle
// @match        https://civitai.com/images*
// @match        https://civitai.red/images*
// @match        https://civitai.com/posts/*
// @match        https://civitai.red/posts/*
// @match        https://www.liblib.ai/modelinfo/*
// @match        https://www.liblib.art/modelinfo/*
// @match        https://civitai.com/models/*
// @match        https://civitai.red/models/*
// @grant        GM_xmlhttpRequest
// @connect      *
// @license      GPL-3.0-only
// ==/UserScript==

/*
 * Civitai Helper Pro — Copyright (C) 2026 kaiery
 * SPDX-License-Identifier: GPL-3.0-only
 * Modified 2026-12-31 by kaiery. Combines model archiving and individual media
 * downloads in a shared panel, with separate retry and history management.
 * Derived from Civitai Helper 4.0.2 (MIT), https://github.com/kaiery/liblib_helper
 * and Civitai Image Saver 1.2.2 (GPL-3.0), https://github.com/kaiery/civitai_image_saver
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of version 3 of the GNU General Public License
 * as published by the Free Software Foundation.
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY, without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see https://www.gnu.org/licenses/gpl-3.0.html.
 *
 * Original Helper notice (LICENSE-MIT):
 * MIT License
 *
 * Copyright (c) 2024 kaiery
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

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
            }
        };

        return api;
    }

    // 二进制请求保留 GM 进度、备用请求头和视频 Range。取消时中止请求和未提交的写流。
    function gmRequestMedia(url, options, headers = {}, omitReferer = false) {
        const { signal, referer, onProgress } = options;
        const responseType = options.responseType || 'arraybuffer';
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
                method: 'GET', url, responseType, timeout: responseType === 'blob' ? 180000 : 60000,
                headers: { Accept: '*/*', ...(!omitReferer && referer && { Referer: referer }), ...headers },
                withCredentials: true, anonymous: false,
                onprogress: event => {
                    if (!headers.Range && event.total) onProgress?.(event.loaded / event.total);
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
            response = await gmRequestMedia(url, options);
        } catch (_) {
            response = await gmRequestMedia(url, options, {}, true);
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
                        const response = await gmRequestMedia(url, options, { Range: 'bytes=' + offset + '-' + end });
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
        const primary = new Set(), downloads = new Set(), reviews = new Set();
        for (const link of document.querySelectorAll('a[href*="/api/download/models/"], a[href*="/reviews?"]')) {
            const href = link.getAttribute('href');
            // 作者正文可包含其他模型的直链，旧版面板也可能只用 CSS 隐藏。
            if (!href || link.closest('a[rel~="ugc" i], .mantine-Spoiler-content, [class*="RenderHtml_htmlRenderer"], ' +
                '[class*="recommend" i], [class*="comment" i], [hidden], [inert], [aria-hidden="true"]')) continue;
            let target;
            try { target = new URL(href, url); } catch (_) { continue; }
            if (target.origin !== url.origin) continue;
            const download = target.pathname.match(/^\/api\/download\/models\/(\d+)\/?$/);
            if (link.checkVisibility?.({ visibilityProperty: true }) === false) continue;
            if (download) {
                downloads.add(download[1]);
                if (link.matches?.('.mantine-Button-root[data-block="true"]')) primary.add(download[1]);
            }
            if (target.pathname === '/models/' + modelId + '/reviews' && target.searchParams.has('modelVersionId')) {
                for (const id of target.searchParams.getAll('modelVersionId')) reviews.add(id);
            }
        }
        // 下载入口随版本切换，地址栏和评论链接可能滞后。仅比较同一层级的 ID，API 仍须核实归属。
        const address = new Set(url.searchParams.getAll('modelVersionId'));
        const hints = primary.size ? primary : downloads.size ? downloads : address.size ? address : reviews;
        const source = hints === address ? '地址栏' : hints === reviews ? '评论链接' : '下载按钮';
        requireValue([...hints].every(value => /^\d+$/.test(value)), source + '中的版本号无效，请重新选择版本');
        requireValue(hints.size <= 1, source + '指向多个版本（' + [...hints].slice(0, 4).join('、') + '），请重新选择版本');
        if (!hints.size) {
            const codes = Array.from(document.querySelectorAll('.mantine-Code-root'), getTextContentNormalized)
                .filter(value => /^\d+$/.test(value));
            if (codes.length === 2 && codes[0] === modelId) hints.add(codes[1]);
        }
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
        const ambiguousFile = file && files.some(other => other !== file && other.name === file.name);
        if (file) {
            requireValue(validName(file.name), '所选模型文件名非法，已停止写入');
            if (ambiguousFile) {
                const id = identifier(file.id, job.warn, '文件 ID');
                requireValue(id && files.filter(item => identifier(item.id) === id).length === 1, '同名文件无法消歧，请改选文件');
            }
        }
        const modelUrl = new URL(page.modelPath, page.origin);
        modelUrl.searchParams.set('modelVersionId', versionId);
        return {
            model, ver, file, modelFile: file?.name ?? null, modelId: page.modelId, versionId,
            modelUrl: modelUrl.href,
            images: ver.images, extra: {}, ambiguousFile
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
            missingMediaList: !Array.isArray(images), ambiguousFile: data.ambiguousFile,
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

    async function requestGeneration(origin, id, job) {
        // tRPC 需要数字字面量，先限定十进制词法，再原样写入请求，绝不经过浮点转换。
        requireValue(/^(?:0|[1-9]\d*)$/.test(id), '无法核实可查询的媒体 ID');
        const input = '{"json":{"id":' + id + ',"authed":true}}';
        const url = origin + '/api/trpc/image.getGenerationData?input=' + encodeURIComponent(input);
        return requestJson(url, {}, job);
    }

    async function getImageExample(target, record, job) {
        const result = await requestGeneration(target.origin, record.imageId, job);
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

    // 旧 TXT 只能确认目录归属。图片还须有独立的媒体 ID，且文件可解码、尺寸相符。
    async function legacyImage(dir, row) {
        const { record, url } = row;
        if (record.type !== 'image' || !url || !/^[1-9]\d*$/.test(record.imageId)) return null;
        const name = mediaFilename(url, record.type, record.imageId);
        if (splitFilename(name).name !== record.imageId) return null;
        const handle = await fileAt(dir, name);
        if (!handle) return null;
        const file = await handle.getFile();
        if (!file.size || typeof createImageBitmap !== 'function') return null;
        let bitmap;
        try {
            // Civitai 的 .jpeg 链接也可能返回 PNG，以实际图像为准。
            bitmap = await createImageBitmap(file);
            if ((record.width && record.width !== bitmap.width) || (record.height && record.height !== bitmap.height)) return null;
            return name;
        } catch (_) {
            return null;
        } finally {
            bitmap?.close();
        }
    }

    async function saveMediaFile(dir, target, row, external, job, coverSource = null) {
        const { url, record } = row;
        const label = external ? '封面' : '媒体下载';
        const desired = mediaFilename(url, record.type, record.imageId);
        const destination = external ? target.directory + '.' + splitFilename(desired).extension : desired;
        // 外部封面只有模型名，不能据此认定是本次首图。和已确认的示例逐字节核对。
        if (coverSource) {
            const old = await fileAt(dir, destination);
            if (old) {
                const file = await old.getFile();
                if (file.size === coverSource.byteLength) {
                    const bytes = new Uint8Array(await file.arrayBuffer());
                    if (bytes.every((value, index) => value === coverSource[index])) return destination;
                }
            }
        }
        const name = await freeMediaName(dir, destination);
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
        if (coverSource) {
            checkCancelled(job.signal);
            await writeStream(lazyFile, stream => stream.write(coverSource));
            return handle.name || name;
        }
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
        let reused = 0;
        async function saveCover(row, old) {
            checkCancelled(job.signal);
            const { record } = row;
            const existing = row.externalCover || (old?.isCover ? previous.model.cover.fileName : null);
            try {
                if (await localFile(root, existing)) {
                    externalCover = existing;
                } else {
                    let source = null;
                    if (job.legacy && record.type === 'image' && record.fileName && record.imageId) {
                        const file = await (await fileAt(dir, record.fileName)).getFile();
                        requireValue(file.size > 0, '示例图片为空，请重试');
                        source = new Uint8Array(await file.arrayBuffer());
                    }
                    externalCover = await saveMediaFile(root, target, row, true, job, source);
                }
                row.externalCover = externalCover;
                row.coverFailed = false;
            } catch (error) {
                checkCancelled(job.signal);
                row.coverFailed = true;
                job.warn('外部封面下载失败 · ' + mediaLabel(row) + ' · ' + reason(error));
            }
            job.advance('封面');
        }
        for (const row of target.rows) {
            checkCancelled(job.signal);
            const { record } = row;
            const old = prior.get(record.imageId);
            prior.delete(record.imageId);
            const label = mediaLabel(row);
            // 仅首次接管旧版目录时先落实示例，再用它核对同名外部封面。
            if (record.isCover && !job.legacy) await saveCover(row, old);
            let name = record.fileName || old?.fileName;
            if (!name && job.legacy) {
                name = await legacyImage(dir, row);
                if (name) reused++;
            }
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
            if (record.isCover && job.legacy) await saveCover(row, old);
        }
        if (reused) job.info('已复用旧版示例图片 ' + reused + ' 张');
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
        if (!text) return false;
        const otherSite = target.common.source === 'civitai' ? /^uuid:\s*\S+/m : /^modelVersionId:\s*\S+/m;
        requireValue(!otherSite.test(text), '现有 TXT 属于其他平台，请改选目录');
        const identity = target.common.source === 'civitai'
            ? { modelId: target.common.modelId, modelVersionId: target.common.modelVersionId, modelFile: target.common.modelFile }
            : { uuid: target.details.sourceExtra.uuid };
        let verified = target.common.source === 'civitai' && !target.ambiguousFile;
        for (const [key, value] of Object.entries(identity)) {
            const matches = [...text.matchAll(new RegExp('^' + key + ':[ \\t]*(.+?)[ \\t]*$', 'gm'))];
            requireValue(matches.every(m => m[1] === value), '旧 TXT 的模型、版本或文件不符，请改选目录');
            if (!value || matches.length !== 1) verified = false;
        }
        return verified;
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
                job.txtFailed = true;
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
        job.legacy = !previous && await checkLegacyIdentity(dir, target);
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

    function saveOutcome(target, job, warnings) {
        const { rows } = target;
        // 外部封面和示例是两个独立文件，重试后只统计仍未保存的文件。
        const missingFiles = rows.filter(row => row.coverFailed).length +
            rows.filter(row => row.record.mediaStatus !== 'local').length;
        const missingParams = rows.filter(row => row.problem).length;
        const issues = [];
        if (missingFiles) issues.push('文件下载不完整（缺 ' + missingFiles + ' 个文件）');
        if (missingParams) issues.push(missingParams + ' 个示例的生成参数读取失败');
        return {
            title: issues.join('，') || (warnings.size ? '保存完成' : '保存完整成功'),
            issue: [missingFiles && missingFiles + ' 个文件下载失败',
                missingParams && missingParams + ' 个示例参数读取失败',
                target.missingMediaList && '未取得媒体列表，请重新保存',
                job.txtFailed && '兼容 TXT 保存失败'].filter(Boolean).join('，')
        };
    }

    async function startSave(source, button, controls, retry = null) {
        const selection = controls.feedback.begin(retry?.selection);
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
            controls.compat.disabled = true;
        }
        progress?.start();
        let title, issue, retryTask, target, result = null;
        try {
            const page = retry ? null : snapshotPage(source, job.warn);
            job.stage = '选择目录';
            const root = retry?.root || await window.showDirectoryPicker({ mode: 'readwrite' });
            job.stage = '核对模型、版本和文件';
            target = retry?.target ?? collectTarget(page, source === 'civitai'
                ? await loadCivitai(page, job) : await loadLiblib(page, job), job);
            const collectionWarnings = [...warnings];
            checkCancelled(job.signal);
            result = await withDirectoryLock(target.directory, () => saveTarget(root, target, job));
            const retryable = target.rows.some(row => row.coverFailed || row.record.mediaStatus === 'failed' ||
                (row.problem && source === 'civitai' && /^\d+$/.test(row.record.imageId)));
            if (retryable) {
                retryTask = { target, root, compat: job.compat, collectionWarnings, selection };
                job.info('可点击“重试失败项”补齐本次任务');
            }
            ({ title, issue } = saveOutcome(target, job, warnings));
        } catch (error) {
            title = error?.name === 'AbortError' ? '保存已取消' : '保存失败';
            if (error?.name !== 'AbortError') issue = '保存失败 · ' + reason(error);
            warnings.add(job.stage + ' · ' + reason(error));
        } finally {
            if (controls.cancel) {
                controls.cancel.hidden = true;
                controls.cancel.onclick = null;
                controls.compat.disabled = false;
            }
            progress?.reset();
        }
        const name = target?.common.modelVersionName || target?.common.modelVersionId || selection.version;
        const message = [title, ...warnings, ...notes];
        if (name) message.push('模型版本 · ' + name);
        controls.log(message.join('\n'), !!issue);
        controls.feedback.finish(selection, { name, issue, retryTask, failed: !result, retried: !!retry });
        return result;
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

    const helperPanelId = 'kaiery-civitai-helper-pro-panel';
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
        if (parent && panelEl.dataset.helperSite !== 'civitai') {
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
            // 状态行和日志可能改变面板高度，不能用上次贴近视口底部时的限高来测量。
            panelEl.style.maxHeight = 'none';
            const panelHeight = Math.max(120, Math.ceil(panelEl.getBoundingClientRect().height || panelEl.offsetHeight || 220));

            const canPlaceRight = (viewportWidth - rect.right) >= width + gap + 12;
            const canPlaceLeft = rect.left >= width + gap + 12;
            const canPlaceAbove = rect.top >= panelHeight + gap + 72;
            const bottomLimit = Math.max(12, viewportHeight - panelHeight - 16);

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
    // Civitai Image Saver：以媒体 ID 独立保存图片、视频及元数据
    // ---------------------------------------------------------------
    function flattenPromptText(text) {
        if (typeof text !== 'string') return text;
        return text
            .replace(/\r?\n+/g, ' ')
            .replace(/[ \t]{2,}/g, ' ')
            .trim();
    }

    // 视频优先使用 MP4 source，其次使用播放器当前地址；不使用 poster 封面。
    function getMediaInfo(anchor, imageId) {
        const video = anchor.tagName === 'VIDEO' ? anchor : anchor.querySelector('video');
        const img = anchor.tagName === 'IMG' ? anchor : anchor.querySelector('img');
        if (!video && !img) return null;
        const sources = video ? Array.from(video.querySelectorAll('source')) : [];
        const mp4 = sources.find(source => source.type === 'video/mp4' || /\.mp4(?:[?#]|$)/i.test(source.src));
        const candidates = video
            ? [mp4?.src, video.currentSrc, video.getAttribute('src'), ...sources.map(source => source.src)]
            : [img.currentSrc, img.getAttribute('src')];
        const urls = [];
        for (const candidate of candidates) {
            if (!candidate) continue;
            try {
                const parsed = new URL(candidate, window.location.origin);
                if (!/\.(?:m3u8|mpd)$/i.test(parsed.pathname) && !urls.includes(parsed.href)) urls.push(normalizeUrl(parsed.href));
            } catch (_) { /* 等待有效的懒加载地址 */ }
        }
        if (!urls.length) return null;
        const url = new URL(urls[0]);
        const sourceUrl = url.toString();
        const parts = url.pathname.split('/');
        const extension = parts.at(-1).match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
        const type = video || /^(mp4|webm|mov|m4v)$/.test(extension || '') ? 'video' : 'image';
        const ext = extension || (type === 'video' ? 'mp4' : 'jpeg');
        // 只改写已识别的 Civitai CDN 转换路径，保留查询参数及视频文件名。
        if (/(^|\.)civitai\.(com|red)$/.test(url.hostname) && parts.at(-2)?.includes('=')) {
            parts[parts.length - 2] = type === 'video' ? 'transcode=true,original=true' : 'original=true';
            if (type === 'image') parts[parts.length - 1] = `${imageId}.${ext}`;
            url.pathname = parts.join('/');
        }
        return { type, ext, sourceUrl, sourceUrls: urls, originalUrl: url.toString() };
    }

    const savedImagesKey = 'civitai_saved_images_v1';
    const preferencesKey = 'kaiery-helper-pro-ui-v1';
    const cardSelector = 'a[href*="/images/"]';

    function cardId(anchor) {
        try {
            const url = new URL(anchor.getAttribute('href'), window.location.origin);
            return isCivitaiOrigin(url) && url.pathname.match(/^\/images\/([1-9]\d*)\/?$/)?.[1] || null;
        } catch (_) { return null; }
    }

    function downloadBlob(blob, name) {
        requireValue(validName(name), '下载文件名无效');
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.hidden = true;
        document.body.appendChild(a);
        try { a.click(); }
        finally {
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60000);
        }
    }

    function downloadJson(value, name) {
        downloadBlob(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }), name);
    }

    async function fetchMediaBlob(url, type, fallbackExt, signal) {
        const cdn = /(^|\.)civitai\.(com|red)$/.test(new URL(url).hostname);
        let blob, mime, length, encoding;
        if (cdn && typeof GM_xmlhttpRequest === 'function') {
            const result = await gmRequestMedia(url, { signal, responseType: 'blob' });
            const header = name => parseHeaderValue(result.responseHeaders, name);
            mime = header('content-type');
            length = header('content-length');
            encoding = header('content-encoding');
            if (result.status === 206) {
                // 部分响应不能作为完整文件下载。复用模型下载器的连续性校验与分片重试。
                const parts = [];
                const file = { async createWritable() {
                    return { write: chunk => parts.push(chunk), close() {}, abort() { parts.length = 0; } };
                } };
                await gmDownloadRangeToFile(url, file, { type, signal, onProgress() {} });
                blob = new Blob(parts, { type: mime || result.response?.type });
                length = null;
            } else {
                requireValue(result.status === 200, 'HTTP ' + Number(result.status));
                blob = result.response;
            }
        } else {
            const res = await fetch(url, { signal });
            requireValue(res.status === 200, 'HTTP ' + Number(res.status));
            blob = await res.blob();
            mime = res.headers?.get('content-type');
            length = res.headers?.get('content-length');
            encoding = res.headers?.get('content-encoding');
        }
        checkCancelled(signal);
        // 脚本管理器可能从另一个 window 返回 Blob，不能依赖当前作用域的 instanceof。
        requireValue(blob?.size > 0 && typeof blob.slice === 'function' &&
            Object.prototype.toString.call(blob) === '[object Blob]', '未取得有效媒体文件');
        requireValue(!length || encoding || integer(length) === blob.size, '媒体长度不完整');
        const types = [mime, blob.type].map(t => (t || '').split(';')[0].trim().toLowerCase())
            .filter(t => t && t !== 'application/octet-stream');
        requireValue(types.every(t => t.startsWith(type + '/') && !/mpegurl|dash\+xml/.test(t)), '媒体类型不符');
        const extensions = {
            'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-m4v': 'm4v',
            'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif'
        };
        const safeExt = type === 'video' ? (isVideoExt(fallbackExt) ? fallbackExt : 'mp4')
            : (imageExtension.test(fallbackExt) ? fallbackExt : 'jpeg');
        return { blob, ext: extensions[types[0]] || safeExt };
    }

    async function quickMedia(media, stem, signal) {
        const { type, sourceUrls, originalUrl } = media;
        const candidates = type === 'video' ? [...sourceUrls, originalUrl] : [originalUrl, ...sourceUrls];
        const errors = new Set();
        for (const url of new Set(candidates)) {
            try {
                const ext = new URL(url).pathname.match(/\.([a-z0-9]+)$/i)?.[1] || media.ext;
                const file = await fetchMediaBlob(url, type, ext, signal);
                checkCancelled(signal);
                downloadBlob(file.blob, stem + '.' + file.ext);
                return url;
            } catch (error) {
                checkCancelled(signal);
                errors.add(reason(error));
            }
        }
        const link = publicUrl(sourceUrls[0]);
        throw new SaveError(([...errors].join('、') || '未找到可用媒体地址') +
            (link ? '\n可手动检查播放或图片地址 ' + link : ''));
    }

    async function quickMetadata(origin, id, type, job) {
        const response = await requestGeneration(origin, id, job);
        const data = response?.result?.data?.json;
        requireValue(!response?.error && isObject(data), '站点未返回生成参数');
        const ids = [data.id, data.imageId, data.mediaId, data.meta?.imageId];
        requireValue(ids.every(value => value == null || identifier(value) === id), '返回的媒体 ID 不符');
        requireValue(!['image', 'video'].includes(data.type) || data.type === type, '返回的媒体类型不符');
        requireValue(data.meta == null || isObject(data.meta), '生成参数格式错误');
        const resources = Array.isArray(data.resources) ? data.resources : [];
        const meta = { ...data.meta, prompt: flattenPromptText(data.meta?.prompt),
            negativePrompt: flattenPromptText(data.meta?.negativePrompt) };
        // 多个资源不代表第一项就是本图所属模型。未能唯一确认时只保留资源列表。
        const single = resources.length === 1 ? resources[0] : null;
        const modelId = identifier(data.modelId ?? single?.modelId);
        const versionId = identifier(data.modelVersionId ?? data.versionId ??
            (modelId && identifier(single?.modelId) === modelId ? single?.modelVersionId ?? single?.versionId : null));
        return { type: data.type ?? type, mediaType: type, mediaId: id, modelId, versionId, meta, resources };
    }

    // 只为收藏命名短暂缓存最近一个模型，模型资料保存仍使用点击时的独立请求。
    let namingCache;
    async function namingModel(page, job) {
        const url = page.origin + '/api/v1/models/' + page.modelId;
        if (namingCache?.url === url && Date.now() < namingCache.expires) return namingCache.model;
        const signal = globalThis.AbortSignal?.any && AbortSignal.timeout
            ? AbortSignal.any([job.signal, AbortSignal.timeout(5000)]) : job.signal;
        const model = await requestJson(url, {}, { ...job, signal });
        if (identifier(model?.id) !== page.modelId) return null;
        namingCache = { url, model, expires: Date.now() + 60000 };
        return model;
    }

    // 只有模型接口明确列出的同一媒体才能使用该版本的文件名前缀。
    async function modelPrefix(page, id, type, job) {
        if (!page) return null;
        const model = await namingModel(page, job);
        const versions = model?.modelVersions?.filter(v => !page.version || identifier(v?.id) === page.version);
        if (versions?.length !== 1) return null;
        const ver = versions[0];
        const version = identifier(ver?.id);
        if (!version) return null;
        if (ver.modelId != null && identifier(ver.modelId) !== page.modelId) return null;
        if (!ver.images?.some(item => item && mediaId(item, 'civitai', item.url) === id && (!item.type || item.type === type) &&
            (item.modelId == null || identifier(item.modelId) === page.modelId) &&
            (item.modelVersionId == null || identifier(item.modelVersionId) === version))) return null;
        const files = ver.files?.length === 1 ? ver.files : ver.files?.filter(f => f?.primary === true);
        const file = files?.length === 1 ? files[0] : null;
        if (!file?.name || (file.modelVersionId != null && identifier(file.modelVersionId) !== version) ||
            (file.modelId != null && identifier(file.modelId) !== page.modelId)) return null;
        const prefix = safeStem(file.name.replace(/\.[^.]+$/, '').replace(/[/\\?%*:|"<>~\s\x00-\x1f]+/g, '_'));
        return { prefix, modelId: page.modelId, versionId: version };
    }

    function parseRecords(raw) {
        const rows = parseResponse(raw);
        requireValue(Array.isArray(rows), '需要 CIS 导出的 JSON 数组');
        const records = new Map();
        for (const row of rows) {
            const id = identifier(row?.id);
            requireValue(isObject(row) && /^[1-9]\d*$/.test(id) &&
                (row.ts == null || integer(row.ts) !== null) &&
                (row.metadataSaved == null || typeof row.metadataSaved === 'boolean') &&
                (row.mediaType == null || ['image', 'video'].includes(row.mediaType)), '记录格式错误，未更改历史');
            const entry = { id, mid: identifier(row.mid), vid: identifier(row.vid), ts: integer(row.ts) ?? 0,
                mediaType: row.mediaType, metadataSaved: row.metadataSaved, url: publicUrl(row.url) || '' };
            if (typeof row.stem === 'string' && row.stem.endsWith('_' + id) && validName(row.stem + '.json')) {
                entry.stem = row.stem;
            }
            if (!records.has(id) || entry.ts > records.get(id).ts) records.set(id, entry);
        }
        return records;
    }

    function mergeRecords(existing, incoming) {
        const records = new Map(existing);
        for (const [id, entry] of incoming) {
            if (!records.has(id) || entry.ts > records.get(id).ts) records.set(id, entry);
        }
        return records;
    }

    function addElement(parent, tag, text, className) {
        const el = document.createElement(tag);
        if (text) el.textContent = text;
        if (className) el.className = className;
        if (tag === 'button') el.type = 'button';
        parent.appendChild(el);
        return el;
    }

    function createProPanel(panel, dragBar, controls) {
        const style = addElement(document.head || document.body, 'style');
        style.textContent = [
            '#kaiery-civitai-helper-pro-panel { font: 13px/1.5 system-ui,sans-serif; color: #f1f3f5; color-scheme: dark; }',
            '#kaiery-civitai-helper-pro-panel[hidden], #kaiery-civitai-helper-pro-panel [hidden] { display:none!important }',
            '#kaiery-civitai-helper-pro-panel label { display:flex; gap:6px; align-items:center; cursor:pointer }',
            '#kaiery-civitai-helper-pro-panel input { margin:0; accent-color:#228be6; }',
            '.chp-section { display:grid; gap:8px; padding:6px 0; overflow-wrap:anywhere; }',
            '.chp-section > :empty:not(button,input,textarea) { display:none }',
            '.chp-toolbar { display:flex; justify-content:center; gap:10px; padding:6px 0 1px; }',
            '.chp-toolbar button { display:inline-flex; align-items:center; gap:6px; font:inherit; padding:5px 12px; border:1px solid #495057; border-radius:7px; background:#303238; color:#dee2e6; cursor:pointer; }',
            '.chp-toolbar button:hover { background:#3c4149; color:white }',
            '.chp-toolbar button[aria-pressed=true], .chp-toolbar button[aria-expanded=true] { color:#a5d8ff; border-color:#3575ad; background:#203f5b }',
            '.chp-toolbar button[data-unread=true]::after { content:""; width:6px; height:6px; background:#ffa94d; border-radius:50% }',
            '.chp-toolbar svg { display:block; flex:none; width:17px; height:17px }',
            '.chp-drawer { margin-top:10px; padding:10px 0 0; border-top:1px solid #41434b; }',
            '.chp-actions { display:flex; flex-wrap:wrap; gap:6px; }',
            '.chp-actions button, .chp-small { flex:auto; background:#373a40; border:1px solid #52555d; color:#e9ecef; border-radius:5px; cursor:pointer; font:inherit; padding:5px 8px; }',
            '.chp-actions button:hover, .chp-small:hover { background:#495057; color:white }',
            '.chp-actions .chp-overwrite { color:#ffb4b4 }',
            '.chp-small { flex:none; padding:2px 6px; font-size:12px }',
            '.chp-log { box-sizing:border-box; width:100%; min-height:110px; resize:vertical; padding:7px; font:12px/1.6 system-ui; background:#191b1e; color:#dee2e6; border:0; border-radius:4px; }',
            '.chp-card { position:relative!important }',
            '.chp-badge { position:absolute; left:6px; top:6px; z-index:10; display:inline-flex; align-items:center; border:1px solid #ffffff40; border-radius:5px; padding:4px 7px; background:#1864abed; color:white; font:700 11px/1.3 system-ui; cursor:pointer; box-shadow:0 1px 5px #0005; user-select:none; }',
            '.chp-badge { pointer-events:auto!important; touch-action:manipulation; }',
            '.chp-badge:hover, .chp-badge:focus-visible { filter:brightness(1.2); outline:1px solid white; }',
            '.chp-badge[data-state="SAVED"] { background:#087f5bed }',
            '.chp-badge[data-state="MEDIA ONLY"] { background:#995200ed }',
            '.chp-badge[data-state="RETRY"] { background:#c92a2aed }',
            '.chp-badge[data-state="SAVING"] { background:#343a40ed }'
        ].join('\n');
        let prefs = {};
        try {
            const stored = JSON.parse(localStorage.getItem(preferencesKey));
            if (isObject(stored)) prefs = stored;
        } catch (_) {}
        function remember(key, value) {
            prefs[key] = value;
            try { localStorage.setItem(preferencesKey, JSON.stringify(prefs)); } catch (_) {}
        }
        function layout() {
            requestAnimationFrame(() => positionCivitaiFloatingPanel(panel));
        }
        const minimize = addElement(dragBar, 'button', '', 'chp-small');
        const body = addElement(panel, 'div');
        function collapse(value) {
            body.hidden = value;
            minimize.textContent = value ? '展开' : '收起';
            minimize.setAttribute('aria-expanded', String(!value));
        }
        collapse(prefs.minimized === true);
        minimize.onclick = () => {
            collapse(!body.hidden);
            remember('minimized', body.hidden);
            layout();
        };
        const model = addElement(body, 'div', '', 'chp-section');
        model.dataset.section = 'model';
        const toolbar = addElement(body, 'div', '', 'chp-toolbar');
        function toolButton() {
            const button = addElement(toolbar, 'button');
            const ns = 'http://www.w3.org/2000/svg';
            const svg = document.createElementNS(ns, 'svg');
            for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
                'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
                svg.setAttribute(name, value);
            }
            const path = document.createElementNS(ns, 'path');
            svg.appendChild(path);
            button.appendChild(svg);
            const caption = addElement(button, 'span');
            return { button, path, caption };
        }
        const eye = toolButton();
        const enabled = eye.button;
        enabled.dataset.helperAction = 'badges';
        function setBadges(visible) {
            enabled.setAttribute('aria-pressed', String(visible));
            enabled.title = visible ? '隐藏下载角标' : '显示下载角标';
            eye.caption.textContent = visible ? '隐藏' : '显示';
            eye.path.setAttribute('d', visible
                ? 'M3 3l18 18M9.6 5.3C15 4 20 8 22 12a17 17 0 0 1-3.3 4.3M6 6.7A18 18 0 0 0 2 12c4 7 10 9 15 5.4M10 10a3 3 0 0 0 4 4'
                : 'M2 12Q6 5 12 5T22 12Q18 19 12 19T2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0');
        }
        setBadges(prefs.showBadges !== false);
        const journal = toolButton();
        journal.path.setAttribute('d', 'M9 5H6a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zM8 12h8M8 16h6');
        journal.caption.textContent = '日志';
        journal.button.title = '操作日志、收藏记录与保存选项';
        const cancelButton = addElement(body, 'button', '取消收藏下载', 'chp-small');
        cancelButton.hidden = true;
        const media = addElement(body, 'div', '', 'chp-section chp-drawer');
        media.id = 'chp-log-drawer';
        journal.button.setAttribute('aria-controls', media.id);
        function showLog(open) {
            media.hidden = !open;
            journal.button.setAttribute('aria-expanded', String(open));
            delete journal.button.dataset.unread;
        }
        showLog(false);
        journal.button.onclick = () => {
            showLog(media.hidden);
            layout();
        };
        const logArea = addElement(media, 'textarea', '', 'chp-log');
        logArea.readOnly = true;
        logArea.placeholder = '暂无操作记录';
        logArea.setAttribute('aria-label', '操作日志');
        const settings = addElement(media, 'div');
        const stats = addElement(media, 'div');
        stats.style.color = '#adb5bd';
        const actions = addElement(media, 'div', '', 'chp-actions');
        const importButton = addElement(actions, 'button', '导入记录');
        const exportButton = addElement(actions, 'button', '导出记录');
        const picker = addElement(media, 'input');
        picker.type = 'file';
        picker.accept = '.json,application/json';
        picker.hidden = true;
        const dialog = addElement(media, 'div');
        dialog.hidden = true;
        const preview = addElement(dialog, 'p');
        const choices = addElement(dialog, 'div', '', 'chp-actions');
        const merge = addElement(choices, 'button', '合并');
        const replace = addElement(choices, 'button', '覆盖', 'chp-overwrite');
        const cancel = addElement(choices, 'button', '取消');
        function log(text, error = false) {
            const line = '[' + new Date().toLocaleTimeString() + '] ' + displayText(text);
            logArea.value = (line + '\n' + (logArea.value || '')).slice(0, 12000);
            logArea.scrollTop = 0;
            if (error && media.hidden) journal.button.dataset.unread = 'true';
        }
        controls.log = log;
        return { model, settings, enabled, setBadges, stats, importButton, exportButton, picker, dialog, preview,
            merge, replace, cancel, cancelButton, log, remember, layout };
    }

    function createLibrary(ui, refresh) {
        let records = new Map();
        let incoming = null;
        let lastRaw;
        function read() {
            const raw = localStorage.getItem(savedImagesKey) ?? '[]';
            return raw === lastRaw ? records : parseRecords(raw);
        }
        function render(id) {
            ui.stats.textContent = '已记录 ' + records.size.toLocaleString() + ' 项媒体';
            refresh(id);
        }
        function write(next, id) {
            const raw = JSON.stringify([...next.values()]);
            localStorage.setItem(savedImagesKey, raw);
            lastRaw = raw;
            records = next;
            render(id);
        }
        function load() {
            lastRaw = undefined;
            try { records = read(); }
            catch (_) { ui.log('无法读取 CIS 记录，原数据已保留，请检查浏览器存储。', true); }
            render();
        }
        load();
        window.addEventListener('storage', event => {
            if (event.key === savedImagesKey || event.key === null) load();
        });
        ui.exportButton.onclick = () => {
            try {
                downloadJson([...records.values()], 'civitai_saved_' + new Date().toISOString().slice(0, 10) + '.json');
                ui.log('已发起导出，共 ' + records.size + ' 条记录');
            } catch (error) { ui.log('导出记录失败 · ' + reason(error), true); }
        };
        ui.importButton.onclick = () => ui.picker.click();
        function close() {
            incoming = null;
            ui.dialog.hidden = true;
            ui.importButton.disabled = false;
            ui.layout();
        }
        ui.picker.onchange = async () => {
            const file = ui.picker.files?.[0];
            ui.picker.value = '';
            if (!file) return;
            ui.importButton.disabled = true;
            try {
                incoming = parseRecords(await file.text());
                requireValue(incoming.size > 0, '导入文件没有有效记录');
                ui.preview.textContent = '导入 ' + incoming.size + ' 条记录。合并时保留较新记录，覆盖会替换本地全部记录。';
                ui.dialog.hidden = false;
                ui.layout();
            } catch (error) {
                close();
                ui.log('导入失败 · ' + reason(error), true);
            }
        };
        function commit(overwrite) {
            if (!incoming) return;
            if (overwrite && !window.confirm('确认用导入文件替换全部本地收藏记录？')) return;
            try {
                write(overwrite ? incoming : mergeRecords(read(), incoming));
                ui.log((overwrite ? '覆盖' : '合并') + '完成，共 ' + records.size + ' 条记录');
                close();
            } catch (error) { ui.log('导入未完成，原记录已保留 · ' + reason(error), true); }
        }
        ui.merge.onclick = () => commit(false);
        ui.replace.onclick = () => commit(true);
        ui.cancel.onclick = close;
        return {
            get: id => records.get(id),
            save(record) {
                try {
                    const latest = new Map(read());
                    latest.set(record.id, record);
                    write(latest, record.id);
                } catch (error) {
                    records.set(record.id, record);
                    render(record.id);
                    ui.log('下载已触发，记录仅保留在当前页面 · ' + reason(error), true);
                }
            }
        };
    }

    function detailId() {
        return window.location.pathname.match(/^\/images\/([1-9]\d*)\/?$/)?.[1] || null;
    }

    // 查看器经常把竖图放进全屏的 contain 容器，角标要贴在实际画面上。
    function mediaBounds(node) {
        const rect = node.getBoundingClientRect();
        let { left, top, width, height } = rect;
        const naturalWidth = node.naturalWidth || node.videoWidth;
        const naturalHeight = node.naturalHeight || node.videoHeight;
        const css = getComputedStyle(node);
        if (css.visibility !== 'visible' || css.opacity === '0') return null;
        if (naturalWidth && naturalHeight && /^(contain|scale-down)$/.test(css.objectFit)) {
            const scale = Math.min(width / naturalWidth, height / naturalHeight, css.objectFit === 'scale-down' ? 1 : Infinity);
            const [x, y] = css.objectPosition.split(' ');
            const offset = (value, gap) => value?.endsWith('%') ? gap * parseFloat(value) / 100 : parseFloat(value) || 0;
            left += offset(x, width - naturalWidth * scale);
            top += offset(y, height - naturalHeight * scale);
            width = naturalWidth * scale;
            height = naturalHeight * scale;
        }
        const right = Math.min(window.innerWidth, left + width);
        const bottom = Math.min(window.innerHeight, top + height);
        left = Math.max(0, left);
        top = Math.max(0, top);
        if (right - left < 96 || bottom - top < 96) return null;
        return { left, top, area: (right - left) * (bottom - top) };
    }

    function findDetailMedia(id, previous) {
        let best;
        for (const node of document.querySelectorAll('img, video')) {
            if (node.closest(cardSelector + ', [hidden], [aria-hidden="true"], [inert], nav, header, aside, [role="navigation"]')) continue;
            if (node.checkVisibility && !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
            const bounds = mediaBounds(node);
            if (!bounds) continue;
            const media = getMediaInfo(node, id);
            if (!media) continue;
            const declared = node.closest('[data-image-id]')?.getAttribute('data-image-id');
            const urlId = mediaId({}, 'civitai', media.sourceUrl);
            if ((declared && declared !== id) || (urlId && urlId !== id)) continue;
            // 切换上一张/下一张时，地址栏可能先变，旧媒体还挂在查看器内。
            if (previous && previous.id !== id && previous.source === media.sourceUrl) continue;
            const verified = declared === id || urlId === id;
            const score = bounds.area * (verified ? 4 : 1);
            if (!best || score > best.score) best = { id, node, media, bounds, score };
        }
        return best;
    }

    function createCollection(ui) {
        const active = new Map();
        const badgesVisible = () => ui.enabled.getAttribute('aria-pressed') === 'true';
        const failures = new Map();
        // JSON 单独成功时只在本页保存补下载信息，不计入已保存媒体。
        const pendingMedia = new Map();
        const cards = new WeakMap();
        let library;
        function paint(badge, id) {
            const record = library?.get(id);
            let state = 'SAVE', title = '下载媒体与 JSON';
            if (active.has(id)) {
                state = 'SAVING';
                title = '下载中';
            } else if (failures.has(id)) {
                state = 'RETRY';
                title = failures.get(id);
            } else if (record?.metadataSaved === false) {
                state = 'MEDIA ONLY';
                title = '媒体下载已触发，点击只补 JSON';
            } else if (record) {
                state = 'SAVED';
                title = '已有保存记录，点击重新下载';
            }
            // 根据脚本状态更新，避免翻译插件插入的子节点在按下与松开之间被反复替换。
            if (badge.dataset.state !== state) {
                badge.dataset.state = state;
                badge.textContent = state;
            }
            badge.title = title;
        }
        function refresh(id) {
            for (const badge of document.querySelectorAll(id ? '.chp-badge[data-media-id="' + id + '"]' : '.chp-badge')) {
                paint(badge, badge.dataset.mediaId);
            }
        }
        library = createLibrary(ui, id => {
            if (!library) return;
            if (!id) {
                for (const failed of failures.keys()) {
                    if (library.get(failed)) {
                        failures.delete(failed);
                        pendingMedia.delete(failed);
                    }
                }
            }
            refresh(id);
        });
        function busy(id) {
            ui.cancelButton.hidden = active.size === 0;
            ui.cancelButton.textContent = '取消收藏下载（' + active.size + '）';
            refresh(id);
        }
        ui.cancelButton.onclick = () => {
            for (const controller of active.values()) controller.abort();
        };

        async function saveMedia(media, id) {
            if (active.has(id) || !badgesVisible()) return;
            if (!media) return ui.log('媒体 ' + id + ' 暂无下载地址，请先加载或播放', true);
            const type = media.type;
            const label = (type === 'video' ? '视频 ' : '图片 ') + id;
            const controller = new AbortController();
            const job = { signal: controller.signal, warn: msg => ui.log(label + ' · ' + msg) };
            const { signal } = job;
            const pageUrl = new URL(window.location.href);
            const previous = library.get(id);
            const pending = pendingMedia.get(id);
            const mediaOnly = pending?.type === type;
            const jsonOnly = !mediaOnly && previous?.metadataSaved === false && (!previous.mediaType || previous.mediaType === type);
            active.set(id, controller);
            failures.delete(id);
            busy(id);
            let metadata = mediaOnly ? pending.metadata : null;
            let stem = mediaOnly ? pending.stem : jsonOnly ? previous.stem : null;
            let url = jsonOnly ? previous.url : null;
            let metadataError;
            try {
                let page;
                if (!stem && pageUrl.pathname.startsWith('/models/')) {
                    try { page = { origin: pageUrl.origin, ...getCivitaiIdsFromPage(pageUrl) }; } catch (_) {}
                }
                ui.log(label + (jsonOnly ? ' · 正在补 JSON' : mediaOnly ? ' · 正在补媒体' : ' · 开始下载'));
                if (!mediaOnly) {
                    const [info, naming] = await Promise.all([
                        quickMetadata(pageUrl.origin, id, type, job).catch(error => { metadataError = reason(error); }),
                        modelPrefix(page, id, type, job).catch(() => null)
                    ]);
                    checkCancelled(signal);
                    const matched = naming && (!info?.modelId || info.modelId === naming.modelId) &&
                        (!info?.versionId || info.versionId === naming.versionId);
                    stem ||= (matched ? naming.prefix : 'civitai_' + type) + '_' + id;
                    if (info) {
                        if (matched) {
                            info.modelId = naming.modelId;
                            info.versionId = naming.versionId;
                        }
                        try {
                            downloadJson(info, stem + '.json');
                            metadata = info;
                        } catch (error) { metadataError = reason(error); }
                    }
                }
                if (!jsonOnly) {
                    if (metadata) pendingMedia.set(id, { stem, type, metadata: { modelId: metadata.modelId, versionId: metadata.versionId } });
                    url = await quickMedia(media, stem, signal);
                    pendingMedia.delete(id);
                }
                if (metadata || !jsonOnly) {
                    library.save({ id, mid: metadata?.modelId ?? previous?.mid ?? null,
                        vid: metadata?.versionId ?? previous?.vid ?? null, ts: Date.now(),
                        mediaType: type, url: publicUrl(url) || '', metadataSaved: !!metadata, stem });
                }
                if (!metadata) {
                    ui.log(label + ' · 媒体下载已触发，JSON 获取失败 · ' + metadataError + '。点击 MEDIA ONLY 补 JSON', true);
                } else {
                    ui.log(label + ' · 已触发' + (jsonOnly ? ' JSON' : mediaOnly ? '媒体' : '媒体和 JSON') + '下载');
                }
            } catch (error) {
                const msg = signal.aborted ? '已取消' : reason(error);
                const detail = msg + (metadataError ? ' · JSON 获取失败 · ' + metadataError : '');
                if (!signal.aborted || pendingMedia.has(id)) failures.set(id, detail);
                ui.log(label + ' · ' + detail, !signal.aborted);
            } finally {
                active.delete(id);
                busy(id);
            }
        }

        function updateCard(anchor) {
            const old = cards.get(anchor);
            const id = badgesVisible() && cardId(anchor);
            const valid = id && getMediaInfo(anchor, id);
            if (old && valid && old.dataset.mediaId === id && old.parentElement === anchor) return;
            if (old) {
                old.remove();
                cards.delete(anchor);
                anchor.classList.remove('chp-card');
            }
            if (!valid) return;
            if (getComputedStyle(anchor).position === 'static') anchor.classList.add('chp-card');
            const badge = addElement(anchor, 'span', '', 'chp-badge');
            cards.set(anchor, badge);
            badge.setAttribute('translate', 'no');
            badge.dataset.mediaId = id;
            badge.setAttribute('role', 'button');
            badge.tabIndex = 0;
            paint(badge, id);
            const run = event => {
                event.preventDefault();
                event.stopPropagation();
                if (cardId(anchor) === id) return saveMedia(getMediaInfo(anchor, id), id);
            };
            badge.addEventListener('click', run);
            badge.addEventListener('keydown', event => {
                if (event.key === 'Enter' || event.key === ' ') run(event);
            });
        }
        function scan(root) {
            if (root !== document) {
                const anchor = root.closest?.('a');
                if (anchor && (cards.has(anchor) || anchor.matches(cardSelector))) updateCard(anchor);
            }
            for (const anchor of root.querySelectorAll?.(cardSelector) || []) updateCard(anchor);
        }
        let detailBadge, previous;
        const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => syncDetail()) : null;
        // 查看器可能在 document 捕获阶段处理拖动、关闭和切图。仅拦截当前角标内的事件。
        function onDetailEvent(event) {
            if (!detailBadge || !event.composedPath().includes(detailBadge)) return;
            event.stopPropagation();
            if (event.type !== 'click') return;
            event.preventDefault();
            const id = detailId();
            const current = id && findDetailMedia(id, previous);
            if (!current || previous?.id !== id || previous.source !== current.media.sourceUrl) {
                syncDetail();
                ui.log('当前图片或视频已切换，请等待加载完成后重新点击 SAVE', true);
                return;
            }
            return saveMedia(current.media, id);
        }
        for (const name of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'click']) {
            window.addEventListener(name, onDetailEvent, { capture: true, passive: name !== 'click' });
        }
        function syncDetail() {
            const id = detailId();
            const current = id && badgesVisible() && findDetailMedia(id, previous);
            if (!current) {
                detailBadge?.remove();
                detailBadge = null;
                resize?.disconnect();
                if (!id) previous = null;
                return;
            }
            const { node, media, bounds } = current;
            const host = node.closest('dialog[open]') || document.body;
            if (!detailBadge || !detailBadge.isConnected) {
                detailBadge = addElement(host, 'button', '', 'chp-badge chp-detail-badge notranslate');
                detailBadge.setAttribute('translate', 'no');
                detailBadge.style.position = 'fixed';
                detailBadge.style.zIndex = '2147483646';
            } else if (detailBadge.parentElement !== host) {
                host.appendChild(detailBadge);
            }
            if (previous?.node !== node || !detailBadge.dataset.mediaId) {
                resize?.disconnect();
                resize?.observe(node);
            }
            previous = { id, node, source: media.sourceUrl };
            detailBadge.dataset.mediaId = id;
            detailBadge.style.left = Math.round(bounds.left + 8) + 'px';
            detailBadge.style.top = Math.round(bounds.top + 8) + 'px';
            paint(detailBadge, id);
        }
        ui.enabled.onclick = () => {
            ui.setBadges(!badgesVisible());
            ui.remember('showBadges', badgesVisible());
            scan(document);
            syncDetail();
        };
        return { scan, syncDetail };
    }

    // 当前页面内按模型、版本记住保存结果。版本名只用于显示，同名版本不能共用结果或重试任务。
    function createSaveFeedback(site, area, button, controls, ui) {
        const dark = site === 'civitai';
        const history = new Map();
        let current, busy = false, clearFlash;
        function selection() {
            const url = new URL(window.location.href);
            if (!dark) {
                const tab = document.querySelector('.ant-tabs-tab.ant-tabs-tab-active');
                return { model: url.pathname.split('/')[2], version: tab?.getAttribute('data-node-key') };
            }
            try {
                const ids = getCivitaiIdsFromPage(url);
                return { model: ids.modelId, version: ids.version };
            } catch (_) {
                // 切换途中标识冲突时，不能借用任何已确认版本的结果。
                return { model: url.pathname.match(/^\/models\/(\d+)/)?.[1], version: undefined };
            }
        }
        const same = (a, b) => a?.model === b.model && a?.version === b.version;
        const box = addElement(area, 'div', '', 'chp-result');
        box.style.cssText = 'min-width:0;font:12px/1.5 system-ui,sans-serif;overflow-wrap:anywhere';
        box.setAttribute('role', 'status');
        box.setAttribute('translate', 'no');
        box.hidden = true;
        const receipt = addElement(box, 'div', '', 'chp-receipt');
        receipt.style.cssText = 'align-items:center;gap:6px;white-space:nowrap';
        const label = addElement(receipt, 'span');
        const name = addElement(receipt, 'button', '', 'chp-version');
        name.style.cssText = 'min-width:0;flex:1 1 0;contain:inline-size;overflow:hidden;white-space:nowrap;' +
            'background:none;border:0;padding:0;font:inherit;text-align:left;color:inherit;opacity:1';
        const time = addElement(receipt, 'time');
        time.style.color = dark ? '#adb5bd' : '#495057';
        const full = addElement(box, 'div', '', 'chp-full-version');
        full.id = 'chp-full-version';
        full.style.cssText = 'white-space:normal;overflow-wrap:anywhere;margin-top:4px;max-height:8em;overflow:auto';
        name.setAttribute('aria-controls', full.id);
        function expand(open) {
            full.hidden = !open;
            name.setAttribute('aria-expanded', String(open));
        }
        name.onclick = () => { expand(full.hidden); ui?.layout(); };
        // 只压缩名称，按实际字宽保留首尾。收起后重新展开、面板宽度变化时重新测量。
        function fitName() {
            if (!name.clientWidth || !name.title) return;
            const chars = Array.from(name.title);
            name.textContent = name.title;
            const overflow = name.scrollWidth > name.clientWidth;
            name.disabled = !overflow;
            name.style.cursor = overflow ? 'pointer' : 'default';
            name.style.textDecoration = overflow ? 'underline dotted' : 'none';
            if (!overflow) return expand(false);
            const shorten = n => chars.slice(0, Math.floor(n / 2)).join('') + '…' +
                chars.slice(chars.length - Math.ceil(n / 2)).join('');
            let lo = 0, hi = chars.length;
            while (hi - lo > 1) {
                const mid = Math.floor((hi + lo) / 2);
                name.textContent = shorten(mid);
                if (name.scrollWidth <= name.clientWidth) lo = mid;
                else hi = mid;
            }
            name.textContent = shorten(lo);
        }
        if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fitName).observe(name);
        const issue = addElement(box, 'div', '', 'chp-issue');
        issue.style.cssText = 'align-items:center;justify-content:space-between;gap:4px';
        const reasonText = addElement(issue, 'span');
        const retry = controls.retry;
        retry.style.cssText = 'background:transparent;border:1px solid currentColor;border-radius:4px;' +
            'padding:3px 5px;cursor:pointer;font:inherit;color:inherit;flex:none';
        issue.appendChild(retry);
        if (!ui) {
            const details = addElement(area, 'details');
            details.hidden = true;
            details.style.cssText = 'font-size:12px;color:#333;cursor:pointer;overflow-wrap:anywhere';
            addElement(details, 'summary', '最近一次保存详情');
            const report = addElement(details, 'div', '', 'chp-report');
            report.style.whiteSpace = 'pre-wrap';
            controls.log = text => {
                report.textContent = text;
                details.hidden = false;
                details.open = false;
            };
        }
        function render() {
            const versions = history.get(current.model);
            const item = versions?.get(current.version);
            const success = item || versions?.lastSuccess;
            const problem = !busy && item?.issue;
            const showSuccess = success && !success.issue;
            box.hidden = !showSuccess && !problem;
            receipt.style.display = showSuccess ? 'flex' : 'none';
            issue.style.display = problem ? 'flex' : 'none';
            expand(false);
            if (showSuccess) {
                label.textContent = item ? '✓ 已保存' : '✓ 上次成功';
                receipt.style.color = item ? (dark ? '#69db9d' : '#087f5b') : (dark ? '#ced4da' : '#495057');
                name.title = full.textContent = name.textContent = success.name;
                name.setAttribute('aria-label', success.name);
                time.textContent = success.time;
                fitName();
            }
            reasonText.textContent = problem || '';
            issue.style.color = item?.failed ? (dark ? '#ff8787' : '#c92a2a') : (dark ? '#ffc078' : '#994c00');
            retry.hidden = !problem || !item.retryTask;
            // 被点击的重试按钮只补原任务。即便这时地址栏已变化，也不能改用新页面的版本。
            retry.title = retry.hidden ? '' : '重试 ' + item.name;
            retry.onclick = retry.hidden ? null : () => startSave(site, button, controls, item.retryTask);
            ui?.layout();
        }
        function sync() {
            if (!current) return;
            const next = selection();
            if (same(current, next)) return;
            clearFlash?.();
            current = next;
            render();
        }
        function flash(text, color, delay) {
            // 主按钮只设置了 backgroundColor，读取 background 简写可能得到空串。
            const original = button.textContent, originalColor = button.style.backgroundColor;
            button.textContent = text;
            button.style.backgroundColor = color;
            clearFlash = () => {
                clearTimeout(timer);
                clearFlash = null;
                button.textContent = original;
                button.style.backgroundColor = originalColor;
            };
            const timer = setTimeout(clearFlash, delay);
        }
        return {
            sync,
            begin(original) {
                clearFlash?.();
                current = selection();
                busy = true;
                render();
                return original || current;
            },
            finish(saved, item) {
                busy = false;
                current = selection();
                const cancelled = item.failed && !item.issue;
                if (!cancelled) {
                    let versions = history.get(saved.model);
                    if (!versions) history.set(saved.model, versions = new Map());
                    versions.set(saved.version, item);
                    if (!item.issue) {
                        item.time = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
                        versions.lastSuccess = item;
                    }
                }
                render();
                if (!same(current, saved)) return;
                if (cancelled) flash('已取消', '#495057', 1500);
                else if (!item.issue) flash(item.retried ? '✓ 已补齐失败项' : '✓ 已保存', '#087f5b', 2500);
            }
        };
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
        dragHandle.textContent = site === 'civitai' ? 'Civitai Helper Pro' : '拖动面板';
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

        const controls = {
            compat: document.createElement('input'), cancel: document.createElement('button'),
            retry: document.createElement('button')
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
        const ui = site === 'civitai' ? createProPanel(div1, dragBar, controls) : null;
        const modelArea = ui?.model || div1;
        const saveButton = addElement(modelArea, 'button', '保存模型信息');
        saveButton.dataset.helperAction = 'download-' + site;
        saveButton.addEventListener('click', () => startSave(site, saveButton, controls));
        saveButton.style.cssText = 'padding:15px;color:white;display:block;flex:1;cursor:pointer;pointer-events:auto';
        if (site === 'liblib') {
            div1.style.padding = '8px 0';
            div1.style.boxSizing = 'border-box';
            saveButton.style.width = '200px';
            saveButton.style.backgroundColor = 'red';
            saveButton.style.borderRadius = '8px';
        } else if (site === 'civitai') {
            div1.style.padding = '12px';
            div1.style.background = 'var(--mantine-color-dark-6, #25262b)';
            div1.style.border = '1px solid var(--mantine-color-dark-4, #373a40)';
            div1.style.borderRadius = '8px';
            div1.style.boxSizing = 'border-box';
            div1.style.boxShadow = '0 8px 24px rgba(0, 0, 0, 0.35)';
            div1.style.minWidth = '220px';
            div1.style.maxWidth = '300px';
            saveButton.style.width = '100%';
            saveButton.style.backgroundColor = '#1971c2';
            saveButton.style.fontWeight = '600';
            saveButton.style.border = 'none';
            saveButton.style.borderRadius = '4px';
        }

        controls.feedback = createSaveFeedback(site, modelArea, saveButton, controls, ui);
        (ui?.settings || modelArea).appendChild(options);
        modelArea.appendChild(controls.cancel);
        ensurePanelInteractive(div1);

        return { panel: div1, ui, feedback: controls.feedback };
    }

    // ---------------------------------------------------------------
    // 监听器
    // ---------------------------------------------------------------
    function createObserver(site, { panel, ui, feedback }) {
        const collection = ui && createCollection(ui);
        const roots = new Set();
        let href = '';
        let scheduled = false;
        let reposition = true;
        let checkVersion = false;
        const scheduleInsert = () => {
            if (scheduled) return;
            scheduled = true;
            requestAnimationFrame(() => {
                scheduled = false;
                if (ui && href !== window.location.href) {
                    href = window.location.href;
                    checkVersion = true;
                    const path = window.location.pathname;
                    ui.model.hidden = !/^\/models\/\d+(?:\/|$)/.test(path);
                    ui.settings.hidden = ui.model.hidden;
                    panel.hidden = !/^\/(?:models|images|posts)(?:\/|$)/.test(path);
                    roots.clear();
                    roots.add(document);
                    reposition = true;
                }
                if (checkVersion) {
                    checkVersion = false;
                    feedback.sync();
                }
                if (reposition || panel.parentElement !== document.body) {
                    tryInsertButtons(site, panel);
                    reposition = false;
                }
                for (const root of roots) {
                    if (root.isConnected !== false) collection.scan(root);
                }
                roots.clear();
                collection?.syncDetail();
            });
        };
        const layout = () => {
            reposition = true;
            scheduleInsert();
        };
        const observer = new MutationObserver(mutations => {
            for (const mutation of mutations) {
                if (panel.contains(mutation.target)) continue;
                if (!ui || !ui.model.hidden && !['src', 'srcset', 'data-image-id'].includes(mutation.attributeName)) checkVersion = true;
                if (!collection) { layout(); return; }
                if (mutation.type === 'attributes') {
                    roots.add(mutation.target);
                } else {
                    if (mutation.target.closest?.('a')) roots.add(mutation.target);
                    for (const node of mutation.addedNodes) {
                        if (node.nodeType === 1 && node !== panel && !node.classList.contains('chp-badge')) roots.add(node);
                    }
                    if (!ui.model.hidden && roots.size) reposition = true;
                }
            }
            if (checkVersion || roots.size || href !== window.location.href || panel.parentElement !== document.body ||
                (ui && detailId() && mutations.some(m => m.removedNodes.length))) scheduleInsert();
        });
        observer.observe(document.body, { childList: true, subtree: true, attributes: true,
            attributeFilter: ui ? ['src', 'srcset', 'href', 'data-image-id', 'aria-hidden', 'hidden'] : ['class', 'data-node-key'] });
        window.addEventListener('resize', layout, { passive: true });
        window.addEventListener('scroll', () => {
            if (!ui || !ui.model.hidden && panel.dataset.helperPositionMode !== 'manual') layout();
            else if (detailId()) scheduleInsert();
        }, { passive: true, capture: true });
        if (ui) {
            window.addEventListener('popstate', scheduleInsert);
            window.navigation?.addEventListener('currententrychange', scheduleInsert);
            document.addEventListener('transitionend', () => { if (detailId()) scheduleInsert(); }, true);
            for (const event of ['load', 'loadedmetadata']) {
                document.addEventListener(event, e => {
                    if (e.target.closest?.(cardSelector) || (detailId() && e.target.matches?.('img,video'))) {
                        roots.add(e.target);
                        scheduleInsert();
                    }
                }, true);
            }
        }
        scheduleInsert();
    }

    // ---------------------------------------------------------------
    // 主函数
    // ---------------------------------------------------------------
    (function () {
        const site = currentSite();
        const buttonsDiv = createButtons(site);

        if (site === 'liblib' || site === 'civitai') {
            createObserver(site, buttonsDiv);
        } else {
            console.log("Unsupported site.");
        }
    })();
})();

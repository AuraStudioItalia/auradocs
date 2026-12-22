/*
 * Aura Docs — formattazione condivisa tra editor (dashboard.html) e pagina pubblica (document.html).
 *
 *   AuraFormat.render(md)        Markdown → HTML sicuro
 *   AuraFormat.serialize(node)   DOM dell'editor → Markdown (richiede Turndown)
 *   AuraFormat.cleanPaste(html)  HTML incollato → HTML con i soli stili supportati
 *   AuraFormat.blocks(md)        Markdown → modello a blocchi usato da tutte le esportazioni
 *   AuraFormat.contentBlocks(md) modello a blocchi nel formato .adxe / .adxs
 *   AuraFormat.toDocx / toPdf    esportazioni
 *
 * Ciò che Markdown non sa esprimere (sottolineato, allineamento, larghezza delle immagini,
 * righe vuote) viene salvato come HTML minimo dentro al Markdown.
 */
(function () {
    'use strict';

    const HEADING = /^H[1-6]$/;
    const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'HR', 'TABLE', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'FIGURE']);
    const isBlock = node => node.nodeType === 1 && BLOCK_TAGS.has(node.nodeName);
    const BRAND = 'B83280';

    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function parseHtml(html) {
        return new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body;
    }

    function alignOf(node) {
        const value = (node.style?.textAlign || node.getAttribute?.('align') || '').toLowerCase();
        return ['center', 'right', 'justify'].includes(value) ? value : '';
    }

    // ── MARKDOWN → HTML ──
    function render(markdown) {
        const html = DOMPurify.sanitize(marked.parse(markdown || ''), { USE_PROFILES: { html: true } });
        const body = parseHtml(html);
        // Una riga "<br>" isolata rappresenta un paragrafo vuoto.
        [...body.childNodes].forEach(node => {
            if (node.nodeName !== 'BR') return;
            const p = body.ownerDocument.createElement('p');
            node.replaceWith(p);
            p.appendChild(node);
        });
        return body.innerHTML;
    }

    // ── HTML → MARKDOWN ──
    function escapeMarkdown(text) {
        // Gli URL nudi diventano link automatici: un backslash al loro interno li romperebbe.
        return text.split(/((?:https?:\/\/|www\.)[^\s<]+)/i).map((part, i) => {
            if (i % 2) return part;
            let out = part
                .replace(/[\\*_`[\]~]/g, '\\$&')
                .replace(/<(?=[a-z/!?])/gi, '\\<')
                .replace(/&(?=#?\w+;)/g, '\\&');
            if (i === 0) {
                out = out
                    .replace(/^(\s*)([-+])(?=\s|$|[-+])/, '$1\\$2')
                    .replace(/^(\s*)(=+|>)/, '$1\\$2')
                    .replace(/^(\s*)(#{1,6})(?=\s|$)/, '$1\\$2')
                    .replace(/^(\s*\d+)([.)])(?=\s|$)/, '$1\\$2');
            }
            return out;
        }).join('');
    }

    function safeUrl(url) {
        return url.trim().replace(/\s/g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/</g, '%3C').replace(/>/g, '%3E');
    }

    // Carattere che nel testo precede/segue il nodo, restando nello stesso blocco.
    function neighbourChar(node, forward) {
        let current = node;
        while (current && !isBlock(current)) {
            let sibling = forward ? current.nextSibling : current.previousSibling;
            while (sibling) {
                if (isBlock(sibling) || sibling.nodeName === 'BR') return ' ';
                const text = sibling.textContent;
                if (text) return forward ? text[0] : text[text.length - 1];
                sibling = forward ? sibling.nextSibling : sibling.previousSibling;
            }
            current = current.parentNode;
        }
        return ' ';
    }

    // "**Nota:**testo" non è grassetto valido in Markdown: in quei casi serve il tag HTML.
    function wrapInline(content, node, mark, tag) {
        if (!content.trim() || /\n\s*\n/.test(content)) return content;
        const tail = content.match(/(?:\s*\n)+$/)?.[0] || '';
        const inner = tail ? content.slice(0, -tail.length) : content;
        const isPunct = c => /[\p{P}\p{S}]/u.test(c);
        const isWord = c => !/\s/.test(c) && !isPunct(c);
        const text = node.textContent;
        const prev = /^\s/.test(text) ? ' ' : neighbourChar(node, false);
        const next = /\s$/.test(text) || tail ? ' ' : neighbourChar(node, true);
        const touchesFormat = [node.previousSibling, node.nextSibling].some(s => s && /^(STRONG|B|EM|I|DEL|S|STRIKE)$/.test(s.nodeName));
        const unsafe = touchesFormat
            || (isPunct(inner[0]) && isWord(prev))
            || (isPunct(inner[inner.length - 1]) && isWord(next));
        return (unsafe ? `<${tag}>${inner}</${tag}>` : mark + inner + mark) + tail;
    }

    // HTML ridotto all'essenziale per i blocchi allineati (su una sola riga).
    function inlineHtml(node) {
        let out = '';
        node.childNodes.forEach(child => {
            if (child.nodeType === 3) { out += escapeHtml(child.nodeValue.replace(/[ \t\r\n]+/g, ' ')); return; }
            if (child.nodeType !== 1) return;
            const tag = { B: 'strong', I: 'em', STRIKE: 'del', S: 'del' }[child.nodeName] || child.nodeName.toLowerCase();
            if (tag === 'br') out += '<br>';
            else if (tag === 'img') out += imageHtml(child);
            else if (tag === 'a') out += `<a href="${escapeHtml(child.getAttribute('href') || '')}">${inlineHtml(child)}</a>`;
            else if (['strong', 'em', 'u', 'del', 'code', 'sub', 'sup'].includes(tag)) out += `<${tag}>${inlineHtml(child)}</${tag}>`;
            else out += inlineHtml(child);
        });
        return out;
    }

    function imageWidth(img) {
        return parseInt(img.style.width) || parseInt(img.getAttribute('width')) || 0;
    }

    function imageHtml(img) {
        const width = imageWidth(img);
        return `<img src="${escapeHtml(img.getAttribute('src') || '')}" alt="${escapeHtml(img.getAttribute('alt') || '')}"${width ? ` width="${width}"` : ''}>`;
    }

    function preText(pre) {
        let out = '';
        (function walk(node) {
            node.childNodes.forEach(child => {
                if (child.nodeType === 3) out += child.nodeValue;
                else if (child.nodeName === 'BR') out += '\n';
                else {
                    if (/^(DIV|P)$/.test(child.nodeName) && out && !out.endsWith('\n')) out += '\n';
                    walk(child);
                }
            });
        })(pre);
        return out.replace(/\u00a0/g, ' ').replace(/[\u200b\ufeff]/g, '').replace(/\n$/, '');
    }

    function normalize(root) {
        root.querySelectorAll('.img-toolbar, .img-resize-handle').forEach(el => el.remove());
        // Gli elenchi annidati da "Rientra" finiscono come figli diretti di ul/ol.
        root.querySelectorAll('ul > ul, ul > ol, ol > ul, ol > ol').forEach(list => {
            const previous = list.previousElementSibling;
            if (previous?.nodeName === 'LI') previous.appendChild(list);
            else {
                const li = list.ownerDocument.createElement('li');
                list.replaceWith(li);
                li.appendChild(list);
            }
        });
        // L'allineamento di un contenitore passa ai blocchi interni.
        root.querySelectorAll('div').forEach(div => {
            const align = alignOf(div);
            const children = [...div.children].filter(isBlock);
            if (!align || !children.length) return;
            children.forEach(child => { if (!alignOf(child)) child.style.textAlign = align; });
            div.style.textAlign = '';
            div.removeAttribute('align');
        });
        const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const node = walker.currentNode;
            if (node.parentElement?.closest('pre')) continue;
            node.nodeValue = node.nodeValue.replace(/[\u200b\ufeff]/g, '').replace(/(\S)\u00a0(?=\S)/g, '$1 ');
        }
        return root;
    }

    let turndown = null;
    function getTurndown() {
        if (turndown) return turndown;
        turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', hr: '---', emDelimiter: '*' });
        turndown.escape = escapeMarkdown;

        turndown.addRule('strong', { filter: ['strong', 'b'], replacement: (c, n) => n.closest(':is(h1,h2,h3,h4,h5,h6)') && /^H/.test(n.parentNode.nodeName) && n.parentNode.childNodes.length === 1 ? c : wrapInline(c, n, '**', 'strong') });
        turndown.addRule('em', { filter: ['em', 'i'], replacement: (c, n) => wrapInline(c, n, '*', 'em') });
        turndown.addRule('del', { filter: ['del', 's', 'strike'], replacement: (c, n) => wrapInline(c, n, '~~', 'del') });
        turndown.addRule('u', { filter: ['u', 'ins'], replacement: c => c.trim() ? `<u>${c}</u>` : c });
        turndown.addRule('subsup', { filter: ['sub', 'sup'], replacement: (c, n) => c.trim() ? `<${n.nodeName.toLowerCase()}>${c}</${n.nodeName.toLowerCase()}>` : c });

        turndown.addRule('link', {
            filter: node => node.nodeName === 'A' && node.getAttribute('href'),
            replacement: (content, node) => {
                if (!content.trim()) return content;
                const href = node.getAttribute('href');
                const isBare = /^https?:\/\/\S*[\w/]$/i.test(href) && node.textContent === href && !node.hasAttribute('title')
                    && /\s/.test(neighbourChar(node, false)) && /\s/.test(neighbourChar(node, true));
                if (isBare) return href;
                const title = (node.getAttribute('title') || '').replace(/\s+/g, ' ').replace(/"/g, '\\"');
                return `[${content.trim().replace(/\s*\n\s*/g, ' ')}](${safeUrl(node.getAttribute('href'))}${title ? ` "${title}"` : ''})`;
            }
        });
        turndown.addRule('image', {
            filter: 'img',
            replacement: (_, node) => {
                const src = node.getAttribute('src');
                if (!src) return '';
                if (imageWidth(node)) return imageHtml(node);
                return `![${(node.getAttribute('alt') || '').replace(/[[\]\\]/g, '\\$&').replace(/\s+/g, ' ')}](${safeUrl(src)})`;
            }
        });

        turndown.addRule('heading', {
            filter: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
            replacement: (content, node) => {
                const text = content.trim().replace(/\s*\n\s*/g, '<br>').replace(/(<br>)+$/, '').replace(/(#+)$/, '\\$1');
                return text ? `\n\n${'#'.repeat(Number(node.nodeName[1]))} ${text}\n\n` : '\n\n';
            }
        });
        turndown.addRule('emptyParagraph', {
            filter: node => /^(P|DIV)$/.test(node.nodeName) && !node.textContent.trim() && !node.querySelector('img, hr, table, input, pre, li') && !!node.querySelector('br'),
            replacement: (_, node) => node.closest('li, blockquote, td, th') ? '' : '\n\n<br>\n\n'
        });
        turndown.addRule('aligned', {
            filter: node => /^(P|DIV|H[1-6])$/.test(node.nodeName) && !!alignOf(node) && !!(node.textContent.trim() || node.querySelector('img')) && !node.closest('li, td, th'),
            replacement: (_, node) => {
                const tag = HEADING.test(node.nodeName) ? node.nodeName.toLowerCase() : 'p';
                return `\n\n<${tag} align="${alignOf(node)}">${inlineHtml(node).trim().replace(/(<br>)+$/, '')}</${tag}>\n\n`;
            }
        });
        turndown.addRule('imageBlock', {
            filter: node => node.nodeName === 'DIV' && node.classList.contains('doc-image-wrapper'),
            replacement: (content, node) => {
                const img = node.querySelector('img');
                if (!img) return '';
                const align = node.classList.contains('align-center') ? 'center' : node.classList.contains('align-right') ? 'right' : '';
                if (!align && !imageWidth(img)) return `\n\n${content.trim()}\n\n`;
                return `\n\n<p${align ? ` align="${align}"` : ''}>${imageHtml(img)}</p>\n\n`;
            }
        });

        turndown.addRule('pre', {
            filter: 'pre',
            replacement: (_, node) => {
                const code = preText(node);
                const lang = (node.querySelector('code')?.className.match(/language-(\S+)/) || [])[1] || '';
                const longest = Math.max(2, ...(code.match(/`{3,}/g) || []).map(s => s.length));
                const fence = '`'.repeat(longest + 1);
                return `\n\n${fence}${lang}\n${code}\n${fence}\n\n`;
            }
        });

        turndown.addRule('listItem', {
            filter: 'li',
            replacement: (content, node) => {
                const list = node.parentNode;
                let prefix = '- ';
                if (list.nodeName === 'OL') {
                    const items = [...list.children].filter(el => el.nodeName === 'LI');
                    prefix = `${(parseInt(list.getAttribute('start')) || 1) + items.indexOf(node)}. `;
                }
                const text = content.replace(/^\s*\n/, '').trim().replace(/\n/g, '\n' + ' '.repeat(prefix.length)).replace(/^[ ]+$/gm, '');
                return prefix + text + (node.nextSibling ? '\n' : '');
            }
        });
        turndown.addRule('taskCheckbox', {
            filter: node => node.nodeName === 'INPUT' && node.getAttribute('type') === 'checkbox',
            replacement: (_, node) => (node.hasAttribute('checked') ? '[x]' : '[ ]') + (/^\s/.test(node.nextSibling?.textContent || '') ? '' : ' ')
        });

        turndown.addRule('tableCell', {
            filter: ['th', 'td'],
            replacement: content => ` ${content.trim().replace(/\s*\n+\s*/g, '<br>').replace(/\|/g, '\\|')} |`
        });
        turndown.addRule('tableRow', {
            filter: 'tr',
            replacement: (content, node) => {
                let row = `|${content}\n`;
                if (node === node.closest('table').querySelector('tr')) {
                    row += '|' + [...node.children].map(cell => ({ center: ' :---: |', right: ' ---: |' }[alignOf(cell)] || ' --- |')).join('') + '\n';
                }
                return row;
            }
        });
        turndown.addRule('tableSection', { filter: ['thead', 'tbody', 'tfoot'], replacement: content => content });
        turndown.addRule('table', { filter: 'table', replacement: content => `\n\n${content.trim()}\n\n` });
        return turndown;
    }

    function serialize(source) {
        const root = document.createElement('div');
        if (typeof source === 'string') root.append(...parseHtml(source).childNodes);
        else root.append(...source.cloneNode(true).childNodes);
        return getTurndown().turndown(normalize(root)).replace(/(\s*\n\n<br>)+\s*$/, '').replace(/^<br>$/, '');
    }

    // ── INCOLLA ──
    function cleanPaste(html) {
        const body = parseHtml(DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'title', 'button', 'select', 'textarea', 'form'] }));
        const doc = body.ownerDocument;
        const rename = (el, tag) => { const next = doc.createElement(tag); next.append(...el.childNodes); el.replaceWith(next); return next; };
        // Google Docs avvolge tutto in <b style="font-weight:normal">.
        body.querySelectorAll('b, strong').forEach(el => { if (/^(normal|400)$/.test(el.style.fontWeight)) el.replaceWith(...el.childNodes); });
        body.querySelectorAll('span').forEach(el => {
            const s = el.style, inHeading = !!el.closest('h1,h2,h3,h4,h5,h6'), inLink = !!el.closest('a') || !!el.querySelector('a');
            const tags = [];
            if (!inHeading && (s.fontWeight === 'bold' || parseInt(s.fontWeight) >= 600)) tags.push('strong');
            if (s.fontStyle === 'italic') tags.push('em');
            const line = `${s.textDecoration} ${s.textDecorationLine}`;
            if (!inLink && line.includes('underline')) tags.push('u');
            if (line.includes('line-through')) tags.push('del');
            if (!el.querySelector('p, div, ul, ol, table, h1, h2, h3, h4, h5, h6')) tags.forEach(tag => {
                const wrapper = doc.createElement(tag);
                wrapper.append(...el.childNodes);
                el.appendChild(wrapper);
            });
            el.replaceWith(...el.childNodes);
        });
        body.querySelectorAll('h5, h6').forEach(el => rename(el, 'h4'));
        body.querySelectorAll('img').forEach(img => { if (!/^(https?:|data:image\/)/i.test(img.getAttribute('src') || '')) img.remove(); });
        const clean = parseHtml(render(serialize(body)));
        const only = clean.children.length === 1 && clean.firstElementChild;
        return only && only.nodeName === 'P' && !alignOf(only) ? only.innerHTML : clean.innerHTML.trim();
    }

    // ── MODELLO A BLOCCHI ──
    function collectRuns(nodes, format = {}, runs = []) {
        [...nodes].forEach(node => {
            if (node.nodeType === 3) {
                const text = node.nodeValue.replace(/[ \t\r\n]+/g, ' ');
                if (text) runs.push({ ...format, text });
                return;
            }
            if (node.nodeType !== 1) return;
            const tag = node.nodeName;
            if (tag === 'BR') runs.push({ br: true });
            else if (tag === 'IMG') runs.push({ ...format, text: node.getAttribute('alt') || 'immagine', href: format.href || node.getAttribute('src') });
            else if (tag === 'INPUT') runs.push({ text: node.hasAttribute('checked') ? '[x] ' : '[ ] ' });
            else {
                const next = { ...format };
                if (/^(STRONG|B|TH)$/.test(tag)) next.b = true;
                if (/^(EM|I)$/.test(tag)) next.i = true;
                if (/^(U|INS)$/.test(tag)) next.u = true;
                if (/^(DEL|S|STRIKE)$/.test(tag)) next.s = true;
                if (tag === 'CODE') next.code = true;
                if (tag === 'A') next.href = node.getAttribute('href') || '';
                collectRuns(node.childNodes, next, runs);
            }
        });
        return runs;
    }

    function trimRuns(runs) {
        const out = [];
        runs.forEach(run => {
            const last = out[out.length - 1];
            let text = run.text;
            if (!run.br && !run.code && (!last || last.br || /\s$/.test(last.text))) text = text.replace(/^ +/, '');
            if (run.br || text) out.push(run.br ? run : { ...run, text });
        });
        while (out.length && (out[out.length - 1].br || !out[out.length - 1].text.trim())) out.pop();
        if (out.length) out[out.length - 1].text = out[out.length - 1].text.replace(/ +$/, '');
        return out;
    }

    const plain = runs => runs.map(r => r.br ? '\n' : r.text).join('');

    function blocks(markdown) {
        const out = [];
        let listCount = 0;
        const push = (type, runs, extra) => out.push({ type, runs, text: plain(runs), ...extra });

        function walk(parent, ctx) {
            let inline = [];
            const flush = align => {
                const runs = trimRuns(collectRuns(inline));
                inline = [];
                if (runs.length) push(ctx.item || (ctx.quote ? 'blockquote' : 'paragraph'), runs, { ...ctx.base, ...(ctx.item ? ctx.itemData : {}), align });
                if (runs.length) ctx.item = null;
            };
            parent.childNodes.forEach(node => {
                const tag = node.nodeName;
                if (!isBlock(node) && !(tag === 'IMG' && !ctx.base.depth)) { inline.push(node); return; }
                flush('');
                if (tag === 'IMG') out.push({ type: 'image', src: node.getAttribute('src') || '', text: node.getAttribute('alt') || '', width: imageWidth(node), align: alignOf(parent), runs: [], ...ctx.base });
                else if (HEADING.test(tag)) push(`heading${Math.min(4, Number(tag[1]))}`, trimRuns(collectRuns(node.childNodes)), { ...ctx.base, align: alignOf(node) });
                else if (tag === 'P') {
                    if (!node.textContent.trim() && !node.querySelector('img')) { out.push({ type: 'blank', runs: [], text: '', ...ctx.base }); return; }
                    if (node.querySelector(':scope > img') && !ctx.base.depth) { walk(node, { ...ctx }); return; }
                    inline = [...node.childNodes];
                    flush(alignOf(node));
                }
                else if (tag === 'UL' || tag === 'OL') {
                    const listId = ++listCount;
                    const start = parseInt(node.getAttribute('start')) || 1;
                    const depth = (ctx.base.depth || 0) + 1;
                    [...node.children].forEach((li, i) => walk(li, {
                        quote: ctx.quote,
                        base: { ...ctx.base, depth },
                        item: tag === 'OL' ? 'ordered' : 'bullet',
                        itemData: { listId, start, number: start + i }
                    }));
                }
                else if (tag === 'PRE') out.push({ type: 'code', lang: (node.querySelector('code')?.className.match(/language-(\S+)/) || [])[1] || '', text: preText(node), runs: [], ...ctx.base });
                else if (tag === 'BLOCKQUOTE') walk(node, { ...ctx, item: null, quote: true, base: { ...ctx.base, quote: true } });
                else if (tag === 'HR') out.push({ type: 'hr', runs: [], text: '', ...ctx.base });
                else if (tag === 'TABLE') {
                    const rows = [...node.querySelectorAll('tr')].map(tr => [...tr.children].map(cell => ({
                        runs: trimRuns(collectRuns(cell.nodeName === 'TH' ? [cell] : cell.childNodes)), align: alignOf(cell), header: cell.nodeName === 'TH'
                    })));
                    out.push({ type: 'table', rows, runs: [], text: rows.map(r => r.map(c => plain(c.runs)).join('\t')).join('\n'), ...ctx.base });
                }
                else walk(node, ctx);
            });
            flush('');
        }
        walk(parseHtml(render(markdown)), { base: {}, quote: false, item: null });
        return out;
    }

    function contentBlocks(markdown) {
        const span = r => r.br ? { t: 'text', text: '\n' } : {
            t: r.href ? 'link' : r.code ? 'code' : r.b ? 'b' : r.i ? 'i' : r.s ? 's' : 'text',
            text: r.text,
            ...(r.href ? { href: r.href } : {}),
            ...(r.b ? { b: true } : {}), ...(r.i ? { i: true } : {}), ...(r.u ? { u: true } : {}), ...(r.s ? { s: true } : {})
        };
        return blocks(markdown).map(b => {
            if (b.type === 'hr' || b.type === 'blank') return { type: b.type };
            if (b.type === 'code') return { type: 'code', lang: b.lang, text: b.text };
            if (b.type === 'image') return { type: 'image', src: b.src, text: b.text, ...(b.width ? { width: b.width } : {}), ...(b.align ? { align: b.align } : {}) };
            if (b.type === 'table') return { type: 'table', rows: b.rows.map(row => row.map(cell => ({ text: plain(cell.runs), inline: cell.runs.map(span) }))) };
            return { type: b.type, text: b.text, inline: b.runs.map(span), ...(b.align ? { align: b.align } : {}), ...(b.depth > 1 ? { level: b.depth } : {}) };
        });
    }

    // Le immagini sono incorporabili solo se il loro server lo permette (CORS); altrimenti resta un link.
    async function loadImage(src) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
            const response = await fetch(src, { signal: controller.signal });
            if (!response.ok) return null;
            const bitmap = await createImageBitmap(await response.blob());
            const scale = Math.min(1, 1600 / bitmap.width);
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(bitmap.width * scale));
            canvas.height = Math.max(1, Math.round(bitmap.height * scale));
            const context = canvas.getContext('2d');
            context.fillStyle = '#fff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            return { dataUrl: canvas.toDataURL('image/jpeg', 0.9), width: bitmap.width, height: bitmap.height };
        } catch (error) {
            return null;
        } finally { clearTimeout(timer); }
    }

    async function loadBlockImages(list) {
        await Promise.all(list.filter(b => b.type === 'image').map(async b => {
            b.image = await loadImage(b.src);
            if (!b.image) b.runs = [{ text: b.text || 'Immagine', href: /^https?:/i.test(b.src) ? b.src : '' }];
        }));
    }

    const cleanFont = family => String(family || 'Poppins').split(',')[0].replace(/["']/g, '').trim() || 'Poppins';
    const HEAD_SCALE = { heading1: 2, heading2: 1.5, heading3: 1.25, heading4: 1.1 };

    // ── WORD ──
    async function toDocx(markdown, { fontFamily, fontSize } = {}) {
        const list = blocks(markdown);
        await loadBlockImages(list);
        const font = escapeHtml(cleanFont(fontFamily));
        const base = Math.round((parseInt(fontSize) || 16) * 1.5); // mezzi punti
        const esc = s => escapeHtml(String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ''));
        const links = [], media = [], nums = new Map();

        function runsXml(runs) {
            return runs.map(r => {
                if (r.br) return '<w:r><w:br/></w:r>';
                const link = r.href && /^(https?:|mailto:|tel:)/i.test(r.href);
                const props = (link ? '<w:rStyle w:val="Hyperlink"/>' : '')
                    + (r.code ? '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/>' : '')
                    + (r.b ? '<w:b/>' : '') + (r.i ? '<w:i/>' : '') + (r.s ? '<w:strike/>' : '')
                    + (r.code && !link ? `<w:color w:val="${BRAND}"/>` : '')
                    + (r.u ? '<w:u w:val="single"/>' : '');
                const xml = `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${esc(r.text)}</w:t></w:r>`;
                if (!link) return xml;
                const id = `lnk${links.length + 1}`;
                links.push({ id, url: r.href });
                return `<w:hyperlink r:id="${id}" w:history="1">${xml}</w:hyperlink>`;
            }).join('');
        }
        const jc = align => align ? `<w:jc w:val="${align === 'justify' ? 'both' : align}"/>` : '';
        const para = (style, content, { num = '', ind = '', align = '' } = {}) => `<w:p><w:pPr><w:pStyle w:val="${style}"/>${num}${ind}${jc(align)}</w:pPr>${content}</w:p>`;
        const indent = b => {
            const left = (b.depth || 0) * 720 + (b.quote ? 480 : 0);
            return left ? `<w:ind w:left="${left}"/>` : '';
        };

        function imageXml(b) {
            const id = media.length + 1;
            media.push(b.image.dataUrl.split(',')[1]);
            const width = Math.min(b.width || b.image.width, 602);
            const cx = Math.round(width * 9525), cy = Math.round(width * b.image.height / b.image.width * 9525);
            return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Immagine ${id}" descr="${esc(b.text)}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="image${id}.jpg"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="img${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
        }

        function tableXml(b) {
            const columns = Math.max(1, ...b.rows.map(r => r.length));
            const width = Math.floor(9026 / columns);
            const border = side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="DADCE0"/>`;
            const rows = b.rows.map(row => `<w:tr>${Array.from({ length: columns }, (_, i) => {
                const cell = row[i] || { runs: [] };
                return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${cell.header ? '<w:shd w:val="clear" w:color="auto" w:fill="F1F3F4"/>' : ''}</w:tcPr><w:p><w:pPr><w:spacing w:before="60" w:after="60"/>${jc(cell.align)}</w:pPr>${runsXml(cell.runs)}</w:p></w:tc>`;
            }).join('')}</w:tr>`).join('');
            return `<w:tbl><w:tblPr><w:tblW w:w="${width * columns}" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(columns)}</w:tblGrid>${rows}</w:tbl><w:p><w:pPr><w:spacing w:after="0"/></w:pPr></w:p>`;
        }

        const body = list.map(b => {
            const content = runsXml(b.runs);
            const options = { ind: indent(b), align: b.align };
            if (HEAD_SCALE[b.type]) return para('Heading' + b.type.slice(-1), content, options);
            if (b.type === 'blockquote') return para('BlockQuote', content, { align: b.align, ind: b.depth ? options.ind : '' });
            if (b.type === 'bullet' || b.type === 'ordered') {
                const level = Math.min(b.depth, 9) - 1;
                let numId = 1;
                if (b.type === 'ordered') {
                    // Ogni elenco ha la sua numerazione, altrimenti Word prosegue da quello precedente.
                    if (!nums.has(b.listId)) nums.set(b.listId, { id: nums.size + 2, level, start: b.start });
                    numId = nums.get(b.listId).id;
                }
                return para(b.type === 'ordered' ? 'ListNumber' : 'ListBullet', content, { align: b.align, num: `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr>` });
            }
            if (b.type === 'code') return para('CodeBlock', b.text.split('\n').map((line, i) => `<w:r>${i ? '<w:br/>' : ''}<w:t xml:space="preserve">${esc(line)}</w:t></w:r>`).join(''), { ind: b.depth || b.quote ? options.ind : '' });
            if (b.type === 'hr') return '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="DADCE0"/></w:pBdr></w:pPr></w:p>';
            if (b.type === 'table') return tableXml(b);
            if (b.type === 'image' && b.image) return para('Normal', imageXml(b), options);
            return para('Normal', content, options);
        }).join('');

        const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
        const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
        const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const style = (id, name, pPr, rPr, qFormat) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/>${/^Heading/.test(id) ? '<w:next w:val="Normal"/>' : ''}${qFormat ? '<w:qFormat/>' : ''}${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}</w:style>`;
        const heading = (n, before, after) => style(`Heading${n}`, `heading ${n}`, `<w:keepNext/><w:spacing w:before="${before}" w:after="${after}" w:line="264" w:lineRule="auto"/><w:outlineLvl w:val="${n - 1}"/>`, `<w:b/><w:sz w:val="${Math.round(base * HEAD_SCALE['heading' + n])}"/>`, true);
        const stylesXml = `${XML}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/><w:sz w:val="${base}"/><w:lang w:val="it-IT"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>`
            + heading(1, 360, 160) + heading(2, 320, 120) + heading(3, 240, 100) + heading(4, 200, 80)
            + style('BlockQuote', 'Block Quote', `<w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="${BRAND}"/></w:pBdr><w:ind w:left="480"/>`, '<w:i/><w:color w:val="5F6368"/>')
            + style('CodeBlock', 'Code Block', '<w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/><w:spacing w:before="80" w:after="200" w:line="260" w:lineRule="auto"/>', `<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/><w:color w:val="374151"/><w:sz w:val="${Math.round(base * 0.85)}"/>`)
            + style('ListBullet', 'List Bullet', '<w:spacing w:after="60"/>') + style('ListNumber', 'List Number', '<w:spacing w:after="60"/>')
            + `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="${BRAND}"/><w:u w:val="single"/></w:rPr></w:style></w:styles>`;
        const levels = (format, text) => Array.from({ length: 9 }, (_, i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text(i)}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('');
        const numberingXml = `${XML}<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${levels('bullet', i => ['•', '◦', '▪'][i % 3])}</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${levels('decimal', i => `%${i + 1}.`)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${[...nums.values()].map(n => `<w:num w:numId="${n.id}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="${n.level}"><w:startOverride w:val="${n.start}"/></w:lvlOverride></w:num>`).join('')}</w:numbering>`;

        const zip = new JSZip();
        zip.file('[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/>${[['document', 'document.main'], ['styles', 'styles'], ['numbering', 'numbering'], ['settings', 'settings']].map(([f, t]) => `<Override PartName="/word/${f}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${t}+xml"/>`).join('')}</Types>`);
        zip.file('_rels/.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`);
        zip.file('word/document.xml', `${XML}<w:document ${NS} xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`);
        zip.file('word/styles.xml', stylesXml);
        zip.file('word/numbering.xml', numberingXml);
        zip.file('word/settings.xml', `${XML}<w:settings ${NS}><w:defaultTabStop w:val="720"/></w:settings>`);
        zip.file('word/_rels/document.xml.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${['styles', 'numbering', 'settings'].map((f, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/${f}" Target="${f}.xml"/>`).join('')}${links.map(l => `<Relationship Id="${l.id}" Type="${REL}/hyperlink" Target="${esc(l.url)}" TargetMode="External"/>`).join('')}${media.map((_, i) => `<Relationship Id="img${i + 1}" Type="${REL}/image" Target="media/image${i + 1}.jpg"/>`).join('')}</Relationships>`);
        media.forEach((data, i) => zip.file(`word/media/image${i + 1}.jpg`, data, { base64: true }));
        return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', compression: 'DEFLATE' });
    }

    // ── PDF ──
    // I font standard dei PDF coprono solo l'alfabeto latino occidentale.
    function pdfText(text) {
        return text
            .replace(/[→⇒]/g, '->').replace(/[←⇐]/g, '<-').replace(/[✓✔☑]/g, 'x').replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/≠/g, '!=')
            .replace(/[\u00a0\u2000-\u200a\u202f]/g, ' ')
            .replace(/[\u200b-\u200d\ufe0f\u{1f000}-\u{1faff}\u2600-\u27bf]/gu, '')
            .replace(/[^\n\x20-\x7e\u00a1-\u00ff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/g, '?');
    }

    async function toPdf(markdown, { title, fontFamily, fontSize } = {}) {
        const list = blocks(markdown);
        await loadBlockImages(list);
        const { jsPDF } = window.jspdf;
        const pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' });
        pdf.setProperties({ title: title || 'Documento', creator: 'Aura Docs' });
        const PAGE_W = 210, PAGE_H = 297, MARGIN = 22, BOTTOM = PAGE_H - 22, WIDTH = PAGE_W - MARGIN * 2;
        const PT = 25.4 / 72;
        const INK = [32, 33, 36], MUTED = [95, 99, 104], PINK = [184, 50, 128], RULE = [218, 220, 224];
        const family = { 'Playfair Display': 'times', 'Courier Prime': 'courier' }[cleanFont(fontFamily)] || 'helvetica';
        const base = Math.min(48, Math.max(8, (parseInt(fontSize) || 16) * 0.6875));
        let y = MARGIN;

        const newPage = () => { pdf.addPage(); y = MARGIN; };
        const ensure = height => { if (y + height > BOTTOM && y > MARGIN) newPage(); };
        const setStyle = (r, size) => {
            pdf.setFont(r.code ? 'courier' : family, r.b && r.i ? 'bolditalic' : r.b ? 'bold' : r.i ? 'italic' : 'normal');
            pdf.setFontSize(r.code ? size * 0.92 : size);
        };

        // Il testo è disegnato senza crenatura: va misurato allo stesso modo.
        const textWidth = text => pdf.getStringUnitWidth(text, { doKerning: false, font: pdf.getFont(), fontSize: pdf.getFontSize() }) * pdf.getFontSize() / pdf.internal.scaleFactor;

        // Suddivide i run in righe mantenendo gli stili.
        function layout(runs, width, size) {
            const lines = [{ parts: [], width: 0 }];
            const add = (text, r) => {
                setStyle(r, size);
                const w = textWidth(text);
                let line = lines[lines.length - 1];
                if (line.width + w > width && line.parts.length && text.trim()) { line = { parts: [], width: 0 }; lines.push(line); }
                if (!line.parts.length && !text.trim()) return;
                if (w > width) {
                    let chunk = '';
                    for (const char of text) {
                        if (chunk && line.width + textWidth(chunk + char) > width) {
                            line.parts.push({ r, text: chunk, w: textWidth(chunk) });
                            line.width += textWidth(chunk);
                            line = { parts: [], width: 0 }; lines.push(line); chunk = '';
                        }
                        chunk += char;
                    }
                    const rest = textWidth(chunk);
                    line.parts.push({ r, text: chunk, w: rest }); line.width += rest;
                    return;
                }
                line.parts.push({ r, text, w }); line.width += w;
            };
            runs.forEach(r => {
                if (r.br) { lines.push({ parts: [], width: 0 }); return; }
                (pdfText(r.text).match(/\s+|[^\s]+/g) || []).forEach(token => add(token, r));
            });
            lines.forEach(line => {
                while (line.parts.length && !line.parts[line.parts.length - 1].text.trim()) line.width -= line.parts.pop().w;
            });
            return lines;
        }

        function drawLine(line, x, baseline, width, size, align, color) {
            let cx = x + (align === 'center' ? (width - line.width) / 2 : align === 'right' ? width - line.width : 0);
            line.parts.forEach(({ r, text, w }) => {
                setStyle(r, size);
                pdf.setTextColor(...(r.href || r.code ? PINK : color));
                pdf.text(text, cx, baseline);
                pdf.setDrawColor(...(r.href ? PINK : color));
                pdf.setLineWidth(size * 0.018);
                if (r.u || r.href) pdf.line(cx, baseline + size * 0.045, cx + w, baseline + size * 0.045);
                if (r.s) pdf.line(cx, baseline - size * 0.095, cx + w, baseline - size * 0.095);
                if (r.href && /^(https?:|mailto:|tel:)/i.test(r.href)) pdf.link(cx, baseline - size * PT, w, size * PT * 1.25, { url: r.href });
                cx += w;
            });
        }

        // Una riga alla volta: così il testo lungo prosegue nella pagina successiva.
        function paragraph(runs, { x = MARGIN, size = base, align = '', color = INK, spacing = 1.5, after = 2.6, quote = false, marker = null, keep = 1 } = {}) {
            const width = PAGE_W - MARGIN - x;
            const height = size * PT * spacing;
            const lines = layout(runs, width, size);
            ensure(height * Math.min(lines.length, 2) + (keep > 1 ? base * PT * 3 : 0));
            lines.forEach((line, i) => {
                ensure(height);
                if (quote) { pdf.setFillColor(...PINK); pdf.rect(MARGIN, y, 0.9, height + (i < lines.length - 1 ? 0.1 : 0), 'F'); }
                const baseline = y + height * 0.72;
                if (!i && marker) marker(baseline);
                drawLine(line, x, baseline, width, size, align, color);
                y += height;
            });
            y += after;
        }

        function codeBlock(b, x) {
            const size = base * 0.85, height = size * PT * 1.45, pad = 3, width = PAGE_W - MARGIN - x;
            pdf.setFont('courier', 'normal'); pdf.setFontSize(size);
            const perLine = Math.max(1, Math.floor((width - pad * 2) / textWidth('M')));
            const lines = pdfText(b.text.replace(/\t/g, '    ')).split('\n').flatMap(line => line.match(new RegExp(`.{1,${perLine}}`, 'g')) || ['']);
            for (let i = 0; i < lines.length;) {
                ensure(height + pad * 2);
                const count = Math.max(1, Math.min(lines.length - i, Math.floor((BOTTOM - y - pad * 2) / height)));
                pdf.setFillColor(243, 244, 246);
                pdf.rect(x, y, width, count * height + pad * 2, 'F');
                pdf.setFont('courier', 'normal'); pdf.setFontSize(size); pdf.setTextColor(55, 65, 81);
                for (let k = 0; k < count; k++) pdf.text(lines[i + k], x + pad, y + pad + height * (k + 0.72));
                y += count * height + pad * 2;
                i += count;
                if (i < lines.length) newPage();
            }
            y += 4;
        }

        function table(b, x) {
            const columns = Math.max(1, ...b.rows.map(r => r.length));
            const width = (PAGE_W - MARGIN - x) / columns, pad = 2, size = base * 0.92, height = size * PT * 1.4;
            b.rows.forEach(row => {
                const cells = Array.from({ length: columns }, (_, i) => row[i] || { runs: [] });
                const laid = cells.map(cell => layout(cell.runs, width - pad * 2, size));
                const total = Math.max(...laid.map(l => l.length));
                for (let i = 0; i < total;) {
                    ensure(Math.min(total - i, 6) * height + pad * 2);
                    const count = Math.max(1, Math.min(total - i, Math.floor((BOTTOM - y - pad * 2) / height)));
                    const h = count * height + pad * 2;
                    cells.forEach((cell, c) => {
                        const cx = x + c * width;
                        if (cell.header) { pdf.setFillColor(241, 243, 244); pdf.rect(cx, y, width, h, 'F'); }
                        pdf.setDrawColor(...RULE); pdf.setLineWidth(0.2); pdf.rect(cx, y, width, h, 'S');
                        laid[c].slice(i, i + count).forEach((line, k) => drawLine(line, cx + pad, y + pad + height * (k + 0.72), width - pad * 2, size, cell.align, INK));
                    });
                    y += h;
                    i += count;
                    if (i < total) newPage();
                }
            });
            y += 5;
        }

        list.forEach((b, index) => {
            const next = list[index + 1];
            const x = MARGIN + (b.quote ? 6 : 0) + (b.depth || 0) * 6;
            if (HEAD_SCALE[b.type]) {
                if (y > MARGIN) y += b.type === 'heading1' ? 4 : 3;
                paragraph(b.runs.map(r => ({ ...r, b: true })), { x, size: base * HEAD_SCALE[b.type], align: b.align, spacing: 1.25, after: 2.4, quote: b.quote, keep: 2 });
            } else if (b.type === 'bullet' || b.type === 'ordered') {
                const last = !next || !next.depth;
                paragraph(b.runs, { x, align: b.align, after: last ? 3 : 0.8, quote: b.quote, marker: baseline => {
                    if (b.type === 'ordered') {
                        pdf.setFont(family, 'normal'); pdf.setFontSize(base); pdf.setTextColor(...MUTED);
                        pdf.text(`${b.number}.`, x - 1.6, baseline, { align: 'right' });
                    } else {
                        pdf.setFillColor(...INK); pdf.setDrawColor(...INK); pdf.setLineWidth(0.2);
                        pdf.circle(x - 3, baseline - base * PT * 0.3, 0.6, b.depth % 2 ? 'F' : 'S');
                    }
                } });
            } else if (b.type === 'blockquote') paragraph(b.runs.map(r => ({ ...r, i: true })), { x, color: MUTED, quote: true, align: b.align, after: next?.quote ? 0 : 4 });
            else if (b.type === 'code') codeBlock(b, x);
            else if (b.type === 'table') table(b, x);
            else if (b.type === 'hr') { ensure(8); y += 3; pdf.setDrawColor(...RULE); pdf.setLineWidth(0.3); pdf.line(MARGIN, y, PAGE_W - MARGIN, y); y += 5; }
            else if (b.type === 'blank') y += base * PT * 1.5;
            else if (b.type === 'image' && b.image) {
                const max = PAGE_W - MARGIN - x;
                let w = Math.min((b.width || b.image.width) * 25.4 / 96, max), h = w * b.image.height / b.image.width;
                if (h > BOTTOM - MARGIN) { w *= (BOTTOM - MARGIN) / h; h = BOTTOM - MARGIN; }
                ensure(h);
                pdf.addImage(b.image.dataUrl, 'JPEG', x + (b.align === 'center' ? (max - w) / 2 : b.align === 'right' ? max - w : 0), y, w, h);
                y += h + 4;
            } else if (b.runs.length) paragraph(b.runs, { x, align: b.align, quote: b.quote });
        });

        const total = pdf.getNumberOfPages();
        for (let p = 1; p <= total; p++) {
            pdf.setPage(p);
            pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8); pdf.setTextColor(128, 134, 139);
            pdf.text(`${p} / ${total}`, PAGE_W / 2, PAGE_H - 10, { align: 'center' });
        }
        return pdf.output('blob');
    }

    window.AuraFormat = { render, serialize, cleanPaste, blocks, contentBlocks, toDocx, toPdf, escapeHtml, cleanFont, alignOf, imageWidth };
})();

import { escapeHtml, safeUrl } from './sanitize.js';

export function renderCommentMarkdown(raw) {
    if (!raw || typeof raw !== 'string') return '';

    const codeBlocks = [];
    const inlineCodes = [];

    let text = escapeHtml(raw);

    // Extract fenced code blocks ```...```
    text = text.replace(/```([\s\S]*?)```/g, (_m, code) => {
        const idx = codeBlocks.length;
        codeBlocks.push(`<pre class="comment-pre"><code>${code.trim()}</code></pre>`);
        return `@@CODEBLOCK_${idx}@@`;
    });

    // Extract inline code `...`
    text = text.replace(/`([^`\n]+)`/g, (_m, code) => {
        const idx = inlineCodes.length;
        inlineCodes.push(`<code class="comment-code">${code}</code>`);
        return `@@INLINECODE_${idx}@@`;
    });

    // Markdown links [label](https://...)
    text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
        const clean = safeUrl(url);
        if (!clean) return label;
        return `<a href="${clean}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`;
    });

    // Bold, italic, strikethrough
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
    text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');

    // Auto-link u/username and n/community outside HTML attributes
    text = text.replace(/(^|[\s(])u\/([a-zA-Z0-9_]{3,24})\b/g, '$1<a href="/u/$2" class="mention-link">u/$2</a>');
    text = text.replace(/(^|[\s(])n\/([a-z0-9_]{2,32})\b/g, '$1<a href="/n/$2" class="mention-link">n/$2</a>');

    // Line-by-line blockquotes (> quote) and lists (- item)
    const lines = text.split('\n');
    const out = [];
    let inQuote = false;
    let inList = false;

    for (const line of lines) {
        if (line.startsWith('&gt; ')) {
            if (inList) {
                out.push('</ul>');
                inList = false;
            }
            if (!inQuote) {
                out.push('<blockquote class="comment-blockquote">');
                inQuote = true;
            }
            out.push(`${line.slice(5)}<br>`);
        } else if (/^[-*]\s+/.test(line)) {
            if (inQuote) {
                out.push('</blockquote>');
                inQuote = false;
            }
            if (!inList) {
                out.push('<ul class="comment-list">');
                inList = true;
            }
            out.push(`<li>${line.replace(/^[-*]\s+/, '')}</li>`);
        } else {
            if (inQuote) {
                out.push('</blockquote>');
                inQuote = false;
            }
            if (inList) {
                out.push('</ul>');
                inList = false;
            }
            out.push(line ? `${line}<br>` : '<br>');
        }
    }
    if (inQuote) out.push('</blockquote>');
    if (inList) out.push('</ul>');

    let html = out.join('');
    html = html.replace(/@@INLINECODE_(\d+)@@/g, (_m, i) => inlineCodes[Number(i)] || '');
    html = html.replace(/@@CODEBLOCK_(\d+)@@/g, (_m, i) => codeBlocks[Number(i)] || '');

    if (window.DOMPurify) {
        return window.DOMPurify.sanitize(html, {
            ALLOWED_TAGS: ['strong', 'em', 'del', 'code', 'pre', 'blockquote', 'ul', 'li', 'a', 'br'],
            ALLOWED_ATTR: ['href', 'target', 'rel', 'class']
        });
    }
    return html;
}

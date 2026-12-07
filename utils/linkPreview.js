const dns = require('dns').promises;
const net = require('net');
const { NODE_ENV } = require('../config/env');

function isPrivateIp(ip) {
    if (!ip || typeof ip !== 'string') return true;
    const normalized = ip.toLowerCase();

    if (normalized.startsWith('::ffff:')) {
        return isPrivateIp(normalized.slice(7));
    }

    const version = net.isIP(normalized);
    if (version === 4) {
        const parts = normalized.split('.').map(Number);
        const [a, b] = parts;
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 169 && b === 254) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 100 && b >= 64 && b <= 127) return true;
        if (a >= 224) return true;
        return false;
    }

    if (version === 6) {
        if (normalized === '::1' || normalized === '::') return true;
        if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
        if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
            return true;
        }
        return false;
    }

    return true;
}

function decodeHtmlEntities(str) {
    if (!str) return '';
    return str
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .trim();
}

function extractMetaTag(html, keys) {
    for (const key of keys) {
        const pattern1 = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']+)["']`, 'i');
        const pattern2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${key}["']`, 'i');
        const match = html.match(pattern1) || html.match(pattern2);
        if (match && match[1]) {
            return decodeHtmlEntities(match[1]);
        }
    }
    return null;
}

async function fetchLinkPreview(rawUrl) {
    if (!rawUrl || NODE_ENV === 'test') return null;

    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

        const host = parsed.hostname.toLowerCase();
        if (host === 'localhost' || host.endsWith('.local')) return null;

        if (net.isIP(host)) {
            if (isPrivateIp(host)) return null;
        } else {
            const addresses = await dns.lookup(host, { all: true });
            if (!addresses.length || addresses.some((entry) => isPrivateIp(entry.address))) {
                return null;
            }
        }

        const res = await fetch(parsed.toString(), {
            method: 'GET',
            redirect: 'manual',
            signal: AbortSignal.timeout(3000),
            headers: {
                'User-Agent': 'NeeditBot/2.0 (+https://needit.local)',
                'Accept': 'text/html,application/xhtml+xml'
            }
        });

        if (!res.ok) return null;
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (!ct.includes('text/html') && !ct.includes('application/xhtml+xml')) return null;

        const reader = res.body?.getReader();
        if (!reader) return null;
        const chunks = [];
        let total = 0;
        const MAX_BYTES = 256 * 1024;
        while (total < MAX_BYTES) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            total += value.byteLength;
        }
        reader.cancel().catch(() => {});

        const html = Buffer.concat(chunks).toString('utf8');
        const titleMatch = html.match(/<title[^>]*>([^<]{1,300})<\/title>/i);
        const ogTitle = extractMetaTag(html, ['og:title', 'twitter:title']) || (titleMatch ? decodeHtmlEntities(titleMatch[1]) : null);
        const ogDescription = extractMetaTag(html, ['og:description', 'twitter:description', 'description']);
        const ogSite = extractMetaTag(html, ['og:site_name']) || parsed.hostname.replace(/^www\./, '');
        let ogImage = extractMetaTag(html, ['og:image', 'twitter:image']);

        if (ogImage) {
            try {
                const resolvedImg = new URL(ogImage, parsed.origin);
                ogImage = (resolvedImg.protocol === 'http:' || resolvedImg.protocol === 'https:') ? resolvedImg.toString() : null;
            } catch {
                ogImage = null;
            }
        }

        if (!ogTitle && !ogImage && !ogDescription) return null;

        return {
            title: ogTitle ? ogTitle.slice(0, 200) : parsed.hostname,
            description: ogDescription ? ogDescription.slice(0, 300) : '',
            image: ogImage || null,
            siteName: ogSite ? ogSite.slice(0, 80) : parsed.hostname
        };
    } catch {
        return null;
    }
}

module.exports = {
    fetchLinkPreview,
    isPrivateIp
};

function parseCookies(headerStr) {
    const out = {};
    if (!headerStr || typeof headerStr !== 'string') return out;
    const parts = headerStr.split(';');
    for (const part of parts) {
        const idx = part.indexOf('=');
        if (idx <= 0) continue;
        const key = part.slice(0, idx).trim();
        const rawVal = part.slice(idx + 1).trim();
        if (!key) continue;
        try {
            out[key] = decodeURIComponent(rawVal);
        } catch {
            out[key] = rawVal;
        }
    }
    return out;
}

function appendSetCookie(res, cookieStr) {
    const prev = res.getHeader('Set-Cookie');
    if (!prev) {
        res.setHeader('Set-Cookie', [cookieStr]);
    } else if (Array.isArray(prev)) {
        res.setHeader('Set-Cookie', [...prev, cookieStr]);
    } else {
        res.setHeader('Set-Cookie', [String(prev), cookieStr]);
    }
}

function setAuthCookies(res, { accessToken, refreshToken = null, isProd = false } = {}) {
    const secFlag = isProd ? '; Secure' : '';
    if (accessToken) {
        appendSetCookie(
            res,
            `needit_token=${encodeURIComponent(accessToken)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${secFlag}`
        );
    }
    if (refreshToken) {
        appendSetCookie(
            res,
            `needit_refresh=${encodeURIComponent(refreshToken)}; HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=2592000${secFlag}`
        );
    }
}

function clearAuthCookies(res, { isProd = false } = {}) {
    const secFlag = isProd ? '; Secure' : '';
    appendSetCookie(res, `needit_token=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secFlag}`);
    appendSetCookie(res, `needit_refresh=; HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=0${secFlag}`);
}

function setOAuthStateCookie(res, token, { isProd = false } = {}) {
    const secFlag = isProd ? '; Secure' : '';
    appendSetCookie(
        res,
        `needit_oauth_state=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/api/auth/google; Max-Age=600${secFlag}`
    );
}

function clearOAuthStateCookie(res, { isProd = false } = {}) {
    const secFlag = isProd ? '; Secure' : '';
    appendSetCookie(
        res,
        `needit_oauth_state=; HttpOnly; SameSite=Lax; Path=/api/auth/google; Max-Age=0${secFlag}`
    );
}

module.exports = {
    parseCookies,
    setAuthCookies,
    clearAuthCookies,
    setOAuthStateCookie,
    clearOAuthStateCookie
};

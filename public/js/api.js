export const API_URL = `${window.location.origin}/api`;

let activeRefreshPromise = null;

export function getToken() {
    return localStorage.getItem('token');
}

export function authHeaders() {
    const token = getToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
}

export function clearSession() {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
}

async function silentRefreshToken() {
    if (!activeRefreshPromise) {
        activeRefreshPromise = (async () => {
            try {
                const res = await fetch(`${API_URL}/auth/refresh`, {
                    method: 'POST',
                    credentials: 'same-origin'
                });
                if (!res.ok) return null;
                const data = await res.json();
                if (data && data.token) {
                    localStorage.setItem('token', data.token);
                    return data.token;
                }
                return null;
            } catch {
                return null;
            } finally {
                activeRefreshPromise = null;
            }
        })();
    }
    return activeRefreshPromise;
}

export async function apiFetch(path, options = {}) {
    const { body, headers = {}, auth = true, _retried = false, ...rest } = options;
    const isFormData = body instanceof FormData;

    const mergedHeaders = {
        ...(auth ? authHeaders() : {}),
        ...(!isFormData && body !== undefined && !headers['Content-Type'] ? { 'Content-Type': 'application/json' } : {}),
        ...headers
    };

    const res = await fetch(`${API_URL}${path}`, {
        credentials: 'same-origin',
        ...rest,
        headers: mergedHeaders,
        body: isFormData || typeof body === 'string' || body === undefined ? body : JSON.stringify(body)
    });

    const isAuthLifecyclePath =
        path.startsWith('/auth/login') ||
        path.startsWith('/auth/register') ||
        path.startsWith('/auth/refresh') ||
        path.startsWith('/auth/logout');

    if (res.status === 401 && auth && !_retried && !isAuthLifecyclePath) {
        const refreshed = await silentRefreshToken();
        if (refreshed) {
            return apiFetch(path, { body, headers, auth, _retried: true, ...rest });
        }
        if (getToken()) clearSession();
    }

    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();

    if (res.status === 401 && auth && getToken()) {
        clearSession();
    }

    if (!res.ok) {
        const message = (data && typeof data === 'object' && data.error) ? data.error : 'İstek başarısız oldu.';
        const err = new Error(message);
        err.status = res.status;
        err.data = data;
        throw err;
    }

    return data;
}

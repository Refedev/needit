export const API_URL = `${window.location.origin}/api`;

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

export async function apiFetch(path, options = {}) {
    const { body, headers = {}, auth = true, ...rest } = options;
    const isFormData = body instanceof FormData;

    const mergedHeaders = {
        ...(auth ? authHeaders() : {}),
        ...(!isFormData && body !== undefined && !headers['Content-Type'] ? { 'Content-Type': 'application/json' } : {}),
        ...headers
    };

    const res = await fetch(`${API_URL}${path}`, {
        ...rest,
        headers: mergedHeaders,
        body: isFormData || typeof body === 'string' || body === undefined ? body : JSON.stringify(body)
    });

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

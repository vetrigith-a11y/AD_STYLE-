export function getCustomer() {
  return null;
}

export function saveCustomer(customer) {
  window.dispatchEvent(new CustomEvent('customer:changed', { detail: customer }));
}

export function apiBase() {
  if (import.meta.env.VITE_API_BASE_URL) return String(import.meta.env.VITE_API_BASE_URL).replace(/\/+$/, '');
  return import.meta.env.DEV ? `${location.protocol}//${location.hostname}:5000` : '';
}

const inFlightGets = new Map();

export async function customerRequest(path, options = {}) {
  const { headers, timeoutMs = 15000, ...requestOptions } = options;
  const method = String(requestOptions.method || 'GET').toUpperCase();
  const hasBody = requestOptions.body !== undefined && requestOptions.body !== null;
  const url = apiBase() + path;
  const canDedupe = method === 'GET' && !requestOptions.signal;

  if (canDedupe && inFlightGets.has(url)) {
    return inFlightGets.get(url);
  }

  const run = async () => {
    const controller = typeof AbortController === 'function' && !requestOptions.signal ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : 0;
    try {
      const mergedHeaders = hasBody
        ? { 'Content-Type': 'application/json', ...(headers || {}) }
        : { ...(headers || {}) };
      const response = await fetch(url, {
        credentials: 'include',
        ...requestOptions,
        signal: requestOptions.signal || (controller ? controller.signal : undefined),
        headers: mergedHeaders,
      });
      let body = null;
      try { body = await response.json(); } catch {}
      if (!response.ok) throw new Error(body?.error || `Request failed (${response.status})`);
      return body;
    } catch (error) {
      if (error?.name === 'AbortError') throw new Error('Request timed out. Please try again.');
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const promise = run();
  if (canDedupe) {
    inFlightGets.set(url, promise);
    promise.finally(() => {
      if (inFlightGets.get(url) === promise) inFlightGets.delete(url);
    }).catch(() => {});
  }
  return promise;
}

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

export async function customerRequest(path, options = {}) {
  const { headers, ...requestOptions } = options;
  const response = await fetch(apiBase() + path, {
    credentials: 'include',
    ...requestOptions,
    headers: { 'Content-Type': 'application/json', ...(headers || {}) },
  });
  let body = null;
  try { body = await response.json(); } catch {}
  if (!response.ok) throw new Error(body?.error || `Request failed (${response.status})`);
  return body;
}

export function getCustomer() {
  return null;
}

export function saveCustomer(customer) {
  window.dispatchEvent(new CustomEvent('customer:changed', { detail: customer }));
}

export function apiBase() {
  const defaultApiBase = import.meta.env.DEV ? `${location.protocol}//${location.hostname}:5000` : '';
  return defaultApiBase;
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

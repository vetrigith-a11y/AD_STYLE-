export class ApiError extends Error {
  constructor(status, message, fields) {
    super(message);
    this.status = status;
    this.fields = fields || {};
  }
}

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (handler) => {
  onUnauthorized = handler;
};

const BASE = "/api/admin";

function toQuery(params) {
  if (!params) return "";
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

async function request(method, path, { body, params, raw } = {}) {
  const isForm = body instanceof FormData;
  let response;
  try {
    response = await fetch(`${BASE}${path}${toQuery(params)}`, {
      method,
      credentials: "same-origin",
      headers: body && !isForm ? { "Content-Type": "application/json" } : undefined,
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    });
  } catch {
    throw new ApiError(0, "Cannot reach the server. Check that the admin API is running.");
  }
  if (raw && response.ok) return response;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith("/auth/login")) onUnauthorized();
    throw new ApiError(response.status, data.error || `Request failed (${response.status}).`, data.fields);
  }
  return data;
}

export const api = {
  get: (path, params) => request("GET", path, { params }),
  post: (path, body) => request("POST", path, { body: body ?? {} }),
  put: (path, body) => request("PUT", path, { body }),
  patch: (path, body) => request("PATCH", path, { body }),
  del: (path) => request("DELETE", path),
  upload: async (files, path = "/uploads") => {
    const form = new FormData();
    for (const file of files) form.append("images", file);
    const data = await request("POST", path, { body: form });
    return data.files;
  },
  /** Sends one file as multipart field `field` (e.g. a .glb 3D model), with optional upload progress callback. */
  uploadFile: async (path, file, field = "file", method = "PUT", { onProgress } = {}) => {
    const form = new FormData();
    form.append(field, file);
    if (typeof onProgress !== "function" || typeof XMLHttpRequest === "undefined") {
      return request(method, path, { body: form });
    }
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(method, `${BASE}${path}`);
      xhr.withCredentials = true;
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onProgress(Math.round((event.loaded / event.total) * 100));
        }
      };
      xhr.onerror = () => reject(new ApiError(0, "Cannot reach the server. Check that the admin API is running."));
      xhr.onload = () => {
        let data = {};
        try {
          data = xhr.responseText ? JSON.parse(xhr.responseText) : {};
        } catch {
          data = {};
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress(100);
          resolve(data);
          return;
        }
        if (xhr.status === 401 && !path.startsWith("/auth/login")) onUnauthorized();
        reject(new ApiError(xhr.status, data.error || `Request failed (${xhr.status}).`, data.fields));
      };
      xhr.send(form);
    });
  },
  download: async (path, params, fallbackName) => {
    const response = await request("GET", path, { params, raw: true });
    const blob = await response.blob();
    const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") || "")?.[1] || fallbackName;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};

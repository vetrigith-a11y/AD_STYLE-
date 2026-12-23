import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "./api.js";

const API_CACHE = new Map();
const API_CACHE_MAX = 60;
const API_CACHE_FRESH_MS = 30000;

function readCache(key) {
  const hit = API_CACHE.get(key);
  return hit || null;
}

function writeCache(key, data) {
  if (API_CACHE.size >= API_CACHE_MAX && !API_CACHE.has(key)) {
    const oldest = API_CACHE.keys().next().value;
    if (oldest !== undefined) API_CACHE.delete(oldest);
  }
  API_CACHE.set(key, { data, updatedAt: new Date() });
}

/**
 * Fetches `path` with `params` and refetches when either changes.
 * Uses a lightweight in-memory cache so revisiting tabs/pages renders instantly
 * while refreshing stale data silently in the background.
 */
export function useApi(path, params, { refreshMs = 0 } = {}) {
  const key = path ? `${path}?${JSON.stringify(params || {})}` : null;
  const cached = key ? readCache(key) : null;
  const [state, setState] = useState(() => (
    cached
      ? { data: cached.data, error: null, loading: false, updatedAt: cached.updatedAt }
      : { data: null, error: null, loading: Boolean(path), updatedAt: null }
  ));
  const latest = useRef(0);

  const load = useCallback(async ({ silent = false, force = false } = {}) => {
    if (!key) return;
    const hit = !force ? readCache(key) : null;
    if (hit && !force && Date.now() - hit.updatedAt.getTime() < API_CACHE_FRESH_MS) {
      setState({ data: hit.data, error: null, loading: false, updatedAt: hit.updatedAt });
      return;
    }
    const id = ++latest.current;
    if (!silent) {
      setState((current) => (
        current.data
          ? { ...current, loading: true, error: null }
          : hit
            ? { data: hit.data, error: null, loading: true, updatedAt: hit.updatedAt }
            : { ...current, loading: true, error: null }
      ));
    }
    try {
      const data = await api.get(path, params);
      writeCache(key, data);
      if (id === latest.current) setState({ data, error: null, loading: false, updatedAt: new Date() });
    } catch (error) {
      // A failed background refresh keeps the last good data on screen.
      if (id === latest.current) setState((current) => (silent && current.data ? { ...current, loading: false } : { ...current, error, loading: false }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    if (!key) {
      setState({ data: null, error: null, loading: false, updatedAt: null });
      return;
    }
    const hit = readCache(key);
    if (hit) setState({ data: hit.data, error: null, loading: false, updatedAt: hit.updatedAt });
    load({ silent: Boolean(hit) });
  }, [key, load]);

  // Auto-refresh in the background while the tab is visible; refresh at once when it becomes visible again.
  useEffect(() => {
    if (!refreshMs || !key) return undefined;
    const tick = () => { if (document.visibilityState === "visible") load({ silent: true, force: true }); };
    const timer = setInterval(tick, refreshMs);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
    };
  }, [refreshMs, key, load]);

  const setData = useCallback((updater) => setState((current) => {
    const next = typeof updater === "function" ? updater(current.data) : updater;
    if (key && next !== null && next !== undefined) writeCache(key, next);
    return { ...current, data: next };
  }), [key]);
  const reload = useCallback(() => load({ force: true }), [load]);
  return { ...state, reload, setData };
}

/** How often live dashboards refresh themselves. */
export const LIVE_REFRESH_MS = 15000;

/** Debounced value. */
export function useDebounced(value, delay = 300) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

/** Filter state kept in the URL query string (shareable, survives reload). Changing a filter resets the page. */
export function useUrlFilters(defaults) {
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = { ...defaults };
  for (const key of Object.keys(defaults)) {
    const value = searchParams.get(key);
    if (value !== null) filters[key] = typeof defaults[key] === "number" ? Number(value) || defaults[key] : value;
  }
  const setFilters = useCallback((patch) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      const entries = Object.entries(patch);
      for (const [key, value] of entries) {
        if (value === "" || value === null || value === undefined || value === defaults[key]) next.delete(key);
        else next.set(key, String(value));
      }
      if (!("page" in patch)) next.delete("page");
      return next;
    }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setSearchParams]);
  return [filters, setFilters];
}

/** A search box bound to the `search` URL filter, debounced. Returns [text, setText]. */
export function useSearchFilter(filters, setFilters) {
  const [text, setText] = useState(filters.search || "");
  const debounced = useDebounced(text);
  useEffect(() => {
    if (debounced !== (filters.search || "")) setFilters({ search: debounced });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);
  useEffect(() => {
    // Follow URL changes made elsewhere (e.g. a link to ?search=…); typing is unaffected
    // because by the time the URL updates, the text already equals it.
    if ((filters.search || "") !== debounced) setText(filters.search || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.search]);
  return [text, setText];
}

export function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

/** Closes a popover on outside click / Escape. */
export function useDismiss(ref, open, onClose) {
  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event) => {
      if (ref.current && !ref.current.contains(event.target)) onClose();
    };
    const onKey = (event) => event.key === "Escape" && onClose();
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [ref, open, onClose]);
}

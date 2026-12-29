import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, peekApiCache } from "./api.js";

/**
 * Fetches `path` with `params` and refetches when either changes.
 * Hydrates instantly from the in-memory SWR cache on tab switches while keeping data fresh.
 */
export function useApi(path, params, { refreshMs = 0 } = {}) {
  const [state, setState] = useState(() => {
    const cached = path ? peekApiCache(path, params) : null;
    if (cached) return { data: cached.data, error: null, loading: false, updatedAt: new Date(cached.at) };
    return { data: null, error: null, loading: Boolean(path), updatedAt: null };
  });
  const key = path ? `${path}?${JSON.stringify(params || {})}` : null;
  const latest = useRef(0);

  const load = useCallback(async ({ silent = false, force = false } = {}) => {
    if (!key) return;
    const id = ++latest.current;
    const cached = !force ? peekApiCache(path, params) : null;
    if (cached && !silent) {
      setState({ data: cached.data, error: null, loading: false, updatedAt: new Date(cached.at) });
      if (cached.fresh) return;
    } else if (!silent) {
      setState((current) => ({ ...current, loading: true, error: null }));
    }
    try {
      const data = await api.get(path, params, force ? { force: true } : undefined);
      if (id === latest.current) setState({ data, error: null, loading: false, updatedAt: new Date() });
    } catch (error) {
      // A failed background refresh keeps the last good data on screen.
      if (id === latest.current) setState((current) => ((silent || cached) && current.data ? { ...current, loading: false } : { ...current, error, loading: false }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    load();
  }, [load]);

  // Auto-refresh in the background while the tab is visible; refresh at once when it becomes visible again.
  useEffect(() => {
    if (!refreshMs || !key) return undefined;
    const tick = () => { if (document.visibilityState === "visible") load({ silent: true, force: true }); };
    const timer = setInterval(tick, refreshMs);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [refreshMs, key, load]);

  const setData = useCallback((updater) => setState((current) => ({ ...current, data: typeof updater === "function" ? updater(current.data) : updater })), []);
  const reload = useCallback(() => load({ force: true }), [load]);
  return { ...state, reload, setData };
}

/** How often live dashboards refresh themselves. */
export const LIVE_REFRESH_MS = 30000;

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

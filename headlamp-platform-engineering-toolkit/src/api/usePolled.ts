import { ApiProxy } from '@kinvolk/headlamp-plugin/lib';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface Polled<T> {
  data: T | null;
  error: unknown;
  /** Epoch ms of the last SUCCESSFUL fetch. Stale data is kept when a later fetch fails. */
  updatedAt: number | null;
  loading: boolean;
  refresh: () => void;
}

export interface PollOptions {
  /** Accept header (metadata-only lists). */
  accept?: string;
  /** Applied to the response before it is cached (strips Secret values). */
  transform?: (raw: unknown) => unknown;
}

interface CacheEntry {
  data: unknown;
  updatedAt: number;
}

/**
 * Last good response per cluster + path, shared by every module. Switching modules renders the
 * cached data immediately and revalidates in the background (stale-while-revalidate).
 */
const cache = new Map<string, CacheEntry>();
/** One request per key at a time across all hook instances (several panels share a list). */
const inFlight = new Map<string, Promise<unknown>>();
const listeners = new Map<string, Set<() => void>>();

/** A cached list younger than this share of the interval is reused on mount. */
const FRESH_SHARE = 0.5;

const cacheKey = (cluster: string | null, path: string) => `${cluster ?? ''}|${path}`;

export function clearPolledCache(): void {
  cache.clear();
}

function notify(key: string): void {
  listeners.get(key)?.forEach(l => l());
}

async function fetchShared(key: string, path: string, opts: PollOptions): Promise<unknown> {
  const running = inFlight.get(key);
  if (running) return running;
  const run = (async () => {
    try {
      const params = opts.accept ? { headers: { Accept: opts.accept } } : {};
      // autoLogoutOnAuthError=false: a 403 on one panel must not sign the user out.
      const raw = await ApiProxy.request(path, params, false, true);
      const data = opts.transform ? opts.transform(raw) : raw;
      cache.set(key, { data, updatedAt: Date.now() });
      notify(key);
      return data;
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, run);
  return run;
}

/**
 * Polls a Kubernetes API path through Headlamp's authenticated proxy (the user's own RBAC
 * applies). Skips ticks while the tab is hidden and refreshes on return. `null` disables it.
 */
export function usePolled<T>(
  path: string | null,
  intervalMs: number,
  cluster: string | null,
  opts: PollOptions = {}
): Polled<T> {
  const key = path === null ? null : cacheKey(cluster, path);
  const cached = key === null ? undefined : cache.get(key);
  const [data, setData] = useState<T | null>((cached?.data as T) ?? null);
  const [error, setError] = useState<unknown>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(cached?.updatedAt ?? null);
  const [loading, setLoading] = useState<boolean>(path !== null && !cached);
  const [nonce, setNonce] = useState(0);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const refresh = useCallback(() => setNonce(n => n + 1), []);

  // Another hook instance refreshed the same key: show its result.
  useEffect(() => {
    if (key === null) return undefined;
    const onUpdate = () => {
      const entry = cache.get(key);
      if (!entry) return;
      setData(entry.data as T);
      setUpdatedAt(entry.updatedAt);
      setError(null);
    };
    const set = listeners.get(key) ?? new Set();
    set.add(onUpdate);
    listeners.set(key, set);
    onUpdate();
    return () => {
      set.delete(onUpdate);
    };
  }, [key]);

  useEffect(() => {
    if (path === null || key === null) {
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        await fetchShared(key, path, optsRef.current);
      } catch (e) {
        if (!cancelled) setError(e);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    // Fresh enough from another module: do not refetch on mount.
    const entry = cache.get(key);
    if (!entry || Date.now() - entry.updatedAt > intervalMs * FRESH_SHARE || nonce > 0) load();
    else setLoading(false);
    const timer = window.setInterval(() => {
      if (!document.hidden) load();
    }, intervalMs);
    const onVisible = () => {
      if (!document.hidden) load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [path, key, intervalMs, nonce]);

  return { data, error, updatedAt, loading, refresh };
}

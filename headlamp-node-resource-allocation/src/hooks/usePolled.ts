import { ApiProxy } from '@kinvolk/headlamp-plugin/lib';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSettings } from '../settings';

export interface Polled<T> {
  data: T | null;
  error: unknown;
  /** Epoch ms of the last SUCCESSFUL fetch. Stale data is kept when a later fetch fails. */
  updatedAt: number | null;
  loading: boolean;
  refresh: () => void;
}

interface CacheEntry {
  data: unknown;
  updatedAt: number;
}

/**
 * Last good response per cluster + path, shared by every page. Switching pages renders the cached
 * data immediately and revalidates in the background (stale-while-revalidate), so moving between
 * Nodes, Workloads and Capacity costs no extra spinner and no duplicate cold fetch.
 */
const cache = new Map<string, CacheEntry>();
const cacheKey = (cluster: string | null, path: string) => `${cluster ?? ''}|${path}`;

/** For tests and cluster switches. */
export function clearPolledCache(): void {
  cache.clear();
}

/**
 * Polls a Kubernetes API path through Headlamp's authenticated proxy (so the user's own RBAC
 * applies). Skips ticks while the tab is hidden and refreshes on return. Passing `null` as the
 * path disables the poller. A manual refresh() refetches WITHOUT clearing what is on screen.
 * `accept` overrides the Accept header, for example to ask for metadata-only lists.
 */
export function usePolled<T>(
  path: string | null,
  intervalMs: number,
  cluster: string | null,
  accept?: string
): Polled<T> {
  // Re-render when the refresh settings change, so the interval below picks up the new value.
  useSettings();
  const key = path === null ? null : cacheKey(cluster, path);
  const cached = key === null ? undefined : cache.get(key);
  const [data, setData] = useState<T | null>((cached?.data as T) ?? null);
  const [error, setError] = useState<unknown>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(cached?.updatedAt ?? null);
  const [loading, setLoading] = useState<boolean>(path !== null && !cached);
  const [nonce, setNonce] = useState(0);
  const inFlight = useRef<string | null>(null);

  const refresh = useCallback(() => setNonce(n => n + 1), []);

  // A new path or cluster shows that key's cached data (or nothing), never the previous key's.
  useEffect(() => {
    const entry = key === null ? undefined : cache.get(key);
    setData((entry?.data as T) ?? null);
    setUpdatedAt(entry?.updatedAt ?? null);
    setError(null);
    setLoading(key !== null && !entry);
  }, [key]);

  useEffect(() => {
    if (path === null || key === null) {
      setLoading(false);
      return;
    }
    let cancelled = false;

    const load = async () => {
      if (inFlight.current === key) return;
      inFlight.current = key;
      setLoading(true);
      try {
        // autoLogoutOnAuthError=false: a 403 on one panel must not sign the user out.
        const options = accept ? { headers: { Accept: accept } } : {};
        const result = await ApiProxy.request(path, options, false, true);
        if (cancelled) return;
        const now = Date.now();
        cache.set(key, { data: result, updatedAt: now });
        setData(result as T);
        setError(null);
        setUpdatedAt(now);
      } catch (e) {
        if (!cancelled) setError(e);
      } finally {
        if (inFlight.current === key) inFlight.current = null;
        if (!cancelled) setLoading(false);
      }
    };

    load();
    const timer = window.setInterval(() => {
      if (!document.hidden) load();
    }, intervalMs);
    const onVisible = () => {
      if (!document.hidden) load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      inFlight.current = null;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [path, key, intervalMs, nonce, accept]);

  return { data, error, updatedAt, loading, refresh };
}

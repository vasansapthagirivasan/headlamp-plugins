/**
 * Typed access to the source registry with RBAC and CRD awareness. Every list resolves to one of:
 *   loading · ok · forbidden (RBAC) · not-installed (API group not served) · error
 * so a page can render what it has and say exactly what is missing and why.
 */
import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { useMemo } from 'react';
import { classifyApiError } from '../model/errors';
import { useSettings } from '../settings';
import { METADATA_ACCEPT, Source, SourceKey, SOURCES } from './sources';
import { usePolled } from './usePolled';

export type ListStatus = 'loading' | 'ok' | 'forbidden' | 'not-installed' | 'error';

export interface ListState<T> {
  key: SourceKey;
  label: string;
  items: T[];
  status: ListStatus;
  /** Data is shown from an earlier successful fetch; the latest one failed. */
  stale: boolean;
  message?: string;
  updatedAt: number | null;
  loading: boolean;
  refresh: () => void;
}

interface ApiGroupList {
  groups?: Array<{ name: string; versions?: Array<{ groupVersion: string }> }>;
}

export interface Discovery {
  ready: boolean;
  /** null while discovery is loading or failed: callers then try the request anyway. */
  served: Set<string> | null;
}

export function useDiscovery(): Discovery {
  const cluster = K8s.useCluster();
  const settings = useSettings();
  const q = usePolled<ApiGroupList>('/apis', settings.slowMs, cluster);
  return useMemo(() => {
    if (!q.data) return { ready: !!q.error, served: null };
    const served = new Set(
      (q.data.groups ?? []).flatMap(g => (g.versions ?? []).map(v => v.groupVersion))
    );
    return { ready: true, served };
  }, [q.data, q.error]);
}

const FAILURE_STATUS: Partial<Record<ReturnType<typeof classifyApiError>, ListStatus>> = {
  forbidden: 'forbidden',
  unauthorized: 'forbidden',
  'not-found': 'not-installed',
};

const messageOf = (err: unknown): string => {
  const e = err as { message?: string } | null;
  return e?.message ?? String(err);
};

export function isServed(source: Source, discovery: Discovery): boolean | null {
  if (!source.groupVersion) return true;
  if (!discovery.served) return null;
  return discovery.served.has(source.groupVersion);
}

/** One list from the registry. `enabled=false` keeps the hook order stable without fetching. */
export function useList<T>(key: SourceKey, enabled = true): ListState<T> {
  return useListWith<T>(key, enabled, useDiscovery());
}

/** As useList, with discovery shared by the caller (useSnapshot reads it once for all lists). */
export function useListWith<T>(
  key: SourceKey,
  enabled: boolean,
  discovery: Discovery
): ListState<T> {
  const cluster = K8s.useCluster();
  const settings = useSettings();
  const source = SOURCES[key];
  const served = isServed(source, discovery);
  const tlsBlocked = key === 'tlsSecrets' && !settings.readTlsSecrets;
  // Wait for discovery before asking for an optional API group; core lists start at once.
  const waiting = served === null && !discovery.ready;
  const path = enabled && served !== false && !waiting && !tlsBlocked ? source.path : null;
  const q = usePolled<{ items?: T[] }>(
    path,
    source.slow ? settings.slowMs : settings.listsMs,
    cluster,
    { accept: source.metadataOnly ? METADATA_ACCEPT : undefined, transform: source.transform }
  );

  return useMemo((): ListState<T> => {
    const base = {
      key,
      label: source.label,
      items: q.data?.items ?? [],
      updatedAt: q.updatedAt,
      loading: q.loading,
      refresh: q.refresh,
      stale: false,
    };
    if (tlsBlocked)
      return {
        ...base,
        status: 'forbidden',
        message: 'Reading TLS Secrets is turned off in the toolkit settings.',
      };
    if (served === false)
      return {
        ...base,
        status: 'not-installed',
        message: `${source.groupVersion} is not served by this cluster.`,
      };
    if (q.error) {
      const kind = classifyApiError(q.error);
      const status: ListStatus = FAILURE_STATUS[kind] ?? 'error';
      return {
        ...base,
        status: q.data ? 'ok' : status,
        stale: !!q.data,
        message:
          status === 'forbidden'
            ? `No permission to list ${source.label}: ${messageOf(q.error)}`
            : messageOf(q.error),
      };
    }
    if (!q.data) return { ...base, status: !enabled ? 'ok' : 'loading' };
    return { ...base, status: 'ok' };
  }, [
    key,
    source,
    q.data,
    q.error,
    q.updatedAt,
    q.loading,
    q.refresh,
    served,
    tlsBlocked,
    enabled,
  ]);
}

/** Summary over several lists for page headers: newest update, any loading, refresh all. */
export function combine(lists: Array<ListState<unknown>>) {
  const times = lists.map(l => l.updatedAt).filter((t): t is number => t !== null);
  return {
    updatedAt: times.length ? Math.min(...times) : null,
    loading: lists.some(l => l.loading),
    initialLoading: lists.some(l => l.status === 'loading'),
    refresh: () => lists.forEach(l => l.refresh()),
    problems: lists.filter(l => (l.status !== 'ok' && l.status !== 'loading') || l.stale),
  };
}

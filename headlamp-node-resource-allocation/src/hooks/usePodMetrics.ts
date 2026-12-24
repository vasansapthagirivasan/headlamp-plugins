import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { useMemo } from 'react';
import { toContainerUsage, toPodUsage } from '../model/adapters';
import { metricsUnavailableReason } from '../model/errors';
import { RawList, RawPodMetrics } from '../model/raw';
import { REFRESH } from '../settings';
import { PATHS } from './paths';
import { usePolled } from './usePolled';

/**
 * Cluster-wide PodMetrics on the slow cadence. The Metrics API cannot filter by node, so this is
 * one list shared (via the poll cache) by every page that needs per-pod or per-container usage.
 */
export function usePodMetrics() {
  const cluster = K8s.useCluster();
  const q = usePolled<RawList<RawPodMetrics>>(PATHS.podMetrics, REFRESH.podMetricsMs, cluster);
  const ok = !q.error && !!q.data;
  const podUsage = useMemo(() => (ok ? toPodUsage(q.data ?? undefined) : null), [ok, q.data]);
  const containerUsage = useMemo(
    () => (ok ? toContainerUsage(q.data ?? undefined) : null),
    [ok, q.data]
  );
  return {
    podUsage,
    containerUsage,
    available: podUsage !== null,
    note: metricsUnavailableReason(q.error),
    updatedAt: q.updatedAt,
    refresh: q.refresh,
  };
}

import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { useCallback, useMemo } from 'react';
import { PodRow, toNode, toNodeUsage, toPod } from '../model/adapters';
import { buildNodeAllocations, isPending, summarizeCluster } from '../model/aggregate';
import { classifyApiError, metricsUnavailableReason } from '../model/errors';
import { RawList, RawNode, RawNodeMetrics, RawPod } from '../model/raw';
import { REFRESH } from '../settings';
import { PATHS } from './paths';
import { usePolled } from './usePolled';

export interface PanelError {
  resource: 'nodes' | 'pods';
  kind: ReturnType<typeof classifyApiError>;
  message: string;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** One place for the three cluster-wide lists every page needs: 3 requests per refresh. */
export function useClusterData() {
  const cluster = K8s.useCluster();
  const nodesQ = usePolled<RawList<RawNode>>(PATHS.nodes, REFRESH.listsMs, cluster);
  const podsQ = usePolled<RawList<RawPod>>(PATHS.activePods, REFRESH.listsMs, cluster);
  const metricsQ = usePolled<RawList<RawNodeMetrics>>(PATHS.nodeMetrics, REFRESH.listsMs, cluster);

  const nodes = useMemo(() => (nodesQ.data?.items ?? []).map(toNode), [nodesQ.data]);
  const pods: PodRow[] = useMemo(() => (podsQ.data?.items ?? []).map(toPod), [podsQ.data]);
  const pending = useMemo(() => pods.filter(isPending), [pods]);
  const usage = useMemo(
    () => (metricsQ.error || !metricsQ.data ? null : toNodeUsage(metricsQ.data)),
    [metricsQ.data, metricsQ.error]
  );

  const allocations = useMemo(() => buildNodeAllocations(nodes, pods, usage), [nodes, pods, usage]);
  const summary = useMemo(
    () => summarizeCluster(allocations, pending.length),
    [allocations, pending.length]
  );

  const errors: PanelError[] = (
    [
      ['nodes', nodesQ.error],
      ['pods', podsQ.error],
    ] as const
  )
    .filter(([, err]) => !!err)
    .map(([resource, err]) => ({ resource, kind: classifyApiError(err), message: messageOf(err) }));

  const refresh = useCallback(() => {
    nodesQ.refresh();
    podsQ.refresh();
    metricsQ.refresh();
  }, [nodesQ.refresh, podsQ.refresh, metricsQ.refresh]);

  // The dashboard is "fresh" only as far as its oldest successful list.
  const required = [nodesQ.updatedAt, podsQ.updatedAt];
  const stamps = required.filter((t): t is number => t !== null);
  return {
    nodes,
    pods,
    pending,
    allocations,
    summary,
    errors,
    usageAvailable: usage !== null,
    metricsNote: metricsUnavailableReason(metricsQ.error),
    loading: nodesQ.loading || podsQ.loading,
    lastUpdated: stamps.length === required.length ? Math.min(...stamps) : null,
    refresh,
  };
}

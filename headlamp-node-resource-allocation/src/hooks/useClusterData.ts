import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { useCallback, useMemo } from 'react';
import { PodRow, toEvent, toNode, toNodeUsage, toPod } from '../model/adapters';
import { buildNodeAllocations, isPending, summarizeCluster } from '../model/aggregate';
import { clusterBottlenecks } from '../model/bottleneck';
import { ephemeralRows } from '../model/ephemeralRisk';
import { classifyApiError, metricsUnavailableReason } from '../model/errors';
import { ipAllocationFailures, networkAgents } from '../model/network';
import { RawEvent, RawList, RawNode, RawNodeMetrics, RawPod } from '../model/raw';
import { REFRESH } from '../settings';
import { PATHS } from './paths';
import { usePolled } from './usePolled';
import { useStorageStats } from './useStorageStats';

export interface PanelError {
  resource: 'nodes' | 'pods';
  kind: ReturnType<typeof classifyApiError>;
  message: string;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * One place for the cluster-wide lists every page needs: nodes, active Pods and node metrics on
 * the list cadence, sandbox-failure events on the slower object cadence, kubelet stats on their own.
 */
export function useClusterData() {
  const cluster = K8s.useCluster();
  const nodesQ = usePolled<RawList<RawNode>>(PATHS.nodes, REFRESH.listsMs, cluster);
  const podsQ = usePolled<RawList<RawPod>>(PATHS.activePods, REFRESH.listsMs, cluster);
  const metricsQ = usePolled<RawList<RawNodeMetrics>>(PATHS.nodeMetrics, REFRESH.listsMs, cluster);
  const sandboxQ = usePolled<RawList<RawEvent>>(PATHS.sandboxFailures, REFRESH.objectsMs, cluster);

  const nodes = useMemo(() => (nodesQ.data?.items ?? []).map(toNode), [nodesQ.data]);
  const readyNames = useMemo(() => nodes.filter(n => n.ready).map(n => n.name), [nodes]);
  const storageQ = useStorageStats(readyNames);
  const pods: PodRow[] = useMemo(() => (podsQ.data?.items ?? []).map(toPod), [podsQ.data]);
  const pending = useMemo(() => pods.filter(isPending), [pods]);
  const usage = useMemo(
    () => (metricsQ.error || !metricsQ.data ? null : toNodeUsage(metricsQ.data)),
    [metricsQ.data, metricsQ.error]
  );

  const allocations = useMemo(
    () => buildNodeAllocations(nodes, pods, usage, storageQ.storage),
    [nodes, pods, usage, storageQ.storage]
  );
  const bottlenecks = useMemo(() => clusterBottlenecks(allocations), [allocations]);
  const agents = useMemo(() => networkAgents(pods), [pods]);
  const ephRows = useMemo(() => ephemeralRows(pods, storageQ.storage), [pods, storageQ.storage]);
  const ipFailures = useMemo(
    () => ipAllocationFailures((sandboxQ.data?.items ?? []).map(toEvent)),
    [sandboxQ.data]
  );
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
    sandboxQ.refresh();
    storageQ.refresh();
  }, [nodesQ.refresh, podsQ.refresh, metricsQ.refresh, sandboxQ.refresh, storageQ.refresh]);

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
    bottlenecks,
    agents,
    ephRows,
    ipFailures,
    /** Events could not be read (RBAC): IP failures are unknown, not zero. */
    eventsReadable: !sandboxQ.error,
    rates: storageQ.rates,
    storage: {
      available: storageQ.storage !== null,
      off: storageQ.off,
      note: storageQ.note,
      failedNodes: storageQ.failedNodes,
      updatedAt: storageQ.updatedAt,
    },
    loading: nodesQ.loading || podsQ.loading,
    lastUpdated: stamps.length === required.length ? Math.min(...stamps) : null,
    refresh,
  };
}

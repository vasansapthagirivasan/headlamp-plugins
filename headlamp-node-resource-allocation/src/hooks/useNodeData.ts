import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { useCallback, useMemo } from 'react';
import { toNode, toNodeUsage, toPod } from '../model/adapters';
import { buildNodeAllocations, idleRequested } from '../model/aggregate';
import { ephemeralRows } from '../model/ephemeralRisk';
import { classifyApiError, metricsUnavailableReason } from '../model/errors';
import { hostPortsOf, networkAgents } from '../model/network';
import { buildPodRows } from '../model/podRows';
import { RawList, RawNode, RawNodeMetrics, RawPod } from '../model/raw';
import { REFRESH } from '../settings';
import { PATHS } from './paths';
import { usePodMetrics } from './usePodMetrics';
import { usePolled } from './usePolled';
import { useStorageStats } from './useStorageStats';

/**
 * Everything the node page needs: the node, ITS pods only (server-side field selector, so no
 * cluster-wide pod list), the node's metrics, and the shared cluster-wide PodMetrics list.
 */
export function useNodeData(nodeName: string) {
  const cluster = K8s.useCluster();
  const nodeQ = usePolled<RawNode>(PATHS.node(nodeName), REFRESH.listsMs, cluster);
  const podsQ = usePolled<RawList<RawPod>>(PATHS.nodePods(nodeName), REFRESH.listsMs, cluster);
  const nodeMetricsQ = usePolled<RawNodeMetrics>(
    PATHS.nodeMetric(nodeName),
    REFRESH.listsMs,
    cluster
  );
  const podMetrics = usePodMetrics();
  const storageQ = useStorageStats(useMemo(() => [nodeName], [nodeName]));

  const node = useMemo(() => (nodeQ.data ? toNode(nodeQ.data) : null), [nodeQ.data]);
  const pods = useMemo(() => (podsQ.data?.items ?? []).map(toPod), [podsQ.data]);

  const nodeUsage = useMemo(() => {
    if (nodeMetricsQ.error || !nodeMetricsQ.data) return null;
    return toNodeUsage({ items: [nodeMetricsQ.data] });
  }, [nodeMetricsQ.data, nodeMetricsQ.error]);

  const allocation = useMemo(
    () => (node ? buildNodeAllocations([node], pods, nodeUsage, storageQ.storage)[0] : null),
    [node, pods, nodeUsage, storageQ.storage]
  );
  const rows = useMemo(() => buildPodRows(pods, podMetrics.podUsage), [pods, podMetrics.podUsage]);
  const ephRows = useMemo(() => ephemeralRows(pods, storageQ.storage), [pods, storageQ.storage]);
  const agent = useMemo(() => networkAgents(pods).get(nodeName) ?? null, [pods, nodeName]);
  const hostPorts = useMemo(() => pods.flatMap(hostPortsOf), [pods]);
  const idle = useMemo(() => idleRequested(pods, podMetrics.podUsage), [pods, podMetrics.podUsage]);

  const refresh = useCallback(() => {
    nodeQ.refresh();
    podsQ.refresh();
    nodeMetricsQ.refresh();
    podMetrics.refresh();
    storageQ.refresh();
  }, [nodeQ.refresh, podsQ.refresh, nodeMetricsQ.refresh, podMetrics.refresh, storageQ.refresh]);

  const required = [nodeQ.updatedAt, podsQ.updatedAt];
  const stamps = required.filter((t): t is number => t !== null);
  return {
    node,
    allocation,
    rows,
    pods,
    podUsage: podMetrics.podUsage,
    containerUsage: podMetrics.containerUsage,
    idle,
    taints: node?.taints ?? [],
    // Counts by phase; "bound but Pending" means scheduled here and still starting (image pull etc.).
    running: pods.filter(p => p.phase === 'Running').length,
    pendingOnNode: pods.filter(p => p.phase === 'Pending').length,
    nodeError: nodeQ.error,
    nodeErrorKind: nodeQ.error ? classifyApiError(nodeQ.error) : null,
    podsError: podsQ.error,
    metricsNote: metricsUnavailableReason(nodeMetricsQ.error) ?? podMetrics.note,
    usageAvailable: nodeUsage !== null,
    storageNote: storageQ.note,
    storageOff: storageQ.off,
    ephRows,
    agent,
    hostPorts,
    pids: storageQ.storage?.get(nodeName)?.pids ?? null,
    netRate: storageQ.rates?.node.get(nodeName) ?? null,
    podRates: storageQ.rates?.pods ?? null,
    loading: nodeQ.loading || podsQ.loading,
    lastUpdated: stamps.length === required.length ? Math.min(...stamps) : null,
    refresh,
  };
}

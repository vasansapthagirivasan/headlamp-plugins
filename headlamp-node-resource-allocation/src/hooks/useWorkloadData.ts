import { useMemo } from 'react';
import { idleRequested } from '../model/aggregate';
import { aggregateNamespaces, aggregateWorkloads } from '../model/workloads';
import { useClusterData } from './useClusterData';
import { usePodMetrics } from './usePodMetrics';

/** Cluster data plus the shared PodMetrics list (1 extra request / 2 min). */
export function useWorkloadData() {
  const base = useClusterData();
  const metrics = usePodMetrics();
  const alloc = useMemo(
    () => ({ cpu: base.summary.cpuAllocatable, memory: base.summary.memoryAllocatable }),
    [base.summary.cpuAllocatable, base.summary.memoryAllocatable]
  );
  const workloads = useMemo(
    () => aggregateWorkloads(base.pods, metrics.podUsage, alloc),
    [base.pods, metrics.podUsage, alloc]
  );
  const namespaces = useMemo(
    () => aggregateNamespaces(base.pods, metrics.podUsage, alloc),
    [base.pods, metrics.podUsage, alloc]
  );
  const idle = useMemo(
    () => idleRequested(base.pods, metrics.podUsage),
    [base.pods, metrics.podUsage]
  );
  return {
    ...base,
    workloads,
    namespaces,
    idle,
    podUsage: metrics.podUsage,
    containerUsage: metrics.containerUsage,
    podUsageAvailable: metrics.available,
    podMetricsNote: metrics.note,
    podMetricsUpdatedAt: metrics.updatedAt,
    refresh: () => {
      base.refresh();
      metrics.refresh();
    },
  };
}

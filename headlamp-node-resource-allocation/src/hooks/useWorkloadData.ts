import { useMemo } from 'react';
import { idleRequested } from '../model/aggregate';
import { buildInsights } from '../model/workloadInsights';
import { aggregateNamespaces, aggregateWorkloads } from '../model/workloads';
import { useClusterData } from './useClusterData';
import { usePodMetrics } from './usePodMetrics';
import { useReplicaSetOwners } from './useReplicaSetOwners';
import { useWorkloadObjects } from './useWorkloadObjects';

/** Cluster data, the shared PodMetrics list and the controller objects (HPA, PDB). */
export function useWorkloadData() {
  const base = useClusterData();
  const metrics = usePodMetrics();
  const obj = useWorkloadObjects();
  const rsOwners = useReplicaSetOwners(base.pods);
  const alloc = useMemo(
    () => ({ cpu: base.summary.cpuAllocatable, memory: base.summary.memoryAllocatable }),
    [base.summary.cpuAllocatable, base.summary.memoryAllocatable]
  );
  const workloads = useMemo(
    () => aggregateWorkloads(base.pods, metrics.podUsage, alloc, obj.cronOwners, rsOwners),
    [base.pods, metrics.podUsage, alloc, obj.cronOwners, rsOwners]
  );
  const insights = useMemo(
    () => buildInsights(workloads, obj.objects, obj.hpas, obj.pdbs, obj.cronOwned),
    [workloads, obj.objects, obj.hpas, obj.pdbs, obj.cronOwned]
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
    insights,
    namespaces,
    idle,
    objects: obj,
    rsOwners,
    podUsage: metrics.podUsage,
    containerUsage: metrics.containerUsage,
    podUsageAvailable: metrics.available,
    podMetricsNote: metrics.note,
    podMetricsUpdatedAt: metrics.updatedAt,
    refresh: () => {
      base.refresh();
      metrics.refresh();
      obj.refresh();
    },
  };
}

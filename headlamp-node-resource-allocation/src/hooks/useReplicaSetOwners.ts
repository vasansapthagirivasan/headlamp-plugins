import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { useMemo } from 'react';
import { PodRow } from '../model/adapters';
import { METADATA_ONLY, replicaSetOwners } from '../model/owners';
import { RawList, RawMeta } from '../model/raw';
import { needsReplicaSetOwners, WorkloadRef } from '../model/workloads';
import { REFRESH } from '../settings';
import { PATHS } from './paths';
import { usePolled } from './usePolled';

/**
 * ReplicaSet -> controller, for Pods whose ReplicaSet belongs to something other than a
 * Deployment (Argo Rollouts are recognised by label first). Polls a metadata-only ReplicaSet list
 * on the slow cadence, and not at all while every ReplicaSet is a Deployment's. Without "list" on
 * replicasets those Pods keep their ReplicaSet as the workload.
 */
export function useReplicaSetOwners(pods: PodRow[]): Map<string, WorkloadRef> | undefined {
  const cluster = K8s.useCluster();
  const needed = useMemo(() => needsReplicaSetOwners(pods), [pods]);
  const q = usePolled<RawList<{ metadata?: RawMeta }>>(
    needed ? PATHS.replicaSets : null,
    REFRESH.objectsMs,
    cluster,
    METADATA_ONLY
  );
  return useMemo(() => (q.data ? replicaSetOwners(q.data.items ?? []) : undefined), [q.data]);
}

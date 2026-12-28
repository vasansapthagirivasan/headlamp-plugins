/**
 * ReplicaSet -> controller, from a metadata-only ReplicaSet list (PartialObjectMetadataList:
 * names and ownerReferences, no specs), so a cluster with thousands of old ReplicaSets stays cheap.
 */
import { RawMeta } from './raw';
import { controllerOf } from './workloadObjects';
import { WorkloadRef } from './workloads';

/** Asks the API server for object metadata only. */
export const METADATA_ONLY = 'application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1';

/** "ns/name" -> controller for every ReplicaSet that has one. */
export function replicaSetOwners(items: Array<{ metadata?: RawMeta }>): Map<string, WorkloadRef> {
  return new Map(
    items.flatMap(rs => {
      const owner = controllerOf(rs.metadata);
      return owner ? [[`${rs.metadata?.namespace ?? ''}/${rs.metadata?.name ?? ''}`, owner]] : [];
    })
  );
}

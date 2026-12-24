/** Controller chains: Pod → ReplicaSet → Deployment, Pod → Job → CronJob, Pod → StatefulSet. */
import { indexByName, Snapshot } from './snapshot';
import { KubeObject, OwnerReference, Pod, PodTemplate, Workload } from './types';

export interface ObjRef {
  kind: string;
  namespace?: string;
  name: string;
}

export const refId = (r: ObjRef): string =>
  `${r.kind}/${r.namespace ? `${r.namespace}/` : ''}${r.name}`;

export const refOf = (kind: string, o: KubeObject): ObjRef => ({
  kind,
  namespace: o.metadata.namespace,
  name: o.metadata.name,
});

export const controllerRef = (o: KubeObject): OwnerReference | undefined =>
  o.metadata.ownerReferences?.find(r => r.controller) ?? o.metadata.ownerReferences?.[0];

export interface OwnerIndex {
  replicaSets: Map<string, Workload>;
  jobs: Map<string, Workload>;
}

export const ownerIndex = (s: Snapshot): OwnerIndex => ({
  replicaSets: indexByName(s.replicaSets),
  jobs: indexByName(s.jobs),
});

/** Owner chains are short (Pod → Job → CronJob); the cap guards against reference cycles. */
const MAX_OWNER_DEPTH = 3;

/** Kinds whose controller we look one level further up. */
const PARENT_INDEX: Record<string, keyof OwnerIndex> = {
  ReplicaSet: 'replicaSets',
  Job: 'jobs',
};

/**
 * The chain of controllers from the direct owner up to the top-level workload. Unknown lists
 * (no permission on ReplicaSets) stop the chain at the last known owner.
 */
export function ownerChain(o: KubeObject, idx: OwnerIndex): ObjRef[] {
  const chain: ObjRef[] = [];
  const ns = o.metadata.namespace;
  const climb = (ref: OwnerReference | undefined, depth: number): void => {
    if (!ref || depth > MAX_OWNER_DEPTH) return;
    chain.push({ kind: ref.kind, namespace: ns, name: ref.name });
    const indexKey = PARENT_INDEX[ref.kind];
    const parent = indexKey ? idx[indexKey].get(`${ns}/${ref.name}`) : undefined;
    if (parent) climb(controllerRef(parent), depth + 1);
  };
  climb(controllerRef(o), 0);
  return chain;
}

/** Top-level workload of a pod (the Deployment rather than its ReplicaSet), or the pod itself. */
export function workloadOf(pod: Pod, idx: OwnerIndex): ObjRef {
  const chain = ownerChain(pod, idx);
  return chain[chain.length - 1] ?? refOf('Pod', pod);
}

export const WORKLOAD_KINDS = [
  'Deployment',
  'StatefulSet',
  'DaemonSet',
  'ReplicaSet',
  'Job',
  'CronJob',
] as const;
export type WorkloadKind = (typeof WORKLOAD_KINDS)[number];

export const WORKLOAD_SOURCE: Record<WorkloadKind, keyof Snapshot> = {
  Deployment: 'deployments',
  StatefulSet: 'statefulSets',
  DaemonSet: 'daemonSets',
  ReplicaSet: 'replicaSets',
  Job: 'jobs',
  CronJob: 'cronJobs',
};

export const templateOf = (kind: string, w: Workload): PodTemplate | undefined =>
  kind === 'CronJob' ? w.spec?.jobTemplate?.spec?.template : w.spec?.template;

/** Every workload in the snapshot with its kind. */
export function allWorkloads(s: Snapshot): Array<{ kind: WorkloadKind; obj: Workload }> {
  return WORKLOAD_KINDS.flatMap(kind =>
    ((s[WORKLOAD_SOURCE[kind]] as Workload[] | null) ?? []).map(obj => ({ kind, obj }))
  );
}

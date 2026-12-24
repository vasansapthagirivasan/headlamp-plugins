/** Test-only builders: raw API JSON through the real adapters, so tests exercise the full path. */
import { PodRow, toNode, toPod } from './adapters';
import { buildNodeAllocations, NodeAllocation, UsageMap } from './aggregate';
import { RawNode, RawPod, RawTaint } from './raw';

export const GiB = 1024 ** 3;
export const MiB = 1024 ** 2;

export interface NodeOpts {
  cpu?: string;
  memory?: string;
  pods?: string;
  extra?: Record<string, string>;
  labels?: Record<string, string>;
  taints?: RawTaint[];
  unschedulable?: boolean;
  ready?: boolean;
}

export function rawNode(name: string, o: NodeOpts = {}): RawNode {
  const allocatable = {
    cpu: o.cpu ?? '4',
    memory: o.memory ?? '16Gi',
    pods: o.pods ?? '110',
    ...o.extra,
  };
  return {
    metadata: { name, labels: { 'kubernetes.io/hostname': name, ...o.labels } },
    spec: { unschedulable: o.unschedulable, taints: o.taints },
    status: {
      conditions: [{ type: 'Ready', status: o.ready === false ? 'False' : 'True' }],
      capacity: allocatable,
      allocatable,
    },
  };
}

export interface PodOpts {
  node?: string;
  cpu?: string;
  memory?: string;
  extra?: Record<string, string>;
  limits?: Record<string, string>;
  phase?: string;
  spec?: RawPod['spec'];
  status?: RawPod['status'];
  namespace?: string;
  owner?: { kind: string; name: string };
  labels?: Record<string, string>;
}

export function rawPod(name: string, o: PodOpts = {}): RawPod {
  const requests: Record<string, string> = { ...o.extra };
  if (o.cpu) requests.cpu = o.cpu;
  if (o.memory) requests.memory = o.memory;
  return {
    metadata: {
      name,
      namespace: o.namespace ?? 'ns',
      uid: name,
      labels: o.labels,
      ownerReferences: o.owner ? [{ ...o.owner, controller: true }] : undefined,
    },
    spec: {
      nodeName: o.node,
      containers: [{ name: 'app', resources: { requests, limits: o.limits } }],
      ...o.spec,
    },
    status: { phase: o.phase ?? (o.node ? 'Running' : 'Pending'), ...o.status },
  };
}

export const pod = (name: string, o: PodOpts = {}): PodRow => toPod(rawPod(name, o));

export function cluster(
  nodes: Array<[string, NodeOpts?]>,
  pods: PodRow[] = [],
  usage: UsageMap = null
): NodeAllocation[] {
  return buildNodeAllocations(
    nodes.map(([n, o]) => toNode(rawNode(n, o))),
    pods,
    usage
  );
}

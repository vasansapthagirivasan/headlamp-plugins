/** Raw Kubernetes API JSON -> model types. Pure, so the shapes are unit-tested. */
import { NodeInfo, NodeLike, PodLike, Taint, Usage, UsageMap } from './aggregate';
import { EventLike } from './pending';
import { PodStatusLike } from './podResources';
import { parseCpuMilli, parseMemoryBytes } from './quantity';
import {
  RawCondition,
  RawEvent,
  RawList,
  RawNode,
  RawNodeMetrics,
  RawPod,
  RawPodMetrics,
  RawUsage,
} from './raw';

const PRESSURES = ['MemoryPressure', 'DiskPressure', 'PIDPressure', 'NetworkUnavailable'];
const ROLE_PREFIX = 'node-role.kubernetes.io/';

/** Node-pool labels in order of preference (Karpenter, GKE, EKS, eksctl, AKS, generic). */
const POOL_LABELS = [
  'karpenter.sh/nodepool',
  'cloud.google.com/gke-nodepool',
  'eks.amazonaws.com/nodegroup',
  'alpha.eksctl.io/nodegroup-name',
  'kubernetes.azure.com/agentpool',
  'agentpool',
  'node.kubernetes.io/pool',
];

export function poolOf(labels: Record<string, string>): string | undefined {
  return POOL_LABELS.map(k => labels[k]).find(Boolean);
}

/**
 * Spot vs on-demand, normalised across providers: Karpenter and EKS name it, GKE and AKS mark
 * spot / preemptible nodes with a flag label. Undefined when no provider label is present.
 */
export function capacityTypeOf(labels: Record<string, string>): string | undefined {
  const named = labels['karpenter.sh/capacity-type'] ?? labels['eks.amazonaws.com/capacityType'];
  if (named) return named.toLowerCase().replace('_', '-');
  if (labels['cloud.google.com/gke-spot'] === 'true') return 'spot';
  if (labels['cloud.google.com/gke-preemptible'] === 'true') return 'preemptible';
  const azure = labels['kubernetes.azure.com/scalesetpriority'];
  if (azure) return azure.toLowerCase() === 'spot' ? 'spot' : 'regular';
  return undefined;
}

function podCIDRsOf(spec: RawNode['spec']): string[] | undefined {
  if (spec?.podCIDRs?.length) return spec.podCIDRs;
  return spec?.podCIDR ? [spec.podCIDR] : undefined;
}

export function toNode(raw: RawNode | undefined): NodeLike {
  const conditions: RawCondition[] = raw?.status?.conditions ?? [];
  const ready = conditions.some(c => c.type === 'Ready' && c.status === 'True');
  const labels: Record<string, string> = raw?.metadata?.labels ?? {};
  const taints: Taint[] = (raw?.spec?.taints ?? []).map(t => ({
    key: t.key,
    value: t.value,
    effect: t.effect,
  }));
  const roles = Object.keys(labels)
    .filter(k => k.startsWith(ROLE_PREFIX))
    .map(k => k.slice(ROLE_PREFIX.length))
    .filter(Boolean);
  const info: NodeInfo = {
    roles: roles.length ? roles : ['worker'],
    zone: labels['topology.kubernetes.io/zone'] ?? labels['failure-domain.beta.kubernetes.io/zone'],
    instanceType:
      labels['node.kubernetes.io/instance-type'] ?? labels['beta.kubernetes.io/instance-type'],
    pool: poolOf(labels),
    kubeletVersion: raw?.status?.nodeInfo?.kubeletVersion,
    osImage: raw?.status?.nodeInfo?.osImage,
    arch: raw?.status?.nodeInfo?.architecture ?? labels['kubernetes.io/arch'],
    os: labels['kubernetes.io/os'],
    capacityType: capacityTypeOf(labels),
    pressures: conditions
      .filter(c => PRESSURES.includes(c.type ?? '') && c.status === 'True')
      .map(c => c.type as string),
    conditions: conditions
      .filter(c => c.type)
      .map(c => ({
        type: c.type as string,
        status: c.status ?? 'Unknown',
        reason: c.reason,
        since: c.lastTransitionTime,
      })),
    containerRuntime: raw?.status?.nodeInfo?.containerRuntimeVersion,
    createdAt: raw?.metadata?.creationTimestamp,
    unschedulable: raw?.spec?.unschedulable === true,
    taintCount: taints.length,
    hardTaints: taints.filter(t => t.effect === 'NoSchedule' || t.effect === 'NoExecute').length,
  };
  return {
    name: raw?.metadata?.name ?? '',
    ready,
    capacity: raw?.status?.capacity,
    allocatable: raw?.status?.allocatable,
    labels,
    taints,
    info,
    podCIDRs: podCIDRsOf(raw?.spec),
  };
}

/** Why Kubernetes disrupted a Pod (DisruptionTarget condition, 1.26+). */
export interface Disruption {
  reason: string;
  message?: string;
  at?: string;
}

export interface PodRow extends PodLike {
  createdAt?: string;
  nodeName?: string;
  /** Message of the PodScheduled=False condition, the fallback when events have expired. */
  conditionMessage?: string;
  /** Pod-level reason such as Unschedulable or SchedulingGated. */
  conditionReason?: string;
  /** First controller ownerReference, used to roll pods up into workloads. */
  owner?: { kind: string; name: string };
  labels?: Record<string, string>;
  /** status.qosClass as reported by the kubelet. */
  qosClass?: string;
  /** status.reason, e.g. "Evicted" on a Failed Pod. */
  statusReason?: string;
  statusMessage?: string;
  /** Set while the scheduler preempts victims on that node for this Pod. */
  nominatedNodeName?: string;
  disruption?: Disruption;
  deleting?: boolean;
  /** Field manager that created the Pod (for example "kubectl-run"), when the API reports it. */
  createdBy?: string;
}

/** Only the status fields the model reads; keeps memory down on 5k-pod clusters. */
function trimStatus(status: RawPod['status']): PodStatusLike | undefined {
  if (!status) return undefined;
  return {
    containerStatuses: status.containerStatuses,
    initContainerStatuses: status.initContainerStatuses,
    conditions: status.conditions,
    resize: status.resize,
  };
}

export function toPod(raw: RawPod | undefined): PodRow {
  const conditions: RawCondition[] = raw?.status?.conditions ?? [];
  const scheduled = conditions.find(c => c.type === 'PodScheduled');
  const disruption = conditions.find(c => c.type === 'DisruptionTarget' && c.status === 'True');
  const refs = raw?.metadata?.ownerReferences ?? [];
  const ref = refs.find(r => r.controller) ?? refs[0];
  return {
    uid: raw?.metadata?.uid,
    namespace: raw?.metadata?.namespace ?? '',
    name: raw?.metadata?.name ?? '',
    phase: raw?.status?.phase,
    spec: raw?.spec,
    status: trimStatus(raw?.status),
    nodeName: raw?.spec?.nodeName,
    createdAt: raw?.metadata?.creationTimestamp,
    conditionMessage: scheduled?.status === 'False' ? scheduled.message : undefined,
    conditionReason: scheduled?.status === 'False' ? scheduled.reason : undefined,
    owner: ref ? { kind: ref.kind, name: ref.name } : undefined,
    labels: raw?.metadata?.labels,
    createdBy: raw?.metadata?.managedFields?.[0]?.manager,
    qosClass: raw?.status?.qosClass,
    statusReason: raw?.status?.reason,
    statusMessage: raw?.status?.message,
    nominatedNodeName: raw?.status?.nominatedNodeName || undefined,
    disruption: disruption
      ? {
          reason: disruption.reason ?? 'Unknown',
          message: disruption.message,
          at: disruption.lastTransitionTime,
        }
      : undefined,
    deleting: !!raw?.metadata?.deletionTimestamp,
  };
}

/** NodeMetrics list -> usage by node name. */
export function toNodeUsage(raw: RawList<RawNodeMetrics> | undefined): UsageMap {
  const items = raw?.items;
  if (!Array.isArray(items)) return null;
  const entries = items
    .map(item => ({
      name: item?.metadata?.name,
      cpu: parseCpuMilli(item?.usage?.cpu),
      mem: parseMemoryBytes(item?.usage?.memory),
    }))
    .filter(e => e.name && e.cpu !== null && e.mem !== null)
    .map(
      e =>
        [e.name as string, { cpuMilli: e.cpu as number, memoryBytes: e.mem as number }] as [
          string,
          Usage
        ]
    );
  return new Map(entries);
}

const containerUsage = (c: { usage?: RawUsage }): Usage => ({
  cpuMilli: parseCpuMilli(c?.usage?.cpu) ?? 0,
  memoryBytes: parseMemoryBytes(c?.usage?.memory) ?? 0,
});

/** PodMetrics list -> usage per "namespace/name", summing containers. */
export function toPodUsage(raw: RawList<RawPodMetrics> | undefined): Map<string, Usage> | null {
  const items = raw?.items;
  if (!Array.isArray(items)) return null;
  return new Map(
    items.map(item => {
      const total = (item?.containers ?? []).map(containerUsage).reduce(
        (s, u) => ({
          cpuMilli: s.cpuMilli + u.cpuMilli,
          memoryBytes: s.memoryBytes + u.memoryBytes,
        }),
        { cpuMilli: 0, memoryBytes: 0 }
      );
      return [`${item?.metadata?.namespace}/${item?.metadata?.name}`, total] as [string, Usage];
    })
  );
}

/** PodMetrics list -> usage per "namespace/pod/container". */
export function toContainerUsage(
  raw: RawList<RawPodMetrics> | undefined
): Map<string, Usage> | null {
  const items = raw?.items;
  if (!Array.isArray(items)) return null;
  return new Map(
    items.flatMap(item =>
      (item?.containers ?? []).map(
        c =>
          [
            `${item?.metadata?.namespace}/${item?.metadata?.name}/${c?.name}`,
            containerUsage(c),
          ] as [string, Usage]
      )
    )
  );
}

/** Raw Event -> the flat shape the scheduling parser reads. */
export function toEvent(raw: RawEvent | undefined): EventLike & { count?: number } {
  return {
    reason: raw?.reason,
    message: raw?.message ?? raw?.note,
    type: raw?.type,
    lastTimestamp: raw?.lastTimestamp ?? raw?.series?.lastObservedTime,
    eventTime: raw?.eventTime,
    creationTimestamp: raw?.metadata?.creationTimestamp,
    involvedObject: raw?.involvedObject ?? raw?.regarding,
    count: raw?.count ?? raw?.series?.count,
  };
}

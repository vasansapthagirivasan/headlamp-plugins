/**
 * Per-node and cluster-wide roll-ups. Percentages divide by ALLOCATABLE (what the scheduler can
 * hand out), never capacity, and are not clamped: a node can legitimately exceed 100%.
 */
import {
  parseResource,
  podRequestsAll,
  PodResources,
  podResources,
  PodSpecLike,
  PodStatusLike,
} from './podResources';
import { parseCpuMilli, parseMemoryBytes, parseQuantity, percent } from './quantity';

export interface Taint {
  key: string;
  value?: string;
  effect: string;
}

export interface NodeInfo {
  roles: string[];
  zone?: string;
  instanceType?: string;
  /** Node pool / node group from the cloud or Karpenter label, when present. */
  pool?: string;
  kubeletVersion?: string;
  osImage?: string;
  arch?: string;
  /** Conditions such as MemoryPressure that are currently True. */
  pressures: string[];
  /** Cordoned (spec.unschedulable). */
  unschedulable: boolean;
  taintCount: number;
  /** NoSchedule / NoExecute taints: only tolerating Pods can land here. */
  hardTaints: number;
}

export interface NodeLike {
  name: string;
  ready: boolean;
  capacity?: Record<string, string>;
  allocatable?: Record<string, string>;
  labels?: Record<string, string>;
  taints?: Taint[];
  info?: NodeInfo;
}

export interface PodLike {
  uid?: string;
  namespace: string;
  name: string;
  phase?: string;
  spec?: PodSpecLike;
  status?: PodStatusLike;
}

export interface Usage {
  cpuMilli: number;
  memoryBytes: number;
}

/** Usage lookups; null means the Metrics API is unavailable (show "unavailable", never 0). */
export type UsageMap = Map<string, Usage> | null;

export interface NodeAllocation {
  name: string;
  ready: boolean;
  /** Ready, not cordoned and without NoSchedule/NoExecute taints: open to any Pod. */
  open: boolean;
  cpuCapacity: number | null;
  cpuAllocatable: number | null;
  memoryCapacity: number | null;
  memoryAllocatable: number | null;
  cpuRequests: number;
  cpuLimits: number;
  memoryRequests: number;
  memoryLimits: number;
  /** allocatable - requests, floored at 0; null without allocatable. */
  cpuFree: number | null;
  memoryFree: number | null;
  cpuRequestPct: number | null;
  memoryRequestPct: number | null;
  cpuUsage: number | null;
  memoryUsage: number | null;
  cpuUsagePct: number | null;
  memoryUsagePct: number | null;
  podCount: number;
  /** allocatable.pods: the kubelet's max-pods. Hitting it gives "Too many pods". */
  podCapacity: number | null;
  podSlotsPct: number | null;
  /** Pods on this node with no CPU or memory request, so totals are a lower bound. */
  podsWithoutRequests: number;
  /** Requests summed per resource name (cpu milli, others base units, incl. "pods"). */
  requested: Record<string, number>;
  /** Allocatable per resource name in the same units. */
  allocatableAll: Record<string, number>;
  labels: Record<string, string>;
  taints: Taint[];
  info: NodeInfo | null;
}

/** The scheduler ignores terminal Pods; so do the totals. */
export function countsTowardNode(pod: PodLike): boolean {
  return !!pod.spec?.nodeName && pod.phase !== 'Succeeded' && pod.phase !== 'Failed';
}

export function isPending(pod: PodLike): boolean {
  return pod.phase === 'Pending' && !pod.spec?.nodeName;
}

/** Pod usage key used by both the node page and the aggregation. */
export const podKey = (namespace: string, name: string): string => `${namespace}/${name}`;

const floorFree = (alloc: number | null, req: number): number | null =>
  alloc === null ? null : Math.max(0, alloc - req);

/** Adds `add` into `acc` IN PLACE: this runs once per pod, so no per-call object copies. */
const addInto = (
  acc: Record<string, number>,
  add: Record<string, number>
): Record<string, number> => {
  Object.entries(add).forEach(([k, v]) => {
    acc[k] = (acc[k] ?? 0) + v;
  });
  return acc;
};

function allocatableMap(raw: Record<string, string> | undefined): Record<string, number> {
  const entries = Object.entries(raw ?? {})
    .map(([k, v]) => [k, parseResource(k, v)] as const)
    .filter((e): e is readonly [string, number] => e[1] !== null);
  return Object.fromEntries(entries);
}

interface PodTotals {
  cpuRequests: number;
  cpuLimits: number;
  memoryRequests: number;
  memoryLimits: number;
  podsWithoutRequests: number;
  requested: Record<string, number>;
}

const emptyTotals = (): PodTotals => ({
  cpuRequests: 0,
  cpuLimits: 0,
  memoryRequests: 0,
  memoryLimits: 0,
  podsWithoutRequests: 0,
  requested: {},
});

/** One accumulator mutated per pod: 5k pods every 30 s must not allocate 5k objects each. */
function totalsFor(pods: PodLike[]): PodTotals {
  return pods.reduce<PodTotals>((t, pod) => {
    const r: PodResources = podResources(pod.spec, pod.status);
    t.cpuRequests += r.cpuRequest.value;
    t.cpuLimits += r.cpuLimit.value;
    t.memoryRequests += r.memoryRequest.value;
    t.memoryLimits += r.memoryLimit.value;
    if (!r.cpuRequest.defined || !r.memoryRequest.defined) t.podsWithoutRequests++;
    addInto(t.requested, podRequestsAll(pod.spec, pod.status));
    return t;
  }, emptyTotals());
}

export function groupPodsByNode(pods: PodLike[]): Map<string, PodLike[]> {
  return pods.filter(countsTowardNode).reduce((m, pod) => {
    const node = pod.spec?.nodeName as string;
    const list = m.get(node);
    if (list) list.push(pod);
    else m.set(node, [pod]);
    return m;
  }, new Map<string, PodLike[]>());
}

export function buildNodeAllocations(
  nodes: NodeLike[],
  pods: PodLike[],
  nodeUsage: UsageMap
): NodeAllocation[] {
  const byNode = groupPodsByNode(pods);

  return nodes.map(node => {
    const cpuAllocatable = parseCpuMilli(node.allocatable?.cpu);
    const memoryAllocatable = parseMemoryBytes(node.allocatable?.memory);
    const nodePods = byNode.get(node.name) ?? [];
    const t = totalsFor(nodePods);
    const usage = nodeUsage?.get(node.name) ?? null;
    const podCapacity = parseQuantity(node.allocatable?.pods);
    const info = node.info ?? null;
    return {
      name: node.name,
      ready: node.ready,
      open: node.ready && !info?.unschedulable && (info?.hardTaints ?? 0) === 0,
      cpuCapacity: parseCpuMilli(node.capacity?.cpu),
      cpuAllocatable,
      memoryCapacity: parseMemoryBytes(node.capacity?.memory),
      memoryAllocatable,
      cpuRequests: t.cpuRequests,
      cpuLimits: t.cpuLimits,
      memoryRequests: t.memoryRequests,
      memoryLimits: t.memoryLimits,
      cpuFree: floorFree(cpuAllocatable, t.cpuRequests),
      memoryFree: floorFree(memoryAllocatable, t.memoryRequests),
      cpuRequestPct: percent(t.cpuRequests, cpuAllocatable),
      memoryRequestPct: percent(t.memoryRequests, memoryAllocatable),
      cpuUsage: usage ? usage.cpuMilli : null,
      memoryUsage: usage ? usage.memoryBytes : null,
      cpuUsagePct: usage ? percent(usage.cpuMilli, cpuAllocatable) : null,
      memoryUsagePct: usage ? percent(usage.memoryBytes, memoryAllocatable) : null,
      podCount: nodePods.length,
      podCapacity,
      podSlotsPct: percent(nodePods.length, podCapacity),
      podsWithoutRequests: t.podsWithoutRequests,
      requested: t.requested,
      allocatableAll: allocatableMap(node.allocatable),
      labels: node.labels ?? {},
      taints: node.taints ?? [],
      info,
    };
  });
}

export interface ClusterSummary {
  totalNodes: number;
  readyNodes: number;
  /** Nodes any Pod could land on (Ready, uncordoned, no NoSchedule/NoExecute taint). */
  openNodes: number;
  /** Nodes that reported metrics; usage percentages use only these nodes' allocatable. */
  metricsNodes: number;
  pendingPods: number;
  cpuAllocatable: number;
  cpuRequests: number;
  cpuLimits: number;
  cpuUsage: number | null;
  memoryAllocatable: number;
  memoryRequests: number;
  memoryLimits: number;
  memoryUsage: number | null;
  cpuRequestPct: number | null;
  memoryRequestPct: number | null;
  cpuUsagePct: number | null;
  memoryUsagePct: number | null;
  podCount: number;
  podCapacity: number;
  podSlotsPct: number | null;
  cordonedNodes: number;
  nodesUnderPressure: number;
  /** Request headroom on OPEN nodes, summed per node (an overfull node cannot offset another). */
  cpuFree: number;
  memoryFree: number;
}

const sumBy = <T>(items: T[], pick: (t: T) => number | null): number =>
  items.reduce((s, t) => s + (pick(t) ?? 0), 0);

export function summarizeCluster(nodes: NodeAllocation[], pendingPods: number): ClusterSummary {
  const withMetrics = nodes.filter(n => n.cpuUsage !== null);
  const open = nodes.filter(n => n.open);
  const hasUsage = withMetrics.length > 0;
  const cpuAllocatable = sumBy(nodes, n => n.cpuAllocatable);
  const memoryAllocatable = sumBy(nodes, n => n.memoryAllocatable);
  const cpuRequests = sumBy(nodes, n => n.cpuRequests);
  const memoryRequests = sumBy(nodes, n => n.memoryRequests);
  const cpuUsage = hasUsage ? sumBy(withMetrics, n => n.cpuUsage) : null;
  const memoryUsage = hasUsage ? sumBy(withMetrics, n => n.memoryUsage) : null;
  const podCount = sumBy(nodes, n => n.podCount);
  const podCapacity = sumBy(nodes, n => n.podCapacity);
  return {
    totalNodes: nodes.length,
    readyNodes: nodes.filter(n => n.ready).length,
    openNodes: open.length,
    metricsNodes: withMetrics.length,
    pendingPods,
    cpuAllocatable,
    cpuRequests,
    cpuLimits: sumBy(nodes, n => n.cpuLimits),
    cpuUsage,
    memoryAllocatable,
    memoryRequests,
    memoryLimits: sumBy(nodes, n => n.memoryLimits),
    memoryUsage,
    cpuRequestPct: percent(cpuRequests, cpuAllocatable),
    memoryRequestPct: percent(memoryRequests, memoryAllocatable),
    cpuUsagePct: percent(
      cpuUsage,
      sumBy(withMetrics, n => n.cpuAllocatable)
    ),
    memoryUsagePct: percent(
      memoryUsage,
      sumBy(withMetrics, n => n.memoryAllocatable)
    ),
    podCount,
    podCapacity,
    podSlotsPct: percent(podCount, podCapacity),
    cordonedNodes: nodes.filter(n => n.info?.unschedulable).length,
    nodesUnderPressure: nodes.filter(n => (n.info?.pressures.length ?? 0) > 0).length,
    cpuFree: sumBy(open, n => n.cpuFree),
    memoryFree: sumBy(open, n => n.memoryFree),
  };
}

export interface IdleRequested {
  cpu: number;
  memory: number;
  /** Scheduled pods that had a metrics sample (the rest are not counted). */
  sampledPods: number;
  scheduledPods: number;
}

/**
 * Requested-but-unused, per POD: sum of max(0, request - usage). Node usage cannot be used here
 * because it includes the kubelet, runtime and OS, and netting would let one pod's burst hide
 * another pod's waste. null without PodMetrics.
 */
export function idleRequested(
  pods: PodLike[],
  podUsage: Map<string, Usage> | null
): IdleRequested | null {
  if (!podUsage) return null;
  const scheduled = pods.filter(countsTowardNode);
  const sampled = scheduled
    .map(pod => ({ pod, u: podUsage.get(podKey(pod.namespace, pod.name)) }))
    .filter((e): e is { pod: PodLike; u: Usage } => !!e.u);
  return sampled.reduce<IdleRequested>(
    (acc, { pod, u }) => {
      const r = podResources(pod.spec, pod.status);
      return {
        ...acc,
        cpu: acc.cpu + Math.max(0, r.cpuRequest.value - u.cpuMilli),
        memory: acc.memory + Math.max(0, r.memoryRequest.value - u.memoryBytes),
      };
    },
    { cpu: 0, memory: 0, sampledPods: sampled.length, scheduledPods: scheduled.length }
  );
}

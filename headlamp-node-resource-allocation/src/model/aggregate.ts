/**
 * Per-node and cluster-wide roll-ups. Percentages divide by ALLOCATABLE (what the scheduler can
 * hand out), never capacity, and are not clamped: a node can legitimately exceed 100%.
 */
import { podIpCapacity } from './cidr';
import {
  EPHEMERAL,
  parseResource,
  podRequestsAll,
  PodResources,
  podResources,
  PodSpecLike,
  PodStatusLike,
} from './podResources';
import { parseCpuMilli, parseMemoryBytes, parseQuantity, percent } from './quantity';
import { FsStats, NodeStorage, StorageMap } from './storage';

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
  /** kubernetes.io/os, so Windows pools can be told apart. */
  os?: string;
  /** "spot" / "on-demand" from the provider's label, when present. */
  capacityType?: string;
  /** Conditions such as MemoryPressure that are currently True. */
  pressures: string[];
  /** Every node condition with its last transition, for the node page. */
  conditions?: Array<{ type: string; status: string; reason?: string; since?: string }>;
  containerRuntime?: string;
  createdAt?: string;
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
  /** spec.podCIDRs (or podCIDR): the node's Pod IP ranges when the network plugin uses them. */
  podCIDRs?: string[];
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
  /** ephemeral-storage in bytes. Capacity and allocatable come from the Node object. */
  ephemeralCapacity: number | null;
  ephemeralAllocatable: number | null;
  ephemeralRequests: number;
  ephemeralLimits: number;
  ephemeralRequestPct: number | null;
  ephemeralLimitPct: number | null;
  /** Sum of Pod ephemeral-storage usage (kubelet stats); null when not reported. */
  ephemeralUsage: number | null;
  /** Usage ÷ ALLOCATABLE ephemeral-storage, like CPU and memory usage. */
  ephemeralUsagePct: number | null;
  /** Node filesystem (statfs); null when the kubelet stats could not be read. */
  disk: FsStats | null;
  /** Dedicated image filesystem, only when separate from the root filesystem. */
  imageFs: FsStats | null;
  podCount: number;
  /** allocatable.pods: the kubelet's max-pods. Hitting it gives "Too many pods". */
  podCapacity: number | null;
  podSlotsPct: number | null;
  /** Usable Pod IPs in spec.podCIDRs; null when the network plugin does not use podCIDR. */
  ipCapacity: number | null;
  /** Pods holding a Pod IP here (scheduled, not terminal, not hostNetwork). */
  ipUsed: number;
  ipPct: number | null;
  podCIDRs: string[];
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
  ephemeralRequests: number;
  ephemeralLimits: number;
  podsWithoutRequests: number;
  requested: Record<string, number>;
}

const emptyTotals = (): PodTotals => ({
  cpuRequests: 0,
  cpuLimits: 0,
  memoryRequests: 0,
  memoryLimits: 0,
  ephemeralRequests: 0,
  ephemeralLimits: 0,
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
    t.ephemeralRequests += r.ephemeralRequest.value;
    t.ephemeralLimits += r.ephemeralLimit.value;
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
  nodeUsage: UsageMap,
  storage: StorageMap = null
): NodeAllocation[] {
  const byNode = groupPodsByNode(pods);

  return nodes.map(node => {
    const cpuAllocatable = parseCpuMilli(node.allocatable?.cpu);
    const memoryAllocatable = parseMemoryBytes(node.allocatable?.memory);
    const ephemeralAllocatable = parseMemoryBytes(node.allocatable?.[EPHEMERAL]);
    const stored: NodeStorage | null = storage?.get(node.name) ?? null;
    const ephemeralUsage = stored?.ephemeralUsedBytes ?? null;
    const nodePods = byNode.get(node.name) ?? [];
    const t = totalsFor(nodePods);
    const usage = nodeUsage?.get(node.name) ?? null;
    const podCapacity = parseQuantity(node.allocatable?.pods);
    const ipCapacity = podIpCapacity(node.podCIDRs);
    // nodePods is already scheduled and non-terminal (groupPodsByNode).
    const ipUsed = nodePods.filter(p => !p.spec?.hostNetwork).length;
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
      ephemeralCapacity: parseMemoryBytes(node.capacity?.[EPHEMERAL]),
      ephemeralAllocatable,
      ephemeralRequests: t.ephemeralRequests,
      ephemeralLimits: t.ephemeralLimits,
      ephemeralRequestPct: percent(t.ephemeralRequests, ephemeralAllocatable),
      ephemeralLimitPct: percent(t.ephemeralLimits, ephemeralAllocatable),
      ephemeralUsage,
      ephemeralUsagePct: percent(ephemeralUsage, ephemeralAllocatable),
      disk: stored?.nodeFs ?? null,
      imageFs: stored?.imageFs ?? null,
      podCount: nodePods.length,
      podCapacity,
      podSlotsPct: percent(nodePods.length, podCapacity),
      ipCapacity,
      ipUsed,
      ipPct: percent(ipUsed, ipCapacity),
      podCIDRs: node.podCIDRs ?? [],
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
  /** Hardware totals (capacity) of the nodes that report them; reserved = capacity - allocatable. */
  cpuCapacity: number;
  memoryCapacity: number;
  ephemeralCapacity: number;
  /** Pods holding a Pod IP, and usable IPs, over nodes whose podCIDR is known. */
  ipUsed: number;
  ipCapacity: number | null;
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
  ephemeralAllocatable: number;
  ephemeralRequests: number;
  ephemeralLimits: number;
  ephemeralRequestPct: number | null;
  ephemeralLimitPct: number | null;
  /** Nodes whose kubelet reported ephemeral usage; the usage % covers only these. */
  ephemeralNodes: number;
  ephemeralUsage: number | null;
  ephemeralUsagePct: number | null;
  /** Node filesystems summed over the nodes that reported them (diskNodes). */
  diskNodes: number;
  diskCapacity: number | null;
  diskUsed: number | null;
  diskAvailable: number | null;
  diskUsedPct: number | null;
  /** Highest single-node disk use: a cluster average hides the one full disk. */
  diskMaxPct: number | null;
  diskMaxNode: string | null;
  /** Count of nodes per pressure condition that is currently True. */
  pressureCounts: Record<string, number>;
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
  const withEphemeral = nodes.filter(n => n.ephemeralUsage !== null);
  const withDisk = nodes.filter(n => n.disk !== null);
  const ephemeralAllocatable = sumBy(nodes, n => n.ephemeralAllocatable);
  const ephemeralRequests = sumBy(nodes, n => n.ephemeralRequests);
  const ephemeralLimits = sumBy(nodes, n => n.ephemeralLimits);
  const ephemeralUsage = withEphemeral.length ? sumBy(withEphemeral, n => n.ephemeralUsage) : null;
  const diskCapacity = withDisk.length ? sumBy(withDisk, n => n.disk?.capacityBytes ?? null) : null;
  const diskUsed = withDisk.length ? sumBy(withDisk, n => n.disk?.usedBytes ?? null) : null;
  const fullest = withDisk.reduce<NodeAllocation | null>(
    (best, n) => ((n.disk?.usedPct ?? -1) > (best?.disk?.usedPct ?? -1) ? n : best),
    null
  );
  const podCount = sumBy(nodes, n => n.podCount);
  const podCapacity = sumBy(nodes, n => n.podCapacity);
  return {
    totalNodes: nodes.length,
    readyNodes: nodes.filter(n => n.ready).length,
    openNodes: open.length,
    metricsNodes: withMetrics.length,
    pendingPods,
    cpuCapacity: sumBy(nodes, n => n.cpuCapacity),
    memoryCapacity: sumBy(nodes, n => n.memoryCapacity),
    ephemeralCapacity: sumBy(nodes, n => n.ephemeralCapacity),
    ipUsed: sumBy(
      nodes.filter(n => n.ipCapacity !== null),
      n => n.ipUsed
    ),
    ipCapacity: nodes.some(n => n.ipCapacity !== null) ? sumBy(nodes, n => n.ipCapacity) : null,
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
    ephemeralAllocatable,
    ephemeralRequests,
    ephemeralLimits,
    ephemeralRequestPct: percent(ephemeralRequests, ephemeralAllocatable),
    ephemeralLimitPct: percent(ephemeralLimits, ephemeralAllocatable),
    ephemeralNodes: withEphemeral.length,
    ephemeralUsage,
    ephemeralUsagePct: percent(
      ephemeralUsage,
      sumBy(withEphemeral, n => n.ephemeralAllocatable)
    ),
    diskNodes: withDisk.length,
    diskCapacity,
    diskUsed,
    diskAvailable: withDisk.length ? sumBy(withDisk, n => n.disk?.availableBytes ?? null) : null,
    diskUsedPct: percent(diskUsed, diskCapacity),
    diskMaxPct: fullest?.disk?.usedPct ?? null,
    diskMaxNode: fullest?.name ?? null,
    pressureCounts: nodes
      .flatMap(n => n.info?.pressures ?? [])
      .reduce<Record<string, number>>((m, p) => ({ ...m, [p]: (m[p] ?? 0) + 1 }), {}),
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

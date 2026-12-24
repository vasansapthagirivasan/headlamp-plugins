/**
 * Capacity planning from requests: "how many more Pods of this shape fit, where, and what stops
 * them". Deterministic bin-fitting per node (each node independently, no re-packing of existing
 * Pods), which is exactly the headroom the scheduler sees today.
 */
import { PodRow } from './adapters';
import { countsTowardNode, isPending, NodeAllocation } from './aggregate';
import { podRequestsAll, PodSpecLike } from './podResources';
import { percent } from './quantity';
import { checkNode } from './scheduling';
import { ownerOf } from './workloads';

/** Per-Pod requests keyed by resource name (cpu in millicores, others base units). */
export type Shape = Record<string, number>;

export interface NodeFit {
  node: string;
  /** Additional Pods of this shape that fit; 0 when the node is not a candidate. */
  fits: number;
  /** The resource that runs out first; null when the node is excluded or the shape is empty. */
  limitedBy: string | null;
  /** Why the node cannot take this shape at all (cordoned, taint, selector). */
  excluded?: string;
  /** Free capacity left after placing `fits` Pods, per resource. */
  leftover: Record<string, number>;
}

export interface PlanSummary {
  total: number;
  nodesWithRoom: number;
  candidates: number;
  /** How many nodes are limited by each resource. */
  limitedBy: Record<string, number>;
  /** Free CPU/memory left on nodes where ANOTHER resource ran out: unusable for this shape. */
  strandedCpu: number;
  strandedMemory: number;
}

const freeOf = (n: NodeAllocation, r: string): number =>
  Math.max(0, (n.allocatableAll[r] ?? 0) - (n.requested[r] ?? 0));

/** Why a node is not a candidate, or undefined if it is. Without a spec, only open nodes count. */
function exclusion(node: NodeAllocation, spec: PodSpecLike | undefined): string | undefined {
  if (!spec) {
    if (!node.ready) return 'NotReady';
    if (node.info?.unschedulable) return 'Cordoned';
    if ((node.info?.hardTaints ?? 0) > 0) return 'Tainted';
    return undefined;
  }
  const failed = checkNode(spec, {}, node).checks.find(c => !c.pass && c.id !== 'resources');
  return failed?.detail;
}

export function fitPerNode(shape: Shape, nodes: NodeAllocation[], spec?: PodSpecLike): NodeFit[] {
  const need: Shape = { pods: 1, ...shape };
  const resources = Object.entries(need).filter(([, v]) => v > 0);
  // CPU and memory are always reported, even when the shape does not request them.
  const reported = [...new Set(['cpu', 'memory', ...resources.map(([r]) => r)])];
  return nodes.map(node => {
    const excluded = exclusion(node, spec);
    const free = Object.fromEntries(reported.map(r => [r, freeOf(node, r)]));
    if (excluded) return { node: node.name, fits: 0, limitedBy: null, excluded, leftover: free };
    const perResource = resources.map(([r, v]) => ({ r, n: Math.floor(free[r] / v) }));
    const tightest = perResource.reduce((a, b) => (b.n < a.n ? b : a), perResource[0]);
    const fits = Math.max(0, tightest?.n ?? 0);
    const leftover = Object.fromEntries(reported.map(r => [r, free[r] - fits * (need[r] ?? 0)]));
    return { node: node.name, fits, limitedBy: tightest?.r ?? null, leftover };
  });
}

export function summarizePlan(fits: NodeFit[]): PlanSummary {
  const candidates = fits.filter(f => !f.excluded);
  const limitedBy = candidates.reduce<Record<string, number>>(
    (acc, f) => (f.limitedBy ? { ...acc, [f.limitedBy]: (acc[f.limitedBy] ?? 0) + 1 } : acc),
    {}
  );
  const stranded = (resource: string): number =>
    candidates
      .filter(f => f.limitedBy !== resource)
      .reduce((s, f) => s + (f.leftover[resource] ?? 0), 0);
  return {
    total: candidates.reduce((s, f) => s + f.fits, 0),
    nodesWithRoom: candidates.filter(f => f.fits > 0).length,
    candidates: candidates.length,
    limitedBy,
    strandedCpu: stranded('cpu'),
    strandedMemory: stranded('memory'),
  };
}

export interface Fragmentation {
  /** Total free on open nodes vs. the biggest single-node block: a big gap = fragmented. */
  cpuFreeTotal: number;
  cpuLargest: { node: string; value: number } | null;
  memoryFreeTotal: number;
  memoryLargest: { node: string; value: number } | null;
  /** Largest Pod that fits ANYWHERE (cpu and memory on the same node). */
  largestPod: { node: string; cpu: number; memory: number } | null;
}

const largest = (
  nodes: NodeAllocation[],
  pick: (n: NodeAllocation) => number
): { node: string; value: number } | null =>
  nodes.reduce<{ node: string; value: number } | null>(
    (best, n) => (best && best.value >= pick(n) ? best : { node: n.name, value: pick(n) }),
    null
  );

export function fragmentation(nodes: NodeAllocation[]): Fragmentation {
  const open = nodes.filter(n => n.open && (n.podCapacity ?? 1) > n.podCount);
  const cpu = (n: NodeAllocation) => n.cpuFree ?? 0;
  const mem = (n: NodeAllocation) => n.memoryFree ?? 0;
  // "Largest pod" ranks nodes by their scarcer resource, as a share of the cluster's free total.
  const cpuTotal = open.reduce((s, n) => s + cpu(n), 0);
  const memTotal = open.reduce((s, n) => s + mem(n), 0);
  const balanced = largest(open, n =>
    Math.min(cpuTotal ? cpu(n) / cpuTotal : 0, memTotal ? mem(n) / memTotal : 0)
  );
  const node = balanced ? open.find(n => n.name === balanced.node) : undefined;
  return {
    cpuFreeTotal: cpuTotal,
    cpuLargest: largest(open, cpu),
    memoryFreeTotal: memTotal,
    memoryLargest: largest(open, mem),
    largestPod: node ? { node: node.name, cpu: cpu(node), memory: mem(node) } : null,
  };
}

export type GroupBy = 'pool' | 'zone' | 'instanceType' | 'role';

export const GROUP_LABEL: Record<GroupBy, string> = {
  pool: 'Node pool',
  zone: 'Zone',
  instanceType: 'Instance type',
  role: 'Role',
};

export interface GroupRow {
  key: string;
  nodes: number;
  openNodes: number;
  cpuAllocatable: number;
  cpuRequests: number;
  cpuFree: number;
  cpuUsage: number | null;
  memoryAllocatable: number;
  memoryRequests: number;
  memoryFree: number;
  memoryUsage: number | null;
  cpuRequestPct: number | null;
  memoryRequestPct: number | null;
  pods: number;
  podCapacity: number;
}

const UNLABELLED = '(unlabelled)';

const KEY_OF: Record<GroupBy, (n: NodeAllocation) => string | undefined> = {
  pool: n => n.info?.pool,
  zone: n => n.info?.zone,
  instanceType: n => n.info?.instanceType,
  role: n => n.info?.roles.join(', '),
};

export function groupNodes(nodes: NodeAllocation[], by: GroupBy): GroupRow[] {
  const groups = nodes.reduce((m, n) => {
    const key = KEY_OF[by](n) || UNLABELLED;
    m.set(key, [...(m.get(key) ?? []), n]);
    return m;
  }, new Map<string, NodeAllocation[]>());
  return [...groups.entries()]
    .map(([key, ns]) => {
      const sum = (pick: (n: NodeAllocation) => number | null) =>
        ns.reduce((s, n) => s + (pick(n) ?? 0), 0);
      const anyUsage = ns.some(n => n.cpuUsage !== null);
      const cpuAllocatable = sum(n => n.cpuAllocatable);
      const memoryAllocatable = sum(n => n.memoryAllocatable);
      const cpuRequests = sum(n => n.cpuRequests);
      const memoryRequests = sum(n => n.memoryRequests);
      return {
        key,
        nodes: ns.length,
        openNodes: ns.filter(n => n.open).length,
        cpuAllocatable,
        cpuRequests,
        cpuFree: sum(n => (n.open ? n.cpuFree : 0)),
        cpuUsage: anyUsage ? sum(n => n.cpuUsage) : null,
        memoryAllocatable,
        memoryRequests,
        memoryFree: sum(n => (n.open ? n.memoryFree : 0)),
        memoryUsage: anyUsage ? sum(n => n.memoryUsage) : null,
        cpuRequestPct: percent(cpuRequests, cpuAllocatable),
        memoryRequestPct: percent(memoryRequests, memoryAllocatable),
        pods: sum(n => n.podCount),
        podCapacity: sum(n => n.podCapacity),
      };
    })
    .sort((a, b) => b.nodes - a.nodes || a.key.localeCompare(b.key));
}

/** Group-bys worth offering: those where at least one node carries the label. */
export function availableGroupings(nodes: NodeAllocation[]): GroupBy[] {
  return (Object.keys(KEY_OF) as GroupBy[]).filter(by => nodes.some(n => KEY_OF[by](n)));
}

export interface WorkloadShape {
  key: string;
  kind: string;
  name: string;
  namespace: string;
  /** Per-replica requests from the NEWEST pod's spec (the current template; status is ignored). */
  shape: Shape;
  spec: PodSpecLike;
  replicas: number;
}

/** Kinds where "add N replicas" is meaningful (DaemonSets follow nodes; static pods are fixed). */
const SCALABLE = new Set(['Deployment', 'StatefulSet', 'ReplicaSet', 'Job', 'CronJob']);

export function workloadShapes(pods: PodRow[]): WorkloadShape[] {
  const groups = pods
    .filter(p => countsTowardNode(p) || isPending(p))
    .reduce((m, pod) => {
      const o = ownerOf(pod);
      if (!SCALABLE.has(o.kind)) return m;
      const key = `${pod.namespace}/${o.kind}/${o.name}`;
      const g = m.get(key);
      const newer =
        !g || (Date.parse(pod.createdAt ?? '') || 0) > (Date.parse(g.pod.createdAt ?? '') || 0);
      m.set(key, { o, pod: newer ? pod : (g as { pod: PodRow }).pod, count: (g?.count ?? 0) + 1 });
      return m;
    }, new Map<string, { o: { kind: string; name: string }; pod: PodRow; count: number }>());
  return [...groups.entries()]
    .map(([key, { o, pod, count }]) => {
      const { pods: _slot, ...shape } = podRequestsAll(pod.spec);
      void _slot;
      return {
        key,
        kind: o.kind,
        name: o.name,
        namespace: pod.namespace,
        shape,
        spec: pod.spec ?? {},
        replicas: count,
      };
    })
    .sort((a, b) => a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));
}

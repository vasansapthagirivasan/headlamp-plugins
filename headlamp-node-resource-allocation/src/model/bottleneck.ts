/**
 * Which resource fills first on a node, and what that strands. The scheduler needs EVERY
 * requested resource to fit, so the node's scarcest resource (highest request share) decides
 * whether the next Pod lands; free amounts of the other resources behind it cannot be used by a
 * Pod that also needs the scarce one. Pod slots and Pod IPs count as resources here too.
 */
import { NodeAllocation } from './aggregate';

export type BottleneckKind = 'cpu' | 'memory' | 'ephemeral' | 'pods' | 'ips';

export const BOTTLENECK_LABEL: Record<BottleneckKind, string> = {
  cpu: 'CPU',
  memory: 'Memory',
  ephemeral: 'Ephemeral storage',
  pods: 'Pod slots',
  ips: 'Pod IPs',
};

/** At or above this share the node counts as "full on" that resource. */
export const FULL_PCT = 90;

export interface Bottleneck {
  kind: BottleneckKind;
  pct: number;
  /** pct >= FULL_PCT: the next Pod most likely fails on this resource. */
  full: boolean;
}

export interface Stranded {
  /** Free requests left behind a full resource (millicores / bytes); 0 when the node is not full. */
  cpu: number;
  memory: number;
  ephemeral: number;
}

const shares = (n: NodeAllocation): Array<[BottleneckKind, number | null]> => [
  ['cpu', n.cpuRequestPct],
  ['memory', n.memoryRequestPct],
  ['ephemeral', n.ephemeralRequestPct],
  ['pods', n.podSlotsPct],
  ['ips', n.ipPct],
];

/** The resource with the highest share, or null when no share is known (no allocatable). */
export function bottleneckOf(n: NodeAllocation): Bottleneck | null {
  const known = shares(n).filter((s): s is [BottleneckKind, number] => s[1] !== null);
  if (!known.length) return null;
  const [kind, pct] = known.reduce((best, s) => (s[1] > best[1] ? s : best));
  return { kind, pct, full: pct >= FULL_PCT };
}

const freeOf = (alloc: number | null, req: number): number =>
  alloc === null ? 0 : Math.max(0, alloc - req);

/**
 * Free requests of the OTHER resources on a node that is full on one. Only open nodes count:
 * a cordoned or tainted node strands nothing a general Pod could have used anyway.
 */
export function strandedOn(n: NodeAllocation): Stranded {
  const b = bottleneckOf(n);
  if (!n.open || !b?.full) return { cpu: 0, memory: 0, ephemeral: 0 };
  return {
    cpu: b.kind === 'cpu' ? 0 : freeOf(n.cpuAllocatable, n.cpuRequests),
    memory: b.kind === 'memory' ? 0 : freeOf(n.memoryAllocatable, n.memoryRequests),
    ephemeral: b.kind === 'ephemeral' ? 0 : freeOf(n.ephemeralAllocatable, n.ephemeralRequests),
  };
}

export interface ClusterBottlenecks {
  /** Open nodes that are full, per resource. */
  fullOn: Record<BottleneckKind, number>;
  stranded: Stranded;
  /** Nodes full on a resource, for "show these nodes" filters. */
  fullNodes: string[];
}

export function clusterBottlenecks(nodes: NodeAllocation[]): ClusterBottlenecks {
  const full = nodes
    .map(n => ({ n, b: bottleneckOf(n) }))
    .filter((e): e is { n: NodeAllocation; b: Bottleneck } => e.n.open && !!e.b?.full);
  const stranded = full.map(e => strandedOn(e.n));
  const count = (kind: BottleneckKind) => full.filter(e => e.b.kind === kind).length;
  const sum = (pick: (s: Stranded) => number) => stranded.reduce((t, s) => t + pick(s), 0);
  return {
    fullOn: {
      cpu: count('cpu'),
      memory: count('memory'),
      ephemeral: count('ephemeral'),
      pods: count('pods'),
      ips: count('ips'),
    },
    stranded: {
      cpu: sum(s => s.cpu),
      memory: sum(s => s.memory),
      ephemeral: sum(s => s.ephemeral),
    },
    fullNodes: full.map(e => e.n.name),
  };
}

export interface FreeBlock {
  node: string;
  value: number;
}

export interface FreeBlocks {
  cpu: FreeBlock | null;
  memory: FreeBlock | null;
  ephemeral: FreeBlock | null;
  ips: FreeBlock | null;
}

/**
 * The largest request of each resource that fits on ONE open node (with a free Pod slot). This
 * is what a new Pod is up against: free capacity summed over nodes cannot hold a single Pod.
 */
export function freeBlocks(nodes: NodeAllocation[]): FreeBlocks {
  const open = nodes.filter(n => n.open && (n.podCapacity ?? Infinity) > n.podCount);
  const best = (pick: (n: NodeAllocation) => number | null): FreeBlock | null =>
    open.reduce<FreeBlock | null>((b, n) => {
      const v = pick(n);
      return v !== null && (b === null || v > b.value) ? { node: n.name, value: v } : b;
    }, null);
  return {
    cpu: best(n => (n.cpuAllocatable === null ? null : freeOf(n.cpuAllocatable, n.cpuRequests))),
    memory: best(n =>
      n.memoryAllocatable === null ? null : freeOf(n.memoryAllocatable, n.memoryRequests)
    ),
    ephemeral: best(n =>
      n.ephemeralAllocatable === null ? null : freeOf(n.ephemeralAllocatable, n.ephemeralRequests)
    ),
    ips: best(n => (n.ipCapacity === null ? null : Math.max(0, n.ipCapacity - n.ipUsed))),
  };
}

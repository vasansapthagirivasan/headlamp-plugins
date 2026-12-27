/** Dashboard node-table filters. Pure, so "reset" and URL-free state stay trivial. */
import { NodeAllocation } from './aggregate';
import { percent } from './quantity';
import { DEFAULT_THRESHOLDS } from './thresholds';

/** Requests at or above this share of allocatable are "high" (the orange band start). */
export const HIGH_REQUEST_PCT = DEFAULT_THRESHOLDS.high;
/** CPU limits above this share of allocatable are a risky overcommit (CPU is only throttled). */
export const HIGH_LIMIT_PCT = 150;
/**
 * Memory cannot be throttled, so memory limits above 100% of allocatable already mean the node
 * OOM-kills or evicts if Pods grow to their limits; with requests this high it is likely.
 */
export const MEMORY_OVERCOMMIT_PCT = 100;
export const MEMORY_OVERCOMMIT_REQUEST_PCT = 90;
/** Pod IPs at or above this share of the node's range are nearly exhausted. */
const IPS_WARN_PCT = 90;
const POD_SLOTS_WARN_PCT = 90;
/** Node filesystem (bytes or inodes) at or above this share is "nearly full". */
export const DISK_HIGH_PCT = 85;

export interface NodeFilter {
  search: string;
  readiness: 'all' | 'ready' | 'notready';
  minCpuPct: number;
  minMemoryPct: number;
  /** Node filesystem used ≥ this; nodes without disk stats pass only at 0 ("Any"). */
  minDiskPct: number;
  /** Only these nodes (set by "Show nodes" links); empty = all. */
  names: string[];
  onlyWithWarnings: boolean;
}

export const DEFAULT_NODE_FILTER: NodeFilter = {
  search: '',
  readiness: 'all',
  minCpuPct: 0,
  minMemoryPct: 0,
  minDiskPct: 0,
  names: [],
  onlyWithWarnings: false,
};

export const isDefaultFilter = (f: NodeFilter): boolean =>
  JSON.stringify(f) === JSON.stringify(DEFAULT_NODE_FILTER);

export const cpuLimitPct = (n: NodeAllocation): number | null =>
  percent(n.cpuLimits, n.cpuAllocatable);
export const memoryLimitPct = (n: NodeAllocation): number | null =>
  percent(n.memoryLimits, n.memoryAllocatable);
export const ephemeralLimitPct = (n: NodeAllocation): number | null => n.ephemeralLimitPct;

/** True when memory limits exceed allocatable while requests are already high. */
export function memoryOvercommitRisk(n: NodeAllocation): boolean {
  const lim = memoryLimitPct(n);
  return (
    lim !== null &&
    lim > MEMORY_OVERCOMMIT_PCT &&
    (n.memoryRequestPct ?? 0) >= MEMORY_OVERCOMMIT_REQUEST_PCT
  );
}

function memoryOvercommitWarning(n: NodeAllocation): string {
  const lim = memoryLimitPct(n);
  if (lim === null || lim <= MEMORY_OVERCOMMIT_PCT) return '';
  const pct = Math.round(lim);
  return memoryOvercommitRisk(n)
    ? `Memory limits ${pct}% with requests ≥ ${MEMORY_OVERCOMMIT_REQUEST_PCT}% (OOM risk)`
    : `Memory limits ${pct}% of allocatable`;
}

/**
 * Why a node needs attention: NotReady, cordoned, pressure conditions, high requests, risky
 * limit overcommit, pod slots running out, or pods without requests (totals are a lower bound).
 */
export function nodeWarnings(n: NodeAllocation): string[] {
  const high = (pct: number | null, limit: number) => pct !== null && pct >= limit;
  return [
    !n.ready ? 'NotReady' : '',
    n.info?.unschedulable ? 'Cordoned' : '',
    ...(n.info?.pressures ?? []),
    high(n.cpuRequestPct, HIGH_REQUEST_PCT) ? `CPU requests ≥ ${HIGH_REQUEST_PCT}%` : '',
    high(n.memoryRequestPct, HIGH_REQUEST_PCT) ? `Memory requests ≥ ${HIGH_REQUEST_PCT}%` : '',
    high(n.ephemeralRequestPct, HIGH_REQUEST_PCT)
      ? `Ephemeral storage requests ≥ ${HIGH_REQUEST_PCT}%`
      : '',
    high(n.disk?.usedPct ?? null, DISK_HIGH_PCT) ? `Node disk ≥ ${DISK_HIGH_PCT}% used` : '',
    high(n.disk?.inodesUsedPct ?? null, DISK_HIGH_PCT) ? `Inodes ≥ ${DISK_HIGH_PCT}% used` : '',
    memoryOvercommitWarning(n),
    high(cpuLimitPct(n), HIGH_LIMIT_PCT) ? `CPU limits > ${HIGH_LIMIT_PCT}%` : '',
    high(n.podSlotsPct, POD_SLOTS_WARN_PCT) ? `Pod slots ≥ ${POD_SLOTS_WARN_PCT}%` : '',
    high(n.ipPct, IPS_WARN_PCT) ? `Pod IPs ≥ ${IPS_WARN_PCT}% used` : '',
    n.podsWithoutRequests > 0 ? `Pods without requests (${n.podsWithoutRequests})` : '',
  ].filter(Boolean);
}

export function filterNodes(rows: NodeAllocation[], f: NodeFilter): NodeAllocation[] {
  const q = f.search.trim().toLowerCase();
  return rows.filter(
    n =>
      (!q ||
        n.name.toLowerCase().includes(q) ||
        (n.info?.roles ?? []).some(r => r.includes(q)) ||
        (n.info?.zone ?? '').toLowerCase().includes(q)) &&
      (f.readiness === 'all' || (f.readiness === 'ready') === n.ready) &&
      (n.cpuRequestPct ?? 0) >= f.minCpuPct &&
      (n.memoryRequestPct ?? 0) >= f.minMemoryPct &&
      (f.minDiskPct === 0 || (n.disk?.usedPct ?? -1) >= f.minDiskPct) &&
      (f.names.length === 0 || f.names.includes(n.name)) &&
      (!f.onlyWithWarnings || nodeWarnings(n).length > 0)
  );
}

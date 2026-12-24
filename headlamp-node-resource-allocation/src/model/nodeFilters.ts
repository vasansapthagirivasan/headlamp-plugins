/** Dashboard node-table filters. Pure, so "reset" and URL-free state stay trivial. */
import { NodeAllocation } from './aggregate';
import { percent } from './quantity';
import { DEFAULT_THRESHOLDS } from './thresholds';

/** Requests at or above this share of allocatable are "high" (the orange band start). */
export const HIGH_REQUEST_PCT = DEFAULT_THRESHOLDS.high;
/** Limits above this share of allocatable are a risky overcommit. */
export const HIGH_LIMIT_PCT = 150;
const POD_SLOTS_WARN_PCT = 90;

export interface NodeFilter {
  search: string;
  readiness: 'all' | 'ready' | 'notready';
  minCpuPct: number;
  minMemoryPct: number;
  onlyWithWarnings: boolean;
}

export const DEFAULT_NODE_FILTER: NodeFilter = {
  search: '',
  readiness: 'all',
  minCpuPct: 0,
  minMemoryPct: 0,
  onlyWithWarnings: false,
};

export const isDefaultFilter = (f: NodeFilter): boolean =>
  JSON.stringify(f) === JSON.stringify(DEFAULT_NODE_FILTER);

export const cpuLimitPct = (n: NodeAllocation): number | null =>
  percent(n.cpuLimits, n.cpuAllocatable);
export const memoryLimitPct = (n: NodeAllocation): number | null =>
  percent(n.memoryLimits, n.memoryAllocatable);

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
    high(memoryLimitPct(n), HIGH_LIMIT_PCT) ? `Memory limits > ${HIGH_LIMIT_PCT}% (OOM risk)` : '',
    high(cpuLimitPct(n), HIGH_LIMIT_PCT) ? `CPU limits > ${HIGH_LIMIT_PCT}%` : '',
    high(n.podSlotsPct, POD_SLOTS_WARN_PCT) ? `Pod slots ≥ ${POD_SLOTS_WARN_PCT}%` : '',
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
      (!f.onlyWithWarnings || nodeWarnings(n).length > 0)
  );
}

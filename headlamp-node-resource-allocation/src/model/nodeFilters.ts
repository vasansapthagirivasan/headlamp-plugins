/** Dashboard node-table filters. Pure, so "reset" and URL-free state stay trivial. */
import { NodeAllocation } from './aggregate';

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

/** A node "has warnings" when it is NotReady, cordoned, under pressure, or low on pod slots. */
export function nodeWarnings(n: NodeAllocation): string[] {
  const w: string[] = [];
  if (!n.ready) w.push('NotReady');
  if (n.info?.unschedulable) w.push('Cordoned');
  for (const p of n.info?.pressures ?? []) w.push(p);
  if ((n.podSlotsPct ?? 0) >= 90) w.push('Pod slots ≥ 90%');
  if (n.podsWithoutRequests > 0) w.push(`${n.podsWithoutRequests} pod(s) without requests`);
  return w;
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

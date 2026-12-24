/** Pod table rows for the node page: effective resources plus actual usage, and the filters. */
import { PodLike, Usage } from './aggregate';
import { podResources, ResourceValue } from './podResources';

export interface PodRowData {
  key: string;
  namespace: string;
  name: string;
  phase: string;
  cpuRequest: ResourceValue;
  cpuLimit: ResourceValue;
  memoryRequest: ResourceValue;
  memoryLimit: ResourceValue;
  /** null = metrics unavailable for this pod (not zero). */
  cpuUsage: number | null;
  memoryUsage: number | null;
  /** Finished Pods are listed but excluded from node totals. */
  countsTowardTotals: boolean;
}

export function buildPodRows(pods: PodLike[], usage: Map<string, Usage> | null): PodRowData[] {
  return pods.map(pod => {
    const r = podResources(pod.spec, pod.status);
    const u = usage?.get(`${pod.namespace}/${pod.name}`) ?? null;
    const phase = pod.phase ?? 'Unknown';
    return {
      key: pod.uid ?? `${pod.namespace}/${pod.name}`,
      namespace: pod.namespace,
      name: pod.name,
      phase,
      cpuRequest: r.cpuRequest,
      cpuLimit: r.cpuLimit,
      memoryRequest: r.memoryRequest,
      memoryLimit: r.memoryLimit,
      cpuUsage: u ? u.cpuMilli : null,
      memoryUsage: u ? u.memoryBytes : null,
      countsTowardTotals: phase !== 'Succeeded' && phase !== 'Failed',
    };
  });
}

/** "N/A" when unset, "≥ x" when only some containers set it (the total is a lower bound). */
export function formatResource(rv: ResourceValue, format: (n: number) => string): string {
  if (!rv.defined) return 'N/A';
  return rv.partial ? `≥ ${format(rv.value)}` : format(rv.value);
}

export interface PodRowFilter {
  namespace: string;
  phase: string;
}

export const ALL = 'All';

export function filterPodRows(rows: PodRowData[], f: PodRowFilter): PodRowData[] {
  return rows.filter(
    r =>
      (f.namespace === ALL || r.namespace === f.namespace) &&
      (f.phase === ALL || r.phase === f.phase)
  );
}

export const distinct = (values: string[]): string[] => [...new Set(values)].sort();

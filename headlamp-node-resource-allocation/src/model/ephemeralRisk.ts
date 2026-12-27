/**
 * Ephemeral-storage risk per Pod: kubelet-reported usage against the Pod's own limit. The kubelet
 * evicts a Pod as soon as its usage passes the limit (sum of container limits, or a container
 * passing its own). A Pod without a limit is bounded only by the node disk.
 */
import { PodRow } from './adapters';
import { NodeAllocation, podKey } from './aggregate';
import { podResources } from './podResources';
import { percent } from './quantity';
import { StorageMap } from './storage';

/** At or above this share of its limit a Pod is "near its ephemeral-storage limit". */
export const NEAR_LIMIT_PCT = 80;
/** At or above this share eviction is imminent. */
export const IMMINENT_PCT = 95;

export interface EphemeralRow {
  namespace: string;
  name: string;
  node: string;
  usedBytes: number;
  /** Pod-level limit; null when not every container sets one (no complete limit). */
  limitBytes: number | null;
  pct: number | null;
}

/** Joins kubelet usage with Pod specs. Pods without a usage sample are left out (unknown). */
export function ephemeralRows(pods: PodRow[], storage: StorageMap): EphemeralRow[] {
  if (!storage) return [];
  const specs = new Map(pods.map(p => [podKey(p.namespace, p.name), p]));
  return [...storage.entries()].flatMap(([node, s]) =>
    s.pods
      .filter(p => p.ephemeralUsedBytes !== null)
      .map(p => {
        const pod = specs.get(podKey(p.namespace, p.name));
        const lim = pod ? podResources(pod.spec, pod.status).ephemeralLimit : null;
        const limitBytes = lim && lim.defined && !lim.partial ? lim.value : null;
        const used = p.ephemeralUsedBytes as number;
        return {
          namespace: p.namespace,
          name: p.name,
          node,
          usedBytes: used,
          limitBytes,
          pct: percent(used, limitBytes),
        };
      })
  );
}

export const topConsumers = (rows: EphemeralRow[], limit: number): EphemeralRow[] =>
  [...rows].sort((a, b) => b.usedBytes - a.usedBytes).slice(0, limit);

export const nearLimit = (rows: EphemeralRow[], threshold = NEAR_LIMIT_PCT): EphemeralRow[] =>
  rows.filter(r => (r.pct ?? 0) >= threshold).sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0));

export interface LimitsVsDisk {
  /** Sum over Pods with a limit of (limit - used): what they may still write. */
  unusedLimits: number;
  available: number;
  /** available - unusedLimits; negative means the disk fills before every Pod hits its limit. */
  headroom: number;
  podsWithoutLimit: number;
}

/**
 * Would the node disk fill before the Pods reach their ephemeral limits? A best case: Pods
 * without a limit are unbounded and only counted. null without disk stats.
 */
export function limitsVsDisk(n: NodeAllocation, rows: EphemeralRow[]): LimitsVsDisk | null {
  const available = n.disk?.availableBytes ?? null;
  if (available === null) return null;
  const mine = rows.filter(r => r.node === n.name);
  const unusedLimits = mine
    .filter(r => r.limitBytes !== null)
    .reduce((s, r) => s + Math.max(0, (r.limitBytes as number) - r.usedBytes), 0);
  return {
    unusedLimits,
    available,
    headroom: available - unusedLimits,
    podsWithoutLimit: mine.filter(r => r.limitBytes === null).length,
  };
}

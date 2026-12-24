/**
 * Pending-pod analysis: what the Pod asks for, and which nodes pass the scheduler filters we can
 * evaluate (see scheduling.ts). Passing them is necessary, NOT sufficient: inter-pod affinity,
 * topology spread, volumes and ports can still reject a node, so a pass reads "passes the checks
 * this plugin can evaluate", never "will schedule".
 */
import { PodRow } from './adapters';
import { NodeAllocation, PodLike } from './aggregate';
import { EventLike, failureForPod, SchedulingFailure } from './pending';
import { podRequestsAll, podResources } from './podResources';
import { checkAllNodes, NodeVerdict } from './scheduling';

export interface PendingRow {
  pod: PodRow;
  key: string;
  cpuRequest: number | null;
  memoryRequest: number | null;
  /** Every requested resource, as NodeResourcesFit sees it (includes pods: 1). */
  need: Record<string, number>;
  failure: SchedulingFailure | null;
  /** "Unschedulable" from the PodScheduled condition, or the phase when there is no condition yet. */
  schedulingStatus: string;
  /** Node where the scheduler is preempting lower-priority Pods for this one. */
  nominatedNode?: string;
}

export function buildPendingRows(pending: PodRow[], events: EventLike[]): PendingRow[] {
  return pending.map(pod => {
    const r = podResources(pod.spec, pod.status);
    return {
      pod,
      key: pod.uid ?? `${pod.namespace}/${pod.name}`,
      cpuRequest: r.cpuRequest.defined ? r.cpuRequest.value : null,
      memoryRequest: r.memoryRequest.defined ? r.memoryRequest.value : null,
      need: podRequestsAll(pod.spec, pod.status),
      failure: failureForPod(pod, events),
      schedulingStatus: pod.nominatedNodeName ? 'Preempting' : pod.conditionReason ?? 'Pending',
      nominatedNode: pod.nominatedNodeName,
    };
  });
}

export const verdictsFor = (row: PendingRow, nodes: NodeAllocation[]): NodeVerdict[] =>
  checkAllNodes(row.pod.spec, row.need, nodes);

/** Sum of shortfalls, normalised so CPU millicores and memory MiB weigh about the same. */
const BYTES_PER_KIB = 1024;
const MIB = BYTES_PER_KIB * BYTES_PER_KIB;
const CLOSEST_DEFAULT = 5;
const shortfallScore = (v: NodeVerdict): number =>
  Object.entries(v.shortfall)
    .filter(([, d]) => d < 0)
    .reduce((s, [r, d]) => s + (r === 'cpu' ? -d : -d / MIB), 0);

/** Nodes ordered by how close they are: passing first, then fewest failed checks, then shortfall. */
export function closestNodes(verdicts: NodeVerdict[], limit = CLOSEST_DEFAULT): NodeVerdict[] {
  const failed = (v: NodeVerdict) => v.checks.filter(c => !c.pass).length;
  return [...verdicts]
    .sort(
      (a, b) =>
        Number(b.pass) - Number(a.pass) ||
        failed(a) - failed(b) ||
        shortfallScore(a) - shortfallScore(b)
    )
    .slice(0, limit);
}

/** For each node: how many Pending pods pass every evaluable check there. Gated pods are skipped. */
export function pendingFitCounts(rows: PendingRow[], nodes: NodeAllocation[]): Map<string, number> {
  const counts = new Map<string, number>(nodes.map(n => [n.name, 0]));
  rows
    .filter(row => row.failure?.primary !== 'scheduling-gated')
    .flatMap(row => verdictsFor(row, nodes))
    .filter(v => v.pass)
    .forEach(v => counts.set(v.node, (counts.get(v.node) ?? 0) + 1));
  return counts;
}

export type { PodLike };

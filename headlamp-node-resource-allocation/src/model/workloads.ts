/**
 * Rolls Pods up into the workloads that own them, usually without listing ReplicaSets or Jobs:
 * a ReplicaSet named "<deploy>-<pod-template-hash>" belongs to Deployment <deploy>, and a Job
 * named "<cronjob>-<minutes since epoch>" belongs to CronJob <cronjob>. Other ReplicaSets
 * (Argo Rollouts, operators) are resolved through their own ownerReferences.
 */
import { PodRow } from './adapters';
import { countsTowardNode, isPending, Usage } from './aggregate';
import { podResources } from './podResources';
import { QoS, qosOf } from './qos';
import { percent } from './quantity';

export interface WorkloadRef {
  kind: string;
  name: string;
}

// CronJob Jobs are "<cronjob>-<scheduled time in minutes since epoch>": accepts "tick-29412345",
// rejects "backup-v2". https://regex101.com/?regex=%5E%28.%2B%29-%28%5Cd%7B8%2C10%7D%29%24&testString=tick-29412345
const CRONJOB_JOB_RE = /^(.+)-(\d{8,10})$/;
const MS_PER_MINUTE = 60_000;
/** 2015-01-01 in minutes since epoch: CronJobs (2016+) cannot have scheduled earlier. */
const EARLIEST_SCHEDULE_MIN = 23_667_840;
const SCHEDULE_SLACK_MIN = 60 * 24 * 366;

/**
 * Minutes-since-epoch from a plausible schedule window. Keeps date-stamped manual Jobs such as
 * "backup-20241201" (20,241,201 is in 1808 as minutes) from being mistaken for CronJob runs.
 */
export function isScheduledTime(minutes: number, nowMs: number = Date.now()): boolean {
  return minutes >= EARLIEST_SCHEDULE_MIN && minutes <= nowMs / MS_PER_MINUTE + SCHEDULE_SLACK_MIN;
}

/** Argo Rollouts names its ReplicaSets "<rollout>-<hash>" and labels Pods with the hash. */
const ROLLOUT_HASH_LABEL = 'rollouts-pod-template-hash';

/** "<rs>-<hash>" -> "<rs>" when the Pod's hash label confirms the suffix; otherwise null. */
function stripHash(rs: string, hash: string | undefined): string | null {
  return hash && rs.endsWith(`-${hash}`) ? rs.slice(0, -(hash.length + 1)) : null;
}

/**
 * ReplicaSets that are not a Deployment's: their own controller (a Rollout, an operator's
 * resource) is the workload. Looked up in the ReplicaSet owners when listed, else by label.
 */
function replicaSetOwner(
  pod: PodRow,
  rs: WorkloadRef,
  rsOwners?: Map<string, WorkloadRef>
): WorkloadRef {
  const listed = rsOwners?.get(`${pod.namespace}/${rs.name}`);
  if (listed) return listed;
  const rollout = stripHash(rs.name, pod.labels?.[ROLLOUT_HASH_LABEL]);
  return rollout ? { kind: 'Rollout', name: rollout } : rs;
}

/** True when some Pod belongs to a ReplicaSet whose owner cannot be told from its labels. */
export function needsReplicaSetOwners(pods: PodRow[]): boolean {
  return pods.some(
    p =>
      p.owner?.kind === 'ReplicaSet' &&
      !stripHash(p.owner.name, p.labels?.['pod-template-hash']) &&
      !stripHash(p.owner.name, p.labels?.[ROLLOUT_HASH_LABEL])
  );
}

/**
 * @param cronOwners Job "ns/name" -> CronJob name from the Jobs list (exact). Without it the
 *                   CronJob is inferred from the Job's name.
 * @param rsOwners   ReplicaSet "ns/name" -> its controller, from a metadata-only list (only
 *                   fetched when needsReplicaSetOwners() says the labels are not enough).
 */
export function ownerOf(
  pod: PodRow,
  cronOwners?: Map<string, string>,
  rsOwners?: Map<string, WorkloadRef>
): WorkloadRef {
  const o = pod.owner;
  if (!o) return { kind: 'Pod', name: pod.name };
  if (o.kind === 'ReplicaSet') {
    const deployment = stripHash(o.name, pod.labels?.['pod-template-hash']);
    return deployment
      ? { kind: 'Deployment', name: deployment }
      : replicaSetOwner(pod, o, rsOwners);
  }
  if (o.kind === 'Job') {
    const exact = cronOwners?.get(`${pod.namespace}/${o.name}`);
    if (exact) return { kind: 'CronJob', name: exact };
    if (cronOwners?.size) return o;
    const m = CRONJOB_JOB_RE.exec(o.name);
    return m && isScheduledTime(Number(m[2])) ? { kind: 'CronJob', name: m[1] } : o;
  }
  // Static (mirror) pods are owned by their Node.
  if (o.kind === 'Node') return { kind: 'Static pod', name: pod.name };
  return o;
}

export interface WorkloadRow {
  key: string;
  kind: string;
  name: string;
  namespace: string;
  pods: number;
  running: number;
  pending: number;
  /** Distinct nodes the scheduled pods run on. */
  nodes: number;
  cpuRequest: number;
  cpuLimit: number;
  memoryRequest: number;
  memoryLimit: number;
  /** null when no pod of this workload has metrics. */
  cpuUsage: number | null;
  memoryUsage: number | null;
  /** usage / requests; null without requests or metrics. Above 100 = using more than requested. */
  cpuEfficiency: number | null;
  memoryEfficiency: number | null;
  /** Share of cluster allocatable this workload's requests hold. */
  cpuShare: number | null;
  memoryShare: number | null;
  podsWithoutRequests: number;
  qos: Record<QoS, number>;
  /** Requests of the pods that HAD a metrics sample: the efficiency denominator. */
  sampledCpuRequest: number;
  sampledMemoryRequest: number;
  sampledPods: number;
  /** Scheduled pods whose Ready condition is True. */
  podsReady: number;
  /** Sum of container restartCount over the workload's current pods. */
  restarts: number;
  /** Pods with a container waiting in CrashLoopBackOff. */
  crashLooping: number;
  /** Containers whose current or last termination was OOMKilled. */
  oomKilled: number;
  /** Labels of one current pod: used to match PodDisruptionBudgets when no object is listed. */
  podLabels?: Record<string, string>;
}

export function emptyRow(key: string, kind: string, name: string, namespace: string): WorkloadRow {
  return {
    key,
    kind,
    name,
    namespace,
    pods: 0,
    running: 0,
    pending: 0,
    nodes: 0,
    cpuRequest: 0,
    cpuLimit: 0,
    memoryRequest: 0,
    memoryLimit: 0,
    cpuUsage: null,
    memoryUsage: null,
    cpuEfficiency: null,
    memoryEfficiency: null,
    cpuShare: null,
    memoryShare: null,
    podsWithoutRequests: 0,
    qos: { Guaranteed: 0, Burstable: 0, BestEffort: 0 },
    sampledCpuRequest: 0,
    sampledMemoryRequest: 0,
    sampledPods: 0,
    podsReady: 0,
    restarts: 0,
    crashLooping: 0,
    oomKilled: 0,
  };
}

function finish(
  row: WorkloadRow,
  nodes: Set<string>,
  alloc: { cpu: number; memory: number }
): WorkloadRow {
  row.nodes = nodes.size;
  // Only pods with a sample on both sides of the ratio, so new pods cannot skew it.
  row.cpuEfficiency = row.cpuUsage === null ? null : percent(row.cpuUsage, row.sampledCpuRequest);
  row.memoryEfficiency =
    row.memoryUsage === null ? null : percent(row.memoryUsage, row.sampledMemoryRequest);
  row.cpuShare = percent(row.cpuRequest, alloc.cpu);
  row.memoryShare = percent(row.memoryRequest, alloc.memory);
  return row;
}

const isReady = (pod: PodRow): boolean =>
  (pod.status?.conditions ?? []).some(c => c.type === 'Ready' && c.status === 'True');

/** Restarts, crash loops and OOM kills reported by the kubelet in containerStatuses. */
function addPodHealth(row: WorkloadRow, pod: PodRow): void {
  const statuses = [
    ...(pod.status?.containerStatuses ?? []),
    ...(pod.status?.initContainerStatuses ?? []),
  ];
  row.podLabels = row.podLabels ?? pod.labels;
  if (isReady(pod)) row.podsReady++;
  row.restarts += statuses.reduce((s, cs) => s + (cs.restartCount ?? 0), 0);
  if (statuses.some(cs => cs.state?.waiting?.reason === 'CrashLoopBackOff')) row.crashLooping++;
  row.oomKilled += statuses.filter(
    cs =>
      cs.state?.terminated?.reason === 'OOMKilled' ||
      cs.lastState?.terminated?.reason === 'OOMKilled'
  ).length;
}

type Grouper = (pod: PodRow) => { key: string; kind: string; name: string; namespace: string };

function rollup(
  pods: PodRow[],
  usage: Map<string, Usage> | null,
  alloc: { cpu: number; memory: number },
  group: Grouper
): WorkloadRow[] {
  const rows = new Map<string, WorkloadRow>();
  const nodes = new Map<string, Set<string>>();
  for (const pod of pods) {
    const scheduled = countsTowardNode(pod);
    const pending = isPending(pod);
    if (!scheduled && !pending) continue; // finished pods hold nothing
    const g = group(pod);
    const row = rows.get(g.key) ?? emptyRow(g.key, g.kind, g.name, g.namespace);
    rows.set(g.key, row);
    row.pods++;
    row.qos[qosOf(pod)]++;
    if (pending) {
      row.pending++;
      continue; // not allocated anywhere yet
    }
    if (pod.phase === 'Running') row.running++;
    addPodHealth(row, pod);
    const r = podResources(pod.spec, pod.status);
    row.cpuRequest += r.cpuRequest.value;
    row.cpuLimit += r.cpuLimit.value;
    row.memoryRequest += r.memoryRequest.value;
    row.memoryLimit += r.memoryLimit.value;
    if (!r.cpuRequest.defined || !r.memoryRequest.defined) row.podsWithoutRequests++;
    const set = nodes.get(g.key) ?? new Set<string>();
    set.add(pod.spec!.nodeName!);
    nodes.set(g.key, set);
    const u = usage?.get(`${pod.namespace}/${pod.name}`);
    if (u) {
      row.cpuUsage = (row.cpuUsage ?? 0) + u.cpuMilli;
      row.memoryUsage = (row.memoryUsage ?? 0) + u.memoryBytes;
      row.sampledCpuRequest += r.cpuRequest.value;
      row.sampledMemoryRequest += r.memoryRequest.value;
      row.sampledPods++;
    }
  }
  return [...rows.values()].map(row => finish(row, nodes.get(row.key) ?? new Set(), alloc));
}

export function aggregateWorkloads(
  pods: PodRow[],
  usage: Map<string, Usage> | null,
  alloc: { cpu: number; memory: number },
  cronOwners?: Map<string, string>,
  rsOwners?: Map<string, WorkloadRef>
): WorkloadRow[] {
  return rollup(pods, usage, alloc, pod => {
    const o = ownerOf(pod, cronOwners, rsOwners);
    return {
      key: `${pod.namespace}/${o.kind}/${o.name}`,
      kind: o.kind,
      name: o.name,
      namespace: pod.namespace,
    };
  });
}

export function aggregateNamespaces(
  pods: PodRow[],
  usage: Map<string, Usage> | null,
  alloc: { cpu: number; memory: number }
): WorkloadRow[] {
  return rollup(pods, usage, alloc, pod => ({
    key: pod.namespace,
    kind: 'Namespace',
    name: pod.namespace,
    namespace: pod.namespace,
  }));
}

/** Workloads per kind, most common first; ties by kind name so the order is stable. */
export function kindCounts(rows: ReadonlyArray<{ kind: string }>): Array<[string, number]> {
  const counts = new Map<string, number>();
  rows.forEach(r => counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1));
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export type EfficiencyBand = 'idle' | 'low' | 'healthy' | 'over' | 'unknown';

/** How well requests match real use. "over" = using more than requested (throttling/eviction risk). */
export function efficiencyBand(pct: number | null): EfficiencyBand {
  if (pct === null || Number.isNaN(pct)) return 'unknown';
  if (pct < 10) return 'idle';
  if (pct < 40) return 'low';
  if (pct <= 100) return 'healthy';
  return 'over';
}

/** Kubernetes route names in Headlamp's router for each workload kind (exact keys). */
export const KIND_ROUTE: Record<string, string> = {
  Deployment: 'Deployment',
  StatefulSet: 'StatefulSet',
  DaemonSet: 'DaemonSet',
  Job: 'Job',
  CronJob: 'CronJob',
  ReplicaSet: 'ReplicaSet',
  Pod: 'Pod',
  'Static pod': 'Pod',
};

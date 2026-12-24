/**
 * Provisioning class and health of each workload, combining the pod roll-up (requests, usage,
 * restarts) with the controller object (desired / ready replicas, Job and CronJob state).
 *
 * Provisioning is judged from the CURRENT PodMetrics snapshot and is labelled as such in the UI.
 * It flags where to look; it is never a recommendation to cut requests (see rightSizing.ts).
 */
import { HpaInfo, hpasFor, PdbInfo, pdbsFor, WorkloadObject } from './workloadObjects';
import { emptyRow, WorkloadRow } from './workloads';

export type Provisioning = 'no-requests' | 'under' | 'over' | 'well' | 'unknown';

/** Efficiency (usage ÷ request) below this is over-provisioned. */
export const OVER_PROVISIONED_BELOW = 40;
/** Above 100% the workload uses more than it reserved. */
export const UNDER_PROVISIONED_ABOVE = 100;
/** Requests too small to matter are not called over-provisioned (10m idle is not news). */
export const MIN_CPU_REQUEST = 100;
/** 128 MiB in bytes. */
export const MIN_MEMORY_REQUEST = 134_217_728;
/** Restarts across current pods at or above this mark the workload as restarting. */
export const RESTART_WARN = 5;

export const PROVISIONING_LABEL: Record<Provisioning, string> = {
  'no-requests': 'No requests',
  under: 'Under-provisioned',
  over: 'Over-provisioned',
  well: 'Well provisioned',
  unknown: 'No usage data',
};

export const PROVISIONING_RULE: Record<Provisioning, string> = {
  'no-requests':
    'At least one running pod has no CPU or no memory request: invisible to the scheduler and first in line for eviction.',
  under: `Using more than requested (efficiency > ${UNDER_PROVISIONED_ABOVE}%) for CPU or memory: throttling or eviction risk.`,
  over: `CPU efficiency < ${OVER_PROVISIONED_BELOW}% on ≥ ${MIN_CPU_REQUEST}m requested, or memory efficiency < ${OVER_PROVISIONED_BELOW}% on ≥ 128 MiB requested.`,
  well: `Every measured resource uses ${OVER_PROVISIONED_BELOW}–${UNDER_PROVISIONED_ABOVE}% of its request (or the request is too small to matter).`,
  unknown: 'No running pod of this workload has a PodMetrics sample yet.',
};

export function provisioningOf(w: WorkloadRow): Provisioning {
  if (w.podsWithoutRequests > 0) return 'no-requests';
  if (w.cpuEfficiency === null && w.memoryEfficiency === null) return 'unknown';
  const above = (pct: number | null) => pct !== null && pct > UNDER_PROVISIONED_ABOVE;
  if (above(w.cpuEfficiency) || above(w.memoryEfficiency)) return 'under';
  const cpuOver =
    w.cpuEfficiency !== null &&
    w.cpuEfficiency < OVER_PROVISIONED_BELOW &&
    w.sampledCpuRequest >= MIN_CPU_REQUEST;
  const memOver =
    w.memoryEfficiency !== null &&
    w.memoryEfficiency < OVER_PROVISIONED_BELOW &&
    w.sampledMemoryRequest >= MIN_MEMORY_REQUEST;
  return cpuOver || memOver ? 'over' : 'well';
}

export type Health =
  | 'healthy'
  | 'degraded'
  | 'unavailable'
  | 'failed'
  | 'crashloop'
  | 'restarting'
  | 'pending'
  | 'scaled-to-zero'
  | 'completed'
  | 'scheduled'
  | 'suspended';

export const HEALTH_LABEL: Record<Health, string> = {
  healthy: 'Healthy',
  degraded: 'Degraded',
  unavailable: 'Unavailable',
  failed: 'Failed',
  crashloop: 'CrashLoop',
  restarting: 'Restarting',
  pending: 'Pending',
  'scaled-to-zero': 'Scaled to 0',
  completed: 'Completed',
  scheduled: 'Scheduled',
  suspended: 'Suspended',
};

export type Severity = 'ok' | 'info' | 'warning' | 'error';

export const HEALTH_SEVERITY: Record<Health, Severity> = {
  healthy: 'ok',
  completed: 'ok',
  scheduled: 'info',
  suspended: 'info',
  'scaled-to-zero': 'info',
  degraded: 'warning',
  restarting: 'warning',
  pending: 'warning',
  unavailable: 'error',
  failed: 'error',
  crashloop: 'error',
};

export interface WorkloadInsight extends WorkloadRow {
  object: WorkloadObject | null;
  provisioning: Provisioning;
  health: Health;
  /** One line per reason the health is not "healthy". */
  healthReasons: string[];
  hpas: HpaInfo[];
  pdbs: PdbInfo[];
  /** Desired / ready from the controller when listed, otherwise from the pods. */
  desired: number | null;
  ready: number;
}

/** First match wins, from most to least severe. */
function healthOf(w: WorkloadRow, o: WorkloadObject | null): { health: Health; reasons: string[] } {
  const desired = o?.desired ?? null;
  const ready = o?.ready ?? w.podsReady;
  const reasons = [
    o?.jobFailed ? `Job failed: ${o.jobFailedMessage ?? 'backoff limit reached'}` : '',
    w.crashLooping ? `${w.crashLooping} pod(s) in CrashLoopBackOff` : '',
    desired !== null && desired > 0 && ready === 0 ? `0 of ${desired} replicas ready` : '',
    desired !== null && ready < desired && ready > 0 ? `${ready} of ${desired} replicas ready` : '',
    ...(o?.problems ?? []),
    w.pending ? `${w.pending} pod(s) Pending` : '',
    w.restarts >= RESTART_WARN ? `${w.restarts} container restarts` : '',
    w.oomKilled ? `${w.oomKilled} container(s) OOMKilled` : '',
  ].filter(Boolean);
  const rules: Array<[boolean, Health]> = [
    [!!o?.jobFailed, 'failed'],
    [w.crashLooping > 0, 'crashloop'],
    [desired !== null && desired > 0 && ready === 0, 'unavailable'],
    [desired !== null && ready < desired, 'degraded'],
    [(o?.problems.length ?? 0) > 0, 'degraded'],
    [w.pending > 0, 'pending'],
    [w.restarts >= RESTART_WARN || w.oomKilled > 0, 'restarting'],
    [!!o?.suspended, 'suspended'],
    [desired === 0, 'scaled-to-zero'],
    [o?.kind === 'CronJob' && w.pods === 0, 'scheduled'],
    [!!o?.jobComplete && w.pods === 0, 'completed'],
  ];
  const hit = rules.find(([cond]) => cond);
  return { health: hit ? hit[1] : 'healthy', reasons };
}

/**
 * One insight row per workload: pod roll-ups joined with their controller objects, plus objects
 * that currently have no pods (scaled to zero, CronJobs between runs, failed Jobs).
 * Jobs owned by a CronJob are folded into the CronJob and not listed again.
 */
export function buildInsights(
  rows: WorkloadRow[],
  objects: WorkloadObject[],
  hpas: HpaInfo[],
  pdbs: PdbInfo[],
  cronOwned: Set<string> = new Set()
): WorkloadInsight[] {
  const byKey = new Map(objects.map(o => [o.key, o]));
  const seen = new Set(rows.map(r => r.key));
  const podless = objects
    .filter(
      o => !seen.has(o.key) && !(o.kind === 'Job' && cronOwned.has(`${o.namespace}/${o.name}`))
    )
    .map(o => emptyRow(o.key, o.kind, o.name, o.namespace));
  return [...rows, ...podless].map(w => {
    const o = byKey.get(w.key) ?? null;
    const { health, reasons } = healthOf(w, o);
    const labels = o && Object.keys(o.templateLabels).length ? o.templateLabels : w.podLabels;
    return {
      ...w,
      object: o,
      provisioning: provisioningOf(w),
      health,
      healthReasons: reasons,
      hpas: hpasFor(hpas, w.kind, w.namespace, w.name),
      pdbs: w.kind === 'Namespace' ? [] : pdbsFor(pdbs, w.namespace, labels),
      desired: o?.desired ?? null,
      ready: o?.ready ?? w.podsReady,
    };
  });
}

/** Requested minus used, summed over over-provisioned workloads: idle NOW, not a saving. */
export function idleInOverProvisioned(rows: WorkloadInsight[]): { cpu: number; memory: number } {
  return rows
    .filter(r => r.provisioning === 'over')
    .reduce(
      (s, r) => ({
        cpu: s.cpu + Math.max(0, r.sampledCpuRequest - (r.cpuUsage ?? 0)),
        memory: s.memory + Math.max(0, r.sampledMemoryRequest - (r.memoryUsage ?? 0)),
      }),
      { cpu: 0, memory: 0 }
    );
}

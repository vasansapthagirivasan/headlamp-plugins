/**
 * Intent vs reality for workloads: what the spec asks for (desired), what the controller has
 * observed and achieved (actual), and where live configuration drifted from declared intent.
 *
 * Drift sources, each named in the finding:
 *   - controller lag:   metadata.generation > status.observedGeneration,
 *   - rollout:          pods still running an older revision (pod-template-hash / controller
 *                       revision), stalled rollouts (Progressing=False), replica failures,
 *   - autoscaling:      replicas set by an HPA differ from spec.replicas (expected, explained),
 *   - last-applied:     live spec differs from kubectl.kubernetes.io/last-applied-configuration
 *                       (a manual edit or scale after the last `kubectl apply`).
 */
import { Finding, Severity, worst } from './findings';
import { selectorMatches } from './labels';
import { allWorkloads, controllerRef, WorkloadKind } from './owners';
import { byNamespace, Snapshot } from './snapshot';
import { Condition, Container, Hpa, Pod, Workload } from './types';

const LAST_APPLIED = 'kubectl.kubernetes.io/last-applied-configuration';
const POD_TEMPLATE_HASH = 'pod-template-hash';
const REVISION_HASH = 'controller-revision-hash';

export interface FieldDrift {
  field: string;
  declared: string;
  live: string;
  source: 'last-applied' | 'hpa' | 'revision';
}

export interface RevisionGroup {
  revision: string;
  current: boolean;
  pods: number;
  ready: number;
  images: string[];
}

export interface IntentRow {
  kind: WorkloadKind;
  namespace: string;
  name: string;
  obj: Workload;
  /** Replicas the user (or HPA) asks for; null for kinds without a replica count. */
  desired: number | null;
  ready: number;
  available: number | null;
  updated: number | null;
  /** Pods matched to the workload in the snapshot (live, non-terminal). */
  pods: Pod[];
  revisions: RevisionGroup[];
  hpa?: Hpa;
  findings: Finding[];
  drift: FieldDrift[];
  status: 'in-sync' | 'progressing' | 'degraded' | 'drifted' | 'suspended' | 'completed';
  severity: Severity;
}

export const STATUS_LABEL: Record<IntentRow['status'], string> = {
  'in-sync': 'In sync',
  progressing: 'Progressing',
  degraded: 'Degraded',
  drifted: 'Drifted',
  suspended: 'Suspended',
  completed: 'Completed',
};

const cond = (conds: Condition[] | undefined, type: string) => conds?.find(c => c.type === type);

const imagesOf = (containers: Container[] | undefined) =>
  (containers ?? []).map(c => `${c.name}=${c.image ?? ''}`).sort();

const isLive = (p: Pod) =>
  p.status?.phase !== 'Succeeded' && p.status?.phase !== 'Failed' && !p.metadata.deletionTimestamp;

const podReady = (p: Pod) =>
  p.status?.conditions?.some(c => c.type === 'Ready' && c.status === 'True') ?? false;

/** Live pods controlled (directly or via ReplicaSet / Job) by the workload. */
function podsOf(kind: WorkloadKind, w: Workload, pods: Pod[], s: Snapshot): Pod[] {
  const ns = w.metadata.namespace;
  const rsNames = new Set(
    (s.replicaSets ?? [])
      .filter(rs => rs.metadata.namespace === ns && controllerRef(rs)?.name === w.metadata.name)
      .map(rs => rs.metadata.name)
  );
  const jobNames = new Set(
    (s.jobs ?? [])
      .filter(j => j.metadata.namespace === ns && controllerRef(j)?.name === w.metadata.name)
      .map(j => j.metadata.name)
  );
  const OWNER: Record<WorkloadKind, (p: Pod) => boolean> = {
    Deployment: p => rsNames.has(controllerRef(p)?.name ?? ''),
    CronJob: p => jobNames.has(controllerRef(p)?.name ?? ''),
    StatefulSet: p =>
      controllerRef(p)?.kind === 'StatefulSet' && controllerRef(p)?.name === w.metadata.name,
    DaemonSet: p =>
      controllerRef(p)?.kind === 'DaemonSet' && controllerRef(p)?.name === w.metadata.name,
    ReplicaSet: p =>
      controllerRef(p)?.kind === 'ReplicaSet' && controllerRef(p)?.name === w.metadata.name,
    Job: p => controllerRef(p)?.kind === 'Job' && controllerRef(p)?.name === w.metadata.name,
  };
  const owned = pods.filter(OWNER[kind]);
  // Fallback when ReplicaSets/Jobs cannot be listed: the selector.
  if (!owned.length && (kind === 'Deployment' || kind === 'CronJob') && s.replicaSets === null)
    return pods.filter(p => selectorMatches(w.spec?.selector, p.metadata.labels));
  return owned;
}

/** The pod-template-hash of the Deployment's current ReplicaSet (newest with matching template). */
function currentRevision(kind: WorkloadKind, w: Workload, s: Snapshot): string | undefined {
  if (kind === 'StatefulSet') return w.status?.updateRevision;
  if (kind !== 'Deployment') return undefined;
  const revision = w.metadata.annotations?.['deployment.kubernetes.io/revision'];
  const rs = (s.replicaSets ?? []).find(
    r =>
      r.metadata.namespace === w.metadata.namespace &&
      controllerRef(r)?.name === w.metadata.name &&
      r.metadata.annotations?.['deployment.kubernetes.io/revision'] === revision
  );
  return rs?.metadata.labels?.[POD_TEMPLATE_HASH];
}

function revisionsOf(kind: WorkloadKind, w: Workload, pods: Pod[], s: Snapshot): RevisionGroup[] {
  const label = kind === 'Deployment' ? POD_TEMPLATE_HASH : REVISION_HASH;
  if (kind !== 'Deployment' && kind !== 'StatefulSet' && kind !== 'DaemonSet') return [];
  const current = currentRevision(kind, w, s);
  const groups = new Map<string, Pod[]>();
  pods.forEach(p => {
    const rev = p.metadata.labels?.[label] ?? '?';
    groups.set(rev, [...(groups.get(rev) ?? []), p]);
  });
  return [...groups.entries()].map(([revision, list]) => ({
    revision,
    // DaemonSets do not publish the update revision: the most common one is treated as current.
    current: current ? revision === current : groups.size === 1,
    pods: list.length,
    ready: list.filter(podReady).length,
    images: [...new Set(list.flatMap(p => imagesOf(p.spec.containers)))],
  }));
}

function parseLastApplied(w: Workload): Workload | null {
  const raw = w.metadata.annotations?.[LAST_APPLIED];
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Workload;
  } catch {
    return null;
  }
}

const resourcesText = (c: Container | undefined) =>
  JSON.stringify({ requests: c?.resources?.requests ?? {}, limits: c?.resources?.limits ?? {} });

/** Fields where the live object differs from the last `kubectl apply`. */
export function lastAppliedDrift(w: Workload, hpaManaged: boolean): FieldDrift[] {
  const applied = parseLastApplied(w);
  if (!applied) return [];
  const out: FieldDrift[] = [];
  const declaredReplicas = applied.spec?.replicas;
  if (!hpaManaged && declaredReplicas !== undefined && declaredReplicas !== w.spec?.replicas)
    out.push({
      field: 'spec.replicas',
      declared: String(declaredReplicas),
      live: String(w.spec?.replicas),
      source: 'last-applied',
    });
  const liveContainers = w.spec?.template?.spec.containers ?? [];
  (applied.spec?.template?.spec.containers ?? []).forEach(dc => {
    const lc = liveContainers.find(c => c.name === dc.name);
    if (!lc) {
      out.push({
        field: `container ${dc.name}`,
        declared: 'present',
        live: 'removed',
        source: 'last-applied',
      });
      return;
    }
    if (dc.image && dc.image !== lc.image)
      out.push({
        field: `${dc.name}.image`,
        declared: dc.image,
        live: lc.image ?? '',
        source: 'last-applied',
      });
    if (dc.resources && resourcesText(dc) !== resourcesText(lc))
      out.push({
        field: `${dc.name}.resources`,
        declared: resourcesText(dc),
        live: resourcesText(lc),
        source: 'last-applied',
      });
  });
  liveContainers
    .filter(lc => !(applied.spec?.template?.spec.containers ?? []).some(dc => dc.name === lc.name))
    .forEach(lc =>
      out.push({
        field: `container ${lc.name}`,
        declared: 'absent',
        live: 'added',
        source: 'last-applied',
      })
    );
  return out;
}

function hpaFor(kind: string, w: Workload, hpas: Hpa[] | null): Hpa | undefined {
  return (hpas ?? []).find(
    h =>
      h.metadata.namespace === w.metadata.namespace &&
      h.spec?.scaleTargetRef.kind === kind &&
      h.spec.scaleTargetRef.name === w.metadata.name
  );
}

function evaluate(kind: WorkloadKind, w: Workload, pods: Pod[], s: Snapshot): IntentRow {
  const st = w.status ?? {};
  const hpa = hpaFor(kind, w, s.hpas);
  const findings: Finding[] = [];
  const drift: FieldDrift[] = [];
  const live = pods.filter(isLive);
  const ready = live.filter(podReady).length;
  const revisions = revisionsOf(kind, w, live, s);
  let desired: number | null = null;
  let available: number | null = null;
  let updated: number | null = null;
  let suspended = false;
  let completed = false;

  if (
    w.metadata.generation !== undefined &&
    st.observedGeneration !== undefined &&
    st.observedGeneration < w.metadata.generation
  )
    findings.push({
      severity: 'warning',
      text: `The controller has not observed the latest spec yet (generation ${w.metadata.generation}, observed ${st.observedGeneration}).`,
    });

  if (kind === 'Deployment' || kind === 'StatefulSet' || kind === 'ReplicaSet') {
    desired = w.spec?.replicas ?? 1;
    available = st.availableReplicas ?? 0;
    updated = st.updatedReplicas ?? (kind === 'StatefulSet' ? st.currentReplicas ?? null : null);
    if (w.spec?.paused)
      findings.push({ severity: 'info', text: 'Rollout is paused (spec.paused).' });
    const progressing = cond(st.conditions, 'Progressing');
    if (progressing?.status === 'False')
      findings.push({
        severity: 'error',
        text: `Rollout stalled: ${progressing.reason ?? ''} ${progressing.message ?? ''}`.trim(),
      });
    const failure = cond(st.conditions, 'ReplicaFailure');
    if (failure?.status === 'True')
      findings.push({
        severity: 'error',
        text: `Replica failure: ${failure.message ?? failure.reason ?? ''}`,
      });
    if (desired > 0 && (st.readyReplicas ?? 0) === 0)
      findings.push({ severity: 'error', text: `0 of ${desired} replicas ready.` });
    else if ((st.readyReplicas ?? 0) < desired)
      findings.push({
        severity: 'warning',
        text: `${st.readyReplicas ?? 0} of ${desired} replicas ready.`,
      });
  }
  if (kind === 'DaemonSet') {
    desired = st.desiredNumberScheduled ?? 0;
    available = st.numberAvailable ?? 0;
    updated = st.updatedNumberScheduled ?? null;
    if ((st.numberReady ?? 0) < desired)
      findings.push({
        severity: 'warning',
        text: `${st.numberReady ?? 0} of ${desired} scheduled pods ready.`,
      });
    if (st.numberMisscheduled)
      findings.push({
        severity: 'warning',
        text: `${st.numberMisscheduled} pod(s) run on nodes they should not (node selector / taints changed).`,
      });
  }
  if (kind === 'Job') {
    desired = w.spec?.completions ?? 1;
    available = st.succeeded ?? 0;
    completed = (st.succeeded ?? 0) >= desired;
    suspended = !!w.spec?.suspend;
    const failed = cond(st.conditions, 'Failed');
    if (failed?.status === 'True')
      findings.push({
        severity: 'error',
        text: `Job failed: ${failed.reason ?? ''} ${failed.message ?? ''}`.trim(),
      });
  }
  if (kind === 'CronJob') {
    suspended = !!w.spec?.suspend;
    if (suspended)
      findings.push({ severity: 'info', text: 'CronJob is suspended: no new Jobs are created.' });
  }

  // Revisions: pods still on an older template while the rollout is supposed to be complete.
  const stale = revisions.filter(r => !r.current);
  if (stale.length && revisions.some(r => r.current)) {
    const n = stale.reduce((a, r) => a + r.pods, 0);
    findings.push({
      severity: 'warning',
      text: `${n} pod(s) still run an older revision (${stale.map(r => r.revision).join(', ')}).`,
    });
    stale.forEach(r =>
      drift.push({
        field: `revision ${r.revision}`,
        declared: 'current template',
        live: `${r.pods} pod(s): ${r.images.join(', ')}`,
        source: 'revision',
      })
    );
  }

  if (hpa) {
    const cur = hpa.status?.currentReplicas;
    if (cur !== undefined && desired !== null && cur !== w.spec?.replicas)
      drift.push({
        field: 'replicas',
        declared: `${w.spec?.replicas} (spec)`,
        live: `${cur} (HPA ${hpa.metadata.name})`,
        source: 'hpa',
      });
    const max = hpa.spec?.maxReplicas;
    if (
      max !== undefined &&
      hpa.status?.desiredReplicas !== undefined &&
      hpa.status.desiredReplicas >= max
    )
      findings.push({
        severity: 'warning',
        text: `HPA ${hpa.metadata.name} is at its maximum (${max}): demand may exceed capacity.`,
      });
    const active = cond(hpa.status?.conditions, 'ScalingActive');
    if (active?.status === 'False')
      findings.push({
        severity: 'warning',
        text: `HPA ${hpa.metadata.name} cannot scale: ${active.message ?? active.reason ?? ''}`,
      });
  }
  drift.push(...lastAppliedDrift(w, !!hpa));
  if (drift.some(d => d.source === 'last-applied'))
    findings.push({
      severity: 'warning',
      text: `Live spec differs from the last kubectl apply in ${
        drift.filter(d => d.source === 'last-applied').length
      } field(s).`,
    });

  const severity = worst(findings);
  const statusOf = (): IntentRow['status'] => {
    if (completed) return 'completed';
    if (suspended) return 'suspended';
    if (severity === 'error') return 'degraded';
    if (stale.length || (updated !== null && desired !== null && updated < desired))
      return 'progressing';
    if (drift.some(d => d.source === 'last-applied')) return 'drifted';
    return severity === 'warning' ? 'degraded' : 'in-sync';
  };
  return {
    kind,
    namespace: w.metadata.namespace ?? '',
    name: w.metadata.name,
    obj: w,
    desired: hpa && desired !== null ? hpa.status?.desiredReplicas ?? desired : desired,
    ready,
    available,
    updated,
    pods: live,
    revisions,
    hpa,
    findings,
    drift,
    status: statusOf(),
    severity,
  };
}

/** Intent rows for every top-level workload (ReplicaSets and Jobs owned by a controller excluded). */
export function intentRows(s: Snapshot): IntentRow[] {
  const podsByNs = byNamespace(s.pods);
  return allWorkloads(s)
    .filter(({ kind, obj }) => !((kind === 'ReplicaSet' || kind === 'Job') && controllerRef(obj)))
    .map(({ kind, obj }) =>
      evaluate(kind, obj, podsOf(kind, obj, podsByNs.get(obj.metadata.namespace ?? '') ?? [], s), s)
    );
}

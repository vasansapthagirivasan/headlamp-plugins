/**
 * Workload controller objects (apps/v1, batch/v1), HorizontalPodAutoscalers (autoscaling/v2) and
 * PodDisruptionBudgets (policy/v1), reduced to the fields the plugin shows. Every list is
 * optional: without RBAC for one kind the plugin still rolls pods up by ownerReferences, it just
 * cannot show desired replicas, HPA or PDB data for that kind.
 */
import { RawCondition, RawMeta } from './raw';

export interface LabelSelectorRequirement {
  key: string;
  operator: string;
  values?: string[];
}

export interface LabelSelector {
  matchLabels?: Record<string, string>;
  matchExpressions?: LabelSelectorRequirement[];
}

interface RawWorkload {
  metadata?: RawMeta;
  spec?: {
    replicas?: number;
    selector?: LabelSelector;
    template?: { metadata?: { labels?: Record<string, string> } };
    suspend?: boolean;
    schedule?: string;
    parallelism?: number;
    completions?: number;
    jobTemplate?: unknown;
  };
  status?: {
    replicas?: number;
    readyReplicas?: number;
    availableReplicas?: number;
    updatedReplicas?: number;
    desiredNumberScheduled?: number;
    numberReady?: number;
    numberAvailable?: number;
    active?: number | Array<unknown>;
    succeeded?: number;
    failed?: number;
    lastScheduleTime?: string;
    lastSuccessfulTime?: string;
    conditions?: RawCondition[];
  };
}

export type RawWorkloadObject = RawWorkload;

export interface WorkloadObject {
  key: string;
  kind: string;
  name: string;
  namespace: string;
  createdAt?: string;
  /** Desired pods: spec.replicas, desiredNumberScheduled, or Job parallelism; null = not applicable. */
  desired: number | null;
  ready: number | null;
  available: number | null;
  updated: number | null;
  selector?: LabelSelector;
  templateLabels: Record<string, string>;
  suspended: boolean;
  schedule?: string;
  lastScheduleTime?: string;
  /** Jobs: Complete / Failed condition; CronJobs: active job count. */
  jobComplete: boolean;
  jobFailed: boolean;
  jobFailedMessage?: string;
  active: number;
  /** Controller conditions that are False/True in a bad way (e.g. Progressing=False). */
  problems: string[];
  /** The object's own controller, such as an operator's custom resource; absent when none. */
  managedBy?: { kind: string; name: string };
}

export const workloadKey = (namespace: string, kind: string, name: string): string =>
  `${namespace}/${kind}/${name}`;

const condition = (w: RawWorkload, type: string): RawCondition | undefined =>
  w.status?.conditions?.find(c => c.type === type);

/** Conditions that mean the controller is stuck rather than just rolling. */
function problemsOf(kind: string, w: RawWorkload): string[] {
  const progressing = condition(w, 'Progressing');
  const failure = condition(w, 'ReplicaFailure');
  return [
    kind === 'Deployment' && progressing?.status === 'False'
      ? `Rollout stuck: ${progressing.reason ?? 'ProgressDeadlineExceeded'}`
      : '',
    failure?.status === 'True' ? `Replica failure: ${failure.message ?? failure.reason ?? ''}` : '',
  ].filter(Boolean);
}

const activeCount = (active: number | Array<unknown> | undefined): number => {
  if (Array.isArray(active)) return active.length;
  return active ?? 0;
};

function desiredOf(kind: string, w: RawWorkload): number | null {
  if (kind === 'DaemonSet') return w.status?.desiredNumberScheduled ?? 0;
  if (kind === 'Deployment' || kind === 'StatefulSet') return w.spec?.replicas ?? 1;
  return null;
}

function readyOf(kind: string, w: RawWorkload): number | null {
  if (kind === 'DaemonSet') return w.status?.numberReady ?? 0;
  if (kind === 'Deployment' || kind === 'StatefulSet') return w.status?.readyReplicas ?? 0;
  return null;
}

function availableOf(kind: string, w: RawWorkload): number | null {
  if (kind === 'DaemonSet') return w.status?.numberAvailable ?? 0;
  if (kind === 'Deployment') return w.status?.availableReplicas ?? 0;
  if (kind === 'StatefulSet') return w.status?.availableReplicas ?? w.status?.readyReplicas ?? 0;
  return null;
}

/** The controlling ownerReference (controller: true), as Kubernetes defines "the owner". */
export function controllerOf(
  meta: RawMeta | undefined
): { kind: string; name: string } | undefined {
  const ref = meta?.ownerReferences?.find(r => r.controller);
  return ref ? { kind: ref.kind, name: ref.name } : undefined;
}

export function toWorkloadObject(kind: string, raw: RawWorkload | undefined): WorkloadObject {
  const w = raw ?? {};
  const namespace = w.metadata?.namespace ?? '';
  const name = w.metadata?.name ?? '';
  const failed = condition(w, 'Failed');
  const complete = condition(w, 'Complete');
  return {
    key: workloadKey(namespace, kind, name),
    kind,
    name,
    namespace,
    createdAt: w.metadata?.creationTimestamp,
    desired: desiredOf(kind, w),
    ready: readyOf(kind, w),
    available: availableOf(kind, w),
    updated: w.status?.updatedReplicas ?? null,
    selector: w.spec?.selector,
    templateLabels: w.spec?.template?.metadata?.labels ?? {},
    suspended: w.spec?.suspend === true,
    schedule: w.spec?.schedule,
    lastScheduleTime: w.status?.lastScheduleTime,
    jobComplete: complete?.status === 'True',
    jobFailed: failed?.status === 'True',
    jobFailedMessage: failed?.status === 'True' ? failed.message ?? failed.reason : undefined,
    active: activeCount(w.status?.active),
    problems: problemsOf(kind, w),
    managedBy: controllerOf(w.metadata),
  };
}

/** Job name -> owning CronJob name, from real ownerReferences (beats the name heuristic). */
export function cronJobOwners(jobs: RawWorkload[]): Map<string, string> {
  return new Map(
    jobs
      .map(j => {
        const ref = (j.metadata?.ownerReferences ?? []).find(r => r.kind === 'CronJob');
        const key: string = `${j.metadata?.namespace}/${j.metadata?.name}`;
        return ref ? ([key, ref.name] as const) : null;
      })
      .filter((e): e is readonly [string, string] => e !== null)
  );
}

type SelectorOp = (has: boolean, value: string | undefined, values: string[]) => boolean;

const SELECTOR_OPS: Record<string, SelectorOp> = {
  In: (has, value, values) => has && values.includes(value ?? ''),
  NotIn: (has, value, values) => !has || !values.includes(value ?? ''),
  Exists: has => has,
  DoesNotExist: has => !has,
};

/** Kubernetes label-selector semantics: every matchLabel and every expression must hold. */
export function selectorMatches(
  selector: LabelSelector | undefined,
  labels: Record<string, string>
): boolean {
  if (!selector) return false;
  const byLabel = Object.entries(selector.matchLabels ?? {}).every(([k, v]) => labels[k] === v);
  const byExpr = (selector.matchExpressions ?? []).every(e => {
    const op = SELECTOR_OPS[e.operator];
    const has = Object.prototype.hasOwnProperty.call(labels, e.key);
    return op ? op(has, labels[e.key], e.values ?? []) : false;
  });
  return byLabel && byExpr;
}

/** An empty selector ({}) selects every Pod in the namespace (PDB semantics). */
const isEmptySelector = (s: LabelSelector | undefined): boolean =>
  !!s && !Object.keys(s.matchLabels ?? {}).length && !(s.matchExpressions ?? []).length;

// ---------------------------------------------------------------------------------------------
// HorizontalPodAutoscaler (autoscaling/v2)

interface RawMetricValue {
  averageUtilization?: number;
  averageValue?: string;
  value?: string;
  type?: string;
}

interface RawMetricSpec {
  type?: string;
  resource?: { name?: string; target?: RawMetricValue; current?: RawMetricValue };
  containerResource?: {
    name?: string;
    container?: string;
    target?: RawMetricValue;
    current?: RawMetricValue;
  };
  pods?: { metric?: { name?: string }; target?: RawMetricValue; current?: RawMetricValue };
  object?: { metric?: { name?: string }; target?: RawMetricValue; current?: RawMetricValue };
  external?: { metric?: { name?: string }; target?: RawMetricValue; current?: RawMetricValue };
}

export interface RawHpa {
  metadata?: RawMeta;
  spec?: {
    scaleTargetRef?: { kind?: string; name?: string };
    minReplicas?: number;
    maxReplicas?: number;
    metrics?: RawMetricSpec[];
  };
  status?: {
    currentReplicas?: number;
    desiredReplicas?: number;
    lastScaleTime?: string;
    currentMetrics?: RawMetricSpec[];
    conditions?: RawCondition[];
  };
}

export interface HpaMetric {
  /** "cpu", "memory", or the custom/external metric name. */
  name: string;
  type: string;
  target: string;
  current: string;
}

export interface HpaInfo {
  namespace: string;
  name: string;
  targetKind: string;
  targetName: string;
  min: number;
  max: number;
  current: number | null;
  desired: number | null;
  lastScaleTime?: string;
  metrics: HpaMetric[];
  conditions: Array<{ type: string; status: string; reason?: string; message?: string }>;
  /** Human-readable problems: cannot scale, metrics missing, pinned at max. */
  problems: string[];
}

const metricBody = (m: RawMetricSpec | undefined) =>
  m?.resource ?? m?.containerResource ?? m?.pods ?? m?.object ?? m?.external;

const metricName = (m: RawMetricSpec | undefined): string => {
  const body = metricBody(m) as { name?: string; metric?: { name?: string } } | undefined;
  return body?.name ?? body?.metric?.name ?? m?.type ?? 'metric';
};

const valueText = (v: RawMetricValue | undefined): string => {
  if (!v) return '—';
  if (v.averageUtilization !== undefined) return `${v.averageUtilization}%`;
  return v.averageValue ?? v.value ?? '—';
};

function hpaProblems(h: RawHpa): string[] {
  const conds = h.status?.conditions ?? [];
  const bad = (type: string) => conds.find(c => c.type === type && c.status === 'False');
  const able = bad('AbleToScale');
  const active = bad('ScalingActive');
  const limited = conds.find(c => c.type === 'ScalingLimited' && c.status === 'True');
  const current = h.status?.currentReplicas;
  const max = h.spec?.maxReplicas;
  return [
    able ? `Cannot scale: ${able.reason ?? ''} ${able.message ?? ''}`.trim() : '',
    active ? `Metrics unavailable: ${active.reason ?? ''} ${active.message ?? ''}`.trim() : '',
    limited && current !== undefined && current === max
      ? `Pinned at maxReplicas (${max}): demand may exceed the scaling range`
      : '',
  ].filter(Boolean);
}

export function toHpa(raw: RawHpa | undefined): HpaInfo {
  const h = raw ?? {};
  const currentByName = new Map(
    (h.status?.currentMetrics ?? []).map(m => [metricName(m), metricBody(m)?.current] as const)
  );
  return {
    namespace: h.metadata?.namespace ?? '',
    name: h.metadata?.name ?? '',
    targetKind: h.spec?.scaleTargetRef?.kind ?? '',
    targetName: h.spec?.scaleTargetRef?.name ?? '',
    min: h.spec?.minReplicas ?? 1,
    max: h.spec?.maxReplicas ?? 0,
    current: h.status?.currentReplicas ?? null,
    desired: h.status?.desiredReplicas ?? null,
    lastScaleTime: h.status?.lastScaleTime,
    metrics: (h.spec?.metrics ?? []).map(m => ({
      name: metricName(m),
      type: m.type ?? '',
      target: valueText(metricBody(m)?.target),
      current: valueText(currentByName.get(metricName(m))),
    })),
    conditions: (h.status?.conditions ?? []).map(c => ({
      type: c.type ?? '',
      status: c.status ?? '',
      reason: c.reason,
      message: c.message,
    })),
    problems: hpaProblems(h),
  };
}

// ---------------------------------------------------------------------------------------------
// PodDisruptionBudget (policy/v1)

export interface RawPdb {
  metadata?: RawMeta;
  spec?: {
    selector?: LabelSelector;
    minAvailable?: number | string;
    maxUnavailable?: number | string;
  };
  status?: {
    currentHealthy?: number;
    desiredHealthy?: number;
    disruptionsAllowed?: number;
    expectedPods?: number;
  };
}

export interface PdbInfo {
  namespace: string;
  name: string;
  selector?: LabelSelector;
  minAvailable?: string;
  maxUnavailable?: string;
  currentHealthy: number;
  desiredHealthy: number;
  disruptionsAllowed: number;
  expectedPods: number;
  /** disruptionsAllowed = 0 blocks every voluntary eviction (node drains hang). */
  blocking: boolean;
}

const asText = (v: number | string | undefined): string | undefined =>
  v === undefined ? undefined : String(v);

export function toPdb(raw: RawPdb | undefined): PdbInfo {
  const p = raw ?? {};
  const allowed = p.status?.disruptionsAllowed ?? 0;
  return {
    namespace: p.metadata?.namespace ?? '',
    name: p.metadata?.name ?? '',
    selector: p.spec?.selector,
    minAvailable: asText(p.spec?.minAvailable),
    maxUnavailable: asText(p.spec?.maxUnavailable),
    currentHealthy: p.status?.currentHealthy ?? 0,
    desiredHealthy: p.status?.desiredHealthy ?? 0,
    disruptionsAllowed: allowed,
    expectedPods: p.status?.expectedPods ?? 0,
    blocking: allowed === 0 && (p.status?.expectedPods ?? 0) > 0,
  };
}

/** HPAs that target this workload (scaleTargetRef kind + name, same namespace). */
export function hpasFor(hpas: HpaInfo[], kind: string, namespace: string, name: string): HpaInfo[] {
  return hpas.filter(
    h => h.namespace === namespace && h.targetKind === kind && h.targetName === name
  );
}

/**
 * PDBs whose selector matches this workload's pod template labels (or, without a template, the
 * labels of one of its pods). An empty PDB selector matches every pod in the namespace.
 */
export function pdbsFor(
  pdbs: PdbInfo[],
  namespace: string,
  podLabels: Record<string, string> | undefined
): PdbInfo[] {
  if (!podLabels) return [];
  return pdbs.filter(
    p =>
      p.namespace === namespace &&
      (isEmptySelector(p.selector) || selectorMatches(p.selector, podLabels))
  );
}

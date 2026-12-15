/**
 * What a release object says about itself: chart and versions, when it was deployed, the
 * controller's status, and the objects it created. Pure: no Headlamp imports.
 */
import { ReleaseJson, Snapshot } from './types';

/** The labels the release controller puts on everything it renders. */
export const RELEASE_NAME_LABEL = 'helm.toolkit.fluxcd.io/name';
export const RELEASE_NAMESPACE_LABEL = 'helm.toolkit.fluxcd.io/namespace';

export const RELEASE_GROUP = 'helm.toolkit.fluxcd.io';
export const RELEASE_PLURAL = 'helmreleases';
/** Served versions, most preferred first. */
export const RELEASE_VERSIONS = ['v2', 'v2beta2', 'v2beta1'];

export interface ObjectRef {
  namespace: string;
  name: string;
  group: string;
  kind: string;
}

/** "namespace_name_group_kind" (group empty for the core API) → its parts. */
export function parseObjectId(id: string): ObjectRef | undefined {
  const p = id.split('_');
  if (p.length !== 4 || !p[1] || !p[3]) return undefined;
  return { namespace: p[0], name: p[1], group: p[2], kind: p[3] };
}

/** The objects the release created, or null when its status has no object list. */
export function renderedObjects(r: ReleaseJson): ObjectRef[] | null {
  const entries = r.status?.inventory?.entries;
  if (!Array.isArray(entries)) return null;
  return entries.map(e => parseObjectId(e.id)).filter((o): o is ObjectRef => !!o);
}

/** Kinds that run something, with their API group. */
export const WORKLOAD_GROUPS: Record<string, string> = {
  Deployment: 'apps',
  StatefulSet: 'apps',
  DaemonSet: 'apps',
  ReplicaSet: 'apps',
  Job: 'batch',
  CronJob: 'batch',
  Pod: '',
};

/** Workload kinds whose readiness the table shows, with their resource names. */
export const TRACKED: Record<string, string> = {
  Deployment: 'deployments',
  StatefulSet: 'statefulsets',
  DaemonSet: 'daemonsets',
};
export type TrackedKind = 'Deployment' | 'StatefulSet' | 'DaemonSet';
export const TRACKED_KINDS = Object.keys(TRACKED) as TrackedKind[];

export const isWorkload = (o: ObjectRef) => WORKLOAD_GROUPS[o.kind] === o.group;
export const isTracked = (o: ObjectRef) => isWorkload(o) && o.kind in TRACKED;

/** The namespace the release installs into. */
export const targetNamespace = (r: ReleaseJson) =>
  r.spec?.targetNamespace || r.metadata.namespace || '';

export type StatusKind = 'healthy' | 'progressing' | 'failed' | 'suspended' | 'unknown';

export interface Status {
  kind: StatusKind;
  reason?: string;
  message?: string;
}

const WAITING = ['Progressing', 'DependencyNotReady', 'ProgressingWithRetry'];

/** The release controller's view: was the release applied? */
export function statusOf(r: ReleaseJson): Status {
  if (r.spec?.suspend) return { kind: 'suspended', message: 'Reconciliation is suspended' };
  const conds = r.status?.conditions || [];
  const ready = conds.find(c => c.type === 'Ready');
  const info = { reason: ready?.reason, message: ready?.message };
  if (conds.some(c => c.type === 'Stalled' && c.status === 'True'))
    return { kind: 'failed', ...info };
  if (conds.some(c => c.type === 'Reconciling' && c.status === 'True'))
    return { kind: 'progressing', ...info };
  if (!ready) return { kind: 'unknown' };
  if (ready.status === 'True') return { kind: 'healthy', ...info };
  if (ready.status === 'Unknown' || WAITING.includes(ready.reason || ''))
    return { kind: 'progressing', ...info };
  return { kind: 'failed', ...info };
}

export interface Facts {
  chart?: string;
  version?: string;
  appVersion?: string;
  /** The version the current one replaced. */
  previous?: string;
  previousApp?: string;
  deployedAt?: string;
  /** install, upgrade, rollback… and "failed" when the last action failed. */
  action?: string;
  history: Snapshot[];
}

const baseName = (s: string) => s.replace(/\/+$/, '').split('/').pop() || s;

function actionOf(h: Snapshot, older: number): string {
  const a = h.action || (h.status === 'failed' ? '' : older ? 'upgrade' : 'install');
  return h.status === 'failed' ? `${a ? `${a} ` : ''}failed`.trim() : a;
}

export function factsOf(r: ReleaseJson): Facts {
  const history = Array.isArray(r.status?.history) ? r.status!.history! : [];
  const now = history[0];
  const older = history.slice(1);
  const prev = now
    ? older.find(h => h.chartVersion !== now.chartVersion || h.appVersion !== now.appVersion)
    : undefined;
  const chartSpec = r.spec?.chart?.spec?.chart;
  return {
    chart:
      now?.chartName ||
      (chartSpec ? baseName(chartSpec) : undefined) ||
      r.spec?.chartRef?.name ||
      undefined,
    version: now?.chartVersion || r.status?.lastAttemptedRevision || r.status?.lastAppliedRevision,
    appVersion: now?.appVersion,
    previous: prev?.chartVersion,
    previousApp: prev?.appVersion,
    deployedAt: now?.lastDeployed || now?.firstDeployed,
    action: now ? actionOf(now, older.length) : undefined,
    history,
  };
}

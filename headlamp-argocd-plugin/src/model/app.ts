/**
 * Pure helpers for Argo CD Applications: status, sources, destinations, filtering and the patches
 * that drive the application controller. No Headlamp imports, so everything here is unit tested.
 */
import {
  AppDestination,
  ApplicationJson,
  AppSource,
  HealthStatus,
  HistoryEntry,
  SyncStatus,
} from './types';

export const REFRESH_ANNOTATION = 'argocd.argoproj.io/refresh';
export const IN_CLUSTER = 'https://kubernetes.default.svc';

export const HEALTH_ORDER: HealthStatus[] = [
  'Degraded',
  'Missing',
  'Progressing',
  'Suspended',
  'Unknown',
  'Healthy',
];

export function healthOf(app: ApplicationJson): HealthStatus {
  return app.status?.health?.status || 'Unknown';
}

export function syncOf(app: ApplicationJson): SyncStatus {
  return app.status?.sync?.status || 'Unknown';
}

/** Sources of an application, single- or multi-source. */
export function sourcesOf(spec: ApplicationJson['spec']): AppSource[] {
  if (!spec) return [];
  if (spec.sources && spec.sources.length > 0) return spec.sources;
  return spec.source ? [spec.source] : [];
}

/** "github.com/org/repo" without scheme and ".git". */
export function shortRepo(url?: string): string {
  if (!url) return '-';
  return url
    .replace(/^[a-z+]+:\/\//, '')
    .replace(/^git@([^:]+):/, '$1/')
    .replace(/\.git$/, '')
    .replace(/\/$/, '');
}

/** One line per source: "repo › path @ revision" or "repo › chart:version". */
export function sourceLabel(s: AppSource): string {
  const target = s.chart
    ? `${s.chart}${s.targetRevision ? `:${s.targetRevision}` : ''}`
    : `${s.path || '.'} @ ${s.targetRevision || 'HEAD'}`;
  return s.ref && !s.path && !s.chart
    ? `${shortRepo(s.repoURL)} (ref: ${s.ref})`
    : `${shortRepo(s.repoURL)} › ${target}`;
}

export function destinationLabel(d?: AppDestination): string {
  if (!d) return '-';
  const cluster = d.name || (d.server === IN_CLUSTER ? 'in-cluster' : d.server) || '?';
  return `${cluster} / ${d.namespace || '-'}`;
}

/**
 * True when the application deploys into the cluster Headlamp is showing, so its live objects
 * can be read here and the tree can go down to the pods.
 */
export function deploysHere(d?: AppDestination): boolean {
  if (!d) return false;
  if (d.server) return d.server.replace(/\/$/, '') === IN_CLUSTER;
  return d.name === 'in-cluster';
}

export function isAutoSync(app: ApplicationJson): boolean {
  return !!app.spec?.syncPolicy?.automated;
}

export function isOperationRunning(app: ApplicationJson): boolean {
  const phase = app.status?.operationState?.phase;
  return !!app.operation || phase === 'Running' || phase === 'Terminating';
}

/** "abc1234" for commit SHAs, unchanged for tags, branches and chart versions. */
export function shortRevision(rev?: string): string {
  if (!rev) return '-';
  return /^[0-9a-f]{40}$/.test(rev) ? rev.slice(0, 7) : rev;
}

/** Browser URL of a commit for the common Git hosts; undefined when unknown. */
export function commitURL(
  repoURL: string | undefined,
  rev: string | undefined
): string | undefined {
  if (!repoURL || !rev || !/^[0-9a-f]{7,40}$/.test(rev)) return undefined;
  const https = repoURL.replace(/^git@([^:]+):/, 'https://$1/').replace(/\.git$/, '');
  if (!/^https:\/\//.test(https)) return undefined;
  if (/github\.com|gitea|codeberg/.test(https)) return `${https}/commit/${rev}`;
  if (/gitlab/.test(https)) return `${https}/-/commit/${rev}`;
  if (/bitbucket\.org/.test(https)) return `${https}/commits/${rev}`;
  return undefined;
}

export function historyRevision(h: HistoryEntry): string {
  return h.revision || (h.revisions || []).join(', ');
}

// ----- Counting and filtering -----

export interface AppCounts {
  total: number;
  health: Record<HealthStatus, number>;
  sync: Record<SyncStatus, number>;
}

export function countApps(apps: ApplicationJson[]): AppCounts {
  const health = Object.fromEntries(HEALTH_ORDER.map(h => [h, 0])) as Record<HealthStatus, number>;
  const sync: Record<SyncStatus, number> = { Synced: 0, OutOfSync: 0, Unknown: 0 };
  for (const app of apps) {
    health[healthOf(app)] = (health[healthOf(app)] || 0) + 1;
    sync[syncOf(app)] = (sync[syncOf(app)] || 0) + 1;
  }
  return { total: apps.length, health, sync };
}

/** Cluster an application deploys to, as people name it ("in-cluster", "prod", or the URL). */
export function clusterOf(app: ApplicationJson): string {
  const d = app.spec?.destination;
  if (!d) return '?';
  if (d.name) return d.name;
  return d.server && d.server.replace(/\/$/, '') === IN_CLUSTER ? 'in-cluster' : d.server || '?';
}

/** The last sync operation failed or errored. */
export function syncFailed(app: ApplicationJson): boolean {
  const phase = app.status?.operationState?.phase;
  return phase === 'Failed' || phase === 'Error';
}

export type AppState = 'syncFailed' | 'syncing';

export interface AppFilter {
  search?: string;
  health?: HealthStatus[];
  sync?: SyncStatus[];
  project?: string[];
  cluster?: string[];
  namespace?: string[];
  state?: AppState[];
}

export function matchesFilter(app: ApplicationJson, f: AppFilter): boolean {
  if (f.health?.length && !f.health.includes(healthOf(app))) return false;
  if (f.sync?.length && !f.sync.includes(syncOf(app))) return false;
  if (f.project?.length && !f.project.includes(app.spec?.project || 'default')) return false;
  if (f.cluster?.length && !f.cluster.includes(clusterOf(app))) return false;
  if (f.namespace?.length && !f.namespace.includes(app.spec?.destination?.namespace || ''))
    return false;
  if (f.state?.length) {
    const states: AppState[] = [];
    if (syncFailed(app)) states.push('syncFailed');
    if (isOperationRunning(app)) states.push('syncing');
    if (!f.state.some(s => states.includes(s))) return false;
  }
  const q = f.search?.trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    app.metadata.name,
    app.metadata.namespace,
    app.spec?.project,
    app.spec?.destination?.namespace,
    destinationLabel(app.spec?.destination),
    ...sourcesOf(app.spec).map(sourceLabel),
    ...Object.entries(app.metadata.labels || {}).map(([k, v]) => `${k}=${v}`),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return q.split(/\s+/).every(term => haystack.includes(term));
}

const FILTER_KEYS = ['health', 'sync', 'project', 'cluster', 'namespace', 'state'] as const;

/** Filter → URL query string ("?health=Degraded,Missing&q=web"), so filtered views can be shared. */
export function filterToQuery(f: AppFilter): string {
  const p = new URLSearchParams();
  // Untrimmed: the search box writes here on every keystroke, spaces included.
  if (f.search?.trim()) p.set('q', f.search);
  for (const k of FILTER_KEYS) {
    const v = f[k];
    if (v?.length) p.set(k, v.join(','));
  }
  const q = p.toString();
  return q ? `?${q}` : '';
}

export function queryToFilter(search: string): AppFilter {
  const p = new URLSearchParams(search);
  const f: AppFilter = {};
  if (p.get('q')) f.search = p.get('q')!;
  for (const k of FILTER_KEYS) {
    const v = p.get(k);
    if (v) (f as Record<string, string[]>)[k] = v.split(',').filter(Boolean);
  }
  return f;
}

/** Distinct values with counts, most used first, for filter menus. */
export function facet(apps: ApplicationJson[], key: (a: ApplicationJson) => string) {
  const counts = new Map<string, number>();
  for (const a of apps) counts.set(key(a), (counts.get(key(a)) || 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([value, count]) => ({ value, count }));
}

/** Most urgent first: health, then out-of-sync, then name. */
export function compareApps(a: ApplicationJson, b: ApplicationJson): number {
  return (
    HEALTH_ORDER.indexOf(healthOf(a)) - HEALTH_ORDER.indexOf(healthOf(b)) ||
    Number(syncOf(b) === 'OutOfSync') - Number(syncOf(a) === 'OutOfSync') ||
    a.metadata.name.localeCompare(b.metadata.name)
  );
}

/** Applications generated by an ApplicationSet (owner reference). */
export function appsOwnedBy(apps: ApplicationJson[], appSetName: string, namespace?: string) {
  return apps.filter(
    a =>
      (!namespace || a.metadata.namespace === namespace) &&
      (a.metadata.ownerReferences || []).some(
        o => o.kind === 'ApplicationSet' && o.name === appSetName
      )
  );
}

export function owningAppSet(app: ApplicationJson): string | undefined {
  return (app.metadata.ownerReferences || []).find(o => o.kind === 'ApplicationSet')?.name;
}

// ----- Patches (JSON merge patch) -----

/** Asks the controller to re-read the source (normal) or also drop its manifest cache (hard). */
export function refreshPatch(type: 'normal' | 'hard') {
  return { metadata: { annotations: { [REFRESH_ANNOTATION]: type } } };
}

export interface SyncOptions {
  revision?: string;
  prune?: boolean;
  dryRun?: boolean;
  force?: boolean;
  applyOnly?: boolean;
  /** Only these resources (partial sync); empty syncs everything. */
  resources?: Array<{ group?: string; kind?: string; name?: string; namespace?: string }>;
  username?: string;
}

/**
 * Starts a sync by writing the `operation` field, as `argocd app sync` does through the API.
 * The application controller runs it and clears the field when it finishes.
 */
export function syncPatch(o: SyncOptions) {
  const sync: Record<string, unknown> = {};
  if (o.revision) sync.revision = o.revision;
  if (o.prune) sync.prune = true;
  if (o.dryRun) sync.dryRun = true;
  if (o.force || o.applyOnly) {
    sync.syncStrategy = o.applyOnly ? { apply: { force: !!o.force } } : { hook: { force: true } };
  }
  if (o.resources?.length) {
    sync.resources = o.resources.map(r => ({
      group: r.group || '',
      kind: r.kind,
      name: r.name,
      ...(r.namespace ? { namespace: r.namespace } : {}),
    }));
  }
  return {
    operation: {
      initiatedBy: { username: o.username || 'headlamp' },
      sync,
    },
  };
}

/** Turns automated sync on (keeping prune / self-heal choices) or off. */
export function autoSyncPatch(on: boolean, opts: { prune?: boolean; selfHeal?: boolean } = {}) {
  return {
    spec: {
      syncPolicy: {
        automated: on ? { prune: !!opts.prune, selfHeal: !!opts.selfHeal } : null,
      },
    },
  };
}

/** Asks the controller to stop the running operation (what `argocd app terminate-op` does). */
export function terminatePatch() {
  return { status: { operationState: { phase: 'Terminating' as const } } };
}

/**
 * Sync patch that repeats the last operation (same revision, prune, resources, strategy),
 * like the Argo CD UI's "Retry". Undefined when there is no previous sync to repeat.
 */
export function retryPatch(app: ApplicationJson, username?: string) {
  const last = app.status?.operationState?.operation as
    | { sync?: Record<string, unknown> }
    | undefined;
  if (!last?.sync) return undefined;
  return { operation: { initiatedBy: { username: username || 'headlamp' }, sync: last.sync } };
}

export const RESOURCES_FINALIZER = 'resources-finalizer.argocd.argoproj.io';

/**
 * Finalizers to set before deleting: with `cascade` Argo CD deletes the deployed resources
 * first (foreground), without it only the Application object goes away.
 */
export function deletionFinalizers(current: string[] | undefined, cascade: boolean): string[] {
  const others = (current || []).filter(f => !f.startsWith(RESOURCES_FINALIZER));
  return cascade ? [...others, RESOURCES_FINALIZER] : others;
}

// ----- Creating -----

export interface NewAppInput {
  name: string;
  namespace: string;
  project: string;
  repoURL: string;
  revision: string;
  path?: string;
  chart?: string;
  destServer: string;
  destNamespace: string;
  autoSync: boolean;
  prune: boolean;
  selfHeal: boolean;
  createNamespace: boolean;
  /** Add the resources finalizer, so deleting the app also deletes what it deployed. */
  cascadeDelete?: boolean;
}

export function buildApplication(
  i: NewAppInput
): ApplicationJson & { apiVersion: string; kind: string } {
  const source: AppSource = {
    repoURL: i.repoURL.trim(),
    targetRevision: i.revision.trim() || 'HEAD',
  };
  if (i.chart?.trim()) source.chart = i.chart.trim();
  else source.path = i.path?.trim() || '.';
  const syncOptions = i.createNamespace ? ['CreateNamespace=true'] : undefined;
  return {
    apiVersion: 'argoproj.io/v1alpha1',
    kind: 'Application',
    metadata: {
      name: i.name.trim(),
      namespace: i.namespace,
      ...(i.cascadeDelete ? { finalizers: [RESOURCES_FINALIZER] } : {}),
    },
    spec: {
      project: i.project || 'default',
      source,
      destination: { server: i.destServer.trim() || IN_CLUSTER, namespace: i.destNamespace.trim() },
      ...(i.autoSync || syncOptions
        ? {
            syncPolicy: {
              ...(i.autoSync ? { automated: { prune: i.prune, selfHeal: i.selfHeal } } : {}),
              ...(syncOptions ? { syncOptions } : {}),
            },
          }
        : {}),
    },
  };
}

/** Validation messages for the new-application form; empty when valid. */
export function validateNewApp(i: NewAppInput): string[] {
  const errors: string[] = [];
  const dns = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;
  if (!i.name.trim()) errors.push('Name is required.');
  else if (!dns.test(i.name.trim()) || i.name.length > 253)
    errors.push('Name must be lowercase letters, digits, "-" or ".".');
  if (!i.repoURL.trim()) errors.push('Repository URL is required.');
  if (i.destNamespace.trim() && !/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(i.destNamespace.trim()))
    errors.push('Destination namespace is not a valid namespace name.');
  return errors;
}

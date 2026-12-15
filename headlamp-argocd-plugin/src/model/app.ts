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
    .replace(/\/+$/, '')
    .replace(/\.git$/, '');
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

// Commit and compare links live with the other Git links; re-exported for existing callers.
export { commitURL, compareURL } from './git';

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
  /** "on" / "off": automated sync enabled or not. */
  autoSync?: string[];
  /** ["yes"]: only the applications marked as favourite. */
  favorite?: string[];
}

/** Key of an application in the favourites list. */
export const appKey = (app: ApplicationJson) =>
  `${app.metadata.namespace || ''}/${app.metadata.name}`;

export function matchesFilter(
  app: ApplicationJson,
  f: AppFilter,
  favorites?: Set<string>
): boolean {
  if (f.favorite?.length && !favorites?.has(appKey(app))) return false;
  if (f.autoSync?.length && !f.autoSync.includes(isAutoSync(app) ? 'on' : 'off')) return false;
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
  const { text, words } = searchIndex(app);
  return q.split(/\s+/).every(term => text.includes(term) || words.has(term));
}

/**
 * What a search looks at, built once per application object: its name, namespace, project,
 * destination, sources and labels, plus what the list shows (images) and what it tracks (the
 * names of its resources, so "worker" finds the app that deploys a worker). The status words
 * (healthy, degraded, synced, outofsync …) match whole, since "sync" would otherwise match
 * every application.
 */
const SEARCH_INDEX = new WeakMap<ApplicationJson, { text: string; words: Set<string> }>();

function searchIndex(app: ApplicationJson): { text: string; words: Set<string> } {
  let hit = SEARCH_INDEX.get(app);
  if (!hit) {
    hit = {
      text: [
        app.metadata.name,
        app.metadata.namespace,
        app.spec?.project,
        app.spec?.destination?.namespace,
        destinationLabel(app.spec?.destination),
        ...sourcesOf(app.spec).map(sourceLabel),
        ...Object.entries(app.metadata.labels || {}).map(([k, v]) => `${k}=${v}`),
        ...(app.status?.summary?.images || []),
        ...(app.status?.resources || []).map(r => r.name),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase(),
      words: new Set([healthOf(app).toLowerCase(), syncOf(app).toLowerCase()]),
    };
    SEARCH_INDEX.set(app, hit);
  }
  return hit;
}

const FILTER_KEYS = [
  'health',
  'sync',
  'project',
  'cluster',
  'namespace',
  'state',
  'autoSync',
  'favorite',
] as const;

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
export function facet<T>(apps: T[], key: (a: T) => string) {
  const counts = new Map<string, number>();
  for (const a of apps) counts.set(key(a), (counts.get(key(a)) || 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([value, count]) => ({ value, count }));
}

export type AppSort = 'urgency' | 'name' | 'lastSync' | 'created';

export const SORT_LABEL: Record<AppSort, string> = {
  urgency: 'Most urgent first',
  name: 'Name',
  lastSync: 'Last synced first',
  created: 'Newest first',
};

const lastSyncOf = (a: ApplicationJson) =>
  a.status?.operationState?.finishedAt || a.status?.operationState?.startedAt || '';

/** Comparator for a sort order; ties fall back to the name. */
export function compareBy(sort: AppSort) {
  return (a: ApplicationJson, b: ApplicationJson): number => {
    const byName = a.metadata.name.localeCompare(b.metadata.name);
    if (sort === 'name') return byName;
    if (sort === 'lastSync') return lastSyncOf(b).localeCompare(lastSyncOf(a)) || byName;
    if (sort === 'created')
      return (
        (b.metadata.creationTimestamp || '').localeCompare(a.metadata.creationTimestamp || '') ||
        byName
      );
    return compareApps(a, b);
  };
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
  /** Multi-source apps: one revision per source, in order. */
  revisions?: string[];
  /** Sync these sources instead of the spec's (rollback to a history entry). */
  source?: AppSource;
  sources?: AppSource[];
  prune?: boolean;
  dryRun?: boolean;
  force?: boolean;
  applyOnly?: boolean;
  /** Only these resources (partial sync); empty syncs everything. */
  resources?: Array<{ group?: string; kind?: string; name?: string; namespace?: string }>;
  /**
   * The application's spec.syncPolicy.syncOptions. The controller reads CreateNamespace,
   * ServerSideApply, Replace, … from the operation only, so argocd-server copies them in too.
   */
  syncOptions?: string[];
  username?: string;
}

/**
 * Starts a sync by writing the `operation` field, as `argocd app sync` does through the API.
 * The application controller runs it and clears the field when it finishes.
 */
export function syncPatch(o: SyncOptions) {
  const sync: Record<string, unknown> = {};
  if (o.revision) sync.revision = o.revision;
  if (o.revisions?.length) sync.revisions = o.revisions;
  if (o.source) sync.source = o.source;
  if (o.sources?.length) sync.sources = o.sources;
  if (o.prune) sync.prune = true;
  if (o.syncOptions?.length) sync.syncOptions = o.syncOptions;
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
  /** Destination by Argo CD cluster name instead of server URL. */
  destName?: string;
  /** Sync options beyond CreateNamespace, as Argo CD names them. */
  serverSideApply?: boolean;
  pruneLast?: boolean;
  replace?: boolean;
  applyOutOfSyncOnly?: boolean;
  respectIgnoreDifferences?: boolean;
  skipSchemaValidation?: boolean;
  prunePropagationPolicy?: '' | 'foreground' | 'background' | 'orphan';
  /** Retry failed syncs this many times (0 or empty: no retry). */
  retryLimit?: number;
  /** Helm: value files, "name=value" parameters and release name. */
  helmValueFiles?: string[];
  helmParameters?: string[];
  helmReleaseName?: string;
  /** Kustomize: name prefix and image overrides ("nginx=nginx:1.27"). */
  kustomizeNamePrefix?: string;
  kustomizeImages?: string[];
  /** Plain directory: include sub-directories. */
  directoryRecurse?: boolean;
}

/** The syncOptions list for the chosen options, in Argo CD's spelling. */
export function syncOptionsOf(i: NewAppInput): string[] {
  const o: string[] = [];
  if (i.createNamespace) o.push('CreateNamespace=true');
  if (i.serverSideApply) o.push('ServerSideApply=true');
  if (i.pruneLast) o.push('PruneLast=true');
  if (i.replace) o.push('Replace=true');
  if (i.applyOutOfSyncOnly) o.push('ApplyOutOfSyncOnly=true');
  if (i.respectIgnoreDifferences) o.push('RespectIgnoreDifferences=true');
  if (i.skipSchemaValidation) o.push('Validate=false');
  if (i.prunePropagationPolicy) o.push(`PrunePropagationPolicy=${i.prunePropagationPolicy}`);
  return o;
}

const clean = (xs?: string[]) => (xs || []).map(x => x.trim()).filter(Boolean);

export function buildApplication(
  i: NewAppInput
): ApplicationJson & { apiVersion: string; kind: string } {
  const source: AppSource = {
    repoURL: i.repoURL.trim(),
    targetRevision: i.revision.trim() || 'HEAD',
  };
  if (i.chart?.trim()) source.chart = i.chart.trim();
  else source.path = i.path?.trim() || '.';
  const valueFiles = clean(i.helmValueFiles);
  const parameters = clean(i.helmParameters)
    .filter(p => p.includes('='))
    .map(p => ({ name: p.slice(0, p.indexOf('=')).trim(), value: p.slice(p.indexOf('=') + 1) }));
  if (valueFiles.length || parameters.length || i.helmReleaseName?.trim()) {
    source.helm = {
      ...(i.helmReleaseName?.trim() ? { releaseName: i.helmReleaseName.trim() } : {}),
      ...(valueFiles.length ? { valueFiles } : {}),
      ...(parameters.length ? { parameters } : {}),
    };
  }
  const images = clean(i.kustomizeImages);
  if (!source.chart && (i.kustomizeNamePrefix?.trim() || images.length)) {
    source.kustomize = {
      ...(i.kustomizeNamePrefix?.trim() ? { namePrefix: i.kustomizeNamePrefix.trim() } : {}),
      ...(images.length ? { images } : {}),
    };
  }
  if (!source.chart && i.directoryRecurse) source.directory = { recurse: true };
  const opts = syncOptionsOf(i);
  const syncOptions = opts.length ? opts : undefined;
  const retry =
    i.retryLimit && i.retryLimit > 0
      ? { limit: i.retryLimit, backoff: { duration: '5s', factor: 2, maxDuration: '3m' } }
      : undefined;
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
      destination: {
        ...(i.destName?.trim()
          ? { name: i.destName.trim() }
          : { server: i.destServer.trim() || IN_CLUSTER }),
        namespace: i.destNamespace.trim(),
      },
      ...(i.autoSync || syncOptions || retry
        ? {
            syncPolicy: {
              ...(i.autoSync ? { automated: { prune: i.prune, selfHeal: i.selfHeal } } : {}),
              ...(syncOptions ? { syncOptions } : {}),
              ...(retry ? { retry } : {}),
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

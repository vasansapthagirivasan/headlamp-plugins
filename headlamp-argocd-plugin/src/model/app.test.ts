import { describe, expect, it } from 'vitest';
import {
  appKey,
  autoSyncPatch,
  buildApplication,
  clusterOf,
  commitURL,
  compareApps,
  compareBy,
  countApps,
  deletionFinalizers,
  deploysHere,
  facet,
  filterToQuery,
  matchesFilter,
  NewAppInput,
  queryToFilter,
  retryPatch,
  shortRepo,
  shortRevision,
  sourceLabel,
  sourcesOf,
  syncPatch,
  validateNewApp,
} from './app';
import { ApplicationJson } from './types';

const app = (
  name: string,
  health?: string,
  sync?: string,
  extra: Partial<ApplicationJson> = {}
): ApplicationJson =>
  ({
    metadata: { name, namespace: 'argocd' },
    spec: {
      project: 'default',
      source: { repoURL: 'https://github.com/org/repo.git', path: 'apps/web' },
      destination: { server: 'https://kubernetes.default.svc', namespace: 'web' },
    },
    status: { health: { status: health }, sync: { status: sync } },
    ...extra,
  } as ApplicationJson);

describe('sources and labels', () => {
  it('shortens repository URLs', () => {
    expect(shortRepo('https://github.com/org/repo.git')).toBe('github.com/org/repo');
    expect(shortRepo('git@github.com:org/repo.git')).toBe('github.com/org/repo');
    expect(shortRepo('https://github.com/org/repo.git/')).toBe('github.com/org/repo');
    expect(shortRepo(undefined)).toBe('-');
  });
  it('labels git and helm sources', () => {
    expect(sourceLabel({ repoURL: 'https://x.io/r.git', path: 'p', targetRevision: 'main' })).toBe(
      'x.io/r › p @ main'
    );
    expect(
      sourceLabel({ repoURL: 'https://charts.io', chart: 'nginx', targetRevision: '1.2.3' })
    ).toBe('charts.io › nginx:1.2.3');
  });
  it('prefers spec.sources over spec.source', () => {
    expect(
      sourcesOf({ source: { path: 'a' }, sources: [{ path: 'b' }, { path: 'c' }] })
    ).toHaveLength(2);
    expect(sourcesOf({ source: { path: 'a' } })).toHaveLength(1);
    expect(sourcesOf(undefined)).toEqual([]);
  });
});

describe('deploysHere', () => {
  it('recognises the in-cluster destination', () => {
    expect(deploysHere({ server: 'https://kubernetes.default.svc' })).toBe(true);
    expect(deploysHere({ server: 'https://kubernetes.default.svc/' })).toBe(true);
    expect(deploysHere({ name: 'in-cluster' })).toBe(true);
    expect(deploysHere({ server: 'https://1.2.3.4:6443' })).toBe(false);
    expect(deploysHere(undefined)).toBe(false);
  });
});

describe('revisions', () => {
  const sha = 'a'.repeat(40);
  it('shortens SHAs only', () => {
    expect(shortRevision(sha)).toBe('aaaaaaa');
    expect(shortRevision('v1.0.0')).toBe('v1.0.0');
  });
  it('builds commit links for known hosts', () => {
    expect(commitURL('https://github.com/o/r.git', sha)).toBe(
      `https://github.com/o/r/commit/${sha}`
    );
    expect(commitURL('git@gitlab.com:o/r.git', sha)).toBe(`https://gitlab.com/o/r/-/commit/${sha}`);
    expect(commitURL('https://example.com/o/r', sha)).toBeUndefined();
    expect(commitURL('https://github.com/o/r', 'main')).toBeUndefined();
  });
});

describe('counting, filtering and ordering', () => {
  const apps = [
    app('billing', 'Healthy', 'Synced'),
    app('a', 'Degraded', 'OutOfSync'),
    app('c', undefined, undefined),
  ];
  it('counts by health and sync', () => {
    const c = countApps(apps);
    expect(c.total).toBe(3);
    expect(c.health.Healthy).toBe(1);
    expect(c.health.Degraded).toBe(1);
    expect(c.health.Unknown).toBe(1);
    expect(c.sync.OutOfSync).toBe(1);
  });
  it('filters by status and free text', () => {
    expect(
      apps.filter(a => matchesFilter(a, { health: ['Degraded'] })).map(a => a.metadata.name)
    ).toEqual(['a']);
    expect(
      apps.filter(a => matchesFilter(a, { search: 'apps/web BILLING' })).map(a => a.metadata.name)
    ).toEqual(['billing']);
    expect(apps.filter(a => matchesFilter(a, { project: ['other'] }))).toEqual([]);
  });
  it('puts the most urgent first', () => {
    expect([...apps].sort(compareApps).map(a => a.metadata.name)).toEqual(['a', 'c', 'billing']);
  });
});

describe('patches', () => {
  it('builds a sync operation', () => {
    expect(syncPatch({ prune: true, revision: 'main' })).toEqual({
      operation: { initiatedBy: { username: 'headlamp' }, sync: { prune: true, revision: 'main' } },
    });
    expect(
      syncPatch({
        resources: [{ kind: 'Deployment', name: 'web', namespace: 'ns', group: 'apps' }],
      }).operation.sync
    ).toEqual({ resources: [{ group: 'apps', kind: 'Deployment', name: 'web', namespace: 'ns' }] });
    expect(syncPatch({ force: true }).operation.sync).toEqual({
      syncStrategy: { hook: { force: true } },
    });
  });
  it('switches automated sync with a merge-patch null', () => {
    expect(autoSyncPatch(false)).toEqual({ spec: { syncPolicy: { automated: null } } });
    expect(autoSyncPatch(true, { prune: true })).toEqual({
      spec: { syncPolicy: { automated: { prune: true, selfHeal: false } } },
    });
  });
});

describe('new application', () => {
  const input: NewAppInput = {
    name: 'guestbook',
    namespace: 'argocd',
    project: 'default',
    repoURL: 'https://github.com/argoproj/argocd-example-apps.git',
    revision: '',
    path: 'guestbook',
    destServer: '',
    destNamespace: 'guestbook',
    autoSync: true,
    prune: true,
    selfHeal: false,
    createNamespace: true,
  };
  it('builds the manifest', () => {
    const a = buildApplication(input);
    expect(a.spec?.source).toEqual({
      repoURL: input.repoURL,
      targetRevision: 'HEAD',
      path: 'guestbook',
    });
    expect(a.spec?.destination?.server).toBe('https://kubernetes.default.svc');
    expect(a.spec?.syncPolicy).toEqual({
      automated: { prune: true, selfHeal: false },
      syncOptions: ['CreateNamespace=true'],
    });
  });
  it('adds the resources finalizer on request', () => {
    expect(buildApplication({ ...input, cascadeDelete: true }).metadata.finalizers).toEqual([
      'resources-finalizer.argocd.argoproj.io',
    ]);
    expect(buildApplication(input).metadata.finalizers).toBeUndefined();
  });
  it('validates', () => {
    expect(validateNewApp(input)).toEqual([]);
    expect(validateNewApp({ ...input, name: 'Bad_Name', repoURL: '' })).toHaveLength(2);
  });
});

describe('filters in the URL', () => {
  it('round-trips through the query string', () => {
    const f = {
      search: 'web',
      health: ['Degraded' as const],
      cluster: ['in-cluster'],
      state: ['syncFailed' as const],
    };
    const q = filterToQuery(f);
    expect(q).toBe('?q=web&health=Degraded&cluster=in-cluster&state=syncFailed');
    expect(queryToFilter(q)).toEqual(f);
    expect(filterToQuery({})).toBe('');
  });
  it('searches images, resource names and status words', () => {
    const a = app('shop', 'Degraded', 'OutOfSync', {
      status: {
        health: { status: 'Degraded' },
        sync: { status: 'OutOfSync' },
        summary: { images: ['registry.example/team/web-cache:1.4.0'] },
        resources: [{ kind: 'Deployment', name: 'shop-worker-deployment' }],
      },
    });
    const search = (q: string) => matchesFilter(a, { search: q });
    expect(search('web-cache')).toBe(true);
    expect(search('shop worker')).toBe(true);
    expect(search('DEGRADED')).toBe(true);
    expect(search('outofsync')).toBe(true);
    // A status word matches whole: "sync" is not every application.
    expect(search('sync')).toBe(false);
    expect(search('worker billing')).toBe(false);
  });
  it('filters by cluster, namespace and state', () => {
    const failed = app('f', 'Healthy', 'Synced', {
      spec: { destination: { name: 'prod', namespace: 'web' } },
      status: { operationState: { phase: 'Failed' } },
    });
    expect(clusterOf(failed)).toBe('prod');
    expect(clusterOf(app('x'))).toBe('in-cluster');
    expect(
      matchesFilter(failed, { cluster: ['prod'], namespace: ['web'], state: ['syncFailed'] })
    ).toBe(true);
    expect(matchesFilter(failed, { state: ['syncing'] })).toBe(false);
    expect(facet([failed, app('a'), app('b')], clusterOf)).toEqual([
      { value: 'in-cluster', count: 2 },
      { value: 'prod', count: 1 },
    ]);
  });
});

describe('retry and delete', () => {
  it('repeats the last sync operation', () => {
    const a = app('a', 'Healthy', 'Synced', {
      status: {
        operationState: { phase: 'Failed', operation: { sync: { revision: 'abc', prune: true } } },
      },
    });
    expect(retryPatch(a)).toEqual({
      operation: { initiatedBy: { username: 'headlamp' }, sync: { revision: 'abc', prune: true } },
    });
    expect(retryPatch(app('b'))).toBeUndefined();
  });
  it('sets the resources finalizer for cascading deletes only', () => {
    expect(deletionFinalizers(['other'], true)).toEqual([
      'other',
      'resources-finalizer.argocd.argoproj.io',
    ]);
    expect(
      deletionFinalizers(['resources-finalizer.argocd.argoproj.io/background', 'other'], false)
    ).toEqual(['other']);
    expect(deletionFinalizers(undefined, true)).toEqual(['resources-finalizer.argocd.argoproj.io']);
  });
});

describe('list filters, sorting and rollback sync', () => {
  const mk = (name: string, created: string, extra: Partial<ApplicationJson> = {}) =>
    ({
      metadata: { name, namespace: 'argocd', creationTimestamp: created },
      ...extra,
    } as ApplicationJson);
  const auto = mk('auto', '2026-01-01T00:00:00Z', { spec: { syncPolicy: { automated: {} } } });
  const manual = mk('manual-app', '2026-01-05T00:00:00Z', {
    status: { operationState: { phase: 'Succeeded', finishedAt: '2026-02-01T00:00:00Z' } },
  });

  it('filters by auto-sync and favourites', () => {
    expect(matchesFilter(auto, { autoSync: ['on'] })).toBe(true);
    expect(matchesFilter(manual, { autoSync: ['on'] })).toBe(false);
    expect(matchesFilter(manual, { autoSync: ['off'] })).toBe(true);
    const fav = new Set([appKey(auto)]);
    expect(matchesFilter(auto, { favorite: ['yes'] }, fav)).toBe(true);
    expect(matchesFilter(manual, { favorite: ['yes'] }, fav)).toBe(false);
    expect(queryToFilter(filterToQuery({ autoSync: ['off'], favorite: ['yes'] }))).toEqual({
      autoSync: ['off'],
      favorite: ['yes'],
    });
  });

  it('sorts by name, last sync and creation', () => {
    const list = [manual, auto];
    expect([...list].sort(compareBy('name')).map(a => a.metadata.name)).toEqual([
      'auto',
      'manual-app',
    ]);
    expect([...list].sort(compareBy('lastSync'))[0]).toBe(manual);
    expect([...list].sort(compareBy('created'))[0]).toBe(manual);
  });

  it('syncs to the sources of a history entry', () => {
    const p = syncPatch({
      revisions: ['abc', 'def'],
      sources: [{ repoURL: 'a' }, { repoURL: 'b' }],
    }).operation.sync as Record<string, unknown>;
    expect(p.revisions).toEqual(['abc', 'def']);
    expect(p.sources).toEqual([{ repoURL: 'a' }, { repoURL: 'b' }]);
  });
});

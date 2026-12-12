import { describe, expect, it } from 'vitest';
import {
  autoSyncPatch,
  buildApplication,
  commitURL,
  compareApps,
  countApps,
  deploysHere,
  matchesFilter,
  NewAppInput,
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
  it('validates', () => {
    expect(validateNewApp(input)).toEqual([]);
    expect(validateNewApp({ ...input, name: 'Bad_Name', repoURL: '' })).toHaveLength(2);
  });
});

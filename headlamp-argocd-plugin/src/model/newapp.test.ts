import { describe, expect, it } from 'vitest';
import { buildApplication, IN_CLUSTER, NewAppInput, syncOptionsOf } from './app';
import {
  allowedBy,
  clusterSuggestions,
  destinationAllowed,
  globMatch,
  projectNamespaces,
  repoAllowed,
  repoSuggestions,
  sourceHints,
} from './newapp';
import { ApplicationJson, ApplicationSetJson, AppProjectJson } from './types';

const project = (spec: AppProjectJson['spec']): AppProjectJson => ({
  metadata: { name: 'team', namespace: 'argocd' },
  spec,
});

describe('globs', () => {
  it('matches like Argo CD', () => {
    expect(globMatch('*', 'anything/at/all')).toBe(true);
    expect(globMatch('https://github.com/org/*', 'https://github.com/org/repo')).toBe(true);
    expect(globMatch('https://github.com/org/*', 'https://gitlab.com/org/repo')).toBe(false);
    expect(globMatch('team-?', 'team-a')).toBe(true);
    expect(globMatch('a.b', 'axb')).toBe(false);
  });
  it('lets negations win', () => {
    expect(allowedBy(['*', '!https://evil/*'], 'https://evil/x')).toBe(false);
    expect(allowedBy(['*', '!https://evil/*'], 'https://good/x')).toBe(true);
    expect(allowedBy([], 'x')).toBe(false);
  });
  it('keeps "*" within one path segment when a separator is given', () => {
    expect(globMatch('https://github.com/org/*', 'https://github.com/org/a/b', '/')).toBe(false);
    expect(globMatch('https://github.com/org/**', 'https://github.com/org/a/b', '/')).toBe(true);
    expect(globMatch('*', 'a/b', '/')).toBe(true);
  });
});

describe('repoAllowed', () => {
  it('follows sourceRepos, ignoring a trailing .git', () => {
    const p = project({ sourceRepos: ['https://github.com/org/app'] });
    expect(repoAllowed(p, 'https://github.com/org/app.git')).toBe(true);
    expect(repoAllowed(p, 'https://github.com/org/other')).toBe(false);
    expect(repoAllowed(undefined, 'anything')).toBe(true);
  });
  it('follows Argo CD for case, deny entries and negation-only lists', () => {
    expect(
      repoAllowed(
        project({ sourceRepos: ['https://GitHub.com/Org/App'] }),
        'https://github.com/org/app.git'
      )
    ).toBe(true);
    const deny = project({ sourceRepos: ['*', '!https://github.com/org/secret'] });
    expect(repoAllowed(deny, 'https://github.com/org/secret.git')).toBe(false);
    expect(repoAllowed(deny, 'https://github.com/org/other')).toBe(true);
    expect(
      repoAllowed(
        project({ sourceRepos: ['!https://github.com/org/a'] }),
        'https://github.com/org/b'
      )
    ).toBe(true);
  });
});

describe('destinationAllowed', () => {
  const p = project({
    destinations: [
      { server: IN_CLUSTER, namespace: 'team-*' },
      { name: 'edge', namespace: '*' },
      { server: '*', namespace: '!kube-system' },
    ],
  });
  it('allows matching server or name with a matching namespace', () => {
    expect(destinationAllowed(p, { server: IN_CLUSTER, namespace: 'team-a' })).toBe(true);
    expect(destinationAllowed(p, { name: 'edge', namespace: 'anything' })).toBe(true);
    expect(destinationAllowed(p, { server: 'https://other', namespace: 'web' })).toBe(true);
  });
  it('denies negated namespaces', () => {
    expect(destinationAllowed(p, { server: IN_CLUSTER, namespace: 'kube-system' })).toBe(false);
  });
  it('denies what no entry matches', () => {
    const strict = project({ destinations: [{ server: IN_CLUSTER, namespace: 'team-*' }] });
    expect(destinationAllowed(strict, { server: IN_CLUSTER, namespace: 'web' })).toBe(false);
    expect(destinationAllowed(strict, { name: 'edge', namespace: 'team-a' })).toBe(false);
  });
  it('applies a server deny entry only to destinations given by server', () => {
    const p2 = project({
      destinations: [
        { server: '*', name: '*', namespace: '*' },
        { server: '!https://prod', namespace: '*' },
      ],
    });
    expect(destinationAllowed(p2, { server: 'https://prod', namespace: 'x' })).toBe(false);
    expect(destinationAllowed(p2, { server: 'https://dev', namespace: 'x' })).toBe(true);
    expect(destinationAllowed(p2, { name: 'prod', namespace: 'x' })).toBe(true);
  });
  it('applies name denies only where their namespace matches, and namespace denies to names', () => {
    const p3 = project({
      destinations: [
        { name: '*', namespace: '*' },
        { name: '!prod', namespace: 'kube-system' },
      ],
    });
    expect(destinationAllowed(p3, { name: 'prod', namespace: 'web' })).toBe(true);
    expect(destinationAllowed(p3, { name: 'prod', namespace: 'kube-system' })).toBe(false);
    const p4 = project({ destinations: [{ name: '*', namespace: '!kube-system' }] });
    expect(destinationAllowed(p4, { name: 'edge', namespace: 'kube-system' })).toBe(false);
    expect(destinationAllowed(p4, { name: 'edge', namespace: 'web' })).toBe(true);
  });
});

const app = (name: string, repoURL: string, dest: object, extra: object = {}): ApplicationJson => ({
  metadata: { name, namespace: 'argocd' },
  spec: {
    source: { repoURL, targetRevision: 'main', path: `apps/${name}`, ...extra },
    destination: dest,
  },
});

describe('suggestions', () => {
  const apps = [
    app('web', 'https://github.com/org/app.git', { name: 'edge', namespace: 'web' }),
    app('api', 'https://github.com/org/app', { server: 'https://10.0.0.2:6443', namespace: 'api' }),
    app(
      'db',
      'https://charts.example.com',
      { server: IN_CLUSTER },
      { chart: 'postgres', path: undefined }
    ),
  ];
  const sets: ApplicationSetJson[] = [
    {
      metadata: { name: 'envs' },
      spec: { template: { spec: { source: { repoURL: 'https://github.com/org/{{env}}' } } } },
    },
    {
      metadata: { name: 'tools' },
      spec: { template: { spec: { source: { repoURL: 'https://github.com/org/tools' } } } },
    },
  ];

  it('lists repos from the project, apps and sets, without templates or patterns', () => {
    const p = project({ sourceRepos: ['https://github.com/org/*', 'https://github.com/org/app'] });
    expect(repoSuggestions(p, apps, sets)).toEqual([
      { value: 'https://github.com/org/app', from: 'project team' },
      { value: 'https://github.com/org/app.git', from: 'app web' },
      { value: 'https://github.com/org/tools', from: 'set tools' },
    ]);
    expect(repoSuggestions(undefined, apps, []).map(s => s.value)).toContain(
      'https://charts.example.com'
    );
  });

  it('lists clusters from Argo CD, the project, apps and Headlamp, once each', () => {
    const p = project({ destinations: [{ server: 'https://10.0.0.2:6443/', namespace: '*' }] });
    const list = clusterSuggestions(p, apps, [
      { name: 'hub', server: 'https://10.0.0.1:6443' },
      { name: 'spoke', server: 'https://10.0.0.2:6443' },
    ]);
    expect(list.map(c => c.server || c.name)).toEqual([
      IN_CLUSTER,
      'https://10.0.0.2:6443/',
      'edge',
      'https://10.0.0.1:6443',
    ]);
    expect(list[3]).toEqual({
      server: 'https://10.0.0.1:6443',
      label: 'https://10.0.0.1:6443 (hub)',
      from: 'Headlamp',
    });
  });

  it('lists exact project namespaces for a cluster', () => {
    const p = project({
      destinations: [
        { server: IN_CLUSTER, namespace: 'team-a' },
        { server: IN_CLUSTER, namespace: 'team-*' },
        { name: 'edge', namespace: 'edge-ns' },
      ],
    });
    expect(projectNamespaces(p, { server: IN_CLUSTER })).toEqual(['team-a']);
    expect(projectNamespaces(p, { name: 'edge' })).toEqual(['edge-ns']);
  });

  it('hints revisions, paths and charts used with a repository', () => {
    const h = sourceHints(apps, 'https://github.com/org/app');
    expect(h.revisions).toEqual([{ value: 'main', from: 'app web' }]);
    expect(h.paths.map(p => p.value)).toEqual(['apps/web', 'apps/api']);
    expect(sourceHints(apps, '').paths).toEqual([]);
  });
});

describe('buildApplication options', () => {
  const base: NewAppInput = {
    name: 'web',
    namespace: 'argocd',
    project: 'default',
    repoURL: 'https://github.com/org/app',
    revision: '',
    path: 'chart',
    destServer: IN_CLUSTER,
    destNamespace: 'web',
    autoSync: false,
    prune: false,
    selfHeal: false,
    createNamespace: false,
  };
  it('writes sync options in Argo CD spelling', () => {
    expect(
      syncOptionsOf({
        ...base,
        createNamespace: true,
        serverSideApply: true,
        pruneLast: true,
        replace: true,
        applyOutOfSyncOnly: true,
        respectIgnoreDifferences: true,
        skipSchemaValidation: true,
        prunePropagationPolicy: 'background',
      })
    ).toEqual([
      'CreateNamespace=true',
      'ServerSideApply=true',
      'PruneLast=true',
      'Replace=true',
      'ApplyOutOfSyncOnly=true',
      'RespectIgnoreDifferences=true',
      'Validate=false',
      'PrunePropagationPolicy=background',
    ]);
  });
  it('adds retry, destination name and source parameters', () => {
    const a = buildApplication({
      ...base,
      destName: 'edge',
      retryLimit: 3,
      helmValueFiles: ['values.yaml', ' '],
      helmParameters: ['image.tag=1.2', 'broken'],
      helmReleaseName: 'web',
      kustomizeImages: ['nginx=nginx:1.27'],
      directoryRecurse: true,
    });
    expect(a.spec?.destination).toEqual({ name: 'edge', namespace: 'web' });
    expect(a.spec?.syncPolicy?.retry).toEqual({
      limit: 3,
      backoff: { duration: '5s', factor: 2, maxDuration: '3m' },
    });
    expect(a.spec?.source?.helm).toEqual({
      releaseName: 'web',
      valueFiles: ['values.yaml'],
      parameters: [{ name: 'image.tag', value: '1.2' }],
    });
    expect(a.spec?.source?.kustomize).toEqual({ images: ['nginx=nginx:1.27'] });
    expect(a.spec?.source?.directory).toEqual({ recurse: true });
  });
  it('leaves the spec as before when no option is set', () => {
    const a = buildApplication(base);
    expect(a.spec?.syncPolicy).toBeUndefined();
    expect(a.spec?.source).toEqual({
      repoURL: base.repoURL,
      targetRevision: 'HEAD',
      path: 'chart',
    });
  });
});

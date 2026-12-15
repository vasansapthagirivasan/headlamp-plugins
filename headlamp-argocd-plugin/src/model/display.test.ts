import { describe, expect, it } from 'vitest';
import {
  appChecks,
  appProblems,
  causedBy,
  imageShort,
  lastChange,
  podSummary,
  repoName,
  resultPhase,
  sourceShort,
} from './display';
import { buildTree } from './tree';
import { ApplicationJson } from './types';

describe('short names', () => {
  it('shortens repositories, sources and images', () => {
    expect(repoName('https://git.example.com/a/team/web.git')).toBe('web');
    expect(repoName('git@github.com:org/api.git/')).toBe('api');
    expect(repoName('https://charts.example.com')).toBe('charts.example.com');
    expect(sourceShort({ repoURL: 'https://x/org/web.git', path: 'deploy/prod' })).toBe(
      'web › deploy/prod'
    );
    expect(sourceShort({ repoURL: 'https://charts.example.com', chart: 'postgres' })).toBe(
      'postgres chart'
    );
    expect(sourceShort({ repoURL: 'https://x/org/values', ref: 'values' })).toBe(
      'values (ref: values)'
    );
    expect(imageShort('registry.example.com/team/sub/web:1.2.3')).toBe('web:1.2.3');
    expect(imageShort('busybox')).toBe('busybox');
    expect(imageShort('registry.example.com/mirror/nginx/1.30.3:1.0.1')).toBe('nginx/1.30.3:1.0.1');
    expect(imageShort('r.io/web@sha256:0123456789abcdef0123')).toBe('web@0123456789ab');
  });
});

describe('resultPhase', () => {
  it('drops the placeholder hook phase of ordinary resources', () => {
    expect(resultPhase({ syncPhase: 'Sync', hookPhase: 'Running' })).toBe('Sync');
    expect(resultPhase({})).toBe('-');
  });

  it('keeps the phase of hooks, and of resources that failed', () => {
    expect(resultPhase({ syncPhase: 'PreSync', hookType: 'PreSync', hookPhase: 'Running' })).toBe(
      'PreSync / Running'
    );
    expect(resultPhase({ syncPhase: 'Sync', hookPhase: 'Failed' })).toBe('Sync / Failed');
  });
});

describe('causedBy', () => {
  it('reads the object Argo CD names as the cause', () => {
    expect(causedBy('Caused by apps/Deployment:shop/web-worker')).toEqual({
      kind: 'Deployment',
      name: 'web-worker',
    });
    expect(causedBy('Caused by Pod:ns/p-1')).toEqual({ kind: 'Pod', name: 'p-1' });
  });

  it('leaves any other text alone', () => {
    expect(causedBy('0/1 ready')).toBeUndefined();
    expect(causedBy(undefined)).toBeUndefined();
  });
});

describe('lastChange', () => {
  const base: ApplicationJson = { metadata: { name: 'a' } };
  it('prefers the last sync, then history, then the last comparison', () => {
    expect(
      lastChange({ ...base, status: { operationState: { finishedAt: 't3' }, reconciledAt: 't9' } })
    ).toEqual({ at: 't3', kind: 'sync' });
    expect(
      lastChange({
        ...base,
        status: {
          history: [
            { id: 1, deployedAt: '2026-01-01T00:00:00Z' },
            { id: 2, deployedAt: '2026-01-02T00:00:00Z' },
          ],
        },
      })
    ).toEqual({ at: '2026-01-02T00:00:00Z', kind: 'deploy' });
    expect(lastChange({ ...base, status: { reconciledAt: 't9' } })).toEqual({
      at: 't9',
      kind: 'reconcile',
    });
    expect(lastChange(base)).toBeUndefined();
  });
});

describe('problems and pods', () => {
  const now = Date.parse('2026-01-05T12:00:00Z');
  const app: ApplicationJson = {
    metadata: { name: 'web', namespace: 'argocd' },
    status: {
      resources: [
        { kind: 'Deployment', group: 'apps', name: 'api', namespace: 'shop' },
        { kind: 'Deployment', group: 'apps', name: 'cache', namespace: 'shop' },
      ],
    },
  };
  const rs = (name: string, dep: string) => ({
    metadata: { name, namespace: 'shop', ownerReferences: [{ kind: 'Deployment', name: dep }] },
  });
  const pod = (name: string, rsName: string, status: object) => ({
    metadata: {
      name,
      namespace: 'shop',
      creationTimestamp: '2026-01-01T00:00:00Z',
      ownerReferences: [{ kind: 'ReplicaSet', name: rsName }],
    },
    spec: { containers: [{ name: 'c' }] },
    status,
  });
  const live = {
    jobs: [],
    objects: [],
    replicaSets: [rs('api-1', 'api'), rs('cache-1', 'cache')],
    pods: [
      pod('api-1-a', 'api-1', {
        phase: 'Pending',
        containerStatuses: [
          {
            name: 'c',
            ready: false,
            restartCount: 0,
            state: { waiting: { reason: 'ImagePullBackOff' } },
          },
        ],
      }),
      pod('cache-1-a', 'cache-1', {
        phase: 'Running',
        containerStatuses: [{ name: 'c', ready: true, restartCount: 4, state: { running: {} } }],
      }),
      pod('cache-1-b', 'cache-1', { phase: 'Pending' }),
    ],
  };
  const tree = buildTree(app, live as never);

  it('names the deepest unhealthy objects with their workload', () => {
    const p = appProblems(tree, now);
    expect(p.map(x => `${x.owner?.name}/${x.node.name}: ${x.reason}`)).toEqual([
      'api/api-1-a: ImagePullBackOff',
      'cache/cache-1-b: Pending',
    ]);
  });
  it('counts ready pods and restarts', () => {
    expect(podSummary(tree, now)).toMatchObject({
      total: 3,
      ready: 1,
      restarts: 4,
      looping: false,
    });
  });
});

describe('appChecks', () => {
  const app: ApplicationJson = {
    metadata: { name: 'web' },
    status: {
      resources: [
        { kind: 'Service', name: 'lonely', namespace: 'ns' },
        { kind: 'Ingress', group: 'networking.k8s.io', name: 'in', namespace: 'ns' },
      ],
    },
  };
  const live = {
    pods: [],
    replicaSets: [],
    jobs: [],
    objects: [
      {
        kind: 'Service',
        metadata: { name: 'lonely', namespace: 'ns' },
        spec: { selector: { app: 'x' } },
      },
      {
        kind: 'Ingress',
        metadata: { name: 'in', namespace: 'ns' },
        spec: { rules: [{ http: { paths: [{ backend: { service: { name: 'gone' } } }] } }] },
      },
    ],
  };
  it('flags a Service without pods and an Ingress to a missing Service', () => {
    const tree = buildTree(app, live as never);
    expect(appChecks(tree, live as never, []).map(p => `${p.node.kind}: ${p.reason}`)).toEqual([
      'Service: selects no pods (no endpoints)',
      'Ingress: routes to Service gone, which does not exist',
    ]);
  });
});

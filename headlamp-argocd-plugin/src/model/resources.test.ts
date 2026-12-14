import { describe, expect, it } from 'vitest';
import { matchesResource, podResourceRows, resourceRows } from './resources';
import { buildTree } from './tree';
import { ApplicationJson } from './types';

const app = (name: string, cluster: string, resources: object[]): ApplicationJson =>
  ({
    metadata: { name, namespace: 'argocd' },
    spec: { destination: { name: cluster, namespace: 'web' } },
    status: { resources },
  } as ApplicationJson);

const apps = [
  app('web', 'hub', [
    { kind: 'Deployment', group: 'apps', name: 'web', namespace: 'web', status: 'Synced' },
    { kind: 'ConfigMap', name: 'cfg', namespace: 'web', status: 'OutOfSync' },
  ]),
  app('db', 'edge', [
    { kind: 'StatefulSet', group: 'apps', name: 'db', namespace: 'db', requiresPruning: true },
    { name: 'no-kind' },
  ]),
];

describe('resourceRows', () => {
  it('flattens the tracked resources of every app, with its cluster', () => {
    const rows = resourceRows(apps);
    expect(rows.map(r => `${r.app.metadata.name}:${r.kind}/${r.name}@${r.cluster}`)).toEqual([
      'web:Deployment/web@hub',
      'web:ConfigMap/cfg@hub',
      'db:StatefulSet/db@edge',
    ]);
    expect(new Set(rows.map(r => r.key)).size).toBe(3);
  });

  it('filters by kind, namespace, cluster, sync state and text', () => {
    const rows = resourceRows(apps);
    const names = (f: object) => rows.filter(r => matchesResource(r, f)).map(r => r.name);
    expect(names({ kind: 'ConfigMap' })).toEqual(['cfg']);
    expect(names({ cluster: 'edge' })).toEqual(['db']);
    expect(names({ sync: 'OutOfSync' })).toEqual(['cfg']);
    expect(names({ sync: 'Prune' })).toEqual(['db']);
    expect(names({ search: 'WEB' })).toEqual(['web', 'cfg']);
    expect(names({ namespace: 'db' })).toEqual(['db']);
  });
});

describe('podResourceRows', () => {
  const web = app('web', 'hub', [
    { kind: 'Deployment', group: 'apps', name: 'web', namespace: 'web', status: 'Synced' },
  ]);
  const live = {
    replicaSets: [
      {
        metadata: {
          name: 'web-5d8f',
          namespace: 'web',
          ownerReferences: [{ kind: 'Deployment', name: 'web' }],
        },
      },
    ],
    pods: [
      {
        metadata: {
          name: 'web-5d8f-abcde',
          namespace: 'web',
          ownerReferences: [{ kind: 'ReplicaSet', name: 'web-5d8f' }],
        },
        spec: { containers: [{ name: 'c' }] },
        status: {
          phase: 'Running',
          containerStatuses: [
            {
              name: 'c',
              ready: false,
              restartCount: 9,
              state: { waiting: { reason: 'CrashLoopBackOff' } },
            },
          ],
        },
      },
    ],
    jobs: [],
    objects: [],
  };

  it('lists pods with the tracked workload they belong to and their status', () => {
    const rows = podResourceRows(web, buildTree(web, live as never));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'Pod',
      name: 'web-5d8f-abcde',
      namespace: 'web',
      cluster: 'hub',
      owner: 'Deployment/web',
      detail: 'CrashLoopBackOff',
      live: true,
    });
    expect(rows[0].health).not.toBe('Healthy');
    expect(matchesResource(rows[0], { sync: 'Unhealthy' })).toBe(true);
    expect(matchesResource(rows[0], { search: 'crashloop' })).toBe(true);
    expect(matchesResource(rows[0], { search: 'deployment/web' })).toBe(true);
    expect(matchesResource(rows[0], { search: 'web crashloop' })).toBe(true);
  });
});

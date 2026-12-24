/* eslint-disable no-magic-numbers -- test fixtures are literal manifests */
import { describe, expect, it } from 'vitest';
import { buildGraph, neighbourhood, unreferenced } from './graph';
import { intentRows, lastAppliedDrift } from './intent';
import { snapshotOf } from './snapshot';
import { pod, svc } from './testFixtures';
import { Workload } from './types';

const dep = (
  o: Partial<Workload['spec']> & {
    gen?: number;
    observed?: number;
    ready?: number;
    lastApplied?: unknown;
    revision?: string;
  } = {}
): Workload => ({
  metadata: {
    name: 'web',
    namespace: 'default',
    generation: o.gen ?? 2,
    annotations: {
      'deployment.kubernetes.io/revision': o.revision ?? '2',
      ...(o.lastApplied
        ? { 'kubectl.kubernetes.io/last-applied-configuration': JSON.stringify(o.lastApplied) }
        : {}),
    },
  },
  spec: {
    replicas: o.replicas ?? 3,
    selector: { matchLabels: { app: 'web' } },
    template: { spec: { containers: [{ name: 'app', image: 'example/app:2.0' }] } },
  },
  status: {
    observedGeneration: o.observed ?? 2,
    readyReplicas: o.ready ?? 3,
    availableReplicas: o.ready ?? 3,
    updatedReplicas: 3,
  },
});
const rs = (name: string, hash: string, revision: string): Workload => ({
  metadata: {
    name,
    namespace: 'default',
    labels: { 'pod-template-hash': hash },
    annotations: { 'deployment.kubernetes.io/revision': revision },
    ownerReferences: [{ kind: 'Deployment', name: 'web', controller: true }],
  },
});
const rsPod = (name: string, rsName: string, hash: string) =>
  pod(name, {
    labels: { app: 'web', 'pod-template-hash': hash },
    owner: { kind: 'ReplicaSet', name: rsName, controller: true },
  });

describe('intent and drift', () => {
  it('is in sync when replicas, revision and spec agree', () => {
    const s = snapshotOf({
      deployments: [dep()],
      replicaSets: [rs('web-new', 'new', '2')],
      pods: [
        rsPod('a', 'web-new', 'new'),
        rsPod('b', 'web-new', 'new'),
        rsPod('c', 'web-new', 'new'),
      ],
    });
    const [row] = intentRows(s);
    expect(row.status).toBe('in-sync');
    expect(row.ready).toBe(3);
    expect(row.revisions).toEqual([
      expect.objectContaining({ revision: 'new', current: true, pods: 3 }),
    ]);
  });

  it('reports pods left on an old revision and a controller that lags', () => {
    const s = snapshotOf({
      deployments: [dep({ gen: 3, observed: 2 })],
      replicaSets: [rs('web-old', 'old', '1'), rs('web-new', 'new', '2')],
      pods: [rsPod('a', 'web-new', 'new'), rsPod('b', 'web-old', 'old')],
    });
    const [row] = intentRows(s);
    expect(row.status).toBe('progressing');
    const text = row.findings.map(f => f.text).join(' ');
    expect(text).toContain('older revision (old)');
    expect(text).toContain('generation 3, observed 2');
  });

  it('detects a manual scale and image change after kubectl apply', () => {
    const live = dep({
      replicas: 5,
      lastApplied: {
        spec: {
          replicas: 3,
          template: { spec: { containers: [{ name: 'app', image: 'example/app:1.0' }] } },
        },
      },
    });
    const drift = lastAppliedDrift(live, false);
    expect(drift.map(d => [d.field, d.declared, d.live])).toEqual([
      ['spec.replicas', '3', '5'],
      ['app.image', 'example/app:1.0', 'example/app:2.0'],
    ]);
    // An HPA owns replicas: a different count is expected, not drift.
    expect(lastAppliedDrift(live, true).map(d => d.field)).toEqual(['app.image']);
  });

  it('marks a deployment with no ready replicas as degraded', () => {
    const [row] = intentRows(
      snapshotOf({ deployments: [dep({ ready: 0 })], replicaSets: [], pods: [] })
    );
    expect(row.status).toBe('degraded');
    expect(row.severity).toBe('error');
  });
});

describe('graph views', () => {
  const s = snapshotOf({
    pods: [
      pod('web-1', {
        labels: { app: 'web' },
        spec: { volumes: [{ name: 'c', configMap: { name: 'cfg' } }] },
      }),
    ],
    services: [svc('web', { app: 'web' }, [{ port: 80 }])],
    configMaps: [
      { metadata: { name: 'cfg', namespace: 'default', uid: '1' } },
      { metadata: { name: 'leftover', namespace: 'default', uid: '2' } },
      { metadata: { name: 'kube-root-ca.crt', namespace: 'default', uid: '3' } },
    ],
    networkPolicies: [
      { metadata: { name: 'deny', namespace: 'default' }, spec: { podSelector: {} } },
    ],
  });
  const g = buildGraph(s);

  it('places dependents left and dependencies right of the focus', () => {
    const n = neighbourhood(g, 'Pod/default/web-1', 1, 10);
    expect(n.columns.map(c => c.map(x => x.kind).sort())).toEqual([
      ['NetworkPolicy', 'Service'],
      ['Pod'],
      ['ConfigMap', 'ServiceAccount'],
    ]);
  });

  it('lists unreferenced ConfigMaps but not platform ones', () => {
    expect(unreferenced(g, s).map(n => n.name)).toEqual(['leftover']);
  });

  it('keeps policies out of the impact of a pod', () => {
    const edges = g.in.get('Pod/default/web-1') ?? [];
    expect(edges.find(e => e.type === 'policy')?.soft).toBe(true);
  });
});

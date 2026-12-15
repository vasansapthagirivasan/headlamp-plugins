import { describe, expect, it } from 'vitest';
import { layoutTraffic, podMode, podsBoxHeight, TRAFFIC, trafficModel } from './traffic';
import { buildTree } from './tree';
import { ApplicationJson } from './types';
import { networkEdges } from './view';

const app: ApplicationJson = {
  metadata: { name: 'shop', namespace: 'argocd' },
  status: {
    resources: [
      { kind: 'Ingress', group: 'networking.k8s.io', name: 'shop', namespace: 'ns' },
      { kind: 'Service', name: 'web', namespace: 'ns' },
      { kind: 'Deployment', group: 'apps', name: 'web', namespace: 'ns' },
      { kind: 'DaemonSet', group: 'apps', name: 'agent', namespace: 'ns' },
      { kind: 'ConfigMap', name: 'web-conf', namespace: 'ns' },
      { kind: 'ConfigMap', name: 'spare', namespace: 'ns' },
      { kind: 'ServiceAccount', name: 'web-sa', namespace: 'ns' },
    ],
  },
};
const tpl = {
  metadata: { labels: { app: 'web' } },
  spec: {
    serviceAccountName: 'web-sa',
    containers: [
      { name: 'c', image: 'reg/team/web:1.2', envFrom: [{ configMapRef: { name: 'web-conf' } }] },
    ],
  },
};
const rs = (name: string, rev: string) => ({
  metadata: {
    name,
    namespace: 'ns',
    annotations: { 'deployment.kubernetes.io/revision': rev },
    ownerReferences: [{ kind: 'Deployment', name: 'web' }],
  },
  spec: { replicas: 1, template: tpl },
  status: { replicas: 1 },
});
const pod = (name: string, owner: string, ready: boolean, kind = 'ReplicaSet') => ({
  metadata: {
    name,
    namespace: 'ns',
    labels: { app: 'web' },
    ownerReferences: [{ kind, name: owner }],
  },
  spec: tpl.spec,
  status: {
    phase: ready ? 'Running' : 'Pending',
    containerStatuses: [
      ready
        ? { name: 'c', ready: true, restartCount: 0, state: { running: {} } }
        : {
            name: 'c',
            ready: false,
            restartCount: 0,
            state: { waiting: { reason: 'ImagePullBackOff' } },
          },
    ],
  },
});
const live = {
  objects: [
    {
      kind: 'Ingress',
      metadata: { name: 'shop', namespace: 'ns' },
      spec: {
        rules: [
          {
            host: 'shop.example.com',
            http: { paths: [{ path: '/', backend: { service: { name: 'web' } } }] },
          },
        ],
      },
    },
    {
      kind: 'Service',
      metadata: { name: 'web', namespace: 'ns' },
      spec: {
        type: 'ClusterIP',
        selector: { app: 'web' },
        ports: [{ port: 80, targetPort: 8080 }],
      },
    },
    {
      kind: 'Deployment',
      metadata: {
        name: 'web',
        namespace: 'ns',
        annotations: { 'deployment.kubernetes.io/revision': '2' },
      },
      spec: { template: tpl },
    },
    {
      kind: 'DaemonSet',
      metadata: { name: 'agent', namespace: 'ns' },
      spec: { template: { spec: { containers: [] } } },
    },
  ],
  jobs: [],
  replicaSets: [rs('web-1', '1'), rs('web-2', '2')],
  pods: [
    pod('web-1-a', 'web-1', true),
    pod('web-2-a', 'web-2', false),
    {
      ...pod('agent-x', 'agent', true, 'DaemonSet'),
      metadata: {
        name: 'agent-x',
        namespace: 'ns',
        labels: { app: 'agent' },
        ownerReferences: [{ kind: 'DaemonSet', name: 'agent' }],
      },
    },
  ],
};

describe('traffic model', () => {
  const tree = buildTree(app, live as never);
  const links = networkEdges(tree, tree, live as never);
  const m = trafficModel(tree, live as never, links, Date.parse('2030-01-01T00:00:00Z'));

  it('follows Ingress → Service → workload, with routes, ports and endpoints', () => {
    expect(m.ingresses[0].routes).toEqual([
      { host: 'shop.example.com', path: '/', service: 'web' },
    ]);
    expect(m.ingresses[0].services).toEqual(['/Service/ns/web']);
    const svc = m.services[0];
    expect(svc).toMatchObject({
      ports: '80→8080',
      ready: 1,
      total: 2,
      targets: ['apps/Deployment/ns/web'],
    });
  });

  it('describes workloads: rollout pods, image, uses, problems, exposure', () => {
    const web = m.workloads.find(w => w.node.name === 'web')!;
    expect(web.pods.map(p => p.name)).toEqual(['web-2-a', 'web-1-a']); // problem first
    expect([...web.newPods]).toEqual(['/Pod/ns/web-2-a']);
    expect(web.revision).toBe('2');
    expect(web.images).toEqual(['reg/team/web:1.2']);
    expect(web.uses.map(u => u.name).sort()).toEqual(['web-conf', 'web-sa']);
    expect(web.problems.map(p => p.reason)).toEqual(['ImagePullBackOff']);
    expect(web.exposed).toBe(true);
    expect(m.workloads.find(w => w.node.name === 'agent')!.exposed).toBe(false);
  });

  it('counts the objects without traffic aside, marking the unused ones', () => {
    expect(
      m.side.map(
        g =>
          `${g.category}:${g.nodes
            .map(n => n.name)
            .sort()
            .join(',')}`
      )
    ).toEqual(['config:spare,web-conf', 'access:web-sa']);
    expect(m.usedIds.has('/ConfigMap/ns/spare')).toBe(false);
  });

  it('lays out exposed workloads first and centres services on them', () => {
    const l = layoutTraffic(m, false);
    expect(l.columns.map(c => c.label)).toEqual([
      'Ingress',
      'Services',
      'Workloads',
      'Pods',
      'Not in traffic',
    ]);
    const web = l.workload.get('apps/Deployment/ns/web')!;
    const agent = l.workload.get('apps/DaemonSet/ns/agent')!;
    expect(web.y).toBeLessThan(agent.y);
    expect(l.service.get('/Service/ns/web')!.x).toBe(TRAFFIC.ingress + TRAFFIC.gap);
  });
});

describe('pods box', () => {
  it('switches from a list to a grid to a summary as pods grow', () => {
    expect([podMode(3), podMode(100), podMode(500)]).toEqual(['list', 'grid', 'summary']);
    const w = (n: number) =>
      ({ pods: Array.from({ length: n }, (_, i) => ({ id: `${i}`, health: 'Healthy' })) } as never);
    expect(podsBoxHeight(w(300))).toBeGreaterThan(podsBoxHeight(w(30)));
    expect(podsBoxHeight(w(1000))).toBeLessThan(podsBoxHeight(w(300)));
  });
});

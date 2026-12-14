import { describe, expect, it } from 'vitest';
import { buildTree, layoutTree, nodeId } from './tree';
import { ApplicationJson, KubeJson, PodJson } from './types';
import {
  categoriesMatching,
  categoryOf,
  ingressBackends,
  middleEllipsis,
  networkEdges,
  selects,
  shortName,
  summarizeKinds,
  viewTree,
} from './view';

const owner = (kind: string, name: string) => [{ kind, name, controller: true }];
const res = (kind: string, name: string, group = '', extra: object = {}) => ({
  kind,
  name,
  group,
  namespace: 'ns',
  status: 'Synced' as const,
  ...extra,
});

const app: ApplicationJson = {
  metadata: { name: 'web', namespace: 'argocd' },
  status: {
    resources: [
      res('Deployment', 'web', 'apps'),
      res('Service', 'web'),
      res('Ingress', 'web', 'networking.k8s.io'),
      res('ConfigMap', 'a'),
      res('ConfigMap', 'b', '', { status: 'OutOfSync' }),
      res('Secret', 's'),
      res('ServiceAccount', 'sa'),
      res('PodDisruptionBudget', 'pdb', 'policy'),
    ],
  },
};

const pod = (name: string, labels: Record<string, string>): PodJson => ({
  metadata: { name, namespace: 'ns', labels, ownerReferences: owner('ReplicaSet', 'web-1') },
  status: { phase: 'Running', containerStatuses: [{ ready: true, restartCount: 0 }] },
});

const live = {
  replicaSets: [
    {
      metadata: { name: 'web-1', namespace: 'ns', ownerReferences: owner('Deployment', 'web') },
      spec: { replicas: 2 },
      status: { replicas: 2, readyReplicas: 2 },
    },
  ],
  pods: [pod('web-1-a', { app: 'web' }), pod('web-1-b', { app: 'web' })],
  jobs: [],
  objects: [
    {
      kind: 'Service',
      metadata: { name: 'web', namespace: 'ns' },
      spec: { selector: { app: 'web' } },
    },
    {
      kind: 'Ingress',
      metadata: { name: 'web', namespace: 'ns' },
      spec: { rules: [{ http: { paths: [{ backend: { service: { name: 'web' } } }] } }] },
    },
  ] as unknown as KubeJson[],
};

const full = buildTree(app, live);

describe('categoryOf', () => {
  it('sorts kinds into categories', () => {
    expect(categoryOf('Deployment')).toBe('workloads');
    expect(categoryOf('Ingress')).toBe('networking');
    expect(categoryOf('Secret')).toBe('config');
    expect(categoryOf('ClusterRoleBinding')).toBe('access');
    expect(categoryOf('PriorityClass')).toBe('policy');
    expect(categoryOf('Certificate')).toBe('other');
  });
});

describe('viewTree', () => {
  it('collapses categories into one node with a count, worst state and its members', () => {
    const v = viewTree(full, {
      collapsed: new Set(['config', 'access', 'policy']),
      foldPods: false,
    });
    const root = v.nodes.get(v.root)!;
    const names = root.children.map(id => v.nodes.get(id)!.name);
    // Single-member categories (access, policy) are not folded.
    expect(names).toEqual(['web', 'web', 'web', 'Config', 'sa', 'pdb']);
    const config = v.nodes.get('group:config')!;
    expect(config.kind).toBe('Group');
    expect(config.info).toEqual(['2 ConfigMaps, 1 Secret']);
    expect(config.sync).toBe('OutOfSync');
    expect(config.members).toHaveLength(3);
  });

  it('shows everything when nothing is collapsed', () => {
    const v = viewTree(full, { collapsed: new Set(), foldPods: false });
    expect(v.nodes.size).toBe(full.nodes.size);
  });

  it('folds pods into the workload that owns them', () => {
    const v = viewTree(full, { collapsed: new Set(), foldPods: true });
    const rs = v.nodes.get(nodeId('ReplicaSet', 'web-1', 'ns', 'apps'))!;
    expect(rs.children).toEqual([]);
    expect(rs.pods?.map(p => p.name)).toEqual(['web-1-a', 'web-1-b']);
    expect(v.nodes.has(nodeId('Pod', 'web-1-a', 'ns'))).toBe(false);
  });

  it('finds the categories a search should open', () => {
    expect([...categoriesMatching(full, 'secret')]).toEqual(['config']);
    expect([...categoriesMatching(full, 'web-1-b')]).toEqual(['workloads']);
    expect(categoriesMatching(full, '').size).toBe(0);
  });
});

describe('network links', () => {
  it('reads ingress backends and label selectors', () => {
    expect(ingressBackends(live.objects[1])).toEqual(['web']);
    expect(selects({ app: 'web' }, live.pods[0])).toBe(true);
    expect(selects({ app: 'api' }, live.pods[0])).toBe(false);
    expect(selects({}, live.pods[0])).toBe(false);
  });

  it('links Ingress → Service → pods, or → the workload holding folded pods', () => {
    const shown = viewTree(full, { collapsed: new Set(), foldPods: false });
    const ing = nodeId('Ingress', 'web', 'ns', 'networking.k8s.io');
    const svc = nodeId('Service', 'web', 'ns', '');
    expect(networkEdges(shown, full, live)).toEqual([
      { from: svc, to: nodeId('Pod', 'web-1-a', 'ns') },
      { from: svc, to: nodeId('Pod', 'web-1-b', 'ns') },
      { from: ing, to: svc },
    ]);
    const folded = viewTree(full, { collapsed: new Set(), foldPods: true });
    expect(networkEdges(folded, full, live)).toEqual([
      { from: svc, to: nodeId('ReplicaSet', 'web-1', 'ns', 'apps') },
      { from: ing, to: svc },
    ]);
  });
});

describe('layout of the view', () => {
  it('puts the root next to its first child and makes room for tall nodes', () => {
    const v = viewTree(full, { collapsed: new Set(['config']), foldPods: true });
    const size = { w: 100, h: 10, colGap: 10, rowGap: 0 };
    const l = layoutTree(v, null, size, n => (n.pods ? 30 : 10), true);
    const root = l.placed.find(p => p.node.id === v.root)!;
    const first = l.placed.find(p => p.node.kind === 'Deployment')!;
    expect(root.y).toBe(first.y); // centred on the first child, not the middle of all
    const rs = l.placed.find(p => p.node.kind === 'ReplicaSet')!;
    expect(rs.y).toBe(0);
    const svc = l.placed.find(p => p.node.kind === 'Service')!;
    expect(svc.y).toBeGreaterThanOrEqual(30); // below the tall ReplicaSet
  });
});

describe('text helpers', () => {
  it('shortens in the middle, keeping the end', () => {
    expect(middleEllipsis('short', 10)).toBe('short');
    const s = middleEllipsis('shopfront-web-gateway-deployment-7d9f8c6b5-x2k4p', 26);
    expect(s).toHaveLength(26);
    expect(s.startsWith('shopfront')).toBe(true);
    expect(s.endsWith('7d9f8c6b5-x2k4p')).toBe(true);
  });
  it('drops the application name prefix before shortening', () => {
    const app = 'shopfront-web';
    const dep = 'shopfront-web-gateway-deployment';
    expect(shortName(dep, [app], 24)).toBe('…-gateway-deployment');
    expect(shortName(`${dep}-7d9f8c6b5`, [dep, app], 24)).toBe('…-7d9f8c6b5');
    expect(shortName(app, [app], 24)).toBe(app);
    expect(shortName('other-name', [app], 24)).toBe('other-name');
  });
  it('summarises kinds', () => {
    expect(summarizeKinds([])).toBe('');
  });
});

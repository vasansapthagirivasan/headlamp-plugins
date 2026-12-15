import { describe, expect, it } from 'vitest';
import {
  buildTree,
  containerNotStarted,
  filterTree,
  isProblem,
  layoutTree,
  nodeId,
  podFacts,
  podHealth,
  podStatus,
  recentCrash,
} from './tree';
import { ApplicationJson, PodJson } from './types';

const owner = (kind: string, name: string) => [{ kind, name, controller: true }];

const app: ApplicationJson = {
  metadata: { name: 'web', namespace: 'argocd' },
  status: {
    health: { status: 'Degraded' },
    sync: { status: 'OutOfSync' },
    resources: [
      {
        kind: 'Service',
        name: 'web',
        namespace: 'ns',
        status: 'Synced',
        health: { status: 'Healthy' },
      },
      {
        group: 'apps',
        kind: 'Deployment',
        name: 'web',
        namespace: 'ns',
        status: 'OutOfSync',
        health: { status: 'Degraded' },
      },
      { kind: 'ConfigMap', name: 'cfg', namespace: 'ns', status: 'Synced' },
    ],
  },
};

const pod = (name: string, rs: string, status: PodJson['status']): PodJson => ({
  metadata: { name, namespace: 'ns', ownerReferences: owner('ReplicaSet', rs) },
  status,
});

const live = {
  replicaSets: [
    {
      metadata: { name: 'web-new', namespace: 'ns', ownerReferences: owner('Deployment', 'web') },
      spec: { replicas: 2 },
      status: { replicas: 2, readyReplicas: 1 },
    },
    {
      metadata: { name: 'web-old', namespace: 'ns', ownerReferences: owner('Deployment', 'web') },
      spec: { replicas: 0 },
      status: { replicas: 0 },
    },
  ],
  pods: [
    pod('web-new-a', 'web-new', {
      phase: 'Running',
      containerStatuses: [{ ready: true, restartCount: 0 }],
    }),
    pod('web-new-b', 'web-new', {
      phase: 'Running',
      containerStatuses: [
        { ready: false, restartCount: 3, state: { waiting: { reason: 'CrashLoopBackOff' } } },
      ],
    }),
  ],
  jobs: [],
};

describe('buildTree', () => {
  it('orders tracked resources and grows Deployment → ReplicaSet → Pod', () => {
    const tree = buildTree(app, live);
    const root = tree.nodes.get(tree.root)!;
    expect(root.children.map(id => tree.nodes.get(id)!.kind)).toEqual([
      'Deployment',
      'Service',
      'ConfigMap',
    ]);
    const dep = tree.nodes.get(nodeId('Deployment', 'web', 'ns', 'apps'))!;
    expect(dep.children).toEqual([nodeId('ReplicaSet', 'web-new', 'ns', 'apps')]);
    const rs = tree.nodes.get(dep.children[0])!;
    expect(rs.info).toEqual(['1/2 ready']);
    expect(rs.children.map(id => tree.nodes.get(id)!.name)).toEqual(['web-new-a', 'web-new-b']);
    const crashing = tree.nodes.get(nodeId('Pod', 'web-new-b', 'ns'))!;
    expect(crashing.health).toBe('Degraded');
    expect(crashing.healthMessage).toBe('CrashLoopBackOff');
    expect(crashing.info).toEqual(['0/1 ready', '3 restarts']);
    expect(crashing.depth).toBe(3);
  });

  it('counts the containers of a pod that is not scheduled yet', () => {
    const pending = {
      kind: 'Pod',
      metadata: { name: 'p', namespace: 'ns' },
      spec: { containers: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] },
      status: { phase: 'Pending' },
    } as PodJson;
    expect(podFacts(pending)).toEqual(['0/3 ready']);
    expect(podStatus(pending)).toBe('Pending');
  });

  it('stops at the tracked resources without live objects', () => {
    const tree = buildTree(app, null);
    expect(tree.nodes.size).toBe(4);
  });

  it('keeps problems and their ancestors', () => {
    const tree = buildTree(app, live);
    const visible = filterTree(tree, isProblem);
    expect([...visible].map(id => tree.nodes.get(id)!.name).sort()).toEqual([
      'web',
      'web',
      'web-new',
      'web-new-b',
    ]);
  });
});

describe('layoutTree', () => {
  it('stacks leaves and centres parents', () => {
    const tree = buildTree(app, live);
    const l = layoutTree(tree, null, { w: 100, h: 10, colGap: 10, rowGap: 0 });
    const byName = (kind: string, name: string) =>
      l.placed.find(p => p.node.kind === kind && p.node.name === name)!;
    expect(byName('Pod', 'web-new-a').y).toBe(0);
    expect(byName('Pod', 'web-new-b').y).toBe(10);
    expect(byName('ReplicaSet', 'web-new').y).toBe(5);
    expect(byName('Pod', 'web-new-a').x).toBe(330);
    expect(l.edges).toHaveLength(l.placed.length - 1);
    expect(l.width).toBe(430);
    expect(l.height).toBe(40);
  });
});

describe('pod status', () => {
  it('reads kubectl-like statuses', () => {
    expect(podStatus({ metadata: { name: 'p' }, status: { phase: 'Succeeded' } })).toBe(
      'Completed'
    );
    expect(podHealth({ metadata: { name: 'p' }, status: { phase: 'Pending' } })).toBe(
      'Progressing'
    );
    expect(podHealth({ metadata: { name: 'p' }, status: { phase: 'Failed' } })).toBe('Degraded');
  });
});

describe('recentCrash', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  const pod = (finishedAt: string, reason = 'Error', exitCode = 1) => ({
    metadata: { name: 'p', namespace: 'ns' },
    spec: { containers: [{ name: 'c' }] },
    status: {
      phase: 'Running',
      containerStatuses: [
        {
          name: 'c',
          ready: true,
          restartCount: 5,
          state: { running: {} },
          lastState: { terminated: { reason, exitCode, finishedAt } },
        },
      ],
    },
  });
  it('marks a running pod that crashed minutes ago as degraded', () => {
    expect(recentCrash(pod('2026-01-01T11:57:00Z'), now)).toBe('Error');
    expect(podHealth(pod('2026-01-01T11:57:00Z'), now)).toBe('Degraded');
  });
  it('forgets old crashes, and a clean exit before it repeats', () => {
    expect(podHealth(pod('2026-01-01T10:00:00Z'), now)).toBe('Healthy');
    const once = pod('2026-01-01T11:59:00Z', 'Completed', 0);
    once.status.containerStatuses[0].restartCount = 1;
    expect(podHealth(once, now)).toBe('Healthy');
  });
  it('counts a container that keeps exiting cleanly as a restart loop', () => {
    expect(recentCrash(pod('2026-01-01T11:59:00Z', 'Completed', 0), now)).toBe('exit code 0');
    expect(podHealth(pod('2026-01-01T11:59:00Z', 'Completed', 0), now)).toBe('Degraded');
  });
});

describe('containerNotStarted', () => {
  const base = (status: object) =>
    ({ metadata: { name: 'p' }, spec: { containers: [{ name: 'c' }] }, status } as never);
  it('explains a container that never ran', () => {
    expect(
      containerNotStarted(
        base({
          phase: 'Pending',
          containerStatuses: [
            {
              name: 'c',
              restartCount: 0,
              state: { waiting: { reason: 'ImagePullBackOff', message: 'Back-off pulling image' } },
            },
          ],
        }),
        'c'
      )
    ).toBe('ImagePullBackOff: Back-off pulling image');
    expect(containerNotStarted(base({ phase: 'Pending' }), 'c')).toBe('the pod is pending');
  });
  it('is undefined once the container has run', () => {
    const crashed = base({
      phase: 'Running',
      containerStatuses: [
        {
          name: 'c',
          restartCount: 4,
          state: { waiting: { reason: 'CrashLoopBackOff' } },
          lastState: { terminated: { reason: 'Error', exitCode: 1 } },
        },
      ],
    });
    expect(containerNotStarted(crashed, 'c')).toBeUndefined();
    expect(
      containerNotStarted(
        base({ phase: 'Running', containerStatuses: [{ name: 'c', state: { running: {} } }] }),
        'c'
      )
    ).toBeUndefined();
  });
});

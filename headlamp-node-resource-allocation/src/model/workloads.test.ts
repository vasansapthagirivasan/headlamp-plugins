import { describe, expect, it } from 'vitest';
import { PodRow } from './adapters';
import { buildNodeAllocations, summarizeCluster } from './aggregate';
import { countQoS, qosOf } from './qos';
import { buildInsights } from './workloadInsights';
import {
  aggregateNamespaces,
  aggregateWorkloads,
  efficiencyBand,
  kindCounts,
  ownerOf,
} from './workloads';

const pod = (
  name: string,
  owner: { kind: string; name: string } | undefined,
  cpu: string | undefined,
  opts: Partial<PodRow> = {}
): PodRow => ({
  uid: name,
  namespace: 'shop',
  name,
  phase: 'Running',
  owner,
  spec: {
    nodeName: 'n1',
    containers: [
      {
        resources: cpu
          ? { requests: { cpu, memory: '128Mi' }, limits: { cpu, memory: '128Mi' } }
          : {},
      },
    ],
  },
  ...opts,
});

describe('ownerOf', () => {
  it('resolves a ReplicaSet to its Deployment via pod-template-hash', () => {
    expect(
      ownerOf(
        pod('web-7d9f-abc', { kind: 'ReplicaSet', name: 'web-7d9f' }, '1', {
          labels: { 'pod-template-hash': '7d9f' },
        })
      )
    ).toEqual({ kind: 'Deployment', name: 'web' });
  });
  it('keeps a bare ReplicaSet when the hash does not match', () => {
    expect(
      ownerOf(pod('x', { kind: 'ReplicaSet', name: 'legacy-rs' }, '1', { labels: {} }))
    ).toEqual({ kind: 'ReplicaSet', name: 'legacy-rs' });
  });
  it('resolves a scheduled Job to its CronJob', () => {
    expect(ownerOf(pod('x', { kind: 'Job', name: 'backup-29453760' }, '1'))).toEqual({
      kind: 'CronJob',
      name: 'backup',
    });
    expect(ownerOf(pod('x', { kind: 'Job', name: 'migrate' }, '1'))).toEqual({
      kind: 'Job',
      name: 'migrate',
    });
  });
  it('handles standalone, static and other owners', () => {
    expect(ownerOf(pod('solo', undefined, '1'))).toEqual({ kind: 'Pod', name: 'solo' });
    expect(ownerOf(pod('etcd-n1', { kind: 'Node', name: 'n1' }, '1'))).toEqual({
      kind: 'Static pod',
      name: 'etcd-n1',
    });
    expect(ownerOf(pod('db-0', { kind: 'StatefulSet', name: 'db' }, '1'))).toEqual({
      kind: 'StatefulSet',
      name: 'db',
    });
  });
});

describe('aggregateWorkloads', () => {
  const rs = { kind: 'ReplicaSet', name: 'web-h1' };
  const labels = { 'pod-template-hash': 'h1' };
  const pods = [
    pod('web-1', rs, '250m', { labels }),
    pod('web-2', rs, '250m', {
      labels,
      spec: {
        nodeName: 'n2',
        containers: [{ resources: { requests: { cpu: '250m', memory: '128Mi' } } }],
      },
    }),
    pod('web-3', rs, '250m', {
      labels,
      phase: 'Pending',
      spec: { containers: [{ resources: { requests: { cpu: '250m' } } }] },
    }),
    pod('solo', undefined, undefined),
  ];
  const usage = new Map([['shop/web-1', { cpuMilli: 50, memoryBytes: 64 * 1024 ** 2 }]]);
  const rows = aggregateWorkloads(pods, usage, { cpu: 4000, memory: 8 * 1024 ** 3 });
  const web = rows.find(r => r.name === 'web')!;

  it('groups replicas and counts only scheduled pods toward allocation', () => {
    expect(web.kind).toBe('Deployment');
    expect(web.pods).toBe(3);
    expect(web.pending).toBe(1);
    expect(web.running).toBe(2);
    expect(web.cpuRequest).toBe(500);
    expect(web.nodes).toBe(2);
  });
  it('computes efficiency over sampled pods only, so an unsampled replica cannot skew it', () => {
    expect(web.cpuUsage).toBe(50);
    expect(web.sampledPods).toBe(1);
    expect(web.cpuEfficiency).toBe(20); // 50m used / 250m requested by the one sampled pod
    expect(web.cpuShare).toBe(12.5);
  });
  it('tracks pods without requests and QoS', () => {
    const solo = rows.find(r => r.name === 'solo')!;
    expect(solo.podsWithoutRequests).toBe(1);
    expect(solo.cpuEfficiency).toBeNull();
    expect(solo.qos.BestEffort).toBe(1);
    expect(web.qos.Guaranteed).toBe(1);
  });
  it('rolls up namespaces and counts kinds', () => {
    const ns = aggregateNamespaces(pods, usage, { cpu: 4000, memory: 1 });
    expect(ns).toHaveLength(1);
    expect(ns[0].pods).toBe(4);
    expect(kindCounts(rows)).toEqual([
      ['Deployment', 1],
      ['Pod', 1],
    ]);
  });
  it('orders kind counts by count, then by kind name', () => {
    const kinds = ['Pod', 'Deployment', 'StatefulSet', 'Deployment', 'Pod', 'DaemonSet'];
    expect(kindCounts(kinds.map(kind => ({ kind })))).toEqual([
      ['Deployment', 2],
      ['Pod', 2],
      ['DaemonSet', 1],
      ['StatefulSet', 1],
    ]);
    expect(kindCounts([])).toEqual([]);
  });
  it('skips finished pods entirely', () => {
    const done = aggregateWorkloads(
      [pod('j', { kind: 'Job', name: 'once' }, '1', { phase: 'Succeeded' })],
      null,
      { cpu: 1, memory: 1 }
    );
    expect(done).toHaveLength(0);
  });
  it('bands efficiency', () => {
    expect([
      efficiencyBand(null),
      efficiencyBand(5),
      efficiencyBand(30),
      efficiencyBand(80),
      efficiencyBand(150),
    ]).toEqual(['unknown', 'idle', 'low', 'healthy', 'over']);
  });
});

describe('qosOf', () => {
  const c = (req?: Record<string, string>, lim?: Record<string, string>) => ({
    resources: { requests: req, limits: lim },
  });
  it('prefers the kubelet-reported class', () => {
    expect(qosOf({ qosClass: 'Burstable', spec: { containers: [] } })).toBe('Burstable');
  });
  it('derives Guaranteed, Burstable and BestEffort from the spec', () => {
    expect(
      qosOf({ spec: { containers: [c({ cpu: '1', memory: '1Gi' }, { cpu: '1', memory: '1Gi' })] } })
    ).toBe('Guaranteed');
    expect(qosOf({ spec: { containers: [c(undefined, { cpu: '1', memory: '1Gi' })] } })).toBe(
      'Guaranteed'
    ); // requests default to limits
    expect(qosOf({ spec: { containers: [c({ cpu: '500m' }, { cpu: '1' })] } })).toBe('Burstable');
    expect(qosOf({ spec: { containers: [c()] } })).toBe('BestEffort');
    expect(
      countQoS([{ spec: { containers: [c()] } }, { spec: { containers: [c({ cpu: '1' })] } }])
    ).toEqual({ Guaranteed: 0, Burstable: 1, BestEffort: 1 });
  });
});

describe('pod slots and cluster extras', () => {
  it('reports pod capacity and counts free headroom only on open nodes', () => {
    const nodes = [
      {
        name: 'n1',
        ready: true,
        allocatable: { cpu: '4', memory: '8Gi', pods: '110' },
        info: {
          roles: ['worker'],
          pressures: ['MemoryPressure'],
          unschedulable: true,
          taintCount: 1,
          hardTaints: 0,
        },
      },
    ];
    const a = buildNodeAllocations(
      nodes,
      [pod('p', undefined, '1')],
      new Map([['n1', { cpuMilli: 300, memoryBytes: 0 }]])
    );
    expect(a[0].podCapacity).toBe(110);
    expect(a[0].podSlotsPct).toBeCloseTo(0.909, 2);
    const s = summarizeCluster(a, 0);
    expect(a[0].cpuFree).toBe(3000);
    expect(s.cpuFree).toBe(0); // the only node is cordoned: nothing new can land there
    expect(s.openNodes).toBe(0);
    expect(s.cordonedNodes).toBe(1);
    expect(s.nodesUnderPressure).toBe(1);
  });
});

describe('scale: 70 nodes x 60 pods', () => {
  it('aggregates a production-sized cluster quickly', () => {
    const nodes = Array.from({ length: 70 }, (_, i) => ({
      name: `n${i}`,
      ready: true,
      allocatable: { cpu: '15800m', memory: '60Gi', pods: '110' },
    }));
    const pods: PodRow[] = [];
    for (let i = 0; i < 70 * 60; i++) {
      pods.push({
        uid: `u${i}`,
        namespace: `ns${i % 25}`,
        name: `app${i % 300}-h${i % 300}-${i}`,
        phase: 'Running',
        owner: { kind: 'ReplicaSet', name: `app${i % 300}-h${i % 300}` },
        labels: { 'pod-template-hash': `h${i % 300}` },
        spec: {
          nodeName: `n${i % 70}`,
          initContainers: [
            { resources: { requests: { cpu: '100m', memory: '64Mi' } } },
            { restartPolicy: 'Always', resources: { requests: { cpu: '50m', memory: '32Mi' } } },
          ],
          containers: [
            {
              resources: {
                requests: { cpu: '200m', memory: '256Mi' },
                limits: { cpu: '1', memory: '512Mi' },
              },
            },
          ],
        },
      });
    }
    const usage = new Map(
      pods.map(p => [`${p.namespace}/${p.name}`, { cpuMilli: 40, memoryBytes: 100 * 1024 ** 2 }])
    );
    const run = () => {
      const allocations = buildNodeAllocations(nodes, pods, null);
      const rows = aggregateWorkloads(pods, usage, {
        cpu: 70 * 15800,
        memory: 70 * 60 * 1024 ** 3,
      });
      return { allocations, rows, insights: buildInsights(rows, [], [], []) };
    };
    // Steady state: the dashboard recomputes on every refresh, so JIT warm-up (and CPU contention
    // from parallel test files) should not decide the verdict. Best of three runs.
    const timings = [0, 1, 2].map(() => {
      const t0 = performance.now();
      run();
      return performance.now() - t0;
    });
    const ms = Math.min(...timings);
    const { allocations: alloc, rows: workloads, insights } = run();
    expect(insights).toHaveLength(300);
    expect(alloc[0].podCount).toBe(60);
    expect(alloc[0].cpuRequests).toBe(60 * 250); // 200 app + 50 sidecar
    expect(workloads).toHaveLength(300);
    expect(ms).toBeLessThan(500);
  });
});

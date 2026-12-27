/* eslint-disable no-magic-numbers -- test fixtures are literal manifests */
import { describe, expect, it } from 'vitest';
import { toNode } from './adapters';
import { buildNodeAllocations, NodeAllocation } from './aggregate';
import { attentionItems, nodeVerdict } from './attention';
import { bottleneckOf, clusterBottlenecks, freeBlocks, strandedOn } from './bottleneck';
import { groupNodes, labelGroup, pickGroupDimension, UNLABELLED } from './capacity';
import { podIpCapacity } from './cidr';
import { nodeComposition } from './composition';
import { ephemeralRows, limitsVsDisk, nearLimit, topConsumers } from './ephemeralRisk';
import { hostPortsOf, ipAllocationFailures, networkAgents } from './network';
import { memoryOvercommitRisk, nodeWarnings } from './nodeFilters';
import { netRate, RawStatsSummary, StorageMap, toNetSample, toNodeStorage } from './storage';
import { GiB, MiB, pod, rawNode } from './testFixtures';

const nodeWith = (name: string, labels: Record<string, string> = {}, extra = {}) =>
  toNode({ ...rawNode(name, { labels, ...extra }) });

const alloc = (
  nodes: ReturnType<typeof toNode>[],
  pods = [] as ReturnType<typeof pod>[],
  storage: StorageMap = null
): NodeAllocation[] => buildNodeAllocations(nodes, pods, null, storage);

describe('Pod IP headroom', () => {
  it('counts usable IPv4 addresses and ignores IPv6-only or missing ranges', () => {
    expect(podIpCapacity(['10.244.1.0/24'])).toBe(254);
    expect(podIpCapacity(['10.244.1.0/26', 'fd00::/64'])).toBe(62);
    expect(podIpCapacity(['fd00:10::/64'])).toBeNull();
    expect(podIpCapacity(undefined)).toBeNull();
    expect(podIpCapacity(['10.0.0.0/32'])).toBe(0);
  });
  it('counts Pods on the Pod network only (hostNetwork and terminal Pods use no IP)', () => {
    const n = toNode({
      ...rawNode('a'),
      spec: { podCIDR: '10.244.1.0/28' },
    });
    const pods = [
      pod('p1', { node: 'a' }),
      pod('p2', { node: 'a', spec: { hostNetwork: true } }),
      pod('done', { node: 'a', phase: 'Succeeded' }),
    ];
    const [a] = alloc([n], pods);
    expect(a.ipCapacity).toBe(14);
    expect(a.ipUsed).toBe(1);
    expect(a.ipPct).toBeCloseTo(100 / 14);
  });
  it('reports the pool as unknown when the network plugin does not use podCIDR', () => {
    const [a] = alloc([nodeWith('a')], [pod('p', { node: 'a' })]);
    expect(a.ipCapacity).toBeNull();
    expect(a.ipPct).toBeNull();
  });
});

describe('host ports and network agents', () => {
  it('lists hostPort and every port of a hostNetwork Pod', () => {
    const ingress = pod('ingress', {
      node: 'a',
      spec: {
        hostNetwork: true,
        containers: [{ name: 'c', ports: [{ containerPort: 80 }, { containerPort: 443 }] }],
      },
    });
    const exporter = pod('exporter', {
      node: 'a',
      spec: {
        containers: [
          { name: 'c', ports: [{ containerPort: 9100, hostPort: 9100 }, { containerPort: 8080 }] },
        ],
      },
    });
    expect(hostPortsOf(ingress).map(p => [p.port, p.mode])).toEqual([
      [80, 'hostNetwork'],
      [443, 'hostNetwork'],
    ]);
    expect(hostPortsOf(exporter).map(p => p.port)).toEqual([9100]);
  });
  it('finds the network agent by DaemonSet name and reads its readiness', () => {
    const agent = pod('cilium-x', {
      node: 'a',
      owner: { kind: 'DaemonSet', name: 'cilium' },
      status: { conditions: [{ type: 'Ready', status: 'False' }] },
    });
    const operator = pod('op', {
      node: 'b',
      owner: { kind: 'DaemonSet', name: 'cilium-operator' },
    });
    const m = networkAgents([agent, operator]);
    expect(m.get('a')).toMatchObject({ name: 'cilium', ready: false });
    expect(m.has('b')).toBe(false);
  });
  it('picks out IP-exhaustion sandbox failures only', () => {
    const f = ipAllocationFailures([
      {
        reason: 'FailedCreatePodSandBox',
        message:
          'plugin type="host-local" failed (add): failed to allocate for range 0: no IP addresses available in range set',
        involvedObject: { name: 'web-1', namespace: 'shop' },
        count: 4,
      },
      {
        reason: 'FailedCreatePodSandBox',
        message: 'failed to pull image',
        involvedObject: { name: 'x' },
      },
      { reason: 'Failed', message: 'range is full' },
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ pod: 'web-1', namespace: 'shop', count: 4 });
  });
});

describe('bottleneck and stranded capacity', () => {
  const n = nodeWith('a'); // 4 CPU, 16Gi, 110 pods
  it('names the resource with the highest request share and what it strands', () => {
    const [a] = alloc([n], [pod('p', { node: 'a', cpu: '1', memory: '15Gi' })]);
    expect(bottleneckOf(a)).toMatchObject({ kind: 'memory', full: true });
    const s = strandedOn(a);
    expect(s.cpu).toBe(3000);
    expect(s.memory).toBe(0);
  });
  it('strands nothing below 90% or on a cordoned node', () => {
    const [half] = alloc([n], [pod('p', { node: 'a', cpu: '1', memory: '8Gi' })]);
    expect(bottleneckOf(half)?.full).toBe(false);
    expect(strandedOn(half).cpu).toBe(0);
    const cordoned = toNode(rawNode('c', { unschedulable: true }));
    const [c] = alloc([cordoned], [pod('p', { node: 'c', memory: '15.5Gi' })]);
    expect(strandedOn(c).cpu).toBe(0);
  });
  it('sums per cluster and finds the largest free block per node', () => {
    const rows = alloc(
      [nodeWith('a'), nodeWith('b')],
      [
        pod('p', { node: 'a', cpu: '1', memory: '15Gi' }),
        pod('q', { node: 'b', cpu: '3', memory: '2Gi' }),
      ]
    );
    const c = clusterBottlenecks(rows);
    expect(c.fullOn.memory).toBe(1);
    expect(c.stranded.cpu).toBe(3000);
    const f = freeBlocks(rows);
    expect(f.cpu).toEqual({ node: 'a', value: 3000 });
    expect(f.memory).toEqual({ node: 'b', value: 14 * GiB });
  });
  it('returns null with no allocatable', () => {
    const [z] = alloc([{ name: 'z', ready: true }]);
    expect(bottleneckOf(z)).toBeNull();
  });
});

describe('memory overcommit', () => {
  it('warns above 100% limits, and flags OOM risk only with high requests', () => {
    const lim = (mem: string, req: string) =>
      alloc([nodeWith('a')], [pod('p', { node: 'a', memory: req, limits: { memory: mem } })])[0];
    expect(memoryOvercommitRisk(lim('17Gi', '15Gi'))).toBe(true);
    expect(nodeWarnings(lim('17Gi', '15Gi')).join()).toContain('OOM risk');
    expect(memoryOvercommitRisk(lim('17Gi', '4Gi'))).toBe(false);
    expect(nodeWarnings(lim('17Gi', '4Gi')).join()).toContain('Memory limits 106% of allocatable');
    expect(nodeWarnings(lim('8Gi', '4Gi')).join()).not.toContain('Memory limits');
  });
});

const summary = (pods: RawStatsSummary['pods'], extra: Partial<RawStatsSummary['node']> = {}) =>
  toNodeStorage({
    node: {
      fs: {
        time: '2026-01-01T00:00:00Z',
        capacityBytes: 100 * GiB,
        usedBytes: 40 * GiB,
        availableBytes: 60 * GiB,
      },
      ...extra,
    },
    pods,
  });

describe('ephemeral-storage risk', () => {
  const pods = [
    pod('web', { node: 'a', namespace: 'shop', limits: { 'ephemeral-storage': '4Gi' } }),
    pod('batch', { node: 'a', namespace: 'team-a' }),
  ];
  const storage: StorageMap = new Map([
    [
      'a',
      summary([
        {
          podRef: { name: 'web', namespace: 'shop' },
          'ephemeral-storage': { usedBytes: 3.9 * GiB },
        },
        {
          podRef: { name: 'batch', namespace: 'team-a' },
          'ephemeral-storage': { usedBytes: 5 * GiB },
        },
        { podRef: { name: 'unknown', namespace: 'x' } },
      ]),
    ],
  ]);
  const rows = ephemeralRows(pods, storage);
  it('joins usage with each Pod limit; unknown usage is left out', () => {
    expect(rows).toHaveLength(2);
    expect(rows.find(r => r.name === 'web')?.pct).toBeCloseTo(97.5);
    expect(rows.find(r => r.name === 'batch')?.limitBytes).toBeNull();
  });
  it('ranks consumers and flags Pods near their limit', () => {
    expect(topConsumers(rows, 1)[0].name).toBe('batch');
    expect(nearLimit(rows).map(r => r.name)).toEqual(['web']);
  });
  it('compares unused limits with free disk and counts unbounded Pods', () => {
    const [a] = alloc([nodeWith('a')], pods, storage);
    const l = limitsVsDisk(a, rows);
    expect(l?.unusedLimits).toBeCloseTo(0.1 * GiB);
    expect(l?.available).toBe(60 * GiB);
    expect(l?.podsWithoutLimit).toBe(1);
    expect(limitsVsDisk(alloc([nodeWith('b')])[0], rows)).toBeNull();
  });
  it('is empty without kubelet stats', () => {
    expect(ephemeralRows(pods, null)).toEqual([]);
  });
});

describe('network counters and PIDs', () => {
  const at = (iso: string, rx: number, tx: number) =>
    toNetSample({
      time: iso,
      interfaces: [
        { rxBytes: rx, txBytes: tx, rxErrors: 1 },
        { rxBytes: rx, txBytes: tx },
      ],
    });
  it('sums interfaces and computes a rate between two samples', () => {
    const a = at('2026-01-01T00:00:00Z', 1000, 500);
    const b = at('2026-01-01T00:02:00Z', 1000 + 60 * MiB, 500 + 30 * MiB);
    expect(a?.rxBytes).toBe(2000);
    const r = netRate(a, b);
    expect(r?.seconds).toBe(120);
    expect(r?.rxBytesPerSec).toBeCloseTo((2 * 60 * MiB) / 120);
  });
  it('never reports a negative rate after a counter reset', () => {
    const a = at('2026-01-01T00:00:00Z', 5000, 5000);
    const b = at('2026-01-01T00:02:00Z', 10, 10);
    expect(netRate(a, b)).toBeNull();
    expect(netRate(null, b)).toBeNull();
    expect(netRate(b, b)).toBeNull();
  });
  it('reads PIDs only when both figures are present', () => {
    expect(summary([], { rlimit: { maxpid: 4194304, curproc: 2140 } }).pids).toEqual({
      running: 2140,
      max: 4194304,
    });
    expect(summary([], { rlimit: { maxpid: 100 } }).pids).toBeNull();
    expect(summary([]).net).toBeNull();
  });
});

describe('group-by across platforms', () => {
  const pick = (nodes: ReturnType<typeof toNode>[]) => pickGroupDimension(alloc(nodes));
  it('GKE: node pool', () => {
    const p = pick([
      nodeWith('a', {
        'cloud.google.com/gke-nodepool': 'default',
        'topology.kubernetes.io/zone': 'z1',
      }),
      nodeWith('b', {
        'cloud.google.com/gke-nodepool': 'batch',
        'topology.kubernetes.io/zone': 'z1',
      }),
    ]);
    expect(p.by).toBe('pool');
  });
  it('AKS without zones: skips the single "0" zone and says so', () => {
    const p = pick([
      nodeWith('a', {
        'topology.kubernetes.io/zone': '0',
        'node.kubernetes.io/instance-type': 'D4',
      }),
      nodeWith('b', {
        'topology.kubernetes.io/zone': '0',
        'node.kubernetes.io/instance-type': 'D8',
      }),
    ]);
    expect(p.by).toBe('instanceType');
    expect(p.reason).toContain('zone has one value');
  });
  it('EKS + Karpenter: capacity type is normalised', () => {
    const rows = alloc([
      nodeWith('a', { 'karpenter.sh/capacity-type': 'spot' }),
      nodeWith('b', { 'eks.amazonaws.com/capacityType': 'ON_DEMAND' }),
    ]);
    expect(pickGroupDimension(rows).by).toBe('capacityType');
    expect(
      groupNodes(rows, 'capacityType')
        .map(g => g.key)
        .sort()
    ).toEqual(['on-demand', 'spot']);
  });
  it('bare metal with no labels: falls back to node size', () => {
    const p = pick([nodeWith('a'), toNode(rawNode('b', { cpu: '16', memory: '64Gi' }))]);
    expect(p.by).toBe('size');
    const one = pick([nodeWith('a')]);
    expect(one.by).toBe('size');
  });
  it('a custom label keeps unlabelled nodes as their own group, listed last', () => {
    const rows = alloc([
      nodeWith('a', { 'node-type': 'worker' }),
      nodeWith('b', { 'node-type': 'worker' }),
      nodeWith('c'),
    ]);
    const g = groupNodes(rows, labelGroup('node-type'));
    expect(g.map(x => [x.key, x.nodes])).toEqual([
      ['worker', 2],
      [UNLABELLED, 1],
    ]);
    expect(g[1].sample).toEqual(['c']);
  });
});

describe('verdict and attention', () => {
  it('explains a full node and what it strands', () => {
    const [a] = alloc([nodeWith('a')], [pod('p', { node: 'a', cpu: '1', memory: '15Gi' })]);
    const v = nodeVerdict(a);
    expect(v.title).toBe('Full on Memory: 1.00 GiB left');
    expect(v.detail).toContain('3,000m CPU');
    expect(v.resource).toBe('memory');
  });
  it('states NotReady and cordoned plainly', () => {
    expect(nodeVerdict(alloc([toNode(rawNode('n', { ready: false }))])[0]).tone).toBe('critical');
    expect(nodeVerdict(alloc([toNode(rawNode('c', { unschedulable: true }))])[0]).title).toContain(
      'Cordoned'
    );
  });
  it('ranks critical items first and links to the nodes', () => {
    const rows = alloc(
      [nodeWith('a'), toNode(rawNode('down', { ready: false }))],
      [pod('p', { node: 'a', cpu: '1', memory: '15Gi' })]
    );
    const items = attentionItems({
      nodes: rows,
      bottlenecks: clusterBottlenecks(rows),
      pendingPods: 2,
      pendingSummary: '2 insufficient memory',
      nearLimit: [],
      ipFailures: [],
      agents: new Map(),
      routes: { pending: 'p', reliability: 'r' },
    });
    expect(items[0]).toMatchObject({ tone: 'critical', title: '1 node NotReady' });
    expect(items.map(i => i.title)).toContain('1 node full on Memory');
    expect(items.find(i => i.title.includes('full on'))?.action).toEqual({
      type: 'nodes',
      names: ['a'],
    });
  });
  it('is empty for a healthy cluster', () => {
    const rows = alloc([nodeWith('a')]);
    expect(
      attentionItems({
        nodes: rows,
        bottlenecks: clusterBottlenecks(rows),
        pendingPods: 0,
        pendingSummary: '',
        nearLimit: [],
        ipFailures: [],
        agents: new Map(),
        routes: { pending: 'p', reliability: 'r' },
      })
    ).toEqual([]);
  });
});

describe('node composition', () => {
  it('rolls requests up by workload with an "others" slice', () => {
    const pods = [
      pod('web-a-1', {
        node: 'a',
        memory: '2Gi',
        owner: { kind: 'ReplicaSet', name: 'web-a' },
        labels: { 'pod-template-hash': 'a' },
      }),
      pod('web-a-2', {
        node: 'a',
        memory: '2Gi',
        owner: { kind: 'ReplicaSet', name: 'web-a' },
        labels: { 'pod-template-hash': 'a' },
      }),
      pod('db-0', { node: 'a', memory: '3Gi', owner: { kind: 'StatefulSet', name: 'db' } }),
      pod('x', { node: 'a', memory: '1Gi' }),
      pod('none', { node: 'a' }),
    ];
    const c = nodeComposition(pods, 'memory', 2);
    expect(c.map(s => [s.name, s.value / GiB])).toEqual([
      ['web', 4],
      ['db', 3],
      ['others (1)', 1],
    ]);
    expect(c[0].pods).toBe(2);
  });
});

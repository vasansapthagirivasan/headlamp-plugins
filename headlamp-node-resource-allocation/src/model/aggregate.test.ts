import { describe, expect, it } from 'vitest';
import {
  buildNodeAllocations,
  countsTowardNode,
  isPending,
  NodeLike,
  PodLike,
  summarizeCluster,
  UsageMap,
} from './aggregate';

const node = (name: string, cpu: string, memory: string, ready = true): NodeLike => ({
  name,
  ready,
  capacity: { cpu: '8', memory: '32Gi' },
  allocatable: { cpu, memory },
});
const pod = (
  name: string,
  nodeName: string | undefined,
  cpu: string,
  mem: string,
  phase = 'Running'
): PodLike => ({
  namespace: 'default',
  name,
  phase,
  spec: {
    nodeName,
    containers: [
      { resources: { requests: { cpu, memory: mem }, limits: { cpu: '2', memory: '4Gi' } } },
    ],
  },
});

describe('node allocation', () => {
  const nodes = [node('a', '4', '16Gi'), node('b', '4', '16Gi')];
  const pods = [
    pod('p1', 'a', '1', '4Gi'),
    pod('p2', 'a', '1500m', '2Gi'),
    pod('p3', 'b', '500m', '1Gi'),
  ];

  it('sums requests per node and divides by allocatable', () => {
    const [a, b] = buildNodeAllocations(nodes, pods, null);
    expect(a.cpuRequests).toBe(2500);
    expect(a.cpuRequestPct).toBeCloseTo(62.5);
    expect(a.memoryRequestPct).toBeCloseTo(37.5);
    expect(a.cpuLimits).toBe(4000);
    expect(a.podCount).toBe(2);
    expect(b.cpuRequests).toBe(500);
  });
  it('excludes Succeeded and Failed Pods and unscheduled Pods', () => {
    const all = [
      ...pods,
      pod('done', 'a', '3', '1Gi', 'Succeeded'),
      pod('dead', 'a', '3', '1Gi', 'Failed'),
      pod('wait', undefined, '9', '9Gi', 'Pending'),
    ];
    const [a] = buildNodeAllocations(nodes, all, null);
    expect(a.cpuRequests).toBe(2500);
    expect(a.podCount).toBe(2);
    expect(countsTowardNode(all[3])).toBe(false);
    expect(isPending(all[5])).toBe(true);
    expect(isPending(pods[0])).toBe(false);
  });
  it('reports over 100% unclamped (unusual accounting, e.g. static pods or stale allocatable)', () => {
    const over = [pod('big1', 'a', '3', '1Gi'), pod('big2', 'a', '2', '1Gi')];
    const [a] = buildNodeAllocations(nodes, over, null);
    expect(a.cpuRequestPct).toBeCloseTo(125);
  });
  it('uses allocatable, not capacity', () => {
    const [a] = buildNodeAllocations([node('a', '4', '16Gi')], [pod('p', 'a', '4', '1Gi')], null);
    expect(a.cpuRequestPct).toBe(100); // capacity is 8 cores, would have been 50%
  });
  it('counts pods lacking requests', () => {
    const bare: PodLike = {
      namespace: 'x',
      name: 'bare',
      phase: 'Running',
      spec: { nodeName: 'a', containers: [{}] },
    };
    const [a] = buildNodeAllocations(nodes, [bare], null);
    expect(a.podsWithoutRequests).toBe(1);
  });
  it('has null percentages when the node reports no allocatable', () => {
    const [a] = buildNodeAllocations([{ name: 'z', ready: true }], [], null);
    expect(a.cpuRequestPct).toBeNull();
  });
});

describe('missing metrics', () => {
  const nodes = [node('a', '4', '16Gi')];
  const pods = [pod('p1', 'a', '1', '4Gi')];
  it('shows usage as null, never 0, when Metrics API is unavailable', () => {
    const [a] = buildNodeAllocations(nodes, pods, null);
    expect(a.cpuUsage).toBeNull();
    expect(a.cpuUsagePct).toBeNull();
    expect(a.memoryUsage).toBeNull();
  });
  it('is null for a node missing from an otherwise present metrics map', () => {
    const usage: UsageMap = new Map([['other', { cpuMilli: 1, memoryBytes: 1 }]]);
    const [a] = buildNodeAllocations(nodes, pods, usage);
    expect(a.cpuUsage).toBeNull();
  });
  it('computes actual usage % against allocatable', () => {
    const usage: UsageMap = new Map([['a', { cpuMilli: 1000, memoryBytes: 4 * 1024 ** 3 }]]);
    const [a] = buildNodeAllocations(nodes, pods, usage);
    expect(a.cpuUsagePct).toBe(25);
    expect(a.memoryUsagePct).toBe(25);
  });
});

describe('cluster summary', () => {
  it('totals and keeps request % separate from usage %', () => {
    const nodes = [node('a', '4', '16Gi'), node('b', '4', '16Gi', false)];
    const pods = [pod('p1', 'a', '4', '8Gi'), pod('p2', 'b', '2', '4Gi')];
    const usage: UsageMap = new Map([
      ['a', { cpuMilli: 400, memoryBytes: 2 * 1024 ** 3 }],
      ['b', { cpuMilli: 200, memoryBytes: 1024 ** 3 }],
    ]);
    const s = summarizeCluster(buildNodeAllocations(nodes, pods, usage), 3);
    expect(s.totalNodes).toBe(2);
    expect(s.readyNodes).toBe(1);
    expect(s.pendingPods).toBe(3);
    expect(s.cpuAllocatable).toBe(8000);
    expect(s.cpuRequestPct).toBe(75);
    expect(s.cpuUsagePct).toBe(7.5);
    expect(s.memoryRequestPct).toBeCloseTo(37.5);
  });
  it('has null usage totals with no metrics', () => {
    const s = summarizeCluster(buildNodeAllocations([node('a', '4', '16Gi')], [], null), 0);
    expect(s.cpuUsage).toBeNull();
    expect(s.cpuUsagePct).toBeNull();
  });
});

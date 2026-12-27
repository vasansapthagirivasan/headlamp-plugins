/* eslint-disable no-magic-numbers -- test expectations are literal values by design */
import { describe, expect, it } from 'vitest';
import {
  availableGroupings,
  fitPerNode,
  fragmentation,
  groupNodes,
  summarizePlan,
  workloadShapes,
} from './capacity';
import { cluster, GiB, pod } from './testFixtures';

const nodes = cluster(
  [
    ['cpu-heavy', { cpu: '8', memory: '8Gi', labels: { 'karpenter.sh/nodepool': 'general' } }],
    ['mem-heavy', { cpu: '2', memory: '32Gi', labels: { 'karpenter.sh/nodepool': 'general' } }],
    ['cordoned', { unschedulable: true, labels: { 'karpenter.sh/nodepool': 'batch' } }],
  ],
  [pod('p', { node: 'cpu-heavy', cpu: '1', memory: '6Gi' })]
);

describe('replica planner', () => {
  const shape = { cpu: 1000, memory: 2 * GiB };
  const fits = fitPerNode(shape, nodes);
  it('fits per node by the tightest resource', () => {
    const by = Object.fromEntries(fits.map(f => [f.node, f]));
    expect(by['cpu-heavy']).toMatchObject({ fits: 1, limitedBy: 'memory' }); // 2Gi left
    expect(by['mem-heavy']).toMatchObject({ fits: 2, limitedBy: 'cpu' });
    expect(by.cordoned).toMatchObject({ fits: 0, excluded: 'Cordoned' });
  });
  it('totals the plan and reports capacity this shape cannot use', () => {
    const s = summarizePlan(fits);
    expect(s.total).toBe(3);
    expect(s.candidates).toBe(2);
    expect(s.strandedCpu).toBe(6000); // cpu-heavy: 7 cores free, 1 used by the replica
    expect(s.strandedMemory).toBe(28 * GiB); // mem-heavy: 32 - 2 x 2
  });
  it('respects the workload spec (selector) when given', () => {
    const f = fitPerNode(shape, nodes, { nodeSelector: { 'karpenter.sh/nodepool': 'batch' } });
    expect(f.every(x => x.fits === 0)).toBe(true);
  });
  it('caps by max-pods', () => {
    const tiny = cluster([['n', { pods: '3' }]]);
    expect(fitPerNode({ cpu: 1 }, tiny)[0]).toMatchObject({ fits: 3, limitedBy: 'pods' });
  });
});

describe('fragmentation and grouping', () => {
  it('compares total free with the largest single-node block', () => {
    const f = fragmentation(nodes);
    expect(f.cpuFreeTotal).toBe(9000);
    expect(f.cpuLargest).toEqual({ node: 'cpu-heavy', value: 7000 });
    expect(f.memoryLargest?.node).toBe('mem-heavy');
  });
  it('groups by node pool and offers only labelled groupings', () => {
    const g = groupNodes(nodes, 'pool');
    expect(g.map(r => [r.key, r.nodes, r.openNodes])).toEqual([
      ['general', 2, 2],
      ['batch', 1, 0],
    ]);
    // Node size comes from capacity, so it is always on offer.
    expect(availableGroupings(nodes)).toEqual(['pool', 'role', 'size']);
  });
});

describe('workload shapes', () => {
  it('takes per-replica requests from the newest pod and skips DaemonSets', () => {
    const rs = (name: string, cpu: string, at: string) => ({
      ...pod(name, { node: 'n', cpu }),
      createdAt: at,
      owner: { kind: 'ReplicaSet', name: 'web-abc' },
      labels: { 'pod-template-hash': 'abc' },
    });
    const shapes = workloadShapes([
      rs('old', '100m', '2026-01-01T00:00:00Z'),
      rs('new', '250m', '2026-02-01T00:00:00Z'),
      { ...pod('agent', { node: 'n', cpu: '1' }), owner: { kind: 'DaemonSet', name: 'agent' } },
    ]);
    expect(shapes).toHaveLength(1);
    expect(shapes[0]).toMatchObject({ kind: 'Deployment', name: 'web', replicas: 2 });
    expect(shapes[0].shape).toEqual({ cpu: 250 });
  });
});

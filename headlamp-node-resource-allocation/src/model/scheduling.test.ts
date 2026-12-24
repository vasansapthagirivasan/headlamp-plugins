import { describe, expect, it } from 'vitest';
import { checkNode, failureSummary, termMatches, tolerates, untoleratedTaints } from './scheduling';
import { cluster } from './testFixtures';

describe('toleration matching (core/v1 ToleratesTaint)', () => {
  const taint = { key: 'dedicated', value: 'gpu', effect: 'NoSchedule' };
  it.each([
    [{ key: 'dedicated', operator: 'Equal', value: 'gpu', effect: 'NoSchedule' }, true],
    [{ key: 'dedicated', value: 'gpu' }, true], // Equal is the default; empty effect matches all
    [{ key: 'dedicated', operator: 'Exists' }, true],
    [{ operator: 'Exists' }, true], // tolerates everything
    [{ key: 'dedicated', value: 'cpu' }, false],
    [{ key: 'dedicated', operator: 'Exists', effect: 'NoExecute' }, false],
    [{ key: 'other', operator: 'Exists' }, false],
  ])('%j -> %s', (t, expected) => {
    expect(tolerates(t, taint)).toBe(expected);
  });
  it('ignores PreferNoSchedule taints', () => {
    expect(untoleratedTaints([], [{ key: 'k', effect: 'PreferNoSchedule' }])).toHaveLength(0);
  });
});

describe('node affinity terms', () => {
  const [node] = cluster([
    ['n1', { labels: { zone: 'a', gen: '5', 'topology.kubernetes.io/zone': 'a' } }],
  ]);
  it.each([
    [{ matchExpressions: [{ key: 'zone', operator: 'In', values: ['a', 'b'] }] }, true],
    [{ matchExpressions: [{ key: 'zone', operator: 'NotIn', values: ['a'] }] }, false],
    [{ matchExpressions: [{ key: 'missing', operator: 'DoesNotExist' }] }, true],
    [{ matchExpressions: [{ key: 'gen', operator: 'Gt', values: ['4'] }] }, true],
    [{ matchExpressions: [{ key: 'gen', operator: 'Lt', values: ['4'] }] }, false],
    [{ matchFields: [{ key: 'metadata.name', operator: 'In', values: ['n1'] }] }, true],
    [{}, false], // an empty term matches nothing
  ])('%j -> %s', (term, expected) => {
    expect(termMatches(term, node)).toBe(expected);
  });
});

describe('checkNode', () => {
  const nodes = cluster([
    ['open', { labels: { disk: 'ssd' } }],
    ['cordoned', { unschedulable: true, labels: { disk: 'ssd' } }],
    [
      'notready',
      { ready: false, taints: [{ key: 'node.kubernetes.io/not-ready', effect: 'NoSchedule' }] },
    ],
    ['gpu', { extra: { 'nvidia.com/gpu': '1' }, labels: { disk: 'ssd' } }],
  ]);
  const need = { pods: 1, cpu: 500, 'nvidia.com/gpu': 1 };
  const spec = { nodeSelector: { disk: 'ssd' } };
  const verdicts = nodes.map(n => checkNode(spec, need, n));
  it('passes only the node with the GPU, the label and no cordon', () => {
    expect(verdicts.filter(v => v.pass).map(v => v.node)).toEqual(['gpu']);
  });
  it('explains each failure in scheduler terms', () => {
    const byNode = Object.fromEntries(verdicts.map(v => [v.node, v]));
    expect(byNode.open.checks.find(c => c.id === 'resources')?.detail).toBe(
      'Insufficient nvidia.com/gpu'
    );
    expect(byNode.cordoned.checks.find(c => !c.pass)?.id).toBe('unschedulable');
    expect(byNode.notready.checks.find(c => c.id === 'taints')?.pass).toBe(false);
    expect(byNode.notready.checks.find(c => c.id === 'affinity')?.pass).toBe(false);
  });
  it('lets DaemonSet-style tolerations through a cordon', () => {
    const v = checkNode(
      { tolerations: [{ key: 'node.kubernetes.io/unschedulable', operator: 'Exists' }] },
      { pods: 1 },
      nodes[1]
    );
    expect(v.pass).toBe(true);
  });
  it('summarises failures like "0/N nodes are available"', () => {
    expect(failureSummary(verdicts)).toEqual([
      { id: 'unschedulable', nodes: 1 },
      { id: 'taints', nodes: 1 },
      { id: 'affinity', nodes: 1 },
      { id: 'resources', nodes: 3 },
    ]);
  });
});

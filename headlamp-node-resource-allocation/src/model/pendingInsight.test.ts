import { describe, expect, it } from 'vitest';
import { toEvent } from './adapters';
import { formatAge } from './age';
import { buildPendingRows, closestNodes, pendingFitCounts, verdictsFor } from './pendingInsight';
import { cluster, pod } from './testFixtures';

describe('pending rows', () => {
  const rows = buildPendingRows(
    [
      pod('a', {
        cpu: '2',
        memory: '1Gi',
        status: {
          conditions: [
            {
              type: 'PodScheduled',
              status: 'False',
              reason: 'Unschedulable',
              message: '0/2 nodes are available: 2 Insufficient cpu.',
            },
          ],
        },
      }),
      pod('gated', { cpu: '1', spec: { schedulingGates: [{ name: 'kueue.x-k8s.io/admission' }] } }),
      pod('preempting', { cpu: '1', status: { nominatedNodeName: 'n1' } }),
    ],
    []
  );
  it('derives requests and falls back to the PodScheduled message', () => {
    expect(rows[0].cpuRequest).toBe(2000);
    expect(rows[0].need).toMatchObject({ cpu: 2000, pods: 1 });
    expect(rows[0].failure?.primary).toBe('insufficient-cpu');
    expect(rows[0].schedulingStatus).toBe('Unschedulable');
  });
  it('reports gated pods as gated, not as failures', () => {
    expect(rows[1].failure?.primary).toBe('scheduling-gated');
    expect(rows[1].failure?.clauses[0].text).toContain('kueue.x-k8s.io/admission');
  });
  it('flags pods the scheduler is preempting for', () => {
    expect(rows[2].schedulingStatus).toBe('Preempting');
    expect(rows[2].nominatedNode).toBe('n1');
  });
});

describe('fit counts use the scheduling pre-check, not just headroom', () => {
  const nodes = cluster(
    [
      ['roomy'],
      ['full', { pods: '1' }],
      ['cordoned', { unschedulable: true }],
      ['tainted', { taints: [{ key: 'dedicated', value: 'gpu', effect: 'NoSchedule' }] }],
    ],
    [pod('existing', { node: 'full', cpu: '100m' })]
  );
  const rows = buildPendingRows([pod('a', { cpu: '2' }), pod('b', { cpu: '8' })], []);
  it('only counts nodes that pass every evaluable filter', () => {
    const counts = pendingFitCounts(rows, nodes);
    expect(counts.get('roomy')).toBe(1); // a fits, b wants 8 of 4 cores
    expect(counts.get('full')).toBe(0); // max-pods reached
    expect(counts.get('cordoned')).toBe(0);
    expect(counts.get('tainted')).toBe(0);
  });
  it('ranks passing nodes first, then fewest failed checks', () => {
    const order = closestNodes(verdictsFor(rows[0], nodes), 4).map(v => v.node);
    expect(order[0]).toBe('roomy');
  });
  it('skips gated pods', () => {
    const gated = buildPendingRows(
      [pod('g', { cpu: '1', spec: { schedulingGates: [{ name: 'x' }] } })],
      []
    );
    expect(pendingFitCounts(gated, nodes).get('roomy')).toBe(0);
  });
});

describe('events and age', () => {
  it('flattens both core/v1 and events.k8s.io shapes', () => {
    expect(
      toEvent({
        reason: 'FailedScheduling',
        message: 'm',
        lastTimestamp: 't',
        involvedObject: { name: 'p' },
      }).message
    ).toBe('m');
    expect(
      toEvent({
        reason: 'FailedScheduling',
        note: 'n',
        regarding: { name: 'p' },
        series: { count: 3, lastObservedTime: 't2' },
      })
    ).toMatchObject({ message: 'n', lastTimestamp: 't2', count: 3 });
  });
  it('formats ages compactly', () => {
    const now = Date.parse('2026-12-24T12:00:00Z');
    expect(formatAge('2026-12-24T11:59:30Z', now)).toBe('30s');
    expect(formatAge('2026-12-24T11:18:00Z', now)).toBe('42m');
    expect(formatAge('2026-12-24T09:00:00Z', now)).toBe('3h');
    expect(formatAge('2026-12-20T12:00:00Z', now)).toBe('4d');
    expect(formatAge(undefined, now)).toBe('N/A');
  });
});

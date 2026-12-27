import { describe, expect, it } from 'vitest';
import { failureForPod, groupByReason, parseSchedulingMessage } from './pending';

describe('scheduling message parsing', () => {
  it('extracts counts and picks the dominant reason', () => {
    const f = parseSchedulingMessage(
      '0/70 nodes are available: 62 Insufficient cpu, 6 node(s) had untolerated taint {dedicated: gpu}, 2 node(s) were unschedulable. preemption: 0/70 nodes are available: 62 No preemption victims found for incoming pod.'
    );
    expect(f.totalNodes).toBe(70);
    expect(f.primary).toBe('insufficient-cpu');
    expect(f.clauses.map(c => [c.category, c.nodes])).toEqual([
      ['insufficient-cpu', 62],
      ['taint', 6],
      ['node-unschedulable', 2],
    ]);
  });
  it('does not split on commas inside taint braces', () => {
    const f = parseSchedulingMessage(
      '0/3 nodes are available: 3 node(s) had untolerated taint {a: b, c: d}.'
    );
    expect(f.clauses).toHaveLength(1);
    expect(f.primary).toBe('taint');
  });
  it.each([
    ['0/5 nodes are available: 5 Insufficient memory.', 'insufficient-memory'],
    [
      "0/5 nodes are available: 5 node(s) didn't match Pod's node affinity/selector.",
      'node-affinity',
    ],
    [
      "0/5 nodes are available: 5 node(s) didn't match pod topology spread constraints.",
      'topology-spread',
    ],
    ["0/5 nodes are available: 5 node(s) didn't match pod anti-affinity rules.", 'pod-affinity'],
    ['0/5 nodes are available: pod has unbound immediate PersistentVolumeClaims.', 'volume'],
    [
      "0/5 nodes are available: 3 node(s) didn't find available persistent volumes to bind, 2 Insufficient cpu.",
      'volume',
    ],
    ['0/5 nodes are available: 5 Insufficient nvidia.com/gpu.', 'insufficient-other'],
    ['0/2 nodes are available: 2 Insufficient ephemeral-storage.', 'insufficient-ephemeral'],
    ['0/5 nodes are available: 5 node(s) had volume node affinity conflict.', 'volume'],
    ['0/3 nodes are available: 3 Too many pods.', 'pod-capacity'],
    ['something the scheduler never said', 'unknown'],
  ])('classifies %s', (message, expected) => {
    expect(parseSchedulingMessage(message).primary).toBe(expected);
  });
  it('is not fooled by "node affinity" inside a volume conflict', () => {
    expect(
      parseSchedulingMessage(
        '0/2 nodes are available: 2 node(s) had volume node affinity conflict.'
      ).primary
    ).toBe('volume');
  });
});

describe('real Kubernetes 1.36 scheduler messages (captured from the lab)', () => {
  it.each([
    [
      '0/1 nodes are available: 1 Insufficient cpu. no new claims to deallocate, preemption: 0/1 nodes are available: 1 Preemption is not helpful for scheduling.',
      'insufficient-cpu',
      1,
    ],
    [
      '0/1 nodes are available: 1 Insufficient memory. no new claims to deallocate, preemption: 0/1 nodes are available: 1 Preemption is not helpful for scheduling.',
      'insufficient-memory',
      1,
    ],
    [
      "0/1 nodes are available: 1 node(s) didn't match Pod's node affinity/selector. no new claims to deallocate, preemption: 0/1 nodes are available: 1 Preemption is not helpful for scheduling.",
      'node-affinity',
      1,
    ],
    [
      '0/1 nodes are available: pod has unbound immediate PersistentVolumeClaims. not found',
      'volume',
      0,
    ],
  ])('%s', (message, primary, nodes) => {
    const f = parseSchedulingMessage(message);
    expect(f.primary).toBe(primary);
    expect(f.clauses).toHaveLength(1);
    expect(f.clauses[0].nodes).toBe(nodes);
    expect(f.clauses[0].text).not.toMatch(/deallocate|not found|preemption/i);
  });
});

describe('failureForPod', () => {
  const pod = { uid: 'u1', namespace: 'ns', name: 'p' };
  const ev = (message: string, ts: string, uid = 'u1', reason = 'FailedScheduling') => ({
    reason,
    message,
    lastTimestamp: ts,
    involvedObject: { kind: 'Pod', uid, name: 'p', namespace: 'ns' },
  });
  it('uses the newest FailedScheduling event for this pod', () => {
    const f = failureForPod(pod, [
      ev('0/2 nodes are available: 2 Insufficient memory.', '2026-12-24T10:00:00Z'),
      ev('0/2 nodes are available: 2 Insufficient cpu.', '2026-12-24T11:00:00Z'),
      ev('0/2 nodes are available: 2 untolerated taint.', '2026-12-24T12:00:00Z', 'other'),
      ev('Successfully assigned', '2026-12-24T13:00:00Z', 'u1', 'Scheduled'),
    ]);
    expect(f?.primary).toBe('insufficient-cpu');
  });
  it('falls back to the PodScheduled condition when events expired', () => {
    const f = failureForPod(
      { ...pod, conditionMessage: '0/2 nodes are available: 2 Insufficient cpu.' },
      []
    );
    expect(f?.primary).toBe('insufficient-cpu');
  });
  it('is null with no information', () => {
    expect(failureForPod(pod, [])).toBeNull();
  });
});

describe('grouping', () => {
  it('groups by primary reason and sends unexplained pods to unknown', () => {
    const cpu = parseSchedulingMessage('0/1 nodes are available: 1 Insufficient cpu.');
    const g = groupByReason([{ failure: cpu }, { failure: cpu }, { failure: null }]);
    expect(g.get('insufficient-cpu')).toHaveLength(2);
    expect(g.get('unknown')).toHaveLength(1);
  });
});

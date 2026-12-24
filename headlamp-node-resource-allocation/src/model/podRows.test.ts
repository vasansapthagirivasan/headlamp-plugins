import { describe, expect, it } from 'vitest';
import { ALL, buildPodRows, distinct, filterPodRows, formatResource } from './podRows';

const pod = (ns: string, name: string, phase: string, cpu?: string) => ({
  namespace: ns,
  name,
  phase,
  spec: {
    nodeName: 'n',
    containers: [{ resources: cpu ? { requests: { cpu }, limits: { cpu } } : {} }],
  },
});

describe('buildPodRows', () => {
  const rows = buildPodRows(
    [
      pod('a', 'p1', 'Running', '500m'),
      pod('b', 'p2', 'Succeeded', '1'),
      pod('a', 'p3', 'Running'),
    ],
    new Map([['a/p1', { cpuMilli: 120, memoryBytes: 1024 }]])
  );
  it('joins usage by namespace/name and leaves missing usage null, not zero', () => {
    expect(rows[0].cpuUsage).toBe(120);
    expect(rows[2].cpuUsage).toBeNull();
  });
  it('null usage map means every pod is unavailable', () => {
    expect(buildPodRows([pod('a', 'p', 'Running')], null)[0].cpuUsage).toBeNull();
  });
  it('flags finished pods as outside the totals', () => {
    expect(rows.map(r => r.countsTowardTotals)).toEqual([true, false, true]);
  });
  it('keeps unset requests undefined so the UI can say N/A', () => {
    expect(rows[2].cpuRequest.defined).toBe(false);
    expect(formatResource(rows[2].cpuRequest, String)).toBe('N/A');
    expect(formatResource(rows[0].cpuRequest, n => `${n}m`)).toBe('500m');
    expect(formatResource({ value: 5, defined: true, partial: true }, String)).toBe('≥ 5');
  });
});

describe('filters', () => {
  const rows = buildPodRows(
    [pod('a', '1', 'Running'), pod('a', '2', 'Pending'), pod('b', '3', 'Running')],
    null
  );
  it('filters by namespace and phase independently or together', () => {
    expect(filterPodRows(rows, { namespace: ALL, phase: ALL })).toHaveLength(3);
    expect(filterPodRows(rows, { namespace: 'a', phase: ALL })).toHaveLength(2);
    expect(filterPodRows(rows, { namespace: ALL, phase: 'Running' })).toHaveLength(2);
    expect(filterPodRows(rows, { namespace: 'a', phase: 'Running' }).map(r => r.name)).toEqual([
      '1',
    ]);
  });
  it('builds sorted distinct option lists', () => {
    expect(distinct(rows.map(r => r.namespace))).toEqual(['a', 'b']);
  });
});

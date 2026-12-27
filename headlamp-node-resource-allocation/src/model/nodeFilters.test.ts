import { describe, expect, it } from 'vitest';
import { NodeAllocation } from './aggregate';
import { DEFAULT_NODE_FILTER, filterNodes, isDefaultFilter, nodeWarnings } from './nodeFilters';

const n = (
  name: string,
  cpu: number,
  mem: number,
  extra: Partial<NodeAllocation> = {}
): NodeAllocation =>
  ({
    name,
    ready: true,
    cpuRequestPct: cpu,
    memoryRequestPct: mem,
    podsWithoutRequests: 0,
    podSlotsPct: 10,
    info: { roles: ['worker'], zone: 'eu-1a', pressures: [], unschedulable: false, taintCount: 0 },
    ...extra,
  } as NodeAllocation);

const rows = [
  n('worker-1', 92, 40),
  n('worker-2', 30, 88),
  n('gpu-1', 10, 10, { ready: false }),
  n('worker-3', 50, 50, {
    info: {
      roles: ['worker'],
      pressures: ['DiskPressure'],
      unschedulable: true,
      taintCount: 0,
      hardTaints: 0,
    },
  }),
];

describe('node filters', () => {
  it('passes everything with defaults', () => {
    expect(filterNodes(rows, DEFAULT_NODE_FILTER)).toHaveLength(4);
    expect(isDefaultFilter(DEFAULT_NODE_FILTER)).toBe(true);
    expect(isDefaultFilter({ ...DEFAULT_NODE_FILTER, minCpuPct: 70 })).toBe(false);
  });
  it('filters by search on name, role and zone', () => {
    expect(filterNodes(rows, { ...DEFAULT_NODE_FILTER, search: 'GPU' }).map(r => r.name)).toEqual([
      'gpu-1',
    ]);
    expect(filterNodes(rows, { ...DEFAULT_NODE_FILTER, search: 'eu-1a' })).toHaveLength(3);
  });
  it('filters by readiness and request percentages', () => {
    expect(
      filterNodes(rows, { ...DEFAULT_NODE_FILTER, readiness: 'notready' }).map(r => r.name)
    ).toEqual(['gpu-1']);
    expect(filterNodes(rows, { ...DEFAULT_NODE_FILTER, minCpuPct: 85 }).map(r => r.name)).toEqual([
      'worker-1',
    ]);
    expect(
      filterNodes(rows, { ...DEFAULT_NODE_FILTER, minMemoryPct: 85 }).map(r => r.name)
    ).toEqual(['worker-2']);
  });
  it('lists and filters on warnings', () => {
    expect(nodeWarnings(rows[3])).toEqual(['Cordoned', 'DiskPressure']);
    expect(
      filterNodes(rows, { ...DEFAULT_NODE_FILTER, onlyWithWarnings: true }).map(r => r.name)
    ).toEqual(['worker-1', 'worker-2', 'gpu-1', 'worker-3']);
  });
  it('flags high requests and risky limit overcommit', () => {
    expect(nodeWarnings(rows[0])).toEqual(['CPU requests ≥ 85%']);
    expect(nodeWarnings(rows[1])).toEqual(['Memory requests ≥ 85%']);
    const overcommitted = n('w', 10, 10, {
      memoryLimits: 160,
      memoryAllocatable: 100,
      cpuLimits: 120,
      cpuAllocatable: 100,
    });
    expect(nodeWarnings(overcommitted)).toEqual(['Memory limits 160% of allocatable']);
  });
});

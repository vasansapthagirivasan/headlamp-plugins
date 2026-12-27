/* eslint-disable no-magic-numbers -- test fixtures are literal kubelet payloads */
import { describe, expect, it } from 'vitest';
import { buildNodeAllocations, NodeLike, summarizeCluster } from './aggregate';
import { mapLimit } from './concurrency';
import { DEFAULT_NODE_FILTER, filterNodes, nodeWarnings } from './nodeFilters';
import { podResources } from './podResources';
import { formatBytes, parseMemoryBytes } from './quantity';
import { limitPosition } from './segments';
import { isSeparateFs, RawStatsSummary, StorageMap, toFsStats, toNodeStorage } from './storage';
import { GiB, MiB, pod } from './testFixtures';

/** Shape copied from a real k3s 1.36 kubelet (/stats/summary), numbers rounded. */
const fs = (capacity: number, used: number, available: number) => ({
  time: '2026-12-27T15:02:02Z',
  capacityBytes: capacity,
  usedBytes: used,
  availableBytes: available,
  inodes: 1000,
  inodesFree: 900,
  inodesUsed: 100,
});

const summary = (o: Partial<RawStatsSummary> = {}): RawStatsSummary => ({
  node: {
    nodeName: 'a',
    fs: fs(30 * GiB, 4 * GiB, 25.9 * GiB),
    runtime: { imageFs: fs(30 * GiB, 1 * GiB, 25.9 * GiB) },
  },
  pods: [
    { podRef: { name: 'web' }, 'ephemeral-storage': { usedBytes: 300 * MiB } },
    { podRef: { name: 'db' }, 'ephemeral-storage': { usedBytes: 200 * MiB } },
  ],
  ...o,
});

const node = (name: string, alloc: Record<string, string>, ready = true): NodeLike => ({
  name,
  ready,
  capacity: { cpu: '4', memory: '16Gi', 'ephemeral-storage': '30Gi' },
  allocatable: { cpu: '4', memory: '16Gi', ...alloc },
});

describe('kubelet filesystem stats', () => {
  it('reports used / capacity / available as given, without deriving one from the others', () => {
    const f = toFsStats(fs(100, 60, 35));
    // used + available = 95 < 100: reserved blocks. available stays 35, not 40.
    expect(f).toMatchObject({ capacityBytes: 100, usedBytes: 60, availableBytes: 35 });
    expect(f?.usedPct).toBeCloseTo(60);
    expect(f?.inodesUsedPct).toBeCloseTo(10);
  });
  it('derives inodes used from inodes - inodesFree when the kubelet omits it', () => {
    const f = toFsStats({ capacityBytes: 10, usedBytes: 1, inodes: 200, inodesFree: 150 });
    expect(f?.inodesUsed).toBe(50);
    expect(f?.inodesUsedPct).toBeCloseTo(25);
  });
  it('returns null without a capacity, and null fields (never 0) for missing figures', () => {
    expect(toFsStats(undefined)).toBeNull();
    expect(toFsStats({ usedBytes: 5 })).toBeNull();
    expect(toFsStats({ capacityBytes: 0 })).toBeNull();
    const f = toFsStats({ capacityBytes: 10 });
    expect(f?.usedBytes).toBeNull();
    expect(f?.usedPct).toBeNull();
    expect(f?.inodesUsedPct).toBeNull();
  });
  it('treats an image filesystem with the same statfs as the root filesystem as shared', () => {
    const root = toFsStats(fs(30, 4, 26));
    expect(isSeparateFs(root, toFsStats(fs(30, 1, 26)))).toBe(false);
    expect(isSeparateFs(root, toFsStats(fs(200, 40, 160)))).toBe(true);
    expect(toNodeStorage(summary()).imageFs).toBeNull();
  });
  it('keeps a dedicated image disk separate from the root disk', () => {
    const s = toNodeStorage(
      summary({
        node: {
          fs: fs(30 * GiB, 4 * GiB, 26 * GiB),
          runtime: { imageFs: fs(200 * GiB, 40 * GiB, 160 * GiB) },
        },
      })
    );
    expect(s.nodeFs?.capacityBytes).toBe(30 * GiB);
    expect(s.imageFs?.capacityBytes).toBe(200 * GiB);
  });
});

describe('ephemeral-storage usage from the kubelet', () => {
  it('sums the Pods ephemeral-storage usage and never adds the node filesystem', () => {
    const s = toNodeStorage(summary());
    expect(s.ephemeralUsedBytes).toBe(500 * MiB);
    expect(s.ephemeralPodsReporting).toBe(2);
    // The filesystem's 4 GiB used includes the 500 MiB: nothing is added together.
    expect(s.nodeFs?.usedBytes).toBe(4 * GiB);
  });
  it('is a measured 0 for a node with no Pods, but unknown when no Pod reports a figure', () => {
    expect(toNodeStorage(summary({ pods: [] })).ephemeralUsedBytes).toBe(0);
    expect(toNodeStorage(summary({ pods: [{ podRef: { name: 'x' } }] })).ephemeralUsedBytes).toBe(
      null
    );
    expect(toNodeStorage(undefined).ephemeralUsedBytes).toBeNull();
    expect(toNodeStorage({}).nodeFs).toBeNull();
  });
  it('counts only the Pods that report, so partial coverage is visible', () => {
    const s = toNodeStorage(
      summary({
        pods: [
          { 'ephemeral-storage': { usedBytes: 10 } },
          { 'ephemeral-storage': {} },
          { 'ephemeral-storage': { usedBytes: -1 } },
        ],
      })
    );
    expect(s.ephemeralUsedBytes).toBe(10);
    expect(s.ephemeralPodsReporting).toBe(1);
    expect(s.podsInSummary).toBe(3);
  });
});

describe('ephemeral-storage requests and limits', () => {
  it('parses Ki, Mi, Gi, decimal and exponent units into bytes', () => {
    expect(parseMemoryBytes('512Ki')).toBe(512 * 1024);
    expect(parseMemoryBytes('100Mi')).toBe(100 * MiB);
    expect(parseMemoryBytes('2Gi')).toBe(2 * GiB);
    expect(parseMemoryBytes('1G')).toBe(1e9);
    expect(parseMemoryBytes('5e9')).toBe(5e9);
    expect(parseMemoryBytes('28504952123')).toBe(28504952123);
    expect(formatBytes(2 * GiB)).toBe('2.00 GiB');
    expect(formatBytes(null)).toBe('N/A');
  });
  it('applies the scheduler rules: init peak, sidecars and overhead', () => {
    const r = podResources({
      overhead: { 'ephemeral-storage': '100Mi' },
      initContainers: [
        { name: 'seed', resources: { requests: { 'ephemeral-storage': '3Gi' } } },
        {
          name: 'log',
          restartPolicy: 'Always',
          resources: { requests: { 'ephemeral-storage': '512Mi' } },
        },
      ],
      containers: [
        {
          name: 'app',
          resources: {
            requests: { 'ephemeral-storage': '1Gi' },
            limits: { 'ephemeral-storage': '2Gi' },
          },
        },
      ],
    });
    // max(app 1Gi + sidecar 512Mi, init peak 3Gi) + overhead 100Mi
    expect(r.ephemeralRequest.value).toBe(3 * GiB + 100 * MiB);
    expect(r.ephemeralLimit.value).toBe(2 * GiB + 100 * MiB);
    expect(r.ephemeralLimit.partial).toBe(true);
  });
  it('reports "not set" rather than a zero request', () => {
    const r = podResources({ containers: [{ name: 'a', resources: { requests: { cpu: '1' } } }] });
    expect(r.ephemeralRequest).toEqual({ value: 0, defined: false, partial: false });
  });
});

describe('node allocation with storage', () => {
  const pods = [
    pod('web', {
      node: 'a',
      extra: { 'ephemeral-storage': '2Gi' },
      limits: { 'ephemeral-storage': '4Gi' },
    }),
    pod('db', { node: 'a', extra: { 'ephemeral-storage': '1Gi' } }),
    pod('done', { node: 'a', phase: 'Succeeded', extra: { 'ephemeral-storage': '9Gi' } }),
  ];

  it('divides ephemeral requests, limits and usage by ALLOCATABLE, never capacity', () => {
    const storage: StorageMap = new Map([['a', toNodeStorage(summary())]]);
    const [a] = buildNodeAllocations(
      [node('a', { 'ephemeral-storage': '20Gi' })],
      pods,
      null,
      storage
    );
    expect(a.ephemeralCapacity).toBe(30 * GiB);
    expect(a.ephemeralAllocatable).toBe(20 * GiB);
    expect(a.ephemeralRequests).toBe(3 * GiB); // the Succeeded Pod does not count
    expect(a.ephemeralRequestPct).toBeCloseTo(15);
    expect(a.ephemeralLimitPct).toBeCloseTo(20);
    expect(a.ephemeralUsage).toBe(500 * MiB);
    expect(a.ephemeralUsagePct).toBeCloseTo((500 * MiB * 100) / (20 * GiB));
    expect(a.disk?.usedPct).toBeCloseTo((4 * 100) / 30);
  });

  it('shows N/A (null) for usage and disk when the kubelet stats are missing', () => {
    const [a] = buildNodeAllocations(
      [node('a', { 'ephemeral-storage': '20Gi' })],
      pods,
      null,
      null
    );
    expect(a.ephemeralUsage).toBeNull();
    expect(a.ephemeralUsagePct).toBeNull();
    expect(a.disk).toBeNull();
    // Requests and limits come from Pod specs and are still known.
    expect(a.ephemeralRequests).toBe(3 * GiB);
  });

  it('has null percentages when the node does not advertise ephemeral-storage', () => {
    const [a] = buildNodeAllocations([{ name: 'a', ready: true }], pods, null, null);
    expect(a.ephemeralAllocatable).toBeNull();
    expect(a.ephemeralRequestPct).toBeNull();
  });

  it('summarises only the nodes that reported, and finds the fullest disk', () => {
    const full = summary({ node: { fs: fs(100, 90, 8) } });
    const storage: StorageMap = new Map([
      ['a', toNodeStorage(summary())],
      ['b', toNodeStorage(full)],
    ]);
    const nodes = [
      node('a', { 'ephemeral-storage': '20Gi' }),
      node('b', { 'ephemeral-storage': '20Gi' }),
      node('c', { 'ephemeral-storage': '20Gi' }),
    ];
    const s = summarizeCluster(buildNodeAllocations(nodes, pods, null, storage), 0);
    expect(s.ephemeralAllocatable).toBe(60 * GiB);
    expect(s.ephemeralNodes).toBe(2);
    expect(s.diskNodes).toBe(2);
    expect(s.diskCapacity).toBe(30 * GiB + 100);
    expect(s.diskMaxNode).toBe('b');
    expect(s.diskMaxPct).toBeCloseTo(90);
    // a and b both report the default two Pods (500 MiB each); c has no stats and adds nothing.
    expect(s.ephemeralUsage).toBe(1000 * MiB);
  });

  it('keeps storage totals null for an empty cluster or no stats at all', () => {
    const empty = summarizeCluster([], 0);
    expect(empty.totalNodes).toBe(0);
    expect(empty.diskCapacity).toBeNull();
    expect(empty.diskUsedPct).toBeNull();
    expect(empty.ephemeralUsage).toBeNull();
    expect(empty.ephemeralRequestPct).toBeNull();
    expect(empty.pressureCounts).toEqual({});
  });

  it('warns about full disks and inodes, and filters by disk use', () => {
    const storage: StorageMap = new Map([
      ['a', toNodeStorage(summary({ node: { fs: { ...fs(100, 90, 8), inodesUsed: 950 } } }))],
    ]);
    const rows = buildNodeAllocations(
      [node('a', { 'ephemeral-storage': '20Gi' }), node('b', { 'ephemeral-storage': '20Gi' })],
      [],
      null,
      storage
    );
    expect(nodeWarnings(rows[0])).toEqual(
      expect.arrayContaining(['Node disk ≥ 85% used', 'Inodes ≥ 85% used'])
    );
    expect(filterNodes(rows, { ...DEFAULT_NODE_FILTER, minDiskPct: 85 }).map(r => r.name)).toEqual([
      'a',
    ]);
    // "Any" keeps nodes without stats.
    expect(filterNodes(rows, DEFAULT_NODE_FILTER)).toHaveLength(2);
  });
});

describe('limit marker position', () => {
  it('places limits on the drawn bar and flags overcommit beyond it', () => {
    expect(limitPosition(500, 1000, 100)).toBeCloseTo(50);
    // Requests overcommit to 200%: the track ends at 50% of the bar.
    expect(limitPosition(1500, 1000, 50)).toBeCloseTo(75);
    expect(limitPosition(3000, 1000, 100)).toBe('beyond');
    expect(limitPosition(0, 1000, 100)).toBeNull();
    expect(limitPosition(500, null, 100)).toBeNull();
    expect(limitPosition(undefined, 1000, 100)).toBeNull();
  });
});

describe('mapLimit', () => {
  it('keeps order and never exceeds the concurrency limit', async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async n => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise(r => setTimeout(r, 5));
      inFlight--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(peak).toBe(3);
  });
  it('handles an empty list', async () => {
    expect(await mapLimit([], 4, async () => 1)).toEqual([]);
  });
});

describe('scale', () => {
  it('aggregates 500 nodes and 15,000 Pods with storage within budget', () => {
    const nodes = Array.from({ length: 500 }, (_, i) =>
      node(`n${i}`, { 'ephemeral-storage': '100Gi' })
    );
    const many = Array.from({ length: 15000 }, (_, i) =>
      pod(`p${i}`, {
        node: `n${i % 500}`,
        cpu: '100m',
        memory: '128Mi',
        extra: { 'ephemeral-storage': '1Gi' },
      })
    );
    const storage: StorageMap = new Map(nodes.map(n => [n.name, toNodeStorage(summary())]));
    const t0 = performance.now();
    const rows = buildNodeAllocations(nodes, many, null, storage);
    const s = summarizeCluster(rows, 0);
    const ms = performance.now() - t0;
    expect(s.ephemeralRequests).toBe(15000 * GiB);
    expect(rows[0].ephemeralRequestPct).toBeCloseTo(30);
    expect(ms).toBeLessThan(1500);
  });
});

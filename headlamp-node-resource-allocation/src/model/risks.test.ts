import { describe, expect, it } from 'vitest';
import { disruptions, evictedResource, evictionExposure, nearLimits, oomFindings } from './risks';
import { GiB, MiB, pod } from './testFixtures';

const oomPod = pod('oom', {
  node: 'n1',
  memory: '256Mi',
  limits: { memory: '512Mi', cpu: '500m' },
  status: {
    containerStatuses: [
      {
        name: 'app',
        restartCount: 7,
        lastState: { terminated: { reason: 'OOMKilled', exitCode: 137, finishedAt: 't' } },
      },
    ],
  },
});

describe('OOMKilled', () => {
  it('reports the container with its limit and restarts', () => {
    const [f] = oomFindings(
      [oomPod],
      new Map([['ns/oom/app', { cpuMilli: 1, memoryBytes: 500 * MiB }]])
    );
    expect(f).toMatchObject({
      container: 'app',
      restarts: 7,
      current: false,
      memoryLimit: 512 * MiB,
      memoryUsage: 500 * MiB,
    });
  });
});

describe('eviction exposure (kubelet ranking)', () => {
  const pods = [
    pod('low-prio', { node: 'n', memory: '1Gi', spec: { priority: 0 } }),
    pod('high-prio', { node: 'n', memory: '1Gi', spec: { priority: 1000 } }),
    pod('within', { node: 'n', memory: '4Gi' }),
  ];
  const usage = new Map([
    ['ns/low-prio', { cpuMilli: 0, memoryBytes: 2 * GiB }],
    ['ns/high-prio', { cpuMilli: 0, memoryBytes: 3 * GiB }],
    ['ns/within', { cpuMilli: 0, memoryBytes: 1 * GiB }],
  ]);
  it('lists only pods above request, lowest priority first', () => {
    expect(evictionExposure(pods, usage).map(e => e.pod)).toEqual(['low-prio', 'high-prio']);
  });
  it('is empty without metrics (never guessed)', () => {
    expect(evictionExposure(pods, null)).toEqual([]);
  });
});

describe('near limits', () => {
  it('flags memory and CPU at >= 90% of the limit', () => {
    const found = nearLimits(
      [oomPod],
      new Map([['ns/oom/app', { cpuMilli: 480, memoryBytes: 470 * MiB }]])
    );
    expect(found.map(f => [f.resource, Math.round(f.pct)])).toEqual([
      ['cpu', 96],
      ['memory', 92],
    ]);
  });
});

describe('disruptions', () => {
  it('reads DisruptionTarget and Evicted status, newest first, without duplicates', () => {
    const preempted = {
      ...pod('pre', { node: 'n' }),
      disruption: { reason: 'PreemptionByScheduler', at: '2026-12-24T10:00:00Z' },
    };
    const evicted = {
      ...pod('ev', { node: 'n', phase: 'Failed' }),
      statusReason: 'Evicted',
      statusMessage: 'The node was low on resource: memory.',
    };
    const d = disruptions([preempted], [evicted, preempted]);
    expect(d.map(x => x.reason)).toEqual(['PreemptionByScheduler', 'Evicted']);
    expect(evictedResource(d[1].message)).toBe('memory');
  });
});

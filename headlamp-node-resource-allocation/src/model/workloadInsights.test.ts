/* eslint-disable no-magic-numbers -- test fixtures are literal quantities */
import { describe, expect, it } from 'vitest';
import { buildInsights, idleInOverProvisioned, provisioningOf } from './workloadInsights';
import {
  cronJobOwners,
  pdbsFor,
  selectorMatches,
  toHpa,
  toPdb,
  toWorkloadObject,
} from './workloadObjects';
import { emptyRow, WorkloadRow } from './workloads';

const MiB = 1024 * 1024;

const row = (over: Partial<WorkloadRow>): WorkloadRow => ({
  ...emptyRow('ns/Deployment/web', 'Deployment', 'web', 'ns'),
  pods: 2,
  running: 2,
  podsReady: 2,
  ...over,
});

describe('provisioningOf', () => {
  it('reports missing requests before anything else', () => {
    expect(provisioningOf(row({ podsWithoutRequests: 1, cpuEfficiency: 200 }))).toBe('no-requests');
  });
  it('is unknown without any usage sample', () => {
    expect(provisioningOf(row({}))).toBe('unknown');
  });
  it('flags usage above request as under-provisioned', () => {
    expect(provisioningOf(row({ cpuEfficiency: 50, memoryEfficiency: 120 }))).toBe('under');
  });
  it('flags low efficiency only on requests that matter', () => {
    const big = row({
      cpuEfficiency: 10,
      memoryEfficiency: 60,
      sampledCpuRequest: 500,
      sampledMemoryRequest: 64 * MiB,
    });
    expect(provisioningOf(big)).toBe('over');
    const tiny = row({
      cpuEfficiency: 10,
      memoryEfficiency: 60,
      sampledCpuRequest: 50,
      sampledMemoryRequest: 64 * MiB,
    });
    expect(provisioningOf(tiny)).toBe('well');
  });
  it('sums idle requests of over-provisioned workloads only', () => {
    const rows = buildInsights(
      [
        row({
          cpuEfficiency: 10,
          sampledCpuRequest: 1000,
          cpuUsage: 100,
          memoryEfficiency: 50,
          sampledMemoryRequest: 0,
        }),
        row({
          key: 'ns/Deployment/api',
          name: 'api',
          cpuEfficiency: 90,
          sampledCpuRequest: 1000,
          cpuUsage: 900,
          memoryEfficiency: 90,
        }),
      ],
      [],
      [],
      []
    );
    expect(idleInOverProvisioned(rows).cpu).toBe(900);
  });
});

describe('health', () => {
  const deploy = (status: object, spec: object = { replicas: 3 }) =>
    toWorkloadObject('Deployment', { metadata: { name: 'web', namespace: 'ns' }, spec, status });

  it('is unavailable when no replica is ready', () => {
    const [w] = buildInsights([row({ podsReady: 0 })], [deploy({ readyReplicas: 0 })], [], []);
    expect(w.health).toBe('unavailable');
    expect(w.healthReasons).toContain('0 of 3 replicas ready');
  });
  it('is degraded when some replicas are not ready', () => {
    const [w] = buildInsights([row({})], [deploy({ readyReplicas: 2 })], [], []);
    expect(w.health).toBe('degraded');
    expect(w.desired).toBe(3);
  });
  it('reports a stuck rollout', () => {
    const [w] = buildInsights(
      [row({})],
      [
        deploy({
          readyReplicas: 3,
          conditions: [
            { type: 'Progressing', status: 'False', reason: 'ProgressDeadlineExceeded' },
          ],
        }),
      ],
      [],
      []
    );
    expect(w.health).toBe('degraded');
  });
  it('puts crash loops above replica counts', () => {
    const [w] = buildInsights([row({ crashLooping: 1 })], [deploy({ readyReplicas: 1 })], [], []);
    expect(w.health).toBe('crashloop');
  });
  it('lists pod-less objects: scaled to zero, CronJobs between runs, failed Jobs', () => {
    const objs = [
      deploy({}, { replicas: 0 }),
      toWorkloadObject('CronJob', {
        metadata: { name: 'tick', namespace: 'ns' },
        spec: { schedule: '*/5 * * * *' },
      }),
      toWorkloadObject('Job', {
        metadata: { name: 'once', namespace: 'ns' },
        status: {
          conditions: [{ type: 'Failed', status: 'True', message: 'BackoffLimitExceeded' }],
        },
      }),
      toWorkloadObject('Job', { metadata: { name: 'tick-29000000', namespace: 'ns' } }),
    ];
    const out = buildInsights([], objs, [], [], new Set(['ns/tick-29000000']));
    expect(out.map(w => [w.name, w.health])).toEqual([
      ['web', 'scaled-to-zero'],
      ['tick', 'scheduled'],
      ['once', 'failed'],
    ]);
  });
  it('is healthy when ready matches desired', () => {
    const [w] = buildInsights([row({})], [deploy({ readyReplicas: 3 }, { replicas: 3 })], [], []);
    expect(w.health).toBe('healthy');
  });
});

describe('workload objects', () => {
  it('matches label selectors with expressions', () => {
    const sel = {
      matchLabels: { app: 'web' },
      matchExpressions: [{ key: 'tier', operator: 'In', values: ['fe'] }],
    };
    expect(selectorMatches(sel, { app: 'web', tier: 'fe' })).toBe(true);
    expect(selectorMatches(sel, { app: 'web', tier: 'be' })).toBe(false);
    expect(
      selectorMatches({ matchExpressions: [{ key: 'x', operator: 'DoesNotExist' }] }, {})
    ).toBe(true);
    expect(
      selectorMatches({ matchExpressions: [{ key: 'x', operator: 'Bogus' }] }, { x: '1' })
    ).toBe(false);
  });
  it('finds PDBs by pod labels, and an empty selector matches every pod', () => {
    const pdbs = [
      toPdb({
        metadata: { name: 'web', namespace: 'ns' },
        spec: { selector: { matchLabels: { app: 'web' } }, minAvailable: 1 },
        status: { disruptionsAllowed: 0, expectedPods: 1, currentHealthy: 1, desiredHealthy: 1 },
      }),
      toPdb({ metadata: { name: 'all', namespace: 'ns' }, spec: { selector: {} } }),
      toPdb({ metadata: { name: 'other', namespace: 'x' }, spec: { selector: {} } }),
    ];
    expect(pdbsFor(pdbs, 'ns', { app: 'web' }).map(p => p.name)).toEqual(['web', 'all']);
    expect(pdbs[0].blocking).toBe(true);
    expect(pdbs[0].minAvailable).toBe('1');
  });
  it('reads HPA metrics and problems', () => {
    const h = toHpa({
      metadata: { name: 'web', namespace: 'ns' },
      spec: {
        scaleTargetRef: { kind: 'Deployment', name: 'web' },
        minReplicas: 2,
        maxReplicas: 5,
        metrics: [
          {
            type: 'Resource',
            resource: { name: 'cpu', target: { type: 'Utilization', averageUtilization: 70 } },
          },
        ],
      },
      status: {
        currentReplicas: 5,
        desiredReplicas: 5,
        currentMetrics: [
          { type: 'Resource', resource: { name: 'cpu', current: { averageUtilization: 140 } } },
        ],
        conditions: [
          { type: 'ScalingLimited', status: 'True', reason: 'TooManyReplicas' },
          {
            type: 'ScalingActive',
            status: 'False',
            reason: 'FailedGetResourceMetric',
            message: 'no metrics',
          },
        ],
      },
    });
    expect(h.metrics).toEqual([{ name: 'cpu', type: 'Resource', target: '70%', current: '140%' }]);
    expect(h.problems).toHaveLength(2);
  });
  it('maps Jobs to their CronJob from ownerReferences', () => {
    const m = cronJobOwners([
      {
        metadata: {
          name: 'backup-20241201',
          namespace: 'ns',
          ownerReferences: [{ kind: 'CronJob', name: 'backup' }],
        },
      },
      { metadata: { name: 'manual', namespace: 'ns' } },
    ]);
    expect([...m.entries()]).toEqual([['ns/backup-20241201', 'backup']]);
  });
});

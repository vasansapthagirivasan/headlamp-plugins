/* eslint-disable no-magic-numbers -- test fixtures are literal quantities */
import { describe, expect, it } from 'vitest';
import { detectCandidates, parsePromResponse, rightSizingQueries, WINDOWS } from './prom';
import { confidenceOf, decide, historyKey, podToWorkload, recommend, totals } from './rightSizing';
import { pod } from './testFixtures';
import { aggregateWorkloads } from './workloads';

const MiB = 1024 * 1024;
const DAY = 86_400;

describe('decide', () => {
  it('withholds reductions without enough history', () => {
    expect(decide(1000, 200, 'low')).toBe('need-history');
    expect(decide(1000, 200, 'medium')).toBe('decrease');
  });
  it('recommends increases at any confidence', () => {
    expect(decide(100, 300, 'low')).toBe('increase');
    expect(decide(100, 100, 'low', true)).toBe('increase');
  });
  it('keeps small changes and asks for a request when none is set', () => {
    expect(decide(1000, 900, 'high')).toBe('keep');
    expect(decide(1000, 1050, 'high')).toBe('keep');
    expect(decide(null, 100, 'low')).toBe('set');
  });
  it('never increases because of the rounding floor', () => {
    // 16 MiB request, 1 MiB × 1.2 needed, 32 MiB floor: keep, not increase.
    expect(decide(16 * MiB, 32 * MiB, 'low', false, 1.2 * MiB)).toBe('keep');
    expect(decide(16 * MiB, 64 * MiB, 'low', false, 60 * MiB)).toBe('increase');
  });
});

describe('confidenceOf', () => {
  it('needs a full week for high and a day for medium', () => {
    expect(confidenceOf(7 * DAY, 7 * DAY)).toBe('high');
    expect(confidenceOf(DAY, DAY)).toBe('medium');
    expect(confidenceOf(3 * DAY, 7 * DAY)).toBe('medium');
    expect(confidenceOf(3600, 7 * DAY)).toBe('low');
  });
});

describe('recommend', () => {
  const pods = [
    pod('web-abc-1', {
      node: 'n1',
      cpu: '1000m',
      memory: '1Gi',
      owner: { kind: 'ReplicaSet', name: 'web-abc' },
      labels: { 'pod-template-hash': 'abc' },
    }),
    pod('web-abc-2', {
      node: 'n1',
      cpu: '1000m',
      memory: '1Gi',
      owner: { kind: 'ReplicaSet', name: 'web-abc' },
      labels: { 'pod-template-hash': 'abc' },
    }),
  ];
  const workloads = aggregateWorkloads(pods, null, { cpu: 4000, memory: 8 * 1024 * MiB });
  const h = (cpuP95: number, memMax: number, samples: number) => ({
    cpuP95,
    cpuMax: cpuP95,
    memMax,
    memP95: memMax,
    samples,
    throttled: 0.01,
  });

  it('folds old rollout pods into the workload by name prefix', () => {
    const current = new Map([['ns/web-abc-1', 'ns/Deployment/web']]);
    expect(podToWorkload('ns', 'web-old-9', current, new Map([['ns', workloads]]))).toBe(
      'ns/Deployment/web'
    );
    expect(podToWorkload('ns', 'webhook-1', current, new Map([['ns', workloads]]))).toBeNull();
  });

  it('sizes CPU from P95 + 15% and memory from the peak + 20%', () => {
    const history = new Map([
      [historyKey('ns', 'web-abc-1', 'app'), h(0.2, 300 * MiB, 288)],
      [historyKey('ns', 'web-old-9', 'app'), h(0.25, 400 * MiB, 200)],
    ]);
    const [r] = recommend(history, workloads, pods, DAY, 300);
    expect(r.workload).toBe('web');
    expect(r.cpuRecommended).toBe(290); // 0.25 cores × 1.15 = 287.5m → 290m
    expect(r.memoryRecommended).toBe(480 * MiB); // 400 MiB × 1.2
    expect(r.confidence).toBe('medium');
    expect(r.cpuAction).toBe('decrease');
    expect(r.replicas).toBe(2);
    expect(totals([r]).cpuFreed).toBe((1000 - 290) * 2);
  });

  it('never reduces memory after an OOM kill', () => {
    const oomPods = pods.map(p => ({
      ...p,
      status: {
        containerStatuses: [
          { name: 'app', restartCount: 2, lastState: { terminated: { reason: 'OOMKilled' } } },
        ],
      },
    }));
    const history = new Map([[historyKey('ns', 'web-abc-1', 'app'), h(0.2, 100 * MiB, 288)]]);
    const [r] = recommend(history, workloads, oomPods, DAY, 300);
    expect(r.memoryAction).toBe('increase');
    expect(r.evidence.some(e => e.includes('OOMKilled'))).toBe(true);
  });
});

describe('prometheus helpers', () => {
  it('detects query services and skips exporters', () => {
    const c = detectCandidates([
      { namespace: 'm', name: 'prometheus-node-exporter', ports: [{ port: 9100 }] },
      { namespace: 'm', name: 'prometheus-server', ports: [{ port: 80 }] },
      { namespace: 'm', name: 'prometheus-operated', ports: [{ name: 'web', port: 9090 }] },
      { namespace: 'v', name: 'vmselect-vm', ports: [{ port: 8481 }] },
    ]);
    expect(c.map(x => x.label)).toEqual([
      'm/prometheus-operated:9090',
      'm/prometheus-server:80',
      'v/vmselect-vm:8481',
    ]);
    expect(c[2].prefix).toBe('/select/0/prometheus');
  });
  it('parses vectors and matrices and drops NaN', () => {
    const v = parsePromResponse({
      status: 'success',
      data: { result: [{ metric: { pod: 'a' }, value: [1, '0.5'] }] },
    });
    expect(v[0].values).toEqual([[1, 0.5]]);
    const m = parsePromResponse({
      status: 'success',
      data: {
        result: [
          {
            metric: {},
            values: [
              [1, '1'],
              [2, 'NaN'],
            ],
          },
        ],
      },
    });
    expect(m[0].values).toEqual([[1, 1]]);
    expect(() => parsePromResponse({ status: 'error', error: 'bad' })).toThrow('bad');
  });
  it('builds bounded subqueries', () => {
    const q = rightSizingQueries(WINDOWS.find(w => w.id === '7d')!);
    // A coarse subquery step drops workloads younger than one step: 7 d stays at 5 m.
    expect(q.cpuP95).toContain('[7d:5m]');
    expect(rightSizingQueries(WINDOWS.find(w => w.id === '30d')!).memMax).toContain('[30d:15m]');
    expect(q.memMax).toContain('max_over_time');
  });
});

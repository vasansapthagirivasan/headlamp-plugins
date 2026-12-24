/** Regression tests for the v0.3.0 calculation fixes (docs/ENGINEERING_ASSESSMENT.md, C2–C12). */
import { describe, expect, it } from 'vitest';
import { idleRequested, summarizeCluster } from './aggregate';
import { podRequestsAll, podResources } from './podResources';
import { qosOf } from './qos';
import { cluster, GiB, pod } from './testFixtures';
import { isScheduledTime, ownerOf } from './workloads';

describe('C6 in-place resize: requests follow the scheduler, not just spec', () => {
  const spec = {
    containers: [{ name: 'app', resources: { requests: { cpu: '500m', memory: '1Gi' } } }],
  };
  it('uses max(spec, allocated, actual) while a resize is in flight', () => {
    const r = podResources(spec, {
      containerStatuses: [
        {
          name: 'app',
          allocatedResources: { cpu: '1', memory: '1Gi' },
          resources: { requests: { cpu: '1', memory: '1Gi' } },
        },
      ],
    });
    expect(r.cpuRequest.value).toBe(1000); // shrunk spec, kubelet still holds 1 core
  });
  it('uses only status when the resize is Infeasible', () => {
    const r = podResources(
      { containers: [{ name: 'app', resources: { requests: { cpu: '8' } } }] },
      {
        conditions: [{ type: 'PodResizePending', status: 'True', reason: 'Infeasible' }],
        containerStatuses: [{ name: 'app', allocatedResources: { cpu: '500m' } }],
      }
    );
    expect(r.cpuRequest.value).toBe(500);
  });
  it('falls back to spec when no status is reported (pending pod)', () => {
    expect(podResources(spec, {}).cpuRequest.value).toBe(500);
  });
});

describe('C12 extended resources', () => {
  it('collects every requested resource with init and sidecar semantics', () => {
    const need = podRequestsAll({
      initContainers: [{ name: 'i', resources: { requests: { 'nvidia.com/gpu': '2' } } }],
      containers: [
        { name: 'a', resources: { requests: { cpu: '1', 'nvidia.com/gpu': '1' } } },
        { name: 'b', resources: { requests: { 'ephemeral-storage': '1Gi' } } },
      ],
    });
    expect(need).toEqual({ pods: 1, cpu: 1000, 'nvidia.com/gpu': 2, 'ephemeral-storage': GiB });
  });
  it('sums extended resources per node against allocatable', () => {
    const [n] = cluster(
      [['gpu', { extra: { 'nvidia.com/gpu': '4' } }]],
      [pod('p', { node: 'gpu', extra: { 'nvidia.com/gpu': '3' } })]
    );
    expect(n.requested['nvidia.com/gpu']).toBe(3);
    expect(n.allocatableAll['nvidia.com/gpu']).toBe(4);
    expect(n.requested.pods).toBe(1);
  });
});

describe('C2 free to schedule', () => {
  const nodes = cluster(
    [
      ['open'],
      ['cordoned', { unschedulable: true }],
      ['down', { ready: false }],
      ['over', { cpu: '1' }],
    ],
    [pod('big', { node: 'over', cpu: '3' })]
  );
  it('counts only open nodes and floors each node at zero', () => {
    const s = summarizeCluster(nodes, 0);
    expect(s.openNodes).toBe(2); // open + over
    expect(s.cpuFree).toBe(4000); // over is -2000 but cannot cancel open's 4000
  });
});

describe('C4 usage with partial metrics', () => {
  it('divides usage by the allocatable of nodes that reported', () => {
    const nodes = cluster([['a'], ['b']], [], new Map([['a', { cpuMilli: 2000, memoryBytes: 0 }]]));
    const s = summarizeCluster(nodes, 0);
    expect(s.metricsNodes).toBe(1);
    expect(s.cpuUsagePct).toBe(50); // 2 of a's 4 cores, not 2 of 8
  });
});

describe('C3 requested-but-idle is per pod', () => {
  it('does not let one pod bursting above its request hide another pod idling', () => {
    const pods = [pod('idle', { node: 'n', cpu: '1' }), pod('burst', { node: 'n', cpu: '1' })];
    const usage = new Map([
      ['ns/idle', { cpuMilli: 0, memoryBytes: 0 }],
      ['ns/burst', { cpuMilli: 3000, memoryBytes: 0 }],
    ]);
    const idle = idleRequested(pods, usage);
    expect(idle?.cpu).toBe(1000); // netting would say 0
    expect(idle?.sampledPods).toBe(2);
  });
  it('is null without PodMetrics', () => {
    expect(idleRequested([], null)).toBeNull();
  });
});

describe('C9 CronJob heuristic', () => {
  const now = Date.parse('2026-12-24T00:00:00Z');
  it('accepts a minutes-since-epoch suffix and rejects a date stamp', () => {
    expect(isScheduledTime(29_412_345, now)).toBe(true);
    expect(isScheduledTime(20_241_201, now)).toBe(false);
  });
  it('keeps date-stamped manual Jobs as Jobs', () => {
    expect(ownerOf({ ...pod('x'), owner: { kind: 'Job', name: 'backup-20241201' } })).toEqual({
      kind: 'Job',
      name: 'backup-20241201',
    });
  });
});

describe('C11 QoS fallback compares quantities, not strings', () => {
  it('treats 1 and 1000m as equal', () => {
    expect(
      qosOf({
        spec: {
          containers: [
            {
              resources: {
                requests: { cpu: '1000m', memory: '1Gi' },
                limits: { cpu: '1', memory: '1024Mi' },
              },
            },
          ],
        },
      })
    ).toBe('Guaranteed');
  });
});

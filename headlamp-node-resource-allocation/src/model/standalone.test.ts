/* eslint-disable no-magic-numbers -- test fixtures are literal manifests */
import { describe, expect, it } from 'vitest';
import { PodRow } from './adapters';
import { standalonePods, standaloneSummary } from './standalone';

const NOW = Date.parse('2026-12-28T12:00:00Z');
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW - days * DAY).toISOString();

const pod = (name: string, o: Partial<PodRow> = {}): PodRow => ({
  namespace: 'team-a',
  name,
  phase: 'Running',
  nodeName: 'worker-1',
  spec: {
    nodeName: 'worker-1',
    containers: [{ resources: { requests: { cpu: '500m', memory: '1Gi' } } }],
  },
  ...o,
});

describe('standalonePods', () => {
  const rows = standalonePods(
    [
      pod('migration-tmp', {
        createdAt: at(41),
        createdBy: 'kubectl-run',
        spec: {
          nodeName: 'worker-3',
          containers: [{ resources: { requests: { cpu: '500m', memory: '1Gi' } } }],
          volumes: [
            { name: 'scratch', emptyDir: {} },
            { name: 'shm', emptyDir: { medium: 'Memory' } },
          ],
        },
      }),
      pod('debug-shell', {
        createdAt: at(12),
        createdBy: 'kubectl-debug',
        spec: { containers: [{}] },
      }),
      pod('curl-check', {
        createdAt: at(0.1),
        createdBy: 'some-operator (linux/amd64) kubernetes/v1',
      }),
      pod('web-1', { owner: { kind: 'ReplicaSet', name: 'web-1a2b' } }),
      pod('kube-proxy-n1', { owner: { kind: 'Node', name: 'n1' } }),
    ],
    [
      {
        namespace: 'team-a',
        name: 'migration-tmp',
        node: 'worker-3',
        usedBytes: 3e9,
        limitBytes: null,
        pct: null,
      },
    ],
    NOW
  );

  it('lists only Pods without a controller, oldest first (static Pods excluded)', () => {
    expect(rows.map(r => r.name)).toEqual(['migration-tmp', 'debug-shell', 'curl-check']);
  });
  it('names the creator and counts only disk-backed emptyDirs', () => {
    expect(rows[0]).toMatchObject({
      createdBy: 'kubectl run',
      emptyDirs: 1,
      ephemeralUsedBytes: 3e9,
    });
    expect(rows[1].createdBy).toBe('kubectl debug');
    expect(rows[2].createdBy).toBe('some-operator');
    expect(rows[1].ephemeralUsedBytes).toBeNull();
  });
  it('explains the risks', () => {
    expect(rows[0].risks).toEqual(['local emptyDir data is lost with the Pod', '41 days old']);
    expect(rows[1].risks).toEqual(['12 days old', 'BestEffort: evicted first under pressure']);
    expect(rows[2].risks).toEqual(['recent']);
  });
  it('summarises count, stale Pods, local data and held requests', () => {
    expect(standaloneSummary(rows)).toEqual({
      count: 3,
      stale: 2,
      withLocalData: 1,
      cpuRequest: 1000,
      memoryRequest: 2 * 1024 ** 3,
    });
  });
  it('handles an unknown creation time and creator', () => {
    const [r] = standalonePods([pod('x', { createdAt: undefined })], [], NOW);
    expect(r).toMatchObject({ ageDays: null, createdBy: 'unknown', risks: [] });
  });
});

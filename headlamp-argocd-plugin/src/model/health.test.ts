import { describe, expect, it } from 'vitest';
import { imagesOf, liveHealth } from './health';

const meta = (generation = 1) => ({ name: 'x', namespace: 'ns', generation });

describe('liveHealth', () => {
  it('follows a Deployment rollout', () => {
    const base = { metadata: meta(), spec: { replicas: 2 } };
    expect(
      liveHealth('Deployment', {
        ...base,
        status: { observedGeneration: 1, replicas: 2, updatedReplicas: 2, availableReplicas: 2 },
      } as never)
    ).toEqual({ status: 'Healthy', facts: ['2/2 ready'] });
    expect(
      liveHealth('Deployment', {
        ...base,
        status: { observedGeneration: 1, replicas: 3, updatedReplicas: 2, availableReplicas: 1 },
      } as never)?.status
    ).toBe('Progressing');
    expect(
      liveHealth('Deployment', {
        ...base,
        status: {
          observedGeneration: 1,
          conditions: [
            { type: 'Progressing', reason: 'ProgressDeadlineExceeded', message: 'timed out' },
          ],
        },
      } as never)
    ).toMatchObject({ status: 'Degraded', message: 'timed out' });
    expect(
      liveHealth('Deployment', { metadata: meta(), spec: { paused: true }, status: {} } as never)
        ?.status
    ).toBe('Suspended');
    expect(
      liveHealth('Deployment', {
        metadata: meta(2),
        spec: {},
        status: { observedGeneration: 1 },
      } as never)?.status
    ).toBe('Progressing');
  });

  it('checks StatefulSets, DaemonSets and Jobs', () => {
    expect(
      liveHealth('StatefulSet', {
        metadata: meta(),
        spec: { replicas: 3 },
        status: { readyReplicas: 3, currentRevision: 'a', updateRevision: 'a' },
      } as never)?.status
    ).toBe('Healthy');
    expect(
      liveHealth('StatefulSet', {
        metadata: meta(),
        spec: { replicas: 3 },
        status: { readyReplicas: 3, currentRevision: 'a', updateRevision: 'b' },
      } as never)?.status
    ).toBe('Progressing');
    expect(
      liveHealth('DaemonSet', {
        metadata: meta(),
        status: { desiredNumberScheduled: 2, numberAvailable: 1, updatedNumberScheduled: 2 },
      } as never)?.facts
    ).toEqual(['1/2 ready']);
    expect(
      liveHealth('Job', {
        metadata: meta(),
        status: {
          conditions: [{ type: 'Failed', status: 'True', message: 'BackoffLimitExceeded' }],
        },
      } as never)
    ).toMatchObject({ status: 'Degraded', message: 'BackoffLimitExceeded' });
  });

  it('checks Services and PVCs, and ignores kinds without a check', () => {
    expect(
      liveHealth('Service', {
        metadata: meta(),
        spec: { type: 'LoadBalancer' },
        status: {},
      } as never)?.status
    ).toBe('Progressing');
    expect(liveHealth('Service', { metadata: meta(), spec: {} } as never)?.status).toBe('Healthy');
    expect(
      liveHealth('PersistentVolumeClaim', { metadata: meta(), status: { phase: 'Bound' } } as never)
        ?.status
    ).toBe('Healthy');
    expect(liveHealth('ConfigMap', { metadata: meta() })).toBeUndefined();
  });

  it('lists template images', () => {
    expect(
      imagesOf({
        metadata: meta(),
        spec: { template: { spec: { containers: [{ image: 'a:1' }, { image: 'b:2' }] } } },
      } as never)
    ).toEqual(['a:1', 'b:2']);
  });
});

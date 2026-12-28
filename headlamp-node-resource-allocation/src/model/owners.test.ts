/* eslint-disable no-magic-numbers -- test fixtures are literal manifests */
import { describe, expect, it } from 'vitest';
import { PodRow } from './adapters';
import { replicaSetOwners } from './owners';
import { toWorkloadObject } from './workloadObjects';
import { aggregateWorkloads, needsReplicaSetOwners, ownerOf } from './workloads';

const pod = (name: string, rs: string, labels: Record<string, string>): PodRow => ({
  namespace: 'shop',
  name,
  phase: 'Running',
  owner: { kind: 'ReplicaSet', name: rs },
  labels,
  spec: { nodeName: 'n1', containers: [{ resources: { requests: { cpu: '100m' } } }] },
});

const deployPod = pod('api-7d9f-x', 'api-7d9f', { 'pod-template-hash': '7d9f' });
const rolloutPod = pod('checkout-5c6b-y', 'checkout-5c6b', {
  'rollouts-pod-template-hash': '5c6b',
});
const operatorPod = pod('kafka-abc12-z', 'kafka-abc12', { app: 'kafka' });

describe('ReplicaSet owners', () => {
  it('keeps the Deployment shortcut and reads Argo Rollouts from their label', () => {
    expect(ownerOf(deployPod)).toEqual({ kind: 'Deployment', name: 'api' });
    expect(ownerOf(rolloutPod)).toEqual({ kind: 'Rollout', name: 'checkout' });
  });
  it('only asks for the ReplicaSet list when labels cannot tell', () => {
    expect(needsReplicaSetOwners([deployPod, rolloutPod])).toBe(false);
    expect(needsReplicaSetOwners([deployPod, operatorPod])).toBe(true);
  });
  it('uses the ReplicaSet controller when listed, else shows the ReplicaSet', () => {
    const owners = replicaSetOwners([
      {
        metadata: {
          namespace: 'shop',
          name: 'kafka-abc12',
          ownerReferences: [{ kind: 'KafkaConnect', name: 'kafka', controller: true }],
        },
      },
      { metadata: { namespace: 'shop', name: 'orphan-rs' } },
    ]);
    expect(owners.size).toBe(1);
    expect(ownerOf(operatorPod, undefined, owners)).toEqual({
      kind: 'KafkaConnect',
      name: 'kafka',
    });
    expect(ownerOf(operatorPod)).toEqual({ kind: 'ReplicaSet', name: 'kafka-abc12' });
  });
  it('rolls every revision of a Rollout into one row', () => {
    const second = pod('checkout-9a1e-q', 'checkout-9a1e', {
      'rollouts-pod-template-hash': '9a1e',
    });
    const rows = aggregateWorkloads([rolloutPod, second], null, { cpu: 1000, memory: 1 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'Rollout', name: 'checkout', pods: 2 });
  });
  it('records the controller of a controller (operator-managed StatefulSet)', () => {
    const sts = toWorkloadObject('StatefulSet', {
      metadata: {
        namespace: 'data',
        name: 'kafka-broker',
        ownerReferences: [
          { kind: 'Kafka', name: 'kafka', controller: true },
          { kind: 'ConfigMap', name: 'not-a-controller' },
        ],
      },
    });
    expect(sts.managedBy).toEqual({ kind: 'Kafka', name: 'kafka' });
    expect(toWorkloadObject('Deployment', { metadata: { name: 'api' } }).managedBy).toBeUndefined();
  });
});

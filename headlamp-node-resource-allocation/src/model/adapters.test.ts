import { describe, expect, it } from 'vitest';
import { toNode, toNodeUsage, toPod, toPodUsage } from './adapters';

describe('toNode', () => {
  it('reads readiness from the Ready condition', () => {
    const base = {
      metadata: { name: 'n' },
      status: { allocatable: { cpu: '4' }, capacity: { cpu: '8' } },
    };
    expect(
      toNode({
        ...base,
        status: { ...base.status, conditions: [{ type: 'Ready', status: 'True' }] },
      }).ready
    ).toBe(true);
    expect(
      toNode({
        ...base,
        status: { ...base.status, conditions: [{ type: 'Ready', status: 'Unknown' }] },
      }).ready
    ).toBe(false);
    expect(toNode(base).ready).toBe(false);
    expect(toNode(base).allocatable?.cpu).toBe('4');
  });
});

describe('toNode info', () => {
  it('reads roles, zone, instance type, pressures and cordon state', () => {
    const n = toNode({
      metadata: {
        name: 'n',
        labels: {
          'node-role.kubernetes.io/control-plane': '',
          'topology.kubernetes.io/zone': 'eu-1a',
          'node.kubernetes.io/instance-type': 'm5.large',
        },
      },
      spec: { unschedulable: true, taints: [{ key: 'a', effect: 'NoSchedule' }] },
      status: {
        nodeInfo: { kubeletVersion: 'v1.36.5' },
        conditions: [
          { type: 'Ready', status: 'True' },
          { type: 'DiskPressure', status: 'True' },
          { type: 'MemoryPressure', status: 'False' },
        ],
      },
    });
    expect(n.info).toMatchObject({
      roles: ['control-plane'],
      zone: 'eu-1a',
      instanceType: 'm5.large',
      kubeletVersion: 'v1.36.5',
      pressures: ['DiskPressure'],
      unschedulable: true,
      taintCount: 1,
    });
  });
  it('defaults the role to worker', () => {
    expect(toNode({ metadata: { name: 'n' } }).info?.roles).toEqual(['worker']);
  });
});

describe('toPod owner', () => {
  it('takes the controller ownerReference, labels and qosClass', () => {
    const p = toPod({
      metadata: {
        name: 'p',
        namespace: 'ns',
        labels: { a: 'b' },
        ownerReferences: [
          { kind: 'X', name: 'x' },
          { kind: 'ReplicaSet', name: 'rs', controller: true },
        ],
      },
      status: { qosClass: 'Burstable' },
    });
    expect(p.owner).toEqual({ kind: 'ReplicaSet', name: 'rs' });
    expect(p.qosClass).toBe('Burstable');
    expect(p.labels).toEqual({ a: 'b' });
  });
});

describe('toPod', () => {
  it('captures the unschedulable condition message', () => {
    const p = toPod({
      metadata: { name: 'p', namespace: 'ns', uid: 'u' },
      status: {
        phase: 'Pending',
        conditions: [
          {
            type: 'PodScheduled',
            status: 'False',
            reason: 'Unschedulable',
            message: '0/1 nodes are available',
          },
        ],
      },
      spec: { containers: [] },
    });
    expect(p.conditionReason).toBe('Unschedulable');
    expect(p.conditionMessage).toBe('0/1 nodes are available');
    expect(p.nodeName).toBeUndefined();
  });
  it('ignores the message when scheduling succeeded', () => {
    const p = toPod({
      metadata: { name: 'p', namespace: 'ns' },
      status: { phase: 'Running', conditions: [{ type: 'PodScheduled', status: 'True' }] },
      spec: { nodeName: 'n' },
    });
    expect(p.conditionMessage).toBeUndefined();
    expect(p.nodeName).toBe('n');
  });
});

describe('metrics adapters', () => {
  it('maps node metrics, converting nano-cores and Ki', () => {
    const m = toNodeUsage({
      items: [{ metadata: { name: 'a' }, usage: { cpu: '250000000n', memory: '1048576Ki' } }],
    });
    expect(m?.get('a')).toEqual({ cpuMilli: 250, memoryBytes: 1024 ** 3 });
  });
  it('returns null (unavailable) when the response is not a list', () => {
    expect(toNodeUsage(undefined)).toBeNull();
    expect(toNodeUsage({} as never)).toBeNull();
    expect(toPodUsage(undefined)).toBeNull();
  });
  it('sums pod containers', () => {
    const m = toPodUsage({
      items: [
        {
          metadata: { name: 'p', namespace: 'ns' },
          containers: [
            { usage: { cpu: '100m', memory: '10Mi' } },
            { usage: { cpu: '50m', memory: '5Mi' } },
          ],
        },
      ],
    });
    expect(m?.get('ns/p')).toEqual({ cpuMilli: 150, memoryBytes: 15 * 1024 ** 2 });
  });
});

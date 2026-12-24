/* eslint-disable no-magic-numbers -- test fixtures are literal manifests */
import { describe, expect, it } from 'vitest';
import { snapshotOf } from './snapshot';
import { node, pod, rsOwner } from './testFixtures';
import { domains, eligibility, nodeInfos, placements, tolerates } from './topology';
import { Workload } from './types';

const ZONE = 'topology.kubernetes.io/zone';
const RACKS = ['topology.kubernetes.io/rack'];

describe('topology', () => {
  const nodes = [
    node('a1', { [ZONE]: 'a', 'topology.kubernetes.io/rack': 'r1' }),
    node('a2', { [ZONE]: 'a', 'topology.kubernetes.io/rack': 'r2' }),
    node('b1', { [ZONE]: 'b', disk: 'ssd' }),
  ];
  nodes[2].spec = { taints: [{ key: 'dedicated', value: 'db', effect: 'NoSchedule' }] };

  it('groups nodes by zone and rack', () => {
    const d = domains(nodeInfos(snapshotOf({ nodes, pods: [] }), ZONE, RACKS));
    expect(d.map(z => [z.zone, z.racks.map(r => r.rack)])).toEqual([
      ['a', ['r1', 'r2']],
      ['b', ['(none)']],
    ]);
  });

  it('applies tolerations, selectors and node affinity like the scheduler', () => {
    const [, , b1] = nodeInfos(snapshotOf({ nodes, pods: [] }), ZONE, RACKS);
    expect(eligibility({ containers: [] }, b1).reasons[0]).toContain(
      'taint dedicated=db:NoSchedule'
    );
    expect(
      eligibility(
        {
          containers: [],
          tolerations: [{ key: 'dedicated', operator: 'Equal', value: 'db' }],
          nodeSelector: { disk: 'ssd' },
        },
        b1
      ).eligible
    ).toBe(true);
    expect(tolerates({ operator: 'Exists' }, { key: 'x', effect: 'NoExecute' })).toBe(true);
    expect(
      tolerates(
        { key: 'x', operator: 'Equal', value: 'y', effect: 'NoSchedule' },
        { key: 'x', value: 'y', effect: 'NoExecute' }
      )
    ).toBe(false);
    const affinity = {
      nodeAffinity: {
        requiredDuringSchedulingIgnoredDuringExecution: {
          nodeSelectorTerms: [{ matchExpressions: [{ key: ZONE, operator: 'In', values: ['b'] }] }],
        },
      },
    };
    const [a1] = nodeInfos(snapshotOf({ nodes, pods: [] }), ZONE, RACKS);
    expect(eligibility({ containers: [], affinity }, a1).reasons).toEqual([
      'required node affinity',
    ]);
  });

  it('flags replicas stacked on one node and a violated spread constraint', () => {
    const dep: Workload = {
      metadata: { name: 'web', namespace: 'default' },
      spec: {
        template: {
          spec: {
            containers: [],
            topologySpreadConstraints: [
              { maxSkew: 1, topologyKey: ZONE, whenUnsatisfiable: 'DoNotSchedule' },
            ],
          },
        },
      },
    };
    const rs: Workload = {
      metadata: {
        name: 'web-1',
        namespace: 'default',
        ownerReferences: [{ kind: 'Deployment', name: 'web', controller: true }],
      },
    };
    const pods = [0, 1, 2].map(i => pod(`web-${i}`, { node: 'a1', owner: rsOwner('web-1') }));
    const s = snapshotOf({ nodes, pods, deployments: [dep], replicaSets: [rs], jobs: [] });
    const [p] = placements(s, nodeInfos(s, ZONE, RACKS), ZONE);
    expect(p.ref).toMatchObject({ kind: 'Deployment', name: 'web' });
    expect(p.maxPerNode).toBe(3);
    expect(p.eligibleNodes).toBe(2);
    const zone = p.spreads.find(x => x.key === ZONE);
    expect(zone).toMatchObject({ counts: { a: 3 }, skew: 0 });
    const text = p.findings.map(f => f.text).join(' ');
    expect(text).toContain('All 3 replicas run on one node (a1)');
    expect(p.severity).toBe('error');
  });
});

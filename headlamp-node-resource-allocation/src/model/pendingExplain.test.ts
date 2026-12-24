/* eslint-disable no-magic-numbers -- test fixtures are literal quantities */
import { describe, expect, it } from 'vitest';
import { claimStatuses, constraintsOf, explain } from './pendingExplain';
import { buildPendingRows, verdictsFor } from './pendingInsight';
import { cluster, pod } from './testFixtures';

const nodes = cluster(
  [['n1', { cpu: '2', memory: '4Gi' }]],
  [pod('busy', { node: 'n1', cpu: '1500m' })]
);
const row = (p: ReturnType<typeof pod>) => buildPendingRows([p], [])[0];

describe('explain', () => {
  it('names the shortage and the best node for an insufficient-CPU pod', () => {
    const r = row(pod('hog', { cpu: '64' }));
    const why = explain(r, verdictsFor(r, nodes), []);
    expect(why.headline).toBe(
      'No node passes: Needs 64 cores cpu; the most free on any otherwise eligible node is 500m (n1).'
    );
    expect(why.points.some(p => p.startsWith('Needs'))).toBe(false); // not repeated under the headline
    expect(why.beyondChecks).toBe(false);
  });

  it('puts an unbound PVC first even when nodes pass every evaluable check', () => {
    const r = row(
      pod('db', {
        cpu: '100m',
        spec: { volumes: [{ name: 'data', persistentVolumeClaim: { claimName: 'data-db' } }] },
      })
    );
    const claims = claimStatuses(r.pod.spec, [
      { name: 'data-db', phase: 'Pending', storageClass: 'fast' },
    ]);
    const why = explain(r, verdictsFor(r, nodes), claims);
    expect(why.headline).toContain('Waiting for storage: PVC data-db is not bound');
    expect(why.fixes[0]).toContain('StorageClass');
  });

  it('never claims a fit: passing nodes mean an unevaluated filter blocks', () => {
    const r = row(
      pod('spread', {
        cpu: '100m',
        spec: {
          topologySpreadConstraints: [
            { maxSkew: 1, topologyKey: 'zone', whenUnsatisfiable: 'DoNotSchedule' },
          ],
        },
      })
    );
    const why = explain(r, verdictsFor(r, nodes), []);
    expect(why.beyondChecks).toBe(true);
    expect(why.headline).toContain('something it cannot evaluate is blocking');
    expect(why.points.join(' ')).toContain('1 topology spread constraint(s) with DoNotSchedule');
  });

  it('explains scheduling gates without blaming the cluster', () => {
    const r = row(
      pod('gated', { cpu: '100m', spec: { schedulingGates: [{ name: 'example.com/q' }] } })
    );
    expect(explain(r, verdictsFor(r, nodes), []).headline).toContain(
      'Held by scheduling gate example.com/q'
    );
  });
});

describe('claimStatuses', () => {
  const spec = {
    volumes: [
      { persistentVolumeClaim: { claimName: 'a' } },
      { persistentVolumeClaim: { claimName: 'b' } },
    ],
  };
  it('reports missing, bound and unreadable claims', () => {
    expect(
      claimStatuses(spec, [{ name: 'a', phase: 'Bound', volumeName: 'pv-1' }]).map(c => c.state)
    ).toEqual(['bound', 'missing']);
    expect(claimStatuses(spec, null).map(c => c.state)).toEqual(['unknown', 'unknown']);
  });
});

describe('constraintsOf', () => {
  it('renders selectors, affinity terms and tolerations as text', () => {
    const c = constraintsOf({
      nodeSelector: { disktype: 'ssd' },
      tolerations: [{ key: 'gpu', operator: 'Exists', effect: 'NoSchedule' }],
      affinity: {
        nodeAffinity: {
          requiredDuringSchedulingIgnoredDuringExecution: {
            nodeSelectorTerms: [
              { matchExpressions: [{ key: 'zone', operator: 'In', values: ['a', 'b'] }] },
            ],
          },
        },
      },
    });
    const byLabel = Object.fromEntries(c.map(x => [x.label, x.values]));
    expect(byLabel['Node selector']).toEqual(['disktype=ssd']);
    expect(byLabel['Required node affinity']).toEqual(['zone In (a, b)']);
    expect(byLabel.Tolerations).toEqual(['gpu exists:NoSchedule']);
  });
});

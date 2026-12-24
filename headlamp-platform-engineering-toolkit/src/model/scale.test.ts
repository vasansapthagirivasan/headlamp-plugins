/* eslint-disable no-magic-numbers -- synthetic cluster sizes */
import { describe, expect, it } from 'vitest';
import { brokenReferences, buildGraph, impactOf } from './graph';
import { intentRows } from './intent';
import { allRouteEdges } from './routing';
import { serviceIndex, viewService } from './services';
import { snapshotOf } from './snapshot';
import { viewPvcs } from './storage';
import { ingress, node, pod, slice, svc } from './testFixtures';
import { nodeInfos, placements } from './topology';
import { NetworkPolicy, Pvc, Workload } from './types';

const NODES = 100;
const NAMESPACES = 50;
const APPS_PER_NS = 40;
const REPLICAS = 5;

/** 100 nodes, 50 namespaces x 40 apps x 5 replicas = 10,000 pods, 2,000 Services and slices. */
function bigCluster() {
  const nodes = Array.from({ length: NODES }, (_, i) =>
    node(`n${i}`, { 'topology.kubernetes.io/zone': `z${i % 3}` })
  );
  const pods = [];
  const services = [];
  const slices = [];
  const deployments: Workload[] = [];
  const replicaSets: Workload[] = [];
  const pvcs: Pvc[] = [];
  const policies: NetworkPolicy[] = [];
  const ingresses = [];
  for (let n = 0; n < NAMESPACES; n++) {
    const ns = `ns${n}`;
    policies.push({
      metadata: { name: 'deny', namespace: ns },
      spec: { podSelector: {}, policyTypes: ['Ingress'] },
    });
    for (let a = 0; a < APPS_PER_NS; a++) {
      const app = `app${a}`;
      deployments.push({
        metadata: {
          name: app,
          namespace: ns,
          generation: 1,
          annotations: { 'deployment.kubernetes.io/revision': '1' },
        },
        spec: {
          replicas: REPLICAS,
          selector: { matchLabels: { app } },
          template: { spec: { containers: [{ name: 'c', image: 'x:1' }] } },
        },
        status: {
          observedGeneration: 1,
          readyReplicas: REPLICAS,
          availableReplicas: REPLICAS,
          updatedReplicas: REPLICAS,
        },
      });
      replicaSets.push({
        metadata: {
          name: `${app}-h`,
          namespace: ns,
          labels: { 'pod-template-hash': 'h' },
          annotations: { 'deployment.kubernetes.io/revision': '1' },
          ownerReferences: [{ kind: 'Deployment', name: app, controller: true }],
        },
      });
      const eps = [];
      for (let r = 0; r < REPLICAS; r++) {
        const name = `${app}-h-${r}`;
        pods.push(
          pod(name, {
            ns,
            node: `n${(n * APPS_PER_NS + a + r) % NODES}`,
            labels: { app, 'pod-template-hash': 'h' },
            owner: { kind: 'ReplicaSet', name: `${app}-h`, controller: true },
            containers: [
              {
                name: 'c',
                image: 'x:1',
                ports: [{ name: 'http', containerPort: 8080 }],
                env: [
                  { name: 'CFG', valueFrom: { configMapKeyRef: { name: `${app}-cfg`, key: 'k' } } },
                ],
              },
            ],
            spec: { volumes: [{ name: 'd', persistentVolumeClaim: { claimName: `${app}-data` } }] },
          })
        );
        eps.push({ pod: name, ip: `10.${n}.${a}.${r}` });
      }
      services.push(svc(app, { app }, [{ name: 'http', port: 80, targetPort: 'http' }], { ns }));
      slices.push(slice(app, eps, { ns, name: `${app}-s` }));
      pvcs.push({
        metadata: { name: `${app}-data`, namespace: ns },
        spec: { storageClassName: 'std', resources: { requests: { storage: '1Gi' } } },
        status: { phase: 'Bound' },
      });
      if (a === 0)
        ingresses.push({
          ...ingress(`${app}-ing`, `${app}.${ns}.example.com`, app, 80),
          metadata: { name: `${app}-ing`, namespace: ns },
        });
    }
  }
  return snapshotOf({
    nodes,
    pods,
    services,
    endpointSlices: slices,
    deployments,
    replicaSets,
    jobs: [],
    pvcs,
    pvs: [],
    storageClasses: [],
    networkPolicies: policies,
    ingresses,
    configMaps: [],
    secrets: [],
    serviceAccounts: [],
    events: [],
  });
}

const time = <T>(f: () => T): [T, number] => {
  const t = performance.now();
  const r = f();
  return [r, performance.now() - t];
};

/** Generous: CI runners are slow and run tests in parallel. Locally each step is ~10x faster. */
const BUDGET_MS = 3000;

describe('large clusters', () => {
  const s = bigCluster();

  it('builds the relationship graph for 10,000 pods', () => {
    const [g, ms] = time(() => buildGraph(s));
    expect(g.nodes.size).toBeGreaterThan(14_000);
    expect(ms).toBeLessThan(BUDGET_MS);
    const [impact, ims] = time(() => impactOf(g, 'ConfigMap/ns0/app0-cfg'));
    expect(impact.byKind.Pod).toBe(REPLICAS);
    expect(impact.byKind.Ingress).toBe(1);
    expect(ims).toBeLessThan(BUDGET_MS);
    // Distinct missing objects: one ConfigMap per app, the default ServiceAccount per namespace
    // and the "std" StorageClass (the synthetic cluster lists none of them).
    const missing = new Set(brokenReferences(g).map(b => b.to));
    expect(missing.size).toBe(NAMESPACES * APPS_PER_NS + NAMESPACES + 1);
  });

  it('evaluates 2,000 Services, routes, workloads, claims and placement within budget', () => {
    const [views, ms] = time(() => {
      const idx = serviceIndex(s);
      return (s.services ?? []).map(x => viewService(x, idx));
    });
    expect(views.every(v => v.ready === REPLICAS)).toBe(true);
    expect(ms).toBeLessThan(BUDGET_MS);
    const [, rms] = time(() => allRouteEdges(s));
    const [rows, ims] = time(() => intentRows(s));
    expect(rows.filter(r => r.status === 'in-sync')).toHaveLength(NAMESPACES * APPS_PER_NS);
    const [pvcs, sms] = time(() => viewPvcs(s));
    expect(pvcs).toHaveLength(NAMESPACES * APPS_PER_NS);
    const [places, pms] = time(() =>
      placements(s, nodeInfos(s, 'topology.kubernetes.io/zone', []), 'topology.kubernetes.io/zone')
    );
    expect(places).toHaveLength(NAMESPACES * APPS_PER_NS);
    [rms, ims, sms, pms].forEach(x => expect(x).toBeLessThan(BUDGET_MS));
  });
});

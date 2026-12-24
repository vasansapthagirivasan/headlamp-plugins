/* eslint-disable no-magic-numbers -- test fixtures are literal manifests */
import { describe, expect, it } from 'vitest';
import { stripSecretValues } from '../api/sources';
import { brokenReferences, buildGraph, impactOf, walk } from './graph';
import { mapSelectorMatches, selectorMatches } from './labels';
import { ownerChain, ownerIndex, workloadOf } from './owners';
import { allRouteEdges, routeEdges } from './routing';
import { resolveTargetPort, serviceIndex, viewService } from './services';
import { snapshotOf } from './snapshot';
import { ingress, pod, rsOwner, slice, svc } from './testFixtures';
import { Route, Workload } from './types';

describe('selectors', () => {
  it('applies matchLabels and every expression operator', () => {
    const sel = {
      matchLabels: { app: 'web' },
      matchExpressions: [
        { key: 'tier', operator: 'In', values: ['fe', 'be'] },
        { key: 'canary', operator: 'DoesNotExist' },
      ],
    };
    expect(selectorMatches(sel, { app: 'web', tier: 'fe' })).toBe(true);
    expect(selectorMatches(sel, { app: 'web', tier: 'db' })).toBe(false);
    expect(selectorMatches(sel, { app: 'web', tier: 'fe', canary: 'y' })).toBe(false);
  });
  it('empty LabelSelector matches all, null matches none, empty Service map selects nothing', () => {
    expect(selectorMatches({}, { a: 'b' })).toBe(true);
    expect(selectorMatches(null, { a: 'b' })).toBe(false);
    expect(mapSelectorMatches({}, { a: 'b' })).toBe(false);
  });
  it('fails closed on an unknown operator', () => {
    expect(
      selectorMatches({ matchExpressions: [{ key: 'a', operator: 'Like' }] }, { a: 'x' })
    ).toBe(false);
  });
});

describe('service topology', () => {
  const web = pod('web-1', {
    labels: { app: 'web' },
    containers: [{ name: 'app', ports: [{ name: 'http', containerPort: 8080 }] }],
  });
  const web2 = pod('web-2', {
    labels: { app: 'web' },
    containers: [{ name: 'app', ports: [{ containerPort: 9090 }] }],
    ready: false,
  });

  it('resolves named and numeric target ports per pod', () => {
    expect(resolveTargetPort({ port: 80, targetPort: 'http' }, web)).toEqual({
      container: 'app',
      port: 8080,
      declared: true,
    });
    expect(resolveTargetPort({ port: 80, targetPort: 'http' }, web2).port).toBeNull();
    expect(resolveTargetPort({ port: 80, targetPort: 7000 }, web)).toMatchObject({
      port: 7000,
      declared: false,
    });
  });

  it('counts ready endpoints per pod and flags a named port missing on a pod', () => {
    const s = snapshotOf({
      pods: [web, web2],
      services: [svc('web', { app: 'web' }, [{ name: 'http', port: 80, targetPort: 'http' }])],
      endpointSlices: [
        slice('web', [
          { pod: 'web-1', ip: '10.1.0.1' },
          { pod: 'web-2', ip: '10.1.0.2', ready: false },
        ]),
      ],
    });
    const v = viewService(s.services![0], serviceIndex(s));
    expect(v.pods).toHaveLength(2);
    expect(v.ready).toBe(1);
    expect(v.notReady).toBe(1);
    expect(v.findings.map(f => f.text).join(' ')).toContain('not declared on 1 pod(s) (web-2)');
    expect(v.health).toBe('error');
    expect(v.dnsName).toBe('web.default.svc.cluster.local');
  });

  it('reports a selector that matches nothing as an error', () => {
    const s = snapshotOf({ pods: [web], services: [svc('api', { app: 'api' }, [{ port: 80 }])] });
    const v = viewService(s.services![0], serviceIndex(s));
    expect(v.health).toBe('error');
    expect(v.findings[0].text).toContain('matches no running pod');
  });

  it('does not count completed pods as backends', () => {
    const done = pod('job-1', { labels: { app: 'web' }, phase: 'Succeeded' });
    const s = snapshotOf({ pods: [done], services: [svc('web', { app: 'web' }, [{ port: 80 }])] });
    expect(viewService(s.services![0], serviceIndex(s)).pods).toHaveLength(0);
  });
});

describe('routing', () => {
  it('maps Ingress rules to services with TLS', () => {
    const edges = allRouteEdges(
      snapshotOf({ ingresses: [ingress('web', 'web.example.com', 'web', 80, 'web-tls')] })
    );
    expect(edges).toEqual([
      expect.objectContaining({
        via: 'Ingress',
        host: 'web.example.com',
        service: 'web',
        port: '80',
        tls: true,
        tlsSecret: 'web-tls',
      }),
    ]);
  });

  it('maps HTTPRoute backends, reports rejection and ignores non-Service backends', () => {
    const route: Route = {
      metadata: { name: 'r', namespace: 'app' },
      spec: {
        parentRefs: [{ name: 'gw', namespace: 'infra', sectionName: 'https' }],
        hostnames: ['a.example.com'],
        rules: [
          {
            matches: [{ path: { value: '/api' } }],
            backendRefs: [
              { name: 'api', port: 8080, weight: 90 },
              { name: 'bucket', kind: 'Bucket', group: 'example.com' },
            ],
          },
        ],
      },
      status: {
        parents: [
          {
            parentRef: { name: 'gw' },
            conditions: [
              { type: 'Accepted', status: 'True' },
              { type: 'ResolvedRefs', status: 'False', message: 'backend not found' },
            ],
          },
        ],
      },
    };
    const gw = {
      metadata: { name: 'gw', namespace: 'infra' },
      spec: { listeners: [{ name: 'https', port: 443, protocol: 'HTTPS' }] },
    };
    const edges = routeEdges('HTTPRoute', route, [gw]);
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({
      service: 'api',
      serviceNamespace: 'app',
      path: '/api',
      tls: true,
      parents: ['infra/gw/https'],
      accepted: true,
      acceptedMessage: 'backend not found',
    });
  });
});

describe('ownership', () => {
  it('climbs Pod → ReplicaSet → Deployment', () => {
    const rs: Workload = {
      metadata: {
        name: 'web-7d9',
        namespace: 'default',
        ownerReferences: [{ kind: 'Deployment', name: 'web', controller: true }],
      },
    };
    const p = pod('web-7d9-x', { owner: rsOwner('web-7d9') });
    const idx = ownerIndex(snapshotOf({ replicaSets: [rs], jobs: [] }));
    expect(ownerChain(p, idx).map(r => r.kind)).toEqual(['ReplicaSet', 'Deployment']);
    expect(workloadOf(p, idx)).toEqual({ kind: 'Deployment', namespace: 'default', name: 'web' });
  });
});

describe('relationship graph', () => {
  const p = pod('web-1', {
    labels: { app: 'web' },
    node: 'n1',
    containers: [
      {
        name: 'app',
        env: [
          { name: 'DB', valueFrom: { secretKeyRef: { name: 'db-creds', key: 'url' } } },
          {
            name: 'FLAG',
            valueFrom: { configMapKeyRef: { name: 'flags', key: 'x', optional: true } },
          },
        ],
      },
    ],
    spec: {
      volumes: [{ name: 'data', persistentVolumeClaim: { claimName: 'data' } }],
    },
  });
  const s = snapshotOf({
    pods: [p],
    services: [svc('web', { app: 'web' }, [{ port: 80 }])],
    ingresses: [ingress('web', 'web.example.com', 'web', 80)],
    configMaps: [],
    secrets: [{ metadata: { name: 'db-creds', namespace: 'default' } }],
    pvcs: null, // not readable
    nodes: [{ metadata: { name: 'n1' } }],
  });
  const g = buildGraph(s);

  it('links Ingress → Service → Pod → Secret / PVC / Node', () => {
    const deps = walk(g, 'Ingress/default/web', false);
    expect([...deps.keys()]).toEqual(
      expect.arrayContaining([
        'Service/default/web',
        'Pod/default/web-1',
        'Secret/default/db-creds',
        'PersistentVolumeClaim/default/data',
        'Node/n1',
      ])
    );
  });

  it('impact of a Secret reaches the pod, the Service and the Ingress', () => {
    const impact = impactOf(g, 'Secret/default/db-creds');
    expect(impact.byKind).toEqual({ Pod: 1, Service: 1, Ingress: 1 });
  });

  it('flags missing references, marks optional ones, never blames an unreadable list', () => {
    const broken = brokenReferences(g);
    const flags = broken.find(b => b.to === 'ConfigMap/default/flags');
    expect(flags?.severity).toBe('info');
    // PVCs could not be listed: unverified, not broken.
    expect(broken.find(b => b.to.startsWith('PersistentVolumeClaim'))).toBeUndefined();
    expect(g.nodes.get('PersistentVolumeClaim/default/data')?.unverified).toBe(true);
    // ServiceAccounts were not listed either.
    expect(g.nodes.get('ServiceAccount/default/default')?.unverified).toBe(true);
  });
});

describe('secret handling', () => {
  it('keeps only public certificate fields and key names, never the private key', () => {
    const out = stripSecretValues({
      items: [
        {
          metadata: { name: 'tls', namespace: 'default' },
          type: 'kubernetes.io/tls',
          data: { 'tls.crt': 'CERT', 'tls.key': 'PRIVATE', 'ca.crt': 'CA' },
        },
      ],
    });
    expect(JSON.stringify(out)).not.toContain('PRIVATE');
    expect(out.items[0].certs).toEqual({ tlsCrt: 'CERT', caCrt: 'CA' });
    expect(out.items[0].keys).toEqual(['tls.crt', 'tls.key', 'ca.crt']);
  });
});

describe('lab regressions', () => {
  it('scopes owner references to cluster-scoped kinds cluster-wide', () => {
    const g = buildGraph(
      snapshotOf({
        nodes: [{ metadata: { name: 'cp' } }],
        secrets: [
          {
            metadata: {
              name: 'cp.node-password',
              namespace: 'kube-system',
              ownerReferences: [{ kind: 'Node', name: 'cp' }],
            },
          },
        ],
      })
    );
    expect(brokenReferences(g)).toEqual([]);
    expect(g.out.get('Secret/kube-system/cp.node-password')?.[0].to).toBe('Node/cp');
  });
});

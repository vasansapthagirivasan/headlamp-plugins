/* eslint-disable no-magic-numbers -- test fixtures are literal manifests */
import { describe, expect, it } from 'vitest';
import { dnsOf, exposureSummary, portConflicts } from './exposure';
import { viewGateway } from './routing';
import { pod, svc } from './testFixtures';

describe('node-level exposure', () => {
  const a = pod('a', {
    node: 'n1',
    containers: [{ name: 'c', ports: [{ containerPort: 80, hostPort: 8080 }] }],
  });
  const b = pod('b', {
    node: 'n1',
    containers: [{ name: 'c', ports: [{ containerPort: 8080 }] }],
    spec: { hostNetwork: true },
  });
  const c = pod('c', {
    node: 'n2',
    containers: [{ name: 'c', ports: [{ containerPort: 80, hostPort: 8080 }] }],
  });

  it('detects two pods binding the same node port, not the same port on different nodes', () => {
    const conflicts = portConflicts([a, b, c], []);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ node: 'n1', port: 8080, protocol: 'TCP' });
    expect(conflicts[0].users.map(u => u.via).sort()).toEqual(['hostNetwork', 'hostPort']);
  });

  it('detects a hostPort colliding with a NodePort', () => {
    const np = svc('np', { app: 'x' }, [{ port: 80, nodePort: 8080 }], { type: 'NodePort' });
    const s = exposureSummary([c], [np]);
    expect(s.conflicts).toHaveLength(1);
    expect(s.nodePortServices).toBe(1);
    expect(s.findings[0].text).toContain('8080/TCP on n2');
  });

  it('ignores completed pods', () => {
    const done = pod('d', {
      node: 'n1',
      phase: 'Succeeded',
      containers: [{ name: 'c', ports: [{ containerPort: 1, hostPort: 8080 }] }],
    });
    expect(portConflicts([a, done], [])).toHaveLength(0);
  });
});

describe('dns', () => {
  it('explains the hostNetwork ClusterFirst fallback', () => {
    const d = dnsOf(pod('h', { spec: { hostNetwork: true } }));
    expect(d.effective).toContain('Default');
    expect(d.finding?.severity).toBe('warning');
  });
  it('lists the cluster search path for ClusterFirst', () => {
    expect(dnsOf(pod('p', { ns: 'shop' })).searches[0]).toBe('shop.svc.cluster.local');
  });
});

describe('gateway status', () => {
  it('reads accepted / programmed and listener problems', () => {
    const v = viewGateway({
      metadata: { name: 'gw', namespace: 'infra' },
      spec: {
        gatewayClassName: 'traefik',
        listeners: [
          {
            name: 'https',
            port: 443,
            protocol: 'HTTPS',
            tls: { certificateRefs: [{ name: 'gw-tls' }] },
          },
        ],
      },
      status: {
        conditions: [
          { type: 'Accepted', status: 'True' },
          { type: 'Programmed', status: 'False' },
        ],
        listeners: [
          {
            name: 'https',
            attachedRoutes: 2,
            conditions: [
              { type: 'ResolvedRefs', status: 'False', message: 'secret gw-tls not found' },
            ],
          },
        ],
      },
    });
    expect(v.accepted).toBe(true);
    expect(v.programmed).toBe(false);
    expect(v.listeners[0]).toMatchObject({ tlsSecrets: ['infra/gw-tls'], attachedRoutes: 2 });
    expect(v.findings.map(f => f.text).join(' ')).toContain('secret gw-tls not found');
  });
});

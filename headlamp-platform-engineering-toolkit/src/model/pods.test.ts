/* eslint-disable no-magic-numbers -- test fixtures are literal manifests */
import { describe, expect, it } from 'vitest';
import {
  cidrContains,
  connectivity,
  describePolicy,
  isolationOf,
  namespacePosture,
} from './netpol';
import { imageParts, probeText, viewPod } from './podArch';
import { incomingPaths, outgoingTargets } from './podTraffic';
import { ingressEdges } from './routing';
import { serviceIndex } from './services';
import { snapshotOf } from './snapshot';
import { ingress, pod, slice, svc } from './testFixtures';
import { NetworkPolicy, Pod } from './types';

const multi: Pod = {
  ...pod('web-1', { labels: { app: 'web' } }),
  spec: {
    nodeName: 'n1',
    initContainers: [
      { name: 'init-config', image: 'example/init:1.0' },
      { name: 'proxy', image: 'example/proxy:2.1', restartPolicy: 'Always' },
    ],
    containers: [
      {
        name: 'app',
        image: 'example/app@sha256:abc',
        ports: [{ name: 'http', containerPort: 8080 }],
        readinessProbe: { httpGet: { path: '/ready', port: 8080 }, periodSeconds: 5 },
        resources: { requests: { cpu: '100m', memory: '128Mi' }, limits: { memory: '256Mi' } },
        volumeMounts: [{ name: 'data', mountPath: '/var/data' }],
        securityContext: { runAsNonRoot: true, allowPrivilegeEscalation: false },
      },
      { name: 'metrics', image: 'example/exporter', ports: [{ containerPort: 9100 }] },
    ],
    ephemeralContainers: [{ name: 'debugger', image: 'busybox:1.36', targetContainerName: 'app' }],
    volumes: [
      { name: 'data', persistentVolumeClaim: { claimName: 'data-web-1' } },
      { name: 'cfg', configMap: { name: 'web-config' } },
    ],
  },
  status: {
    phase: 'Running',
    podIP: '10.1.0.5',
    qosClass: 'Burstable',
    conditions: [{ type: 'Ready', status: 'True' }],
    initContainerStatuses: [
      {
        name: 'init-config',
        ready: false,
        restartCount: 0,
        state: { terminated: { reason: 'Completed', exitCode: 0 } },
      },
      { name: 'proxy', ready: true, restartCount: 0, state: { running: {} } },
    ],
    containerStatuses: [
      { name: 'app', ready: true, restartCount: 0, state: { running: {} } },
      {
        name: 'metrics',
        ready: false,
        restartCount: 7,
        state: { waiting: { reason: 'CrashLoopBackOff' } },
        lastState: { terminated: { reason: 'OOMKilled', exitCode: 137 } },
      },
    ],
  },
};

describe('pod architecture', () => {
  const v = viewPod(multi, {
    metadata: { name: 'web-1', namespace: 'default' },
    containers: [{ name: 'app', usage: { cpu: '20m', memory: '64Mi' } }],
  });

  it('classifies init, native sidecar, app and ephemeral containers', () => {
    expect(v.containers.map(c => [c.name, c.role])).toEqual([
      ['init-config', 'init'],
      ['proxy', 'sidecar'],
      ['app', 'app'],
      ['metrics', 'app'],
      ['debugger', 'ephemeral'],
    ]);
  });

  it('reads states, restarts and the last termination', () => {
    const metrics = v.containers.find(c => c.name === 'metrics')!;
    expect(metrics.state).toBe('CrashLoopBackOff');
    expect(metrics.stateSeverity).toBe('error');
    expect(metrics.lastTermination).toContain('OOMKilled (exit 137)');
    expect(v.restarts).toBe(7);
    expect(v.health).toBe('error');
  });

  it('maps volumes to mounts and pairs usage with requests', () => {
    expect(v.volumes.find(x => x.name === 'data')).toMatchObject({
      type: 'persistentVolumeClaim',
      source: 'data-web-1',
      mountedBy: [{ container: 'app', path: '/var/data', readOnly: false }],
    });
    expect(v.volumes.find(x => x.name === 'cfg')?.mountedBy).toEqual([]);
    const app = v.containers.find(c => c.name === 'app')!;
    expect(app.cpu).toEqual({ request: 100, limit: null, usage: 20 });
    expect(app.memory.usage).toBe(64 * 1024 * 1024);
  });

  it('flags missing readiness probes, unpinned images and missing requests', () => {
    const byId = Object.fromEntries(v.checks.map(c => [c.id, c]));
    expect(byId.readiness.severity).toBe('warning');
    expect(byId.readiness.detail).toContain('metrics');
    expect(byId.images.detail).toContain('metrics');
    expect(byId.resources.detail).toContain('metrics');
    expect(byId.runtime.detail).toContain('Not verified');
  });

  it('describes probes and image references', () => {
    expect(probeText({ httpGet: { path: '/ready', port: 8080 }, periodSeconds: 5 })).toBe(
      'HTTP GET :8080/ready every 5s'
    );
    expect(probeText({ tcpSocket: { port: 5432 } })).toBe('TCP :5432');
    expect(imageParts('registry.local:5000/app')).toEqual({ tag: 'latest', digest: undefined });
    expect(imageParts('app:1.2@sha256:ff')).toEqual({ tag: '1.2', digest: 'sha256:ff' });
    expect(imageParts('app@sha256:ff')).toEqual({ tag: '', digest: 'sha256:ff' });
  });

  it('reports root and privileged containers', () => {
    const priv = viewPod(
      pod('p', {
        containers: [{ name: 'c', securityContext: { privileged: true } }],
        spec: { hostNetwork: true },
      })
    );
    const text = priv.security.map(f => f.text).join(' ');
    expect(text).toContain('Privileged: c');
    expect(text).toContain('hostNetwork');
  });
});

describe('network policies', () => {
  const web = pod('web', { labels: { app: 'web' }, ns: 'shop', ip: '10.1.0.1' });
  const db = pod('db', {
    labels: { app: 'db' },
    ns: 'shop',
    ip: '10.1.0.2',
    containers: [{ name: 'pg', ports: [{ name: 'pg', containerPort: 5432 }] }],
  });
  const other = pod('x', { labels: { app: 'web' }, ns: 'other', ip: '10.2.0.1' });
  const denyAll: NetworkPolicy = {
    metadata: { name: 'deny-all', namespace: 'shop' },
    spec: { podSelector: {}, policyTypes: ['Ingress'] },
  };
  const allowDb: NetworkPolicy = {
    metadata: { name: 'db-from-web', namespace: 'shop' },
    spec: {
      podSelector: { matchLabels: { app: 'db' } },
      ingress: [
        { from: [{ podSelector: { matchLabels: { app: 'web' } } }], ports: [{ port: 'pg' }] },
      ],
    },
  };
  const policies = [denyAll, allowDb];

  it('isolates every pod selected by a deny-all policy', () => {
    expect(isolationOf(web, policies)).toMatchObject({ ingress: true, egress: false });
  });

  it('allows web → db on the named port, denies other ports and other namespaces', () => {
    expect(connectivity({ pod: web }, { pod: db }, 5432, 'TCP', policies, null).allowed).toBe(true);
    expect(connectivity({ pod: web }, { pod: db }, 22, 'TCP', policies, null).allowed).toBe(false);
    const cross = connectivity({ pod: other }, { pod: db }, 5432, 'TCP', policies, null);
    expect(cross.allowed).toBe(false);
    expect(cross.explanation).toContain('DENIED');
  });

  it('describes rules in plain language, including deny-all', () => {
    expect(describePolicy(denyAll)).toEqual([
      { direction: 'ingress', peers: 'nothing (deny all)', ports: '—' },
    ]);
    expect(describePolicy(allowDb)[0].peers).toBe('pods app=web in the same namespace');
  });

  it('evaluates IPv4 CIDRs', () => {
    expect(cidrContains('10.0.0.0/8', '10.20.30.40')).toBe(true);
    expect(cidrContains('10.0.0.0/16', '10.1.0.1')).toBe(false);
    expect(cidrContains('fd00::/8', 'fd00::1')).toBeNull();
  });

  it('summarises namespace posture', () => {
    const [shop] = namespacePosture([web, db], policies, ['shop']);
    expect(shop).toMatchObject({ pods: 2, ingressIsolated: 2, defaultDenyIngress: true });
  });
});

describe('pod traffic', () => {
  const web = pod('web-1', {
    labels: { app: 'web' },
    containers: [
      {
        name: 'app',
        env: [
          { name: 'DATABASE_URL', value: 'postgres://user@db:5432/shop' },
          { name: 'CACHE_HOST', value: 'redis' },
          { name: 'PAYMENTS', value: 'https://api.payments.example.com/v1' },
          { name: 'DEBUG', value: 'true' },
        ],
      },
    ],
  });
  const s = snapshotOf({
    pods: [web],
    services: [
      svc('web', { app: 'web' }, [{ port: 80, targetPort: 8080 }]),
      svc('db', { app: 'db' }, [{ port: 5432 }]),
      svc('redis', { app: 'redis' }, [{ port: 6379 }]),
    ],
    endpointSlices: [slice('web', [{ pod: 'web-1', ip: '10.1.0.1' }])],
  });

  it('finds the Service and the Ingress in front of the pod', () => {
    const paths = incomingPaths(
      web,
      s.services,
      serviceIndex(s),
      ingressEdges(ingress('web', 'shop.example.com', 'web', 80))
    );
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatchObject({ endpointReady: true, ports: ['80→8080/TCP'] });
    expect(paths[0].routes[0].host).toBe('shop.example.com');
  });

  it('infers outgoing Services and external hosts from env values only', () => {
    const out = outgoingTargets(web, s.services, null);
    expect(out.map(o => [o.kind, o.name, o.port])).toEqual([
      ['Service', 'db', '5432'],
      ['Service', 'redis', undefined],
      ['External', 'api.payments.example.com', undefined],
    ]);
    expect(out.every(o => o.evidence === 'inferred')).toBe(true);
  });
});

describe('ephemeral containers', () => {
  it('treats a running ephemeral container as healthy (no readiness)', () => {
    const p = pod('db-0');
    p.spec.ephemeralContainers = [{ name: 'debugger', image: 'busybox:1.36' }];
    p.status = {
      ...p.status,
      ephemeralContainerStatuses: [
        { name: 'debugger', ready: false, restartCount: 0, state: { running: {} } },
      ],
    };
    const c = viewPod(p).containers.find(x => x.name === 'debugger');
    expect(c).toMatchObject({ role: 'ephemeral', state: 'Running', stateSeverity: 'ok' });
  });
});

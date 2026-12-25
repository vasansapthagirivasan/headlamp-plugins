/* eslint-disable no-magic-numbers -- test fixtures are literal manifests */
import { describe, expect, it } from 'vitest';
import { diagnose, DiagnosisInput } from './diagnostics';
import { imageIntel, parseImage, runningImage } from './images';
import { eventContainer, exitMeaning, lifecycleOf } from './lifecycle';
import { viewPod } from './podArch';
import { dnsView, policyView } from './podNetwork';
import { portChain } from './podPorts';
import { podSecurityStandard, tokenInfo, violatesEnforce } from './podSecurity';
import { shadowedMounts, volumeRows } from './podVolumes';
import { serviceIndex } from './services';
import { snapshotOf } from './snapshot';
import { pod, slice, svc } from './testFixtures';
import { NetworkPolicy, Pod } from './types';

describe('images', () => {
  it('parses registry, repository, tag and digest', () => {
    expect(parseImage('nginx')).toMatchObject({
      registry: 'docker.io',
      registryImplicit: true,
      repository: 'library/nginx',
      tag: 'latest',
      tagImplicit: true,
    });
    expect(parseImage('ghcr.io/org/app:1.2.3')).toMatchObject({
      registry: 'ghcr.io',
      repository: 'org/app',
      tag: '1.2.3',
    });
    expect(parseImage('localhost:5000/app@sha256:abc')).toMatchObject({
      registry: 'localhost:5000',
      repository: 'app',
      tag: '',
      specDigest: 'sha256:abc',
    });
    expect(parseImage('team/app:v2')).toMatchObject({
      registry: 'docker.io',
      repository: 'team/app',
    });
  });
  it('reads the running digest from status.imageID', () => {
    expect(runningImage('docker.io/library/nginx@sha256:111').digest).toBe('sha256:111');
    expect(runningImage('docker-pullable://nginx@sha256:222').digest).toBe('sha256:222');
    expect(runningImage('sha256:333')).toEqual({ imageID: 'sha256:333', localIdOnly: true });
  });
  it('defaults the pull policy and flags a digest mismatch', () => {
    expect(imageIntel('nginx', undefined).pullPolicy).toBe('Always');
    expect(imageIntel('nginx:1.27', undefined)).toMatchObject({
      pullPolicy: 'IfNotPresent',
      pullPolicySource: 'default',
    });
    expect(
      imageIntel('app@sha256:aaa', 'IfNotPresent', 'app', 'app@sha256:bbb').digestMismatch
    ).toBe(true);
    expect(
      imageIntel('nginx:1.27', 'Always', 'docker.io/library/nginx:1.27').statusImage
    ).toBeUndefined();
  });
});

describe('exit codes', () => {
  it('does not call exit 137 OOMKilled without the runtime reason', () => {
    const m = exitMeaning(137, 'Error');
    expect(m.label).toBe('SIGKILL');
    expect(m.certainty).toBe('unknown');
    expect(m.detail).not.toContain('reported an out-of-memory');
  });
  it('reports OOMKilled when the runtime says so', () => {
    expect(exitMeaning(137, 'OOMKilled')).toMatchObject({
      label: 'OOMKilled',
      certainty: 'reported',
    });
  });
  it('names other codes', () => {
    expect(exitMeaning(0).label).toBe('Completed');
    expect(exitMeaning(143).label).toBe('SIGTERM');
    expect(exitMeaning(139).label).toBe('SIGSEGV');
    expect(exitMeaning(127).label).toBe('Command not found');
    expect(exitMeaning(42).label).toBe('Exit 42');
  });
  it('attributes events to containers', () => {
    expect(eventContainer('spec.containers{web}')).toBe('web');
    expect(eventContainer('spec.initContainers{migrate}')).toBe('migrate');
    expect(eventContainer('spec.volumes{x}')).toBeUndefined();
  });
});

const crashing: Pod = {
  ...pod('api-1', { labels: { app: 'api' }, ip: '10.1.0.5' }),
  spec: {
    containers: [
      {
        name: 'api',
        image: 'example/api:latest',
        ports: [{ name: 'http', containerPort: 8080 }],
        volumeMounts: [
          { name: 'cfg', mountPath: '/etc/app', readOnly: true },
          { name: 'cache', mountPath: '/etc/app/cache' },
          { name: 'cfg', mountPath: '/etc/app.yaml', subPath: 'app.yaml' },
        ],
        lifecycle: { preStop: { exec: { command: ['sleep', '5'] } } },
      },
    ],
    volumes: [
      { name: 'cfg', configMap: { name: 'api-config', items: [{ key: 'a', path: 'app.yaml' }] } },
      { name: 'cache', emptyDir: { medium: 'Memory', sizeLimit: '64Mi' } },
      {
        name: 'kube-api-access-abcde',
        projected: {
          sources: [{ serviceAccountToken: { path: 'token', expirationSeconds: 3607 } }],
        },
      },
    ],
  },
  status: {
    phase: 'Running',
    podIP: '10.1.0.5',
    conditions: [{ type: 'Ready', status: 'False' }],
    containerStatuses: [
      {
        name: 'api',
        ready: false,
        restartCount: 4,
        image: 'example/api:latest',
        imageID: 'docker.io/example/api@sha256:def',
        state: { waiting: { reason: 'CrashLoopBackOff', message: 'back-off 40s' } },
        lastState: {
          terminated: {
            exitCode: 137,
            reason: 'Error',
            startedAt: '2026-01-01T10:00:00Z',
            finishedAt: '2026-01-01T10:00:42Z',
          },
        },
      },
    ],
  },
};

describe('lifecycle', () => {
  it('reads the last termination, its duration and hooks', () => {
    const c = crashing.spec.containers[0];
    const l = lifecycleOf(c, crashing.status?.containerStatuses?.[0], crashing, false, [
      {
        type: 'Warning',
        reason: 'BackOff',
        message: 'x',
        count: 3,
        last: 1,
        first: 1,
        source: 'kubelet',
        container: 'api',
      },
      {
        type: 'Normal',
        reason: 'Pulled',
        message: 'y',
        count: 1,
        last: 1,
        first: 1,
        source: 'kubelet',
        container: 'other',
      },
    ]);
    expect(l.current.kind).toBe('waiting');
    expect(l.last?.meaning.label).toBe('SIGKILL');
    expect(l.last?.ranMs).toBe(42000);
    expect(l.hooks.preStop).toBe('exec: sleep 5');
    expect(l.events).toHaveLength(1);
    expect(l.restartPolicy).toBe('Always');
    const initLife = lifecycleOf(
      { name: 'migrate' },
      undefined,
      { ...crashing, spec: { ...crashing.spec, restartPolicy: 'Never' } },
      true,
      []
    );
    expect(initLife.restartPolicy).toContain('not retried');
  });
});

describe('volumes', () => {
  const rows = volumeRows(crashing, snapshotOf({ configMaps: [], secrets: [], pvcs: [], pvs: [] }));
  it('maps mounts with access, subPath and source details', () => {
    const cfg = rows.find(r => r.name === 'cfg')!;
    expect(cfg.mounts).toHaveLength(2);
    expect(cfg.mounts[0]).toMatchObject({ access: 'RO', readOnlyBy: 'mount + volume source' });
    expect(cfg.mounts[1]).toMatchObject({
      subPath: 'app.yaml',
      access: 'RO',
      readOnlyBy: 'volume source',
    });
    expect(cfg.source.lines[0]).toBe('keys a→app.yaml');
    expect(cfg.source.missing).toBe(true);
    expect(rows.find(r => r.name === 'cache')!.mounts[0].access).toBe('RW');
    expect(rows.find(r => r.name === 'kube-api-access-abcde')!.system).toBe(true);
  });
  it('marks unverified when the list is unreadable', () => {
    const r = volumeRows(crashing, snapshotOf({ configMaps: null }));
    expect(r.find(x => x.name === 'cfg')!.source).toMatchObject({
      missing: false,
      unverified: true,
    });
  });
  it('finds mounts hidden under another mount', () => {
    expect(shadowedMounts(rows)).toEqual([
      { container: 'api', outer: 'cfg:/etc/app', inner: 'cache:/etc/app/cache' },
    ]);
  });
});

describe('port chain', () => {
  const lb = {
    ...svc(
      'api-lb',
      { app: 'api' },
      [
        { name: 'web', port: 80, targetPort: 'http', nodePort: 30080 },
        { name: 'admin', port: 9000, targetPort: 'admin' },
        { name: 'raw', port: 7000, targetPort: 7000 },
      ],
      { type: 'LoadBalancer' }
    ),
    status: { loadBalancer: { ingress: [{ ip: '203.0.113.7' }] } },
  };
  const es = {
    ...slice('api-lb', [{ pod: 'api-1', ip: '10.1.0.5', ready: false }]),
    ports: [{ name: 'web', port: 8080, protocol: 'TCP' }],
  };
  const s = snapshotOf({ pods: [crashing], services: [lb], endpointSlices: [es] });
  const chain = portChain(crashing, s.services, serviceIndex(s));
  it('resolves LoadBalancer → NodePort → port → targetPort → container port', () => {
    const web = chain.hops.find(h => h.servicePort.name === 'web')!;
    expect(web).toMatchObject({
      type: 'LoadBalancer',
      nodePort: 30080,
      containerPort: 8080,
      container: 'api',
      declared: true,
      external: ['203.0.113.7'],
      endpoint: 'not-ready',
    });
    expect(chain.declared[0].hops).toHaveLength(1);
    expect(chain.observed).toBeNull();
  });
  it("does not take another port's endpoint for a port the slice lacks", () => {
    const admin = chain.hops.find(h => h.servicePort.name === 'admin')!;
    expect(admin.endpoint).toBe('no-port');
  });
  it('separates missing names from undeclared numeric ports', () => {
    expect(chain.undeclared.map(h => [h.servicePort.name, h.containerPort])).toEqual([
      ['admin', null],
      ['raw', 7000],
    ]);
  });
});

describe('pod security', () => {
  it('evaluates baseline and restricted', () => {
    const r = podSecurityStandard(crashing, null);
    expect(r.level).toBe('baseline');
    expect(r.violations.map(v => v.check)).toContain('Running as non-root');
    const priv: Pod = {
      ...crashing,
      spec: {
        ...crashing.spec,
        hostNetwork: true,
        containers: [
          {
            name: 'x',
            securityContext: { privileged: true, capabilities: { add: ['NET_ADMIN'] } },
          },
        ],
      },
    };
    const p = podSecurityStandard(priv, [
      {
        metadata: { name: 'default', labels: { 'pod-security.kubernetes.io/enforce': 'baseline' } },
      },
    ]);
    expect(p.level).toBe('privileged');
    expect(p.violations.filter(v => v.level === 'baseline').map(v => v.check)).toEqual([
      'Host namespaces',
      'Privileged containers',
      'Capabilities',
    ]);
    expect(violatesEnforce(p)).toBe(true);
  });
  it('passes restricted with a hardened spec', () => {
    const hard: Pod = {
      ...pod('h'),
      spec: {
        securityContext: { runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } },
        containers: [
          {
            name: 'app',
            securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } },
          },
        ],
      },
    };
    expect(podSecurityStandard(hard, null).level).toBe('restricted');
  });
  it('reads the mounted token from the projected volume', () => {
    expect(tokenInfo(crashing)).toMatchObject({
      mounted: true,
      expirationSeconds: 3607,
      containers: [],
    });
  });
});

describe('dns and policies', () => {
  const dnsPod = pod('coredns-1', {
    ns: 'kube-system',
    labels: { 'k8s-app': 'kube-dns' },
    ip: '10.1.0.2',
  });
  const kubeDns = svc(
    'kube-dns',
    { 'k8s-app': 'kube-dns' },
    [
      { name: 'dns', port: 53, targetPort: 53, protocol: 'UDP' },
      { name: 'dns-tcp', port: 53, targetPort: 53, protocol: 'TCP' },
    ],
    { ns: 'kube-system', clusterIP: '10.43.0.10' }
  );
  const egressOnlyWeb: NetworkPolicy = {
    metadata: { name: 'only-web', namespace: 'default' },
    spec: {
      podSelector: { matchLabels: { app: 'api' } },
      policyTypes: ['Egress'],
      egress: [{ to: [{ podSelector: { matchLabels: { app: 'web' } } }] }],
    },
  };
  const client = pod('client', { labels: { app: 'web' }, ip: '10.1.0.9' });
  it('predicts the resolver and flags blocked DNS egress', () => {
    const s = snapshotOf({
      pods: [crashing, dnsPod, client],
      services: [kubeDns],
      networkPolicies: [egressOnlyWeb],
      namespaces: [],
    });
    const d = dnsView(crashing, s, serviceIndex(s));
    expect(d.nameservers[0]).toMatchObject({ value: '10.43.0.10', known: true });
    expect(d.searches.map(x => x.value)).toEqual([
      'default.svc.cluster.local',
      'svc.cluster.local',
      'cluster.local',
    ]);
    expect(d.podRecord).toBe('10-1-0-5.default.pod.cluster.local');
    expect(d.egress.every(e => e.verdict && !e.verdict.allowed)).toBe(true);
  });
  it('falls back to the node resolver with hostNetwork', () => {
    const host: Pod = { ...crashing, spec: { ...crashing.spec, hostNetwork: true } };
    const s = snapshotOf({ services: [kubeDns], networkPolicies: [] });
    const d = dnsView(host, s, serviceIndex(s));
    expect(d).toMatchObject({ fallback: true, effective: 'Default' });
    expect(d.nameservers[0].known).toBe(false);
  });
  it('evaluates who may reach each declared port', () => {
    const deny: NetworkPolicy = {
      metadata: { name: 'from-web', namespace: 'default' },
      spec: {
        podSelector: { matchLabels: { app: 'api' } },
        policyTypes: ['Ingress'],
        ingress: [{ from: [{ podSelector: { matchLabels: { app: 'web' } } }] }],
      },
    };
    const s = snapshotOf({
      pods: [crashing, dnsPod, client],
      services: [],
      networkPolicies: [deny],
      namespaces: [],
    });
    const v = policyView(crashing, s, serviceIndex(s));
    expect(v.ingressIsolatedBy.map(p => p.metadata.name)).toEqual(['from-web']);
    expect(v.ports[0].allowedPods.map(p => p.metadata.name)).toEqual(['client']);
    expect(v.ports[0].deniedPods).toBe(1);
  });
});

describe('diagnostics', () => {
  it('classifies failures, risks and unknowns without calling 137 OOMKilled', () => {
    const view = viewPod(crashing);
    const s = snapshotOf({ services: [], pods: [crashing], networkPolicies: [], configMaps: [] });
    const idx = serviceIndex(s);
    const c = crashing.spec.containers[0];
    const st = crashing.status?.containerStatuses?.[0];
    const input: DiagnosisInput = {
      view,
      lifecycles: new Map([['api', lifecycleOf(c, st, crashing, false, [])]]),
      images: new Map([['api', imageIntel(c.image!, undefined, st?.image, st?.imageID)]]),
      chain: portChain(crashing, s.services, idx),
      volumes: volumeRows(crashing, s),
      pss: podSecurityStandard(crashing, null),
      token: tokenInfo(crashing),
      dns: dnsView(crashing, s, idx),
      events: [],
      metricsAvailable: false,
    };
    const d = diagnose(input);
    const byId = new Map(d.map(x => [x.id, x]));
    expect(byId.get('wait-api')?.cls).toBe('failure');
    expect(byId.get('last-api')?.cls).toBe('unknown');
    expect(byId.has('oom-api')).toBe(false);
    expect(byId.get('last-api')?.title).toContain('SIGKILL');
    expect(byId.get('latest')?.cls).toBe('risk');
    expect(byId.get('vol-cfg')?.cls).toBe('failure');
    expect(byId.get('metrics')?.cls).toBe('unknown');
    expect(byId.get('traffic')?.cls).toBe('unknown');
    expect(d.findIndex(x => x.cls === 'risk')).toBeGreaterThan(
      d.findIndex(x => x.cls === 'failure')
    );
  });
});

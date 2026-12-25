/* eslint-disable no-magic-numbers -- test fixtures are literal manifests */
import { describe, expect, it } from 'vitest';
import { inspectorLayout } from '../components/responsive';
import { isolationOf } from './netpol';
import { viewPod } from './podArch';
import { anchorOf, podDiagram, relatedTo, stagesOf } from './podDiagram';
import { portChain } from './podPorts';
import { incomingPaths, outgoingTargets } from './podTraffic';
import { volumeRows } from './podVolumes';
import { serviceIndex } from './services';
import { snapshotOf } from './snapshot';
import { pod, slice, svc } from './testFixtures';
import { NetworkPolicy, Pod } from './types';

const shop: Pod = {
  ...pod('shop-1', { ns: 'shop', labels: { app: 'shop' }, ip: '10.1.0.9' }),
  spec: {
    initContainers: [
      { name: 'migrate', image: 'example/migrate:1' },
      {
        name: 'proxy',
        image: 'example/proxy:2',
        restartPolicy: 'Always',
        ports: [{ name: 'proxy', containerPort: 15001 }],
        volumeMounts: [{ name: 'shared', mountPath: '/shared', readOnly: true }],
      },
    ],
    containers: [
      {
        name: 'web',
        image: 'example/web:3',
        ports: [
          { name: 'http', containerPort: 8080 },
          { name: 'debug', containerPort: 6060, hostPort: 16060 },
        ],
        env: [{ name: 'DB_HOST', value: 'db' }],
        volumeMounts: [
          { name: 'shared', mountPath: '/data' },
          { name: 'cfg', mountPath: '/etc/web' },
          {
            name: 'kube-api-access-x1',
            mountPath: '/var/run/secrets/kubernetes.io/serviceaccount',
          },
        ],
      },
      { name: 'worker', image: 'example/worker:3' },
    ],
    volumes: [
      { name: 'shared', emptyDir: {} },
      { name: 'cfg', configMap: { name: 'web-config' } },
      { name: 'kube-api-access-x1', projected: { sources: [{ serviceAccountToken: {} }] } },
      { name: 'orphan', emptyDir: {} },
    ],
  },
  status: {
    phase: 'Running',
    podIP: '10.1.0.9',
    conditions: [{ type: 'Ready', status: 'True' }],
    initContainerStatuses: [
      {
        name: 'migrate',
        ready: false,
        restartCount: 0,
        state: { terminated: { exitCode: 0, reason: 'Completed' } },
      },
      { name: 'proxy', ready: true, restartCount: 0, state: { running: {} } },
    ],
    containerStatuses: [
      { name: 'web', ready: true, restartCount: 0, state: { running: {} } },
      {
        name: 'worker',
        ready: false,
        restartCount: 3,
        state: { waiting: { reason: 'CrashLoopBackOff' } },
      },
    ],
  },
};

const web = svc(
  'web',
  { app: 'shop' },
  [
    { name: 'http', port: 80, targetPort: 'http' },
    { name: 'admin', port: 9000, targetPort: 'admin' },
    { name: 'raw', port: 7000, targetPort: 7000 },
  ],
  { ns: 'shop' }
);
const webSlice = {
  ...slice('web', [{ pod: 'shop-1', ip: '10.1.0.9' }], { ns: 'shop' }),
  ports: [
    { name: 'http', port: 8080, protocol: 'TCP' },
    { name: 'raw', port: 7000, protocol: 'TCP' },
  ],
};
const db = svc('db', { app: 'db' }, [{ port: 5432 }], { ns: 'shop' });
const egress: NetworkPolicy = {
  metadata: { name: 'shop-egress', namespace: 'shop' },
  spec: {
    podSelector: { matchLabels: { app: 'shop' } },
    policyTypes: ['Egress'],
    egress: [{ ports: [{ port: 53, protocol: 'UDP' }] }],
  },
};

function diagramOf(p: Pod) {
  const s = snapshotOf({
    pods: [p],
    services: [web, db],
    endpointSlices: [webSlice],
    networkPolicies: [egress],
    configMaps: [],
    secrets: [],
    pvcs: [],
    pvs: [],
  });
  const idx = serviceIndex(s);
  const incoming = incomingPaths(p, s.services, idx, []);
  return podDiagram({
    view: viewPod(p, undefined, { total: incoming.length, asReady: incoming.length }),
    chain: portChain(p, s.services, idx),
    incoming,
    outgoing: outgoingTargets(p, s.services, s.networkPolicies),
    volumes: volumeRows(p, s),
  });
}

describe('pod diagram', () => {
  const d = diagramOf(shop);
  const conn = (id: string) => d.connectors.find(c => c.id === id)!;

  it('joins a Service port to the container port it resolves to', () => {
    const http = d.services[0].ports.find(p => p.hop.servicePort.name === 'http')!;
    expect(http).toMatchObject({ text: ':80 → http (8080)', tone: 'ok' });
    const c = conn(`in:${http.anchor}`);
    expect(c).toMatchObject({ kind: 'in', tone: 'ok', dashed: false });
    // Most specific first: the port socket, the card, the role group, then the Pod.
    expect(c.to).toEqual([
      anchorOf.socket('web', 8080, 'TCP'),
      anchorOf.container('web'),
      anchorOf.group('app'),
      anchorOf.pod,
    ]);
    expect(d.sockets.get('web')?.[0].from).toEqual([{ service: 'web', port: 80, tone: 'ok' }]);
  });

  it('ends broken and undeclared ports at the Pod, never at a guessed container', () => {
    const admin = d.services[0].ports.find(p => p.hop.servicePort.name === 'admin')!;
    expect(admin.state).toBe('targetPort "admin" matches no container port');
    expect(conn(`in:${admin.anchor}`)).toMatchObject({
      tone: 'error',
      dashed: true,
      to: [anchorOf.pod],
    });
    const raw = d.services[0].ports.find(p => p.hop.servicePort.name === 'raw')!;
    expect(conn(`in:${raw.anchor}`)).toMatchObject({ tone: 'warning', to: [anchorOf.pod] });
    expect(raw.state).toBe('port 7000 is not declared by any container');
  });

  it('exposes hostPorts from the node', () => {
    expect(conn(`host:${anchorOf.socket('web', 6060, 'TCP')}`)).toMatchObject({
      from: [anchorOf.host],
      kind: 'in',
    });
    expect(d.connectors.filter(c => c.id.startsWith('host:'))).toHaveLength(1);
  });

  it('starts inferred targets at the container and policy rules at the Pod', () => {
    const inferred = d.targets.find(t => t.target.name === 'db')!;
    expect(conn(`out:${inferred.anchor}`)).toMatchObject({
      tone: 'inferred',
      from: [anchorOf.container('web'), anchorOf.group('app'), anchorOf.pod],
    });
    const rule = d.targets.find(t => t.target.evidence === 'policy')!;
    expect(conn(`out:${rule.anchor}`)).toMatchObject({ tone: 'policy', from: [anchorOf.pod] });
  });

  it('maps mounts with their access, shared volumes and the system token', () => {
    const shared = d.volumes.find(v => v.row.name === 'shared')!;
    expect(shared).toMatchObject({ shared: true, access: 'mixed', containers: ['proxy', 'web'] });
    expect(conn('mount:shared:proxy')).toMatchObject({ tone: 'ro', dashed: true });
    expect(conn('mount:shared:web')).toMatchObject({ tone: 'rw', dashed: false });
    // A ConfigMap volume is read-only by its source even without readOnly on the mount.
    expect(conn('mount:cfg:web').tone).toBe('ro');
    expect(conn('mount:kube-api-access-x1:web').system).toBe(true);
    expect(d.volumes.find(v => v.row.name === 'orphan')?.access).toBe('unmounted');
  });

  it('traces everything related to a focused container', () => {
    const r = relatedTo(d.connectors, anchorOf.container('web'))!;
    expect([...r.connectors].sort()).toEqual(
      expect.arrayContaining(['mount:shared:web', 'mount:cfg:web'])
    );
    expect(r.anchors.has(anchorOf.service('web'))).toBe(true);
    expect(r.anchors.has(anchorOf.volume('shared'))).toBe(true);
    expect(r.anchors.has(anchorOf.container('worker'))).toBe(false);
    expect(relatedTo(d.connectors, null)).toBeNull();
  });

  it('summarises the startup stages', () => {
    const view = viewPod(shop, undefined, { total: 1, asReady: 1 });
    expect(stagesOf(view.containers).map(s => [s.role, s.total, s.restarts])).toEqual([
      ['init', 1, 0],
      ['sidecar', 1, 0],
      ['app', 2, 3],
    ]);
  });

  it('names an application exit code once in the last termination', () => {
    const failing: Pod = {
      ...shop,
      status: {
        ...shop.status,
        containerStatuses: [
          {
            name: 'web',
            ready: false,
            restartCount: 2,
            state: { waiting: { reason: 'CrashLoopBackOff' } },
            lastState: { terminated: { exitCode: 3, reason: 'Error' } },
          },
        ],
      },
    };
    const web = viewPod(failing, undefined, { total: 0, asReady: 0 }).containers.find(
      c => c.name === 'web'
    );
    expect(web?.lastTermination).toBe('Exit 3');
  });

  it('isolation helper still sees the egress policy', () => {
    expect(isolationOf(shop, [egress]).egress).toBe(true);
  });
});

describe('inspector layout', () => {
  it('keeps the pod list open only when the three-lane diagram still fits', () => {
    expect(inspectorLayout(1816, 'auto')).toEqual({
      list: 'side',
      side: 'right',
      sideColumns: 1,
      main: 1164,
    });
    expect(inspectorLayout(1496, 'auto')).toMatchObject({ list: 'rail', side: 'right' });
  });
  it('moves the side column below only when even the rail leaves no room', () => {
    expect(inspectorLayout(1262, 'auto')).toMatchObject({
      list: 'rail',
      side: 'below',
      sideColumns: 2,
      main: 1198,
    });
  });
  it('honours an explicit choice and stacks on narrow pages', () => {
    expect(inspectorLayout(1496, 'open')).toMatchObject({ list: 'side', side: 'below' });
    expect(inspectorLayout(1816, 'closed').list).toBe('rail');
    expect(inspectorLayout(700, 'auto')).toMatchObject({ list: 'top-collapsed', side: 'below' });
    expect(inspectorLayout(700, 'open').list).toBe('top');
  });
});

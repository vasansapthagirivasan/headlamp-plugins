import { describe, expect, it } from 'vitest';
import { destinationCluster, normalizeServer, referencedNames, usedBy } from './destination';
import { KubeJson } from './types';

const clusters = [
  { name: 'hub', server: 'https://10.0.0.1:6443' },
  { name: 'edge-west-1', server: 'https://10.0.0.2:6443/' },
  { name: 'edge', server: 'https://Edge.example.com' },
];

describe('normalizeServer', () => {
  it('drops trailing slashes, the default port and case', () => {
    expect(normalizeServer('https://Edge.example.com:443/')).toBe('https://edge.example.com');
    expect(normalizeServer('https://10.0.0.2:6443/')).toBe('https://10.0.0.2:6443');
    expect(normalizeServer('https://kubernetes.default.svc')).toBe(
      'https://kubernetes.default.svc'
    );
    expect(normalizeServer(undefined)).toBe('');
  });
});

describe('destinationCluster', () => {
  it('maps the in-cluster destination to the cluster the app lives on', () => {
    expect(
      destinationCluster({ server: 'https://kubernetes.default.svc/' }, 'hub', clusters)
    ).toEqual({ cluster: 'hub', wanted: 'https://kubernetes.default.svc/' });
    expect(destinationCluster({ name: 'in-cluster' }, 'hub', clusters).cluster).toBe('hub');
  });
  it('maps a destination name to the Headlamp cluster of the same name', () => {
    expect(destinationCluster({ name: 'edge-west-1' }, 'hub', clusters)).toEqual({
      cluster: 'edge-west-1',
      wanted: 'edge-west-1',
    });
  });
  it('maps a destination server to the Headlamp cluster with that API server', () => {
    expect(destinationCluster({ server: 'https://10.0.0.2:6443' }, 'hub', clusters).cluster).toBe(
      'edge-west-1'
    );
    expect(
      destinationCluster({ server: 'https://edge.example.com:443' }, 'hub', clusters).cluster
    ).toBe('edge');
  });
  it('prefers the name, then the server', () => {
    expect(
      destinationCluster({ name: 'edge', server: 'https://10.0.0.2:6443' }, 'hub', clusters).cluster
    ).toBe('edge');
    expect(
      destinationCluster({ name: 'unknown', server: 'https://10.0.0.1:6443' }, 'hub', clusters)
        .cluster
    ).toBe('hub');
  });
  it('returns null and what it looked for when nothing matches', () => {
    expect(destinationCluster({ name: 'prod-eu' }, 'hub', clusters)).toEqual({
      cluster: null,
      wanted: 'prod-eu',
    });
    expect(destinationCluster(undefined, 'hub', clusters).cluster).toBeNull();
  });
});

const deploy = (name: string, spec: object, namespace = 'web'): KubeJson =>
  ({
    kind: 'Deployment',
    metadata: { name, namespace },
    spec: { template: { spec } },
  } as KubeJson);

describe('referencedNames / usedBy', () => {
  const spec = {
    volumes: [
      { configMap: { name: 'nginx-conf' } },
      { secret: { secretName: 'tls' } },
      { projected: { sources: [{ configMap: { name: 'ca' } }, { secret: { name: 'token' } }] } },
    ],
    containers: [
      {
        envFrom: [{ configMapRef: { name: 'env-cm' } }, { secretRef: { name: 'env-secret' } }],
        env: [{ valueFrom: { configMapKeyRef: { name: 'key-cm' } } }],
      },
    ],
    initContainers: [{ env: [{ valueFrom: { secretKeyRef: { name: 'init-secret' } } }] }],
    imagePullSecrets: [{ name: 'pull' }],
  };

  it('finds ConfigMaps and Secrets in volumes, env and pull secrets', () => {
    expect([...referencedNames(spec, 'ConfigMap')].sort()).toEqual([
      'ca',
      'env-cm',
      'key-cm',
      'nginx-conf',
    ]);
    expect([...referencedNames(spec, 'Secret')].sort()).toEqual([
      'env-secret',
      'init-secret',
      'pull',
      'tls',
      'token',
    ]);
  });

  it('lists workloads and standalone pods in the same namespace only', () => {
    const owned = {
      kind: 'Pod',
      metadata: { name: 'web-1', namespace: 'web', ownerReferences: [{ kind: 'ReplicaSet' }] },
      spec,
    } as KubeJson;
    const bare = { kind: 'Pod', metadata: { name: 'debug', namespace: 'web' }, spec } as KubeJson;
    const cron = {
      kind: 'CronJob',
      metadata: { name: 'backup', namespace: 'web' },
      spec: { jobTemplate: { spec: { template: { spec } } } },
    } as KubeJson;
    const found = usedBy('ConfigMap', 'nginx-conf', 'web', [
      deploy('web', spec),
      deploy('other-ns', spec, 'api'),
      deploy('unrelated', { containers: [{}] }),
      owned,
      bare,
      cron,
    ]);
    expect(found.map(o => o.metadata.name)).toEqual(['web', 'debug', 'backup']);
  });
});

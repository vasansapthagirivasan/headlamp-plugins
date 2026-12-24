/* eslint-disable no-magic-numbers -- test fixtures are literal manifests */
import { describe, expect, it } from 'vitest';
import { snapshotOf } from './snapshot';
import { classFindings, missingClaims, viewClasses, viewPvcs, viewPvs } from './storage';
import { pod } from './testFixtures';
import { Pvc, StorageClass } from './types';

const sc = (name: string, o: Partial<StorageClass> & { def?: boolean } = {}): StorageClass => ({
  metadata: {
    name,
    annotations: o.def ? { 'storageclass.kubernetes.io/is-default-class': 'true' } : {},
  },
  provisioner: o.provisioner ?? 'rancher.io/local-path',
  volumeBindingMode: o.volumeBindingMode ?? 'WaitForFirstConsumer',
  allowVolumeExpansion: o.allowVolumeExpansion,
});
const pvc = (
  name: string,
  o: {
    cls?: string | null;
    phase?: string;
    req?: string;
    cap?: string;
    modes?: string[];
    volume?: string;
  } = {}
): Pvc => ({
  metadata: { name, namespace: 'default' },
  spec: {
    storageClassName: o.cls === null ? undefined : o.cls ?? 'local-path',
    accessModes: o.modes ?? ['ReadWriteOnce'],
    resources: { requests: { storage: o.req ?? '1Gi' } },
    volumeName: o.volume,
  },
  status: { phase: o.phase ?? 'Pending', capacity: o.cap ? { storage: o.cap } : undefined },
});
const mounting = (name: string, claim: string, node: string) =>
  pod(name, {
    node,
    containers: [{ name: 'c', volumeMounts: [{ name: 'd', mountPath: '/data' }] }],
    spec: { volumes: [{ name: 'd', persistentVolumeClaim: { claimName: claim } }] },
  });

describe('storage', () => {
  it('explains a claim whose StorageClass does not exist', () => {
    const [v] = viewPvcs(
      snapshotOf({
        pvcs: [pvc('uploads', { cls: 'fast-ssd' })],
        storageClasses: [sc('local-path', { def: true })],
        pods: [],
        pvs: [],
      })
    );
    expect(v.severity).toBe('error');
    expect(v.findings[0].text).toContain('StorageClass "fast-ssd" does not exist');
  });

  it('treats an unconsumed WaitForFirstConsumer claim as information, and resolves the default class', () => {
    const [v] = viewPvcs(
      snapshotOf({
        pvcs: [pvc('scratch', { cls: null })],
        storageClasses: [sc('local-path', { def: true })],
        pods: [],
        pvs: [],
      })
    );
    expect(v.classResolved?.metadata.name).toBe('local-path');
    expect(v.severity).toBe('info');
    expect(v.findings[0].text).toContain('No pod uses it yet');
  });

  it('flags Multi-Attach of a RWO claim across nodes and a blocked resize', () => {
    const s = snapshotOf({
      pvcs: [pvc('data', { phase: 'Bound', req: '20Gi', cap: '10Gi', volume: 'pv-1' })],
      storageClasses: [sc('local-path', { allowVolumeExpansion: false })],
      pods: [mounting('a', 'data', 'n1'), mounting('b', 'data', 'n2')],
      pvs: [
        {
          metadata: { name: 'pv-1' },
          spec: { capacity: { storage: '10Gi' } },
          status: { phase: 'Bound' },
        },
      ],
    });
    const [v] = viewPvcs(s);
    const text = v.findings.map(f => f.text).join(' ');
    expect(text).toContain('Multi-Attach');
    expect(text).toContain('does not allow volume expansion');
    expect(v.mounts.map(m => m.pod)).toEqual(['a', 'b']);
    expect(v.pv?.metadata.name).toBe('pv-1');
  });

  it('reports pods mounting a claim that does not exist', () => {
    expect(missingClaims(snapshotOf({ pvcs: [], pods: [mounting('a', 'gone', 'n1')] }))).toEqual([
      { namespace: 'default', claim: 'gone', pods: ['a'] },
    ]);
    // Unknown claim list (RBAC): never reported as missing.
    expect(missingClaims(snapshotOf({ pvcs: null, pods: [mounting('a', 'gone', 'n1')] }))).toEqual(
      []
    );
  });

  it('flags Released volumes kept by Retain', () => {
    const [v] = viewPvs(
      snapshotOf({
        pvs: [
          {
            metadata: { name: 'pv-old' },
            spec: {
              persistentVolumeReclaimPolicy: 'Retain',
              claimRef: { namespace: 'a', name: 'b' },
            },
            status: { phase: 'Released' },
          },
        ],
      })
    );
    expect(v.severity).toBe('warning');
    expect(v.claim).toBe('a/b');
  });

  it('warns about multiple default classes and CSI drivers without nodes', () => {
    const s = snapshotOf({
      storageClasses: [
        sc('a', { def: true }),
        sc('b', { def: true, provisioner: 'ebs.csi.aws.com' }),
      ],
      csiDrivers: [{ metadata: { name: 'ebs.csi.aws.com' } }],
      csiNodes: [],
      pvcs: [],
    });
    expect(classFindings(s)[0].text).toContain('2 default StorageClasses');
    const b = viewClasses(s, viewPvcs(s)).find(c => c.name === 'b');
    expect(b?.findings[0].text).toContain('No node reports');
  });
});

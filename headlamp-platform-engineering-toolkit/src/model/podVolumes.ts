/**
 * Container ↔ volume mapping of one Pod: for every volume its source in detail (projected
 * sources, items, default mode, claim → volume → class), and for every mount the container,
 * path, access mode, subPath / subPathExpr and propagation. Values of ConfigMaps and Secrets are
 * never read; only their names and the keys the Pod spec itself lists.
 */
import { VolumeType, volumeType } from './podArch';
import { Snapshot } from './snapshot';
import { Container, KeyToPath, Pod, Volume } from './types';

export type Access = 'RO' | 'RW';

export interface MountRow {
  container: string;
  role: 'init' | 'sidecar' | 'app' | 'ephemeral';
  path: string;
  access: Access;
  /** Why it is read-only: the mount, the volume source, or both. */
  readOnlyBy?: string;
  subPath?: string;
  /** subPath built from env vars: resolved at runtime only. */
  subPathExpr?: string;
  propagation?: string;
  recursiveReadOnly?: string;
}

export interface SourceDetail {
  /** Kind of object the volume reads, for links ("ConfigMap", "Secret", "PersistentVolumeClaim"). */
  refKind?: string;
  refName?: string;
  lines: string[];
  /** The referenced object is known to be missing (its kind was listed). */
  missing: boolean;
  /** The object could not be checked (list not readable). */
  unverified: boolean;
}

export interface VolumeRow {
  name: string;
  type: VolumeType;
  source: SourceDetail;
  mounts: MountRow[];
  devices: Array<{ container: string; path: string }>;
  /** Kubernetes created it (the projected service-account token volume). */
  system: boolean;
}

const OCTAL = 8;
const MODE_DIGITS = 4;
const API_ACCESS_PREFIX = 'kube-api-access-';

const modeText = (m: number | undefined) =>
  m === undefined ? undefined : `mode ${m.toString(OCTAL).padStart(MODE_DIGITS, '0')}`;

const itemsText = (items: KeyToPath[] | undefined) =>
  items?.length ? `keys ${items.map(i => `${i.key}→${i.path}`).join(', ')}` : 'all keys';

type Lists = Pick<Snapshot, 'configMaps' | 'secrets' | 'pvcs' | 'pvs'>;

function existence(
  list: Array<{ metadata: { name: string; namespace?: string } }> | null,
  ns: string,
  name: string,
  optional: boolean | undefined
): Pick<SourceDetail, 'missing' | 'unverified'> {
  if (list === null) return { missing: false, unverified: true };
  const found = list.some(o => o.metadata.name === name && o.metadata.namespace === ns);
  return { missing: !found && !optional, unverified: false };
}

function pvcDetail(v: Volume, ns: string, s: Lists): SourceDetail {
  const claim = v.persistentVolumeClaim?.claimName ?? '';
  const pvc = (s.pvcs ?? []).find(p => p.metadata.namespace === ns && p.metadata.name === claim);
  const pvName = pvc?.spec?.volumeName;
  const pv = (s.pvs ?? []).find(p => p.metadata.name === pvName);
  const lines = [
    pvc
      ? `${pvc.status?.phase ?? 'unknown phase'} · ${
          pvc.status?.capacity?.storage ?? pvc.spec?.resources?.requests?.storage ?? '?'
        } · ${(pvc.spec?.accessModes ?? []).join(', ') || 'no access mode'}`
      : '',
    pvName ? `bound to PV ${pvName}` : '',
    pvc?.spec?.storageClassName ? `class ${pvc.spec.storageClassName}` : '',
    pv?.spec?.csi?.driver ? `CSI ${pv.spec.csi.driver}` : '',
    v.persistentVolumeClaim?.readOnly ? 'claim mounted read-only' : '',
  ].filter(Boolean);
  return {
    refKind: 'PersistentVolumeClaim',
    refName: claim,
    lines,
    ...existence(s.pvcs, ns, claim, false),
  };
}

function projectedDetail(v: Volume, ns: string, s: Lists): SourceDetail {
  const lines = (v.projected?.sources ?? []).map(src => {
    if (src.configMap) {
      const known = existence(s.configMaps, ns, src.configMap.name, src.configMap.optional);
      return `ConfigMap ${src.configMap.name} (${itemsText(src.configMap.items)})${
        known.missing ? ' · MISSING' : ''
      }`;
    }
    if (src.secret) {
      const known = existence(s.secrets, ns, src.secret.name, src.secret.optional);
      return `Secret ${src.secret.name} (${itemsText(src.secret.items)})${
        known.missing ? ' · MISSING' : ''
      }`;
    }
    if (src.serviceAccountToken)
      return `ServiceAccount token → ${src.serviceAccountToken.path ?? 'token'}${
        src.serviceAccountToken.expirationSeconds
          ? `, expires after ${src.serviceAccountToken.expirationSeconds}s`
          : ''
      }${src.serviceAccountToken.audience ? `, audience ${src.serviceAccountToken.audience}` : ''}`;
    if (src.downwardAPI)
      return `Downward API: ${
        (src.downwardAPI.items ?? []).map(i => i.path).join(', ') || 'fields'
      }`;
    if (src.clusterTrustBundle)
      return `ClusterTrustBundle ${
        src.clusterTrustBundle.name ?? src.clusterTrustBundle.signerName
      }`;
    return 'other source';
  });
  const mode = modeText(v.projected?.defaultMode);
  return {
    lines: mode ? [...lines, mode] : lines,
    missing: lines.some(l => l.endsWith('MISSING')),
    unverified: false,
  };
}

function sourceDetail(v: Volume, ns: string, s: Lists): SourceDetail {
  const plain = (lines: string[]): SourceDetail => ({
    lines: lines.filter(Boolean),
    missing: false,
    unverified: false,
  });
  if (v.persistentVolumeClaim) return pvcDetail(v, ns, s);
  if (v.configMap)
    return {
      refKind: 'ConfigMap',
      refName: v.configMap.name,
      lines: [
        itemsText(v.configMap.items),
        modeText(v.configMap.defaultMode) ?? '',
        v.configMap.optional ? 'optional' : '',
      ].filter(Boolean),
      ...existence(s.configMaps, ns, v.configMap.name, v.configMap.optional),
    };
  if (v.secret)
    return {
      refKind: 'Secret',
      refName: v.secret.secretName,
      lines: [
        itemsText(v.secret.items),
        modeText(v.secret.defaultMode) ?? '',
        v.secret.optional ? 'optional' : '',
      ].filter(Boolean),
      ...existence(s.secrets, ns, v.secret.secretName, v.secret.optional),
    };
  if (v.projected) return projectedDetail(v, ns, s);
  if (v.emptyDir)
    return plain([
      v.emptyDir.medium === 'Memory'
        ? 'tmpfs in node memory (counts toward the memory limit)'
        : 'node disk',
      v.emptyDir.sizeLimit ? `size limit ${v.emptyDir.sizeLimit}` : 'no size limit',
    ]);
  if (v.hostPath)
    return plain([
      `node path ${v.hostPath.path}`,
      v.hostPath.type ? `type ${v.hostPath.type}` : '',
    ]);
  if (v.csi)
    return plain([
      `driver ${v.csi.driver}`,
      ...Object.entries(v.csi.volumeAttributes ?? {}).map(([k, x]) => `${k}=${x}`),
    ]);
  if (v.ephemeral)
    return plain([
      `generic ephemeral claim, class ${
        v.ephemeral.volumeClaimTemplate?.spec?.storageClassName ?? 'default'
      }`,
      v.ephemeral.volumeClaimTemplate?.spec?.resources?.requests?.storage ?? '',
    ]);
  if (v.nfs) return plain([`${v.nfs.server}:${v.nfs.path}`]);
  if (v.downwardAPI)
    return plain([(v.downwardAPI.items ?? []).map(i => i.path).join(', ') || 'Pod fields']);
  if (v.image) return plain([`OCI image ${v.image.reference ?? ''}`, v.image.pullPolicy ?? '']);
  return plain(['source type not recognised by the toolkit']);
}

const SOURCE_READ_ONLY: Partial<Record<VolumeType, (v: Volume) => boolean>> = {
  persistentVolumeClaim: v => !!v.persistentVolumeClaim?.readOnly,
  csi: v => !!v.csi?.readOnly,
  // Kubernetes always mounts these read-only, whatever the mount says.
  configMap: () => true,
  secret: () => true,
  projected: () => true,
  downwardAPI: () => true,
};

type Role = MountRow['role'];

export function volumeRows(pod: Pod, s: Lists): VolumeRow[] {
  const ns = pod.metadata.namespace ?? '';
  const containers: Array<{ c: Container; role: Role }> = [
    ...(pod.spec.initContainers ?? []).map(c => ({
      c,
      role: (c.restartPolicy === 'Always' ? 'sidecar' : 'init') as Role,
    })),
    ...pod.spec.containers.map(c => ({ c, role: 'app' as Role })),
    ...(pod.spec.ephemeralContainers ?? []).map(c => ({ c, role: 'ephemeral' as Role })),
  ];
  return (pod.spec.volumes ?? []).map(v => {
    const type = volumeType(v);
    const sourceRO = SOURCE_READ_ONLY[type]?.(v) ?? false;
    const mounts = containers.flatMap(({ c, role }) =>
      (c.volumeMounts ?? [])
        .filter(m => m.name === v.name)
        .map(m => {
          const by = [m.readOnly ? 'mount' : '', sourceRO ? 'volume source' : '']
            .filter(Boolean)
            .join(' + ');
          return {
            container: c.name,
            role,
            path: m.mountPath,
            access: (m.readOnly || sourceRO ? 'RO' : 'RW') as Access,
            readOnlyBy: by || undefined,
            subPath: m.subPath,
            subPathExpr: m.subPathExpr,
            propagation: m.mountPropagation,
            recursiveReadOnly: m.recursiveReadOnly,
          };
        })
    );
    const devices = containers.flatMap(({ c }) =>
      (c.volumeDevices ?? [])
        .filter(d => d.name === v.name)
        .map(d => ({ container: c.name, path: d.devicePath }))
    );
    return {
      name: v.name,
      type,
      source: sourceDetail(v, ns, s),
      mounts,
      devices,
      system: v.name.startsWith(API_ACCESS_PREFIX) && !!v.projected,
    };
  });
}

const withoutSlash = (p: string) => (p.endsWith('/') ? p.slice(0, -1) : p);

/** Mounts whose path overlaps another mount of the same container (one hides the other). */
export function shadowedMounts(
  rows: VolumeRow[]
): Array<{ container: string; outer: string; inner: string }> {
  const all = rows.flatMap(r => r.mounts.map(m => ({ ...m, volume: r.name })));
  return all.flatMap(a =>
    all
      .filter(
        b =>
          b.container === a.container &&
          b !== a &&
          !a.subPath &&
          b.path.startsWith(`${withoutSlash(a.path)}/`)
      )
      .map(b => ({
        container: a.container,
        outer: `${a.volume}:${a.path}`,
        inner: `${b.volume}:${b.path}`,
      }))
  );
}

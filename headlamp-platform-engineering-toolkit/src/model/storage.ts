/**
 * Storage relationships: Pod → PVC → PV → StorageClass → provisioner / CSIDriver, plus the
 * failure modes operators actually hit: claims stuck Pending (missing class, no consumer yet,
 * provisioning errors), Released volumes left behind by Retain, Multi-Attach of RWO volumes,
 * pending resizes and claims nothing mounts.
 */
import { Finding, Severity, worst } from './findings';
import { parseMemoryBytes } from './quantity';
import { Snapshot } from './snapshot';
import { KubeEvent, Pod, Pv, Pvc, StorageClass } from './types';

const DEFAULT_CLASS_ANNOTATION = 'storageclass.kubernetes.io/is-default-class';
const BETA_DEFAULT_CLASS_ANNOTATION = 'storageclass.beta.kubernetes.io/is-default-class';
const SELECTED_NODE = 'volume.kubernetes.io/selected-node';
const RWO = ['ReadWriteOnce', 'ReadWriteOncePod'];
/** Warning events quoted per pending claim. */
const EVENTS_SHOWN = 2;

export const isDefaultClass = (sc: StorageClass): boolean =>
  sc.metadata.annotations?.[DEFAULT_CLASS_ANNOTATION] === 'true' ||
  sc.metadata.annotations?.[BETA_DEFAULT_CLASS_ANNOTATION] === 'true';

export interface Mount {
  pod: string;
  node?: string;
  phase?: string;
  containers: Array<{ container: string; path: string; readOnly: boolean }>;
}

export interface PvcView {
  pvc: Pvc;
  namespace: string;
  name: string;
  phase: string;
  className: string | null;
  /** The class actually used: explicit, or the cluster default when the claim names none. */
  classResolved: StorageClass | null;
  requested: number | null;
  capacity: number | null;
  accessModes: string[];
  volumeMode: string;
  pv: Pv | null;
  mounts: Mount[];
  events: KubeEvent[];
  findings: Finding[];
  severity: Severity;
}

export interface PvView {
  pv: Pv;
  name: string;
  phase: string;
  capacity: number | null;
  reclaim: string;
  className: string;
  claim: string | null;
  source: string;
  nodeAffinity: string;
  findings: Finding[];
  severity: Severity;
}

export interface ClassView {
  sc: StorageClass;
  name: string;
  isDefault: boolean;
  provisioner: string;
  bindingMode: string;
  expansion: boolean;
  reclaim: string;
  pvcs: number;
  pvs: number;
  requested: number;
  csi: { driver: boolean; nodes: number } | null;
  findings: Finding[];
}

const source = (pv: Pv): string => {
  const sp = pv.spec ?? {};
  if (sp.csi) return `CSI ${sp.csi.driver}${sp.csi.fsType ? ` (${sp.csi.fsType})` : ''}`;
  if (sp.hostPath) return `hostPath ${sp.hostPath.path}`;
  if (sp.local) return `local ${sp.local.path}`;
  if (sp.nfs) return `NFS ${sp.nfs.server}:${sp.nfs.path}`;
  return 'in-tree / other';
};

const affinityText = (pv: Pv): string =>
  (pv.spec?.nodeAffinity?.required?.nodeSelectorTerms ?? [])
    .map(t =>
      (t.matchExpressions ?? [])
        .map(e => `${e.key} ${e.operator} ${(e.values ?? []).join(',')}`)
        .join(' AND ')
    )
    .join(' OR ') || '—';

/** Pods mounting each claim, keyed "namespace/claim". */
export function claimMounts(pods: Pod[] | null): Map<string, Mount[]> {
  const out = new Map<string, Mount[]>();
  (pods ?? [])
    .filter(p => p.status?.phase !== 'Succeeded' && p.status?.phase !== 'Failed')
    .forEach(p => {
      (p.spec.volumes ?? [])
        .filter(v => v.persistentVolumeClaim || v.ephemeral)
        .forEach(v => {
          // Generic ephemeral volumes create a claim named <pod>-<volume>.
          const claim = v.persistentVolumeClaim?.claimName ?? `${p.metadata.name}-${v.name}`;
          const key = `${p.metadata.namespace}/${claim}`;
          const containers = [...(p.spec.initContainers ?? []), ...p.spec.containers].flatMap(c =>
            (c.volumeMounts ?? [])
              .filter(m => m.name === v.name)
              .map(m => ({
                container: c.name,
                path: m.mountPath,
                readOnly: !!m.readOnly || !!v.persistentVolumeClaim?.readOnly,
              }))
          );
          out.set(key, [
            ...(out.get(key) ?? []),
            { pod: p.metadata.name, node: p.spec.nodeName, phase: p.status?.phase, containers },
          ]);
        });
    });
  return out;
}

function pvcFindings(
  v: Omit<PvcView, 'findings' | 'severity'>,
  classes: StorageClass[] | null
): Finding[] {
  const f: Finding[] = [];
  const failures = v.events.filter(e => e.type === 'Warning');
  if (v.phase === 'Pending') {
    if (v.className && classes && !classes.some(c => c.metadata.name === v.className))
      f.push({
        severity: 'error',
        text: `StorageClass "${v.className}" does not exist: nothing will provision this claim.`,
      });
    else if (!v.className && classes && !v.classResolved && !v.pvc.spec?.volumeName)
      f.push({
        severity: 'error',
        text: 'No storageClassName and no default StorageClass: only a manually created PV can bind it.',
      });
    else if (v.classResolved?.volumeBindingMode === 'WaitForFirstConsumer' && !v.mounts.length)
      f.push({
        severity: 'info',
        text: 'WaitForFirstConsumer: the volume is provisioned when a pod using the claim is scheduled. No pod uses it yet.',
      });
    else if (
      v.classResolved?.volumeBindingMode === 'WaitForFirstConsumer' &&
      !v.pvc.metadata.annotations?.[SELECTED_NODE]
    )
      f.push({
        severity: 'warning',
        text: 'WaitForFirstConsumer: waiting for the consuming pod to be scheduled (check that pod for scheduling errors).',
      });
    failures
      .slice(0, EVENTS_SHOWN)
      .forEach(e => f.push({ severity: 'error', text: `${e.reason}: ${e.message}` }));
    if (!f.length)
      f.push({ severity: 'warning', text: 'Pending: no volume provisioned or matched yet.' });
  }
  if (v.phase === 'Lost')
    f.push({
      severity: 'error',
      text: `Lost: the bound PersistentVolume ${v.pvc.spec?.volumeName ?? ''} no longer exists.`,
    });
  if (
    v.phase === 'Bound' &&
    v.requested !== null &&
    v.capacity !== null &&
    v.requested > v.capacity
  ) {
    const pending = v.pvc.status?.conditions?.find(
      c => c.type === 'FileSystemResizePending' || c.type === 'Resizing'
    );
    f.push({
      severity: 'info',
      text: pending
        ? `Resize in progress (${pending.type}).`
        : 'Requested size is larger than the provisioned capacity: resize not applied yet.',
    });
    if (v.classResolved && !v.classResolved.allowVolumeExpansion)
      f.push({
        severity: 'error',
        text: `StorageClass ${v.classResolved.metadata.name} does not allow volume expansion.`,
      });
  }
  const nodes = new Set(v.mounts.map(m => m.node).filter(Boolean));
  if (
    v.accessModes.some(m => RWO.includes(m)) &&
    !v.accessModes.some(m => !RWO.includes(m)) &&
    nodes.size > 1
  )
    f.push({
      severity: 'error',
      text: `ReadWriteOnce claim used by pods on ${nodes.size} nodes (${[...nodes].join(
        ', '
      )}): all but one fail with Multi-Attach.`,
    });
  if (v.accessModes.includes('ReadWriteOncePod') && v.mounts.length > 1)
    f.push({ severity: 'error', text: 'ReadWriteOncePod claim used by more than one pod.' });
  if (v.phase === 'Bound' && !v.mounts.length)
    f.push({ severity: 'info', text: 'Bound but no running pod mounts it.' });
  return f;
}

export function viewPvcs(s: Snapshot): PvcView[] {
  const mounts = claimMounts(s.pods);
  const classes = s.storageClasses;
  const defaultClass = (classes ?? []).find(isDefaultClass) ?? null;
  const pvByName = new Map((s.pvs ?? []).map(p => [p.metadata.name, p]));
  return (s.pvcs ?? []).map(pvc => {
    const ns = pvc.metadata.namespace ?? '';
    const className = pvc.spec?.storageClassName ?? null;
    const classResolved =
      className === null
        ? defaultClass
        : (classes ?? []).find(c => c.metadata.name === className) ?? null;
    const base = {
      pvc,
      namespace: ns,
      name: pvc.metadata.name,
      phase: pvc.status?.phase ?? 'Unknown',
      className,
      classResolved,
      requested: parseMemoryBytes(pvc.spec?.resources?.requests?.storage),
      capacity: parseMemoryBytes(pvc.status?.capacity?.storage),
      accessModes: pvc.status?.accessModes ?? pvc.spec?.accessModes ?? [],
      volumeMode: pvc.spec?.volumeMode ?? 'Filesystem',
      pv: pvc.spec?.volumeName ? pvByName.get(pvc.spec.volumeName) ?? null : null,
      mounts: mounts.get(`${ns}/${pvc.metadata.name}`) ?? [],
      events: (s.events ?? []).filter(
        e =>
          e.involvedObject?.kind === 'PersistentVolumeClaim' &&
          e.involvedObject.namespace === ns &&
          e.involvedObject.name === pvc.metadata.name
      ),
    };
    const findings = pvcFindings(base, classes);
    return { ...base, findings, severity: worst(findings) };
  });
}

/** Claims pods reference that do not exist (the pods cannot start). */
export function missingClaims(
  s: Snapshot
): Array<{ namespace: string; claim: string; pods: string[] }> {
  if (s.pvcs === null) return [];
  const existing = new Set(s.pvcs.map(p => `${p.metadata.namespace}/${p.metadata.name}`));
  const ephemeral = new Set(
    (s.pods ?? []).flatMap(p =>
      (p.spec.volumes ?? [])
        .filter(v => v.ephemeral)
        .map(v => `${p.metadata.namespace}/${p.metadata.name}-${v.name}`)
    )
  );
  return [...claimMounts(s.pods).entries()]
    .filter(([k]) => !existing.has(k) && !ephemeral.has(k))
    .map(([k, m]) => {
      const [namespace, claim] = k.split('/');
      return { namespace, claim, pods: m.map(x => x.pod) };
    });
}

export function viewPvs(s: Snapshot): PvView[] {
  return (s.pvs ?? []).map(pv => {
    const phase = pv.status?.phase ?? 'Unknown';
    const reclaim = pv.spec?.persistentVolumeReclaimPolicy ?? 'Delete';
    const findings: Finding[] = [];
    if (phase === 'Released')
      findings.push({
        severity: reclaim === 'Retain' ? 'warning' : 'error',
        text:
          reclaim === 'Retain'
            ? `Released with reclaimPolicy Retain: the data is kept but no claim can bind it until an admin cleans up claimRef.`
            : `Released but not reclaimed (reclaimPolicy ${reclaim}): the reclaim may have failed.`,
      });
    if (phase === 'Failed')
      findings.push({
        severity: 'error',
        text: `Failed: ${pv.status?.message ?? 'automatic reclamation failed'}.`,
      });
    if (phase === 'Available')
      findings.push({ severity: 'info', text: 'Available: not bound to any claim.' });
    const claim = pv.spec?.claimRef
      ? `${pv.spec.claimRef.namespace}/${pv.spec.claimRef.name}`
      : null;
    return {
      pv,
      name: pv.metadata.name,
      phase,
      capacity: parseMemoryBytes(pv.spec?.capacity?.storage),
      reclaim,
      className: pv.spec?.storageClassName ?? '',
      claim,
      source: source(pv),
      nodeAffinity: affinityText(pv),
      findings,
      severity: worst(findings),
    };
  });
}

export function viewClasses(s: Snapshot, pvcs: PvcView[]): ClassView[] {
  const csiNames = new Set((s.csiDrivers ?? []).map(d => d.metadata.name));
  return (s.storageClasses ?? []).map(sc => {
    const name = sc.metadata.name;
    const claims = pvcs.filter(p => p.classResolved?.metadata.name === name);
    const isCsiDriver = csiNames.has(sc.provisioner);
    const nodes = (s.csiNodes ?? []).filter(n =>
      (n.spec?.drivers ?? []).some(d => d.name === sc.provisioner)
    ).length;
    const findings: Finding[] = [];
    if (s.csiDrivers !== null && !isCsiDriver && sc.provisioner.includes('csi'))
      findings.push({
        severity: 'warning',
        text: `Provisioner ${sc.provisioner} looks like a CSI driver but no CSIDriver object is registered.`,
      });
    if (isCsiDriver && s.csiNodes !== null && !nodes)
      findings.push({
        severity: 'error',
        text: `No node reports the ${sc.provisioner} CSI driver (node plugin not running).`,
      });
    return {
      sc,
      name,
      isDefault: isDefaultClass(sc),
      provisioner: sc.provisioner,
      bindingMode: sc.volumeBindingMode ?? 'Immediate',
      expansion: !!sc.allowVolumeExpansion,
      reclaim: sc.reclaimPolicy ?? 'Delete',
      pvcs: claims.length,
      pvs: (s.pvs ?? []).filter(p => p.spec?.storageClassName === name).length,
      requested: claims.reduce((n, c) => n + (c.requested ?? 0), 0),
      csi: isCsiDriver ? { driver: true, nodes } : null,
      findings,
    };
  });
}

export function classFindings(s: Snapshot): Finding[] {
  const defaults = (s.storageClasses ?? []).filter(isDefaultClass);
  if (s.storageClasses === null) return [];
  if (!defaults.length)
    return [
      {
        severity: 'info',
        text: 'No default StorageClass: claims without storageClassName stay Pending.',
      },
    ];
  if (defaults.length > 1)
    return [
      {
        severity: 'warning',
        text: `${defaults.length} default StorageClasses (${defaults
          .map(d => d.metadata.name)
          .join(', ')}): the newest wins, which is easy to get wrong.`,
      },
    ];
  return [];
}

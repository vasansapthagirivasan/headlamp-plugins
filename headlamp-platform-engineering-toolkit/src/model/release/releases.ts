/**
 * Release intelligence across every source: the release list (Argo CD, Flux, Helm and native
 * workload rollouts, without counting one release twice), the owner of each workload, the
 * comparison of two revisions, a cluster-wide timeline and dashboard figures.
 */
import { Snapshot } from '../snapshot';
import { KubeObject, Workload } from '../types';
import {
  argoRelease,
  currentAndPrevious,
  fluxHelmRelease,
  fluxKustomization,
  helmReleaseName,
  helmReleases,
  helmStorageNamespace,
  workloadRelease,
} from './adapters';
import { diffObjects, FieldChange } from './diff';
import { HelmRecord, ManifestObject } from './helm';
import {
  Release,
  ReleaseRevision,
  ReleaseSource,
  ReleaseStatus,
  ResourceRef,
  VersionLabel,
} from './types';

export const SOURCE_LABEL: Record<ReleaseSource, string> = {
  argocd: 'Argo CD',
  'flux-helm': 'Flux HelmRelease',
  'flux-kustomize': 'Flux Kustomization',
  helm: 'Helm',
  workload: 'Workload rollout',
};

const ARGO_INSTANCE = 'app.kubernetes.io/instance';
const ARGO_TRACKING = 'argocd.argoproj.io/tracking-id';
const HELM_NAME = 'meta.helm.sh/release-name';
const HELM_NS = 'meta.helm.sh/release-namespace';
const FLUX_HR_NAME = 'helm.toolkit.fluxcd.io/name';
const FLUX_HR_NS = 'helm.toolkit.fluxcd.io/namespace';
const FLUX_KS_NAME = 'kustomize.toolkit.fluxcd.io/name';
const FLUX_KS_NS = 'kustomize.toolkit.fluxcd.io/namespace';

export interface ReleaseSet {
  releases: Release[];
  /** Sources that could not be read (forbidden / failed), so absence is not "none". */
  unknownSources: string[];
}

type Owner = { id: string; managedBy: string };

/** The release that manages an object, from the labels and annotations each tool sets. */
export function ownerOf(
  o: KubeObject,
  argoApps: Release[],
  argoNs: Map<string, Release>
): Owner | undefined {
  const labels = o.metadata.labels ?? {};
  const ann = o.metadata.annotations ?? {};
  const ns = o.metadata.namespace ?? '';
  const tracking = ann[ARGO_TRACKING]?.split(':')[0];
  const argo = tracking ? argoApps.find(a => a.name === tracking) : undefined;
  if (argo) return { id: argo.id, managedBy: 'Argo CD' };
  if (labels[FLUX_HR_NAME])
    return { id: `flux-helm/${labels[FLUX_HR_NS]}/${labels[FLUX_HR_NAME]}`, managedBy: 'Flux' };
  if (labels[FLUX_KS_NAME])
    return { id: `flux-ks/${labels[FLUX_KS_NS]}/${labels[FLUX_KS_NAME]}`, managedBy: 'Flux' };
  if (ann[HELM_NAME])
    return { id: `helm/${ann[HELM_NS] ?? ns}/${ann[HELM_NAME]}`, managedBy: 'Helm' };
  const byResources = argoNs.get(`${ns}/${o.kind}/${o.metadata.name}`);
  if (byResources) return { id: byResources.id, managedBy: 'Argo CD' };
  const instance = labels[ARGO_INSTANCE];
  const byLabel = instance
    ? argoApps.find(a => a.name === instance && a.targetNamespace === ns)
    : undefined;
  return byLabel ? { id: byLabel.id, managedBy: 'Argo CD' } : undefined;
}

const WORKLOAD_KINDS = [
  { key: 'deployments', kind: 'Deployment' },
  { key: 'statefulSets', kind: 'StatefulSet' },
  { key: 'daemonSets', kind: 'DaemonSet' },
] as const;

/** Every release of the cluster from the snapshot. Workload rollouts link to their parent. */
export function buildReleases(s: Snapshot): ReleaseSet {
  const unknownSources: string[] = [];
  const argo = (s.argoApplications ?? []).map(argoRelease);
  const fluxHr = (s.fluxHelmReleases ?? []).map(fluxHelmRelease);
  const fluxKs = (s.fluxKustomizations ?? []).map(k => fluxKustomization(k, s.gitRepositories));
  const fluxOwned = new Set(
    (s.fluxHelmReleases ?? []).map(hr => `${helmStorageNamespace(hr)}/${helmReleaseName(hr)}`)
  );
  const records = [
    ...(s.secrets ?? []).map(r => ({ ...r, storage: 'Secret' as const })),
    ...(s.configMaps ?? []).map(r => ({ ...r, storage: 'ConfigMap' as const })),
  ];
  const helm = helmReleases(records, fluxOwned);
  if (s.argoApplications === null) unknownSources.push('Argo CD Applications');
  if (s.fluxHelmReleases === null) unknownSources.push('Flux HelmReleases');
  if (s.fluxKustomizations === null) unknownSources.push('Flux Kustomizations');
  if (s.secrets === null) unknownSources.push('Helm release records (Secrets)');
  const argoNs = new Map<string, Release>();
  argo.forEach(a =>
    (a.resources ?? []).forEach(r => argoNs.set(`${r.namespace ?? ''}/${r.kind}/${r.name}`, a))
  );
  const workloads = WORKLOAD_KINDS.flatMap(({ key, kind }) =>
    ((s[key] ?? []) as Workload[])
      .filter(w => !(w.metadata.ownerReferences ?? []).some(o => o.controller))
      .map(w =>
        workloadRelease({
          kind,
          workload: w,
          replicaSets: s.replicaSets,
          revisions: s.controllerRevisions,
          parent: ownerOf({ ...w, kind }, argo, argoNs),
        })
      )
  );
  const parents = [...argo, ...fluxHr, ...fluxKs, ...helm];
  // Helm releases have no object list of their own: their workloads (and annotated objects) are it.
  const helmResources = new Map<string, ResourceRef[]>();
  workloads.forEach(w => {
    if (!w.parent?.startsWith('helm/')) return;
    helmResources.set(w.parent, [...(helmResources.get(w.parent) ?? []), ...(w.resources ?? [])]);
  });
  const withResources = parents.map(p =>
    p.source === 'helm' && helmResources.has(p.id)
      ? { ...p, resources: helmResources.get(p.id)! }
      : p
  );
  return { releases: [...withResources, ...workloads], unknownSources };
}

// ---------------------------------------------------------------------------------------------
// Comparison

export interface VersionChange {
  kind: VersionLabel['kind'];
  from?: string;
  to?: string;
}

export interface ResourceChange {
  ref: { kind: string; name: string; namespace?: string };
  change: 'added' | 'removed' | 'changed';
  fields: FieldChange[];
}

export interface Comparison {
  from: ReleaseRevision;
  to: ReleaseRevision;
  versions: VersionChange[];
  /** null: the source does not record images per revision. */
  images: Array<{ container: string; from?: string; to?: string }> | null;
  /** Pod template changes (workload revisions); null when unavailable. */
  template: FieldChange[] | null;
  /** Rendered-manifest changes (decoded Helm records); null when unavailable. */
  manifests: ResourceChange[] | null;
  /** Why a section is unavailable. */
  unavailable: Partial<Record<'images' | 'template' | 'manifests', string>>;
}

const labelsByKind = (vs: VersionLabel[]) =>
  new Map(vs.map(v => [`${v.kind}:${v.repo ?? ''}:${v.label.split(' ')[0]}`, v]));

export function versionChanges(from: VersionLabel[], to: VersionLabel[]): VersionChange[] {
  const a = labelsByKind(from);
  const b = labelsByKind(to);
  const keys = [...new Set([...a.keys(), ...b.keys()])];
  return keys
    .map(k => ({ kind: (b.get(k) ?? a.get(k))!.kind, from: a.get(k)?.label, to: b.get(k)?.label }))
    .filter(c => c.from !== c.to);
}

function imageChanges(from: ReleaseRevision, to: ReleaseRevision) {
  if (!from.images || !to.images) return null;
  const names = [...new Set([...from.images, ...to.images].map(i => i.container))];
  return names
    .map(container => ({
      container,
      from: from.images?.find(i => i.container === container)?.image,
      to: to.images?.find(i => i.container === container)?.image,
    }))
    .filter(c => c.from !== c.to);
}

const objKey = (o: ManifestObject) => `${o.kind}/${o.namespace ?? ''}/${o.name}`;

export function manifestChanges(from: ManifestObject[], to: ManifestObject[]): ResourceChange[] {
  const a = new Map(from.map(o => [objKey(o), o]));
  const b = new Map(to.map(o => [objKey(o), o]));
  const ref = (o: ManifestObject) => ({ kind: o.kind, name: o.name, namespace: o.namespace });
  const changed: ResourceChange[] = [...b.entries()].flatMap(([k, o]): ResourceChange[] => {
    const old = a.get(k);
    if (!old) return [{ ref: ref(o), change: 'added', fields: [] }];
    const fields = diffObjects(old.obj, o.obj);
    return fields.length ? [{ ref: ref(o), change: 'changed', fields }] : [];
  });
  const removed = [...a.entries()]
    .filter(([k]) => !b.has(k))
    .map(([, o]) => ({ ref: ref(o), change: 'removed' as const, fields: [] }));
  return [...changed, ...removed];
}

const MANIFEST_REASON: Record<ReleaseSource, string> = {
  argocd: 'Argo CD keeps rendered manifests in its repo-server cache, not in the Kubernetes API.',
  'flux-helm': '',
  'flux-kustomize': 'Flux does not store rendered manifests per revision.',
  helm: '',
  workload: 'Not applicable: see the Pod template changes.',
};

export function compare(
  release: Release,
  from: ReleaseRevision,
  to: ReleaseRevision,
  helm: Map<string, HelmRecord | 'loading' | string>
): Comparison {
  const unavailable: Comparison['unavailable'] = {};
  const images = imageChanges(from, to);
  if (!images)
    unavailable.images = `${
      SOURCE_LABEL[release.source]
    } does not record container images per revision.`;
  const template = from.template && to.template ? diffObjects(from.template, to.template) : null;
  if (!template)
    unavailable.template =
      'Only workload revisions (ReplicaSets, ControllerRevisions) carry a Pod template.';
  let manifests: ResourceChange[] | null = null;
  const hf = from.helmRecord ? helm.get(from.helmRecord.name) : undefined;
  const ht = to.helmRecord ? helm.get(to.helmRecord.name) : undefined;
  if (hf && ht && typeof hf === 'object' && typeof ht === 'object')
    manifests = manifestChanges(hf.objects, ht.objects);
  else if (from.helmRecord && to.helmRecord)
    unavailable.manifests =
      [hf, ht].find((x): x is string => typeof x === 'string' && x !== 'loading') ??
      'Loading the Helm records…';
  else
    unavailable.manifests =
      MANIFEST_REASON[release.source] || 'The Helm storage record of one revision is gone.';
  return {
    from,
    to,
    versions: versionChanges(from.versions, to.versions),
    images,
    template,
    manifests,
    unavailable,
  };
}

// ---------------------------------------------------------------------------------------------
// Timeline and dashboard

export interface TimelineEntry {
  release: Release;
  revision: ReleaseRevision;
  at: number;
  /** What changed from the revision before (by versions). */
  summary: string;
}

export function timeline(releases: Release[], sinceMs: number, now = Date.now()): TimelineEntry[] {
  return releases
    .flatMap(release =>
      release.revisions.map((revision, i) => {
        const older = release.revisions.slice(i + 1).find(r => r.state !== 'failed');
        const changes = older ? versionChanges(older.versions, revision.versions) : [];
        const summary = older
          ? changes.map(c => `${c.from ?? '∅'} → ${c.to ?? '∅'}`).join(', ') ||
            'same versions, applied again'
          : revision.versions.map(v => v.label).join(', ') || 'first recorded revision';
        return { release, revision, at: Date.parse(revision.at ?? ''), summary };
      })
    )
    .filter(e => !Number.isNaN(e.at) && now - e.at <= sinceMs)
    .sort((a, b) => b.at - a.at);
}

export interface ReleaseStats {
  total: number;
  bySource: Record<ReleaseSource, number>;
  byStatus: Record<ReleaseStatus, number>;
  changed24h: number;
  changed7d: number;
  outOfSync: number;
  /** Workloads whose current Pods run two revisions (rollout in progress or stuck). */
  rolling: number;
}

const DAY = 86_400_000;
const WEEK_DAYS = 7;

export function stats(releases: Release[], now = Date.now()): ReleaseStats {
  const zero = <K extends string>(keys: K[]) =>
    Object.fromEntries(keys.map(k => [k, 0])) as Record<K, number>;
  const bySource = zero<ReleaseSource>([
    'argocd',
    'flux-helm',
    'flux-kustomize',
    'helm',
    'workload',
  ]);
  const byStatus = zero<ReleaseStatus>([
    'healthy',
    'progressing',
    'degraded',
    'failed',
    'suspended',
    'unknown',
  ]);
  releases.forEach(r => {
    bySource[r.source] += 1;
    byStatus[r.status] += 1;
  });
  const within = (r: Release, ms: number) =>
    !!r.lastDeployed && now - Date.parse(r.lastDeployed) <= ms;
  return {
    total: releases.length,
    bySource,
    byStatus,
    changed24h: releases.filter(r => within(r, DAY)).length,
    changed7d: releases.filter(r => within(r, DAY * WEEK_DAYS)).length,
    outOfSync: releases.filter(r => r.source === 'argocd' && r.sync === 'OutOfSync').length,
    rolling: releases.filter(r => r.source === 'workload' && r.status === 'progressing').length,
  };
}

/**
 * A Helm release with what its decoded records add: the chart and app version of every decoded
 * revision, and the objects of the current manifest as its resources.
 */
export function enrichHelm(release: Release, records: Map<string, HelmRecord | string>): Release {
  if (release.source !== 'helm') return release;
  const revisions = release.revisions.map(r => {
    const rec = r.helmRecord ? records.get(r.helmRecord.name) : undefined;
    if (!rec || typeof rec === 'string') return r;
    const versions: VersionLabel[] = [
      {
        kind: 'chart',
        value: rec.chart.version ?? '?',
        label: `chart ${rec.chart.name ?? ''} ${rec.chart.version ?? '?'}`,
      },
      ...(rec.chart.appVersion
        ? [
            {
              kind: 'app' as const,
              value: rec.chart.appVersion,
              label: `app ${rec.chart.appVersion}`,
            },
          ]
        : []),
    ];
    return {
      ...r,
      versions,
      message: rec.description,
      key: `${r.key}|${versions.map(v => v.label).join('|')}`,
    };
  });
  const picked = currentAndPrevious(revisions);
  const shown = picked.current ?? picked.latest;
  const rec = shown?.helmRecord ? records.get(shown.helmRecord.name) : undefined;
  const decoded = rec && typeof rec !== 'string' ? rec : undefined;
  return {
    ...release,
    revisions,
    ...picked,
    chart: decoded
      ? {
          name: decoded.chart.name ?? release.name,
          version: decoded.chart.version,
          appVersion: decoded.chart.appVersion,
        }
      : release.chart,
    resources: decoded
      ? decoded.objects.map(o => ({
          kind: o.kind,
          name: o.name,
          namespace: o.namespace ?? release.namespace,
        }))
      : release.resources,
  };
}

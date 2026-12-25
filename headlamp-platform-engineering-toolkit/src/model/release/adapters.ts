/**
 * One adapter per release source, each turning what that source records into the unified
 * Release model. Nothing is invented: a field a source does not record stays undefined and the
 * page says so.
 *
 * - Argo CD Application: status.history (synced revisions), sync / health, managed resources.
 *   Version labelling follows the ArgoCD plugin (chart version, tag, commit or branch).
 * - Flux HelmRelease: status.history (chart and app version per Helm revision), conditions,
 *   inventory.
 * - Flux Kustomization: last applied / attempted revision ("tag@sha1:…"), conditions,
 *   inventory, and status.history when the controller records it.
 * - Helm storage records (labels of sh.helm.release.v1 Secrets / ConfigMaps): revision, status
 *   and time; chart details only when the record is decoded on demand.
 * - Deployments (ReplicaSets) and StatefulSets / DaemonSets (ControllerRevisions): every
 *   revision's Pod template, so image and configuration changes are exact.
 */
import { Condition, KubeObject, PodTemplate, Workload } from '../types';
import { commitURL, isCommit, repoName, repoWebURL, shortRevision } from './git';
import {
  ArgoApplication,
  ArgoHistoryEntry,
  ArgoSource,
  ControllerRevision,
  FluxHelmRelease,
  FluxInventory,
  FluxKustomization,
  GitInfo,
  GitRepository,
  Release,
  ReleaseRevision,
  ReleaseStatus,
  ResourceRef,
  RevisionState,
  VersionLabel,
} from './types';

// ---------------------------------------------------------------------------------------------
// Shared helpers

// A version-like tag: accepts "v2.3.0", "1.4", "6.9.3-rc.1"; rejects "main", "HEAD", "a1b2c3d".
// https://regex101.com/?regex=%5Ev%3F%5Cd%2B%28%5C.%5Cd%2B%29%7B1%2C3%7D%28%5B-%2B%5D%5B%5Cw.-%5D%2B%29%3F%24&testString=v2.3.0
const VERSION_TAG = /^v?\d+(\.\d+){1,3}([-+][\w.-]+)?$/;

const imagesOf = (t: PodTemplate | undefined) =>
  [...(t?.spec?.initContainers ?? []), ...(t?.spec?.containers ?? [])].map(c => ({
    container: c.name,
    image: c.image ?? '',
  }));

const versionsKey = (vs: VersionLabel[]) => vs.map(v => `${v.kind}:${v.value}`).join('|');

const condition = (conds: Condition[] | undefined, type: string) =>
  conds?.find(c => c.type === type);

/** Flux inventory ids "namespace_name_group_kind" → refs. */
export function inventoryRefs(inv: FluxInventory | undefined): ResourceRef[] | null {
  if (!Array.isArray(inv?.entries)) return null;
  return inv!.entries!.flatMap(e => {
    const p = e.id.split('_');
    const NS_NAME_GROUP_KIND = 4;
    if (p.length !== NS_NAME_GROUP_KIND) return [];
    return [{ namespace: p[0] || undefined, name: p[1], group: p[2], kind: p[3] }];
  });
}

/** Flux Ready / Stalled / Reconciling conditions → status. */
export function fluxStatus(
  conds: Condition[] | undefined,
  suspended: boolean | undefined
): { status: ReleaseStatus; reason?: string; message?: string } {
  if (suspended) return { status: 'suspended', message: 'Reconciliation is suspended' };
  const ready = condition(conds, 'Ready');
  const info = { reason: ready?.reason, message: ready?.message };
  if (condition(conds, 'Stalled')?.status === 'True') return { status: 'failed', ...info };
  if (condition(conds, 'Reconciling')?.status === 'True') return { status: 'progressing', ...info };
  if (!ready) return { status: 'unknown' };
  if (ready.status === 'True') return { status: 'healthy', ...info };
  if (
    ready.status === 'Unknown' ||
    ['Progressing', 'DependencyNotReady'].includes(ready.reason ?? '')
  )
    return { status: 'progressing', ...info };
  return { status: 'failed', ...info };
}

// ---------------------------------------------------------------------------------------------
// Argo CD

/** A source that only provides values to the others (multi-source `ref`), not a release. */
const refOnly = (s: ArgoSource) => !!s.ref && !s.path && !s.chart;

export function sourcesOf(app: ArgoApplication): ArgoSource[] {
  if (app.spec?.sources?.length) return app.spec.sources;
  return app.spec?.source ? [app.spec.source] : [];
}

/** What a source deploys: chart version, tag, commit (with the branch it came from) or branch. */
export function sourceVersion(s: ArgoSource, revision: string | undefined): VersionLabel {
  const target = s.targetRevision ?? '';
  if (s.chart) {
    const v = target || revision || '?';
    return { kind: 'chart', value: v, label: `chart ${s.chart} ${v}`, repo: s.repoURL };
  }
  if (VERSION_TAG.test(target))
    return { kind: 'tag', value: target, label: target, repo: s.repoURL };
  if (revision)
    return {
      kind: 'commit',
      value: revision,
      label: `commit ${shortRevision(revision)}`,
      repo: s.repoURL,
      url: commitURL(s.repoURL, revision),
    };
  const b = target || 'HEAD';
  return { kind: 'branch', value: b, label: `branch ${b}`, repo: s.repoURL };
}

function argoGit(s: ArgoSource | undefined, revision: string | undefined): GitInfo | undefined {
  if (!s?.repoURL || s.chart) return undefined;
  return {
    repo: s.repoURL,
    web: repoWebURL(s.repoURL),
    path: s.path,
    ref: s.targetRevision || 'HEAD',
    commit: isCommit(revision) ? revision : undefined,
    commitUrl: commitURL(s.repoURL, revision),
  };
}

// Release-notes link titles: accepts "release-notes", "Changelog", "What's new"; rejects "docs".
// https://regex101.com/?regex=release%7Cnotes%7Cchangelog%7Cchanges%7Cwhat'%3Fs.%3Fnew&flags=i&testString=release-notes
const NOTES = /release|notes|changelog|changes|what'?s.?new/i;
const LINK_PREFIX = 'link.argocd.argoproj.io/';
const isUrl = (u?: string) => !!u && (u.startsWith('https://') || u.startsWith('http://'));

/** Release-notes links on the Application, where Argo CD's own UI shows them (as in the ArgoCD plugin). */
export function releaseNoteLinks(app: ArgoApplication): Array<{ title: string; url: string }> {
  const info = (app.spec?.info ?? [])
    .filter(i => i.name && NOTES.test(i.name) && isUrl(i.value))
    .map(i => ({ title: i.name!, url: i.value!.trim() }));
  const links = Object.entries(app.metadata.annotations ?? {})
    .filter(
      ([k, v]) => k.startsWith(LINK_PREFIX) && NOTES.test(k.slice(LINK_PREFIX.length)) && isUrl(v)
    )
    .map(([k, v]) => ({ title: k.slice(LINK_PREFIX.length), url: v.trim() }));
  return [...info, ...links];
}

function historySources(h: ArgoHistoryEntry, current: ArgoSource[]): ArgoSource[] {
  if (h.sources?.length) return h.sources;
  return h.source ? [h.source] : current;
}

const manualSync = (user: string | undefined) => (user ? `manual sync by ${user}` : 'sync');

const ARGO_HEALTH: Record<string, ReleaseStatus> = {
  Healthy: 'healthy',
  Progressing: 'progressing',
  Degraded: 'degraded',
  Missing: 'degraded',
  Suspended: 'suspended',
  Unknown: 'unknown',
};
const FAILED_PHASES = ['Failed', 'Error'];

export function argoRelease(app: ArgoApplication): Release {
  const ns = app.metadata.namespace ?? '';
  const sources = sourcesOf(app);
  const primary = Math.max(
    0,
    sources.findIndex(s => !refOnly(s))
  );
  const history = [...(app.status?.history ?? [])].reverse();
  const revisions: ReleaseRevision[] = history.map((h, i) => {
    const srcs = historySources(h, sources);
    const revs = h.revisions?.length ? h.revisions : [h.revision];
    const versions = srcs.map((s, k) => sourceVersion(s, revs[k]));
    const auto = h.initiatedBy?.automated;
    return {
      id: `argocd:${h.id}`,
      label: `#${h.id}`,
      number: h.id,
      at: h.deployedAt,
      state: (i === 0 ? 'current' : 'superseded') as RevisionState,
      status: i === 0 ? 'deployed' : 'superseded',
      versions,
      initiator: auto ? 'auto-sync' : manualSync(h.initiatedBy?.username),
      git: argoGit(srcs[primary], revs[primary]),
      key: versionsKey(versions),
    };
  });
  const op = app.status?.operationState;
  const opFailed = FAILED_PHASES.includes(op?.phase ?? '');
  const opNewer = !revisions[0]?.at || (op?.finishedAt ?? op?.startedAt ?? '') > revisions[0].at;
  if (op && opFailed && opNewer) {
    const revs = op.syncResult?.revisions ?? [op.syncResult?.revision];
    const versions = sources.map((s, k) => sourceVersion(s, revs[k]));
    revisions.unshift({
      id: 'argocd:operation',
      label: 'last sync',
      at: op.finishedAt ?? op.startedAt,
      state: 'failed',
      status: op.phase,
      versions,
      initiator: op.operation?.initiatedBy?.automated
        ? 'auto-sync'
        : op.operation?.initiatedBy?.username,
      message: op.message,
      key: `failed:${versionsKey(versions)}`,
    });
  }
  const health = app.status?.health?.status;
  const sync = app.status?.sync?.status;
  let status: ReleaseStatus = ARGO_HEALTH[health ?? 'Unknown'] ?? 'unknown';
  if (opFailed) status = 'failed';
  const syncRevs = app.status?.sync?.revisions ?? [app.status?.sync?.revision];
  const src = sources[primary];
  const deployed = revisions.find(r => r.state === 'current');
  return finish({
    id: `argocd/${ns}/${app.metadata.name}`,
    source: 'argocd',
    name: app.metadata.name,
    namespace: ns,
    object: { kind: 'Application', name: app.metadata.name, namespace: ns, group: 'argoproj.io' },
    targetNamespace: app.spec?.destination?.namespace,
    status,
    statusReason: sync,
    statusMessage: op?.message ?? app.status?.health?.message,
    sync,
    health,
    revisions,
    resources: (app.status?.resources ?? []).map(r => ({
      kind: r.kind,
      name: r.name,
      namespace: r.namespace,
      group: r.group,
      status: r.status,
      health: r.health?.status,
      message: r.health?.message,
    })),
    images: app.status?.summary?.images ?? null,
    git: argoGit(src, syncRevs[primary]),
    chart: src?.chart ? { name: src.chart, version: src.targetRevision } : undefined,
    lastDeployed: deployed?.at,
    managedBy: 'Argo CD',
    historyNote:
      'Argo CD keeps the last 10 successful syncs (revisionHistoryLimit); failed syncs are not recorded.',
    notes: releaseNoteLinks(app),
  });
}

// ---------------------------------------------------------------------------------------------
// Flux HelmRelease

const HELM_PREFIX = 'sh.helm.release.v1';

export const helmReleaseName = (hr: FluxHelmRelease) =>
  hr.status?.history?.[0]?.name ??
  hr.spec?.releaseName ??
  (hr.spec?.targetNamespace ? `${hr.spec.targetNamespace}-${hr.metadata.name}` : hr.metadata.name);

export const helmStorageNamespace = (hr: FluxHelmRelease) =>
  hr.status?.storageNamespace ?? hr.spec?.storageNamespace ?? hr.metadata.namespace ?? '';

const SNAPSHOT_STATE: Record<string, RevisionState> = {
  deployed: 'current',
  superseded: 'superseded',
  failed: 'failed',
  uninstalled: 'superseded',
};

export function fluxHelmRelease(hr: FluxHelmRelease): Release {
  const ns = hr.metadata.namespace ?? '';
  const name = helmReleaseName(hr);
  const storage = helmStorageNamespace(hr);
  const history = hr.status?.history ?? [];
  const revisions: ReleaseRevision[] = history.map(h => {
    const versions: VersionLabel[] = [
      {
        kind: 'chart',
        value: h.chartVersion ?? '?',
        label: `chart ${h.chartName ?? ''} ${h.chartVersion ?? '?'}`.trim(),
      },
      ...(h.appVersion
        ? [{ kind: 'app' as const, value: h.appVersion, label: `app ${h.appVersion}` }]
        : []),
    ];
    return {
      id: `flux-helm:${h.version}`,
      label: `v${h.version}`,
      number: h.version,
      at: h.lastDeployed ?? h.firstDeployed,
      state:
        SNAPSHOT_STATE[h.status ?? ''] ?? (h.status?.startsWith('pending') ? 'pending' : 'unknown'),
      status: h.status,
      versions,
      initiator: 'Flux helm-controller',
      key: `${versionsKey(versions)}|${h.configDigest ?? ''}`,
      helmRecord: {
        namespace: storage,
        name: `${HELM_PREFIX}.${name}.v${h.version}`,
        storage: 'Secret',
      },
    };
  });
  const st = fluxStatus(hr.status?.conditions, hr.spec?.suspend);
  const now = history[0];
  const chartSpec = hr.spec?.chart?.spec;
  return finish({
    id: `flux-helm/${ns}/${hr.metadata.name}`,
    source: 'flux-helm',
    name: hr.metadata.name,
    namespace: ns,
    object: {
      kind: 'HelmRelease',
      name: hr.metadata.name,
      namespace: ns,
      group: 'helm.toolkit.fluxcd.io',
    },
    targetNamespace: hr.spec?.targetNamespace ?? ns,
    status: st.status,
    statusReason: st.reason,
    statusMessage: st.message,
    sync: st.reason,
    revisions,
    resources: inventoryRefs(hr.status?.inventory),
    images: null,
    chart: {
      name: now?.chartName ?? chartSpec?.chart ?? hr.spec?.chartRef?.name ?? '?',
      version: now?.chartVersion ?? chartSpec?.version,
      appVersion: now?.appVersion,
    },
    lastDeployed: now?.lastDeployed ?? now?.firstDeployed,
    origin: chartSpec?.sourceRef
      ? `${chartSpec.sourceRef.kind} ${chartSpec.sourceRef.namespace ?? ns}/${
          chartSpec.sourceRef.name
        }`
      : hr.spec?.chartRef &&
        `${hr.spec.chartRef.kind} ${hr.spec.chartRef.namespace ?? ns}/${hr.spec.chartRef.name}`,
    managedBy: 'Flux',
    historyNote:
      'Flux keeps the last 5 Helm releases in status.history (spec.maxHistory for the Helm records).',
  });
}

// ---------------------------------------------------------------------------------------------
// Flux Kustomization

/** "6.9.3@sha1:0123…" or "main@sha1:0123…" → ref + commit. */
export function fluxRevision(rev: string | undefined): { ref?: string; commit?: string } {
  if (!rev) return {};
  const [ref, digest] = rev.includes('@') ? rev.split('@') : [undefined, rev];
  const commit = digest?.includes(':') ? digest.split(':')[1] : digest;
  return { ref: ref?.split('/').pop(), commit };
}

function fluxVersion(rev: string | undefined, repo?: string): VersionLabel[] {
  const { ref, commit } = fluxRevision(rev);
  const out: VersionLabel[] = [];
  if (ref && VERSION_TAG.test(ref)) out.push({ kind: 'tag', value: ref, label: ref, repo });
  else if (ref) out.push({ kind: 'branch', value: ref, label: `branch ${ref}`, repo });
  if (commit && isCommit(commit))
    out.push({
      kind: 'commit',
      value: commit,
      label: `commit ${shortRevision(commit)}`,
      repo,
      url: commitURL(repo, commit),
    });
  return out;
}

export function fluxKustomization(k: FluxKustomization, repos: GitRepository[] | null): Release {
  const ns = k.metadata.namespace ?? '';
  const srcNs = k.spec?.sourceRef?.namespace ?? ns;
  const repo = (repos ?? []).find(
    r => r.metadata.namespace === srcNs && r.metadata.name === k.spec?.sourceRef?.name
  );
  const url = repo?.spec?.url;
  const st = fluxStatus(k.status?.conditions, k.spec?.suspend);
  const applied = k.status?.lastAppliedRevision;
  const attempted = k.status?.lastAttemptedRevision;
  const ready = condition(k.status?.conditions, 'Ready');
  const gitOf = (rev?: string): GitInfo | undefined =>
    url
      ? {
          repo: url,
          web: repoWebURL(url),
          path: k.spec?.path,
          ref: fluxRevision(rev).ref,
          commit: fluxRevision(rev).commit,
          commitUrl: commitURL(url, fluxRevision(rev).commit),
        }
      : undefined;
  const revisions: ReleaseRevision[] = [];
  if (attempted && attempted !== applied && st.status === 'failed')
    revisions.push({
      id: 'flux-ks:attempted',
      label: 'attempt',
      at: ready?.lastTransitionTime,
      state: 'failed',
      status: ready?.reason,
      versions: fluxVersion(attempted, url),
      message: ready?.message,
      git: gitOf(attempted),
      initiator: 'Flux kustomize-controller',
      key: `attempt:${attempted}`,
    });
  if (applied)
    revisions.push({
      id: 'flux-ks:applied',
      label: 'applied',
      at: (k.status?.history ?? [])[0]?.lastReconciled ?? ready?.lastTransitionTime,
      state: 'current',
      status: 'applied',
      versions: fluxVersion(applied, url),
      git: gitOf(applied),
      initiator: 'Flux kustomize-controller',
      key: applied,
    });
  (k.status?.history ?? []).slice(1).forEach((h, i) =>
    revisions.push({
      id: `flux-ks:h${i}`,
      label: `earlier ${i + 1}`,
      at: h.lastReconciled,
      state: 'superseded',
      status: h.lastReconciledStatus,
      versions: fluxVersion(h.metadata?.revision, url),
      initiator: 'Flux kustomize-controller',
      key: h.digest ?? `h${i}`,
    })
  );
  return finish({
    id: `flux-ks/${ns}/${k.metadata.name}`,
    source: 'flux-kustomize',
    name: k.metadata.name,
    namespace: ns,
    object: {
      kind: 'Kustomization',
      name: k.metadata.name,
      namespace: ns,
      group: 'kustomize.toolkit.fluxcd.io',
    },
    targetNamespace: k.spec?.targetNamespace,
    status: st.status,
    statusReason: st.reason,
    statusMessage: st.message,
    sync: st.reason,
    revisions,
    resources: inventoryRefs(k.status?.inventory),
    images: null,
    git: gitOf(applied ?? attempted),
    lastDeployed: revisions.find(r => r.state === 'current')?.at,
    managedBy: 'Flux',
    historyNote: k.status?.history
      ? 'From the Kustomization status.history.'
      : 'Flux records only the last applied and last attempted revision for a Kustomization.',
  });
}

// ---------------------------------------------------------------------------------------------
// Helm storage records (metadata only)

const HELM_STATE: Record<string, RevisionState> = {
  deployed: 'current',
  superseded: 'superseded',
  failed: 'failed',
  uninstalled: 'superseded',
  uninstalling: 'pending',
};
const K3S_HELMCHART_LABEL = 'helmcharts.helm.cattle.io/configHash';
const SECONDS = 1000;

const helmStatus = (newest: string | undefined): ReleaseStatus => {
  if (newest === 'failed') return 'failed';
  if (newest?.startsWith('pending') || newest === 'uninstalling') return 'progressing';
  if (newest === 'deployed') return 'healthy';
  return 'unknown';
};

/** Helm releases from storage records (labels owner=helm, name, version, status, modifiedAt). */
export function helmReleases(
  records: Array<KubeObject & { storage: 'Secret' | 'ConfigMap' }>,
  ownedByFlux: Set<string>
): Release[] {
  const groups = new Map<string, typeof records>();
  records
    .filter(r => r.metadata.labels?.owner === 'helm' && r.metadata.labels?.name)
    .forEach(r => {
      const key = `${r.metadata.namespace}/${r.metadata.labels!.name}`;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    });
  return [...groups.entries()]
    .filter(([key]) => !ownedByFlux.has(key))
    .map(([key, list]) => {
      const [ns, name] = key.split('/');
      const sorted = [...list].sort(
        (a, b) => Number(b.metadata.labels?.version ?? 0) - Number(a.metadata.labels?.version ?? 0)
      );
      const revisions: ReleaseRevision[] = sorted.map(r => {
        const v = Number(r.metadata.labels?.version ?? 0);
        const modified = Number(r.metadata.labels?.modifiedAt ?? NaN);
        const st = r.metadata.labels?.status ?? 'unknown';
        return {
          id: `helm:${v}`,
          label: `v${v}`,
          number: v,
          at:
            r.metadata.creationTimestamp ??
            (Number.isNaN(modified) ? undefined : new Date(modified * SECONDS).toISOString()),
          state: HELM_STATE[st] ?? (st.startsWith('pending') ? 'pending' : 'unknown'),
          status: st,
          versions: [{ kind: 'revision', value: String(v), label: `revision ${v}` }],
          key: `helm:${v}`,
          helmRecord: { namespace: ns, name: r.metadata.name, storage: r.storage },
        };
      });
      const k3s = sorted.some(r => r.metadata.labels?.[K3S_HELMCHART_LABEL]);
      const current = revisions.find(r => r.state === 'current');
      return finish({
        id: `helm/${ns}/${name}`,
        source: 'helm',
        name,
        namespace: ns,
        object: { kind: sorted[0].storage, name: sorted[0].metadata.name, namespace: ns },
        targetNamespace: ns,
        status: helmStatus(sorted[0].metadata.labels?.status),
        statusReason: sorted[0].metadata.labels?.status,
        sync: sorted[0].metadata.labels?.status,
        revisions,
        resources: null,
        images: null,
        lastDeployed: current?.at,
        managedBy: k3s ? 'k3s HelmChart' : 'Helm',
        historyNote: 'Helm keeps one storage record per revision (helm --history-max, default 10).',
      });
    });
}

// ---------------------------------------------------------------------------------------------
// Native workload revisions

const REVISION = 'deployment.kubernetes.io/revision';
const CHANGE_CAUSE = 'kubernetes.io/change-cause';

const ownedBy = (o: KubeObject, w: Workload) =>
  (o.metadata.ownerReferences ?? []).some(
    r =>
      r.controller &&
      (r.uid ? r.uid === w.metadata.uid : r.name === w.metadata.name && r.kind === w.kind)
  );

function imageVersions(t: PodTemplate | undefined, rev: number): VersionLabel[] {
  return [
    { kind: 'revision', value: String(rev), label: `revision ${rev}` },
    ...imagesOf(t).map(i => ({
      kind: 'tag' as const,
      value: i.image,
      label: `${i.container} ${i.image.split('/').pop()}`,
    })),
  ];
}

function workloadStatus(w: Workload, kind: string): { status: ReleaseStatus; message?: string } {
  if (w.spec?.paused) return { status: 'suspended', message: 'Rollout paused' };
  const prog = condition(w.status?.conditions, 'Progressing');
  if (prog?.status === 'False') return { status: 'failed', message: prog.message };
  const desired =
    kind === 'DaemonSet' ? w.status?.desiredNumberScheduled ?? 0 : w.spec?.replicas ?? 1;
  const ready = kind === 'DaemonSet' ? w.status?.numberReady ?? 0 : w.status?.readyReplicas ?? 0;
  const updated =
    kind === 'DaemonSet' ? w.status?.updatedNumberScheduled ?? 0 : w.status?.updatedReplicas ?? 0;
  if (updated < desired)
    return { status: 'progressing', message: `${updated} of ${desired} updated` };
  if (ready < desired) return { status: 'degraded', message: `${ready} of ${desired} ready` };
  return { status: 'healthy' };
}

export interface WorkloadInput {
  kind: 'Deployment' | 'StatefulSet' | 'DaemonSet';
  workload: Workload;
  replicaSets: Workload[] | null;
  revisions: ControllerRevision[] | null;
  /** The release that manages the workload, when one does. */
  parent?: { id: string; managedBy: string };
}

export function workloadRelease(input: WorkloadInput): Release {
  const { kind, workload: w } = input;
  const ns = w.metadata.namespace ?? '';
  const withKind = { ...w, kind };
  let revisions: ReleaseRevision[] = [];
  let known = true;
  if (kind === 'Deployment') {
    known = input.replicaSets !== null;
    const rss = (input.replicaSets ?? []).filter(rs => ownedBy(rs, withKind));
    revisions = rss
      .map(rs => ({ rs, rev: Number(rs.metadata.annotations?.[REVISION] ?? 0) }))
      .sort((a, b) => b.rev - a.rev)
      .map(({ rs, rev }, i) => ({
        id: `rs:${rs.metadata.name}`,
        label: `rev ${rev}`,
        number: rev,
        at: rs.metadata.creationTimestamp,
        state: (i === 0 ? 'current' : 'superseded') as RevisionState,
        status: `${rs.status?.readyReplicas ?? 0}/${rs.spec?.replicas ?? 0} ready`,
        versions: imageVersions(rs.spec?.template, rev),
        changeCause: rs.metadata.annotations?.[CHANGE_CAUSE],
        images: imagesOf(rs.spec?.template),
        template: rs.spec?.template,
        key: `rs:${rs.metadata.name}`,
      }));
  } else {
    known = input.revisions !== null;
    const update = w.status?.updateRevision;
    const crs = (input.revisions ?? []).filter(cr => ownedBy(cr, withKind));
    revisions = crs
      .sort((a, b) => (b.revision ?? 0) - (a.revision ?? 0))
      .map((cr, i) => {
        const t = cr.data?.spec?.template;
        const isCurrent = update ? cr.metadata.name === update : i === 0;
        return {
          id: `cr:${cr.metadata.name}`,
          label: `rev ${cr.revision ?? '?'}`,
          number: cr.revision,
          at: cr.metadata.creationTimestamp,
          state: (isCurrent ? 'current' : 'superseded') as RevisionState,
          status: cr.metadata.name === w.status?.currentRevision ? 'serving' : undefined,
          versions: imageVersions(t, cr.revision ?? 0),
          changeCause: cr.metadata.annotations?.[CHANGE_CAUSE],
          images: imagesOf(t),
          template: t,
          key: `cr:${cr.metadata.name}`,
        };
      });
  }
  const st = workloadStatus(w, kind);
  const current = revisions.find(r => r.state === 'current');
  return finish({
    id: `workload/${ns}/${kind}/${w.metadata.name}`,
    source: 'workload',
    name: w.metadata.name,
    namespace: ns,
    object: { kind, name: w.metadata.name, namespace: ns, group: 'apps' },
    targetNamespace: ns,
    status: st.status,
    statusMessage: st.message,
    revisions,
    resources: [{ kind, name: w.metadata.name, namespace: ns, group: 'apps' }],
    images: imagesOf(w.spec?.template).map(i => i.image),
    lastDeployed: current?.at,
    managedBy: input.parent?.managedBy ?? managerOf(w),
    parent: input.parent?.id,
    historyNote: known
      ? `Kubernetes keeps ${
          kind === 'Deployment' ? 'old ReplicaSets' : 'ControllerRevisions'
        } up to revisionHistoryLimit (default 10).`
      : `${
          kind === 'Deployment' ? 'ReplicaSets' : 'ControllerRevisions'
        } cannot be listed: revision history unknown.`,
  });
}

/** Who last applied the workload's spec, from metadata.managedFields. */
function managerOf(w: Workload): string {
  if (w.metadata.annotations?.['kubectl.kubernetes.io/last-applied-configuration'])
    return 'kubectl apply';
  const managers = (w.metadata.managedFields ?? [])
    .filter(
      m => m.subresource !== 'status' && m.manager && !m.manager.startsWith('kube-controller')
    )
    .sort((a, b) => (b.time ?? '').localeCompare(a.time ?? ''));
  return managers[0]?.manager ?? 'unknown';
}

/** Current and previous: the previous is the newest older revision with different versions. */
function finish(r: Omit<Release, 'current' | 'previous' | 'latest'>): Release {
  return { ...r, ...currentAndPrevious(r.revisions) };
}

/**
 * The revision running now (state "current"; a failed or pending revision never counts), the
 * newest revision whatever its state, and the previous: the newest older revision with other
 * versions that did not fail.
 */
export function currentAndPrevious(
  revisions: ReleaseRevision[]
): Pick<Release, 'current' | 'previous' | 'latest'> {
  const idx = revisions.findIndex(x => x.state === 'current');
  const current = idx >= 0 ? revisions[idx] : undefined;
  const previous = revisions
    .slice(idx + 1)
    .find(x => x.key !== current?.key && x.state !== 'failed' && x.state !== 'pending');
  return { current, previous, latest: revisions[0] };
}
export { repoName };

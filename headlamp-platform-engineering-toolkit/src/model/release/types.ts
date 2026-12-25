/**
 * The parts of release-related objects the Release module reads: Argo CD Applications, Flux
 * HelmReleases / Kustomizations / GitRepositories, ControllerRevisions, and the unified release
 * model the page renders. Shapes follow the ArgoCD plugin's types, trimmed to what is used.
 */
import { Condition, KubeObject, PodTemplate } from '../types';

// ---------------------------------------------------------------------------------------------
// Argo CD (argoproj.io/v1alpha1)

export interface ArgoSource {
  repoURL?: string;
  path?: string;
  chart?: string;
  targetRevision?: string;
  ref?: string;
  helm?: {
    releaseName?: string;
    valueFiles?: string[];
    parameters?: Array<{ name: string; value: string }>;
    values?: string;
    valuesObject?: Record<string, unknown>;
  };
  kustomize?: { images?: string[] };
}

export interface ArgoHistoryEntry {
  id: number;
  revision?: string;
  revisions?: string[];
  deployedAt?: string;
  deployStartedAt?: string;
  source?: ArgoSource;
  sources?: ArgoSource[];
  initiatedBy?: { username?: string; automated?: boolean };
}

export interface ArgoResourceStatus {
  group?: string;
  version?: string;
  kind: string;
  namespace?: string;
  name: string;
  status?: string;
  health?: { status?: string; message?: string };
  requiresPruning?: boolean;
}

export interface ArgoApplication extends KubeObject {
  spec?: {
    project?: string;
    source?: ArgoSource;
    sources?: ArgoSource[];
    destination?: { server?: string; name?: string; namespace?: string };
    syncPolicy?: { automated?: { prune?: boolean; selfHeal?: boolean } };
    info?: Array<{ name?: string; value?: string }>;
  };
  status?: {
    sync?: { status?: string; revision?: string; revisions?: string[] };
    health?: { status?: string; message?: string };
    history?: ArgoHistoryEntry[];
    operationState?: {
      phase?: string;
      message?: string;
      startedAt?: string;
      finishedAt?: string;
      operation?: { initiatedBy?: { username?: string; automated?: boolean } };
      syncResult?: {
        revision?: string;
        revisions?: string[];
        resources?: Array<{
          kind: string;
          name: string;
          namespace?: string;
          status?: string;
          message?: string;
          hookPhase?: string;
          syncPhase?: string;
        }>;
      };
    };
    resources?: ArgoResourceStatus[];
    summary?: { images?: string[]; externalURLs?: string[] };
    conditions?: Array<{ type: string; message?: string; lastTransitionTime?: string }>;
    reconciledAt?: string;
  };
}

// ---------------------------------------------------------------------------------------------
// Flux

/** One entry of a HelmRelease's `status.history`, newest first. */
export interface FluxSnapshot {
  version?: number;
  name?: string;
  namespace?: string;
  status?: string;
  action?: string;
  chartName?: string;
  chartVersion?: string;
  appVersion?: string;
  configDigest?: string;
  firstDeployed?: string;
  lastDeployed?: string;
  deleted?: string;
}

export interface FluxInventory {
  entries?: Array<{ id: string; v?: string }>;
}

export interface FluxHelmRelease extends KubeObject {
  spec?: {
    releaseName?: string;
    targetNamespace?: string;
    storageNamespace?: string;
    suspend?: boolean;
    chart?: {
      spec?: {
        chart?: string;
        version?: string;
        sourceRef?: { kind?: string; name?: string; namespace?: string };
      };
    };
    chartRef?: { kind?: string; name?: string; namespace?: string };
  };
  status?: {
    conditions?: Condition[];
    history?: FluxSnapshot[];
    inventory?: FluxInventory;
    lastAttemptedRevision?: string;
    lastAppliedRevision?: string;
    lastAttemptedConfigDigest?: string;
    failures?: number;
    storageNamespace?: string;
  };
}

export interface FluxKustomization extends KubeObject {
  spec?: {
    path?: string;
    targetNamespace?: string;
    suspend?: boolean;
    prune?: boolean;
    sourceRef?: { kind?: string; name?: string; namespace?: string };
  };
  status?: {
    conditions?: Condition[];
    lastAppliedRevision?: string;
    lastAttemptedRevision?: string;
    inventory?: FluxInventory;
    history?: Array<{
      digest?: string;
      firstReconciled?: string;
      lastReconciled?: string;
      lastReconciledDuration?: string;
      lastReconciledStatus?: string;
      totalReconciliations?: number;
      metadata?: Record<string, string>;
    }>;
  };
}

export interface GitRepository extends KubeObject {
  spec?: {
    url?: string;
    ref?: { branch?: string; tag?: string; semver?: string; commit?: string; name?: string };
  };
  status?: {
    artifact?: { revision?: string; lastUpdateTime?: string };
    conditions?: Condition[];
  };
}

// ---------------------------------------------------------------------------------------------
// Kubernetes workload history

export interface ControllerRevision extends KubeObject {
  revision?: number;
  /** A patch that replaces spec.template (StatefulSet, DaemonSet). */
  data?: { spec?: { template?: PodTemplate & { $patch?: string } } };
}

// ---------------------------------------------------------------------------------------------
// The unified release model

export type ReleaseSource = 'argocd' | 'flux-helm' | 'flux-kustomize' | 'helm' | 'workload';

export type ReleaseStatus =
  | 'healthy'
  | 'progressing'
  | 'degraded'
  | 'failed'
  | 'suspended'
  | 'unknown';

export type RevisionState = 'current' | 'superseded' | 'failed' | 'pending' | 'unknown';

export interface VersionLabel {
  kind: 'chart' | 'app' | 'tag' | 'commit' | 'branch' | 'revision';
  value: string;
  /** "chart podinfo 6.7.1", "commit 6865767", "revision 4". */
  label: string;
  repo?: string;
  url?: string;
}

export interface GitInfo {
  repo: string;
  /** Web page of the repository when the host is recognised. */
  web?: string;
  path?: string;
  /** Requested ref (branch, tag or commit as written). */
  ref?: string;
  commit?: string;
  commitUrl?: string;
}

export interface ResourceRef {
  kind: string;
  name: string;
  namespace?: string;
  group?: string;
  /** Sync / apply status where the source reports it ("Synced", "OutOfSync"). */
  status?: string;
  health?: string;
  message?: string;
}

export interface ReleaseRevision {
  /** Stable within the release ("argocd:7", "helm:4", "rs:web-7d9f"). */
  id: string;
  /** "#7", "v4", "revision 3". */
  label: string;
  number?: number;
  at?: string;
  state: RevisionState;
  /** Source-specific status word ("deployed", "superseded", "failed", "Succeeded"). */
  status?: string;
  versions: VersionLabel[];
  initiator?: string;
  changeCause?: string;
  /** Container images of this revision, when the source records them. */
  images?: Array<{ container: string; image: string }>;
  git?: GitInfo;
  /** Failure or status message for this revision. */
  message?: string;
  /** Pod template of this revision (workload revisions), for configuration diffs. */
  template?: PodTemplate;
  /** Identity of what was deployed: equal keys mean "same versions, applied again". */
  key: string;
  /** Helm storage record for this revision (decoded on demand). */
  helmRecord?: { namespace: string; name: string; storage: 'Secret' | 'ConfigMap' };
}

export interface Release {
  /** "argocd/argocd/web", "helm/shop/web", "workload/shop/Deployment/web". */
  id: string;
  source: ReleaseSource;
  name: string;
  namespace: string;
  /** The object that defines the release, for links and events. */
  object: { kind: string; name: string; namespace?: string; group?: string };
  /** Where the release installs to. */
  targetNamespace?: string;
  status: ReleaseStatus;
  statusReason?: string;
  statusMessage?: string;
  /** Argo CD sync status, Flux Ready reason, Helm status label. */
  sync?: string;
  health?: string;
  /** Newest first. */
  revisions: ReleaseRevision[];
  /** The revision running now; undefined when no revision succeeded. */
  current?: ReleaseRevision;
  /** The newest revision, whatever its state (a failed upgrade is newer than current). */
  latest?: ReleaseRevision;
  /** The revision the current one replaced (first one with different versions). */
  previous?: ReleaseRevision;
  /** Objects the release manages; null when the source does not record them. */
  resources: ResourceRef[] | null;
  /** Current container images, when known. */
  images: string[] | null;
  git?: GitInfo;
  chart?: { name: string; version?: string; appVersion?: string };
  /** Where a chart comes from ("HelmRepository flux-system/podinfo"). */
  origin?: string;
  lastDeployed?: string;
  /** Who manages the release ("Argo CD", "Flux", "Helm", "k3s HelmChart", "kubectl / CI"). */
  managedBy: string;
  /** For workload releases: the release that owns the workload, when one does. */
  parent?: string;
  /** Plain facts about how much history the source keeps. */
  historyNote: string;
  notes?: Array<{ title: string; url: string }>;
}

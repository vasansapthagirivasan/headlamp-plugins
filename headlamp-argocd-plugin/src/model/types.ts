/**
 * JSON shapes of the Argo CD custom resources (argoproj.io/v1alpha1), limited to the fields the
 * plugin reads. Everything is optional: the controller fills status in over time.
 */

export interface OwnerRef {
  apiVersion?: string;
  kind?: string;
  name?: string;
  uid?: string;
  controller?: boolean;
}

export interface Meta {
  name: string;
  namespace?: string;
  uid?: string;
  creationTimestamp?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  ownerReferences?: OwnerRef[];
  finalizers?: string[];
  deletionTimestamp?: string;
}

export interface KubeJson {
  apiVersion?: string;
  kind?: string;
  metadata: Meta;
}

export type HealthStatus =
  | 'Healthy'
  | 'Progressing'
  | 'Degraded'
  | 'Suspended'
  | 'Missing'
  | 'Unknown';

export type SyncStatus = 'Synced' | 'OutOfSync' | 'Unknown';

export interface AppSource {
  repoURL?: string;
  path?: string;
  targetRevision?: string;
  chart?: string;
  ref?: string;
  helm?: {
    valueFiles?: string[];
    releaseName?: string;
    parameters?: Array<{ name: string; value: string }>;
    /** Inline values, as a YAML string or as an object. */
    values?: string;
    valuesObject?: Record<string, unknown>;
  };
  kustomize?: { namePrefix?: string; images?: string[] };
  directory?: { recurse?: boolean };
}

export interface AppDestination {
  server?: string;
  name?: string;
  namespace?: string;
}

export interface SyncPolicy {
  automated?: { prune?: boolean; selfHeal?: boolean; allowEmpty?: boolean } | null;
  syncOptions?: string[];
  retry?: object;
}

export interface ResourceStatus {
  group?: string;
  version?: string;
  kind?: string;
  namespace?: string;
  name?: string;
  status?: SyncStatus;
  health?: { status?: HealthStatus; message?: string };
  hook?: boolean;
  requiresPruning?: boolean;
}

export interface SyncResultResource {
  group?: string;
  kind?: string;
  namespace?: string;
  name?: string;
  status?: string;
  message?: string;
  hookType?: string;
  hookPhase?: string;
  syncPhase?: string;
}

export interface OperationState {
  phase?: 'Running' | 'Terminating' | 'Failed' | 'Error' | 'Succeeded';
  message?: string;
  startedAt?: string;
  finishedAt?: string;
  operation?: { sync?: { revision?: string; prune?: boolean; dryRun?: boolean } };
  syncResult?: { revision?: string; revisions?: string[]; resources?: SyncResultResource[] };
}

export interface HistoryEntry {
  id: number;
  revision?: string;
  revisions?: string[];
  deployedAt?: string;
  deployStartedAt?: string;
  source?: AppSource;
  sources?: AppSource[];
  initiatedBy?: { username?: string; automated?: boolean };
}

export interface ApplicationJson extends KubeJson {
  spec?: {
    project?: string;
    source?: AppSource;
    sources?: AppSource[];
    destination?: AppDestination;
    syncPolicy?: SyncPolicy;
    /** Free name / value pairs Argo CD shows as "Info" (links, owners, release notes…). */
    info?: Array<{ name?: string; value?: string }>;
  };
  operation?: object;
  status?: {
    sync?: { status?: SyncStatus; revision?: string; revisions?: string[] };
    health?: { status?: HealthStatus; message?: string };
    resources?: ResourceStatus[];
    operationState?: OperationState;
    history?: HistoryEntry[];
    conditions?: Array<{ type: string; message?: string; lastTransitionTime?: string }>;
    reconciledAt?: string;
    summary?: { images?: string[]; externalURLs?: string[] };
    sourceType?: string;
  };
}

export interface ApplicationSetJson extends KubeJson {
  spec?: {
    generators?: Array<Record<string, unknown>>;
    template?: { metadata?: { name?: string }; spec?: ApplicationJson['spec'] };
    syncPolicy?: { preserveResourcesOnDeletion?: boolean; applicationsSync?: string };
    goTemplate?: boolean;
  };
  status?: {
    conditions?: Array<{ type: string; status?: string; message?: string; reason?: string }>;
    resources?: Array<{ name?: string; namespace?: string; status?: string; health?: object }>;
  };
}

export interface AppProjectJson extends KubeJson {
  spec?: {
    description?: string;
    sourceRepos?: string[];
    destinations?: Array<{ server?: string; name?: string; namespace?: string }>;
    clusterResourceWhitelist?: Array<{ group?: string; kind?: string }>;
    namespaceResourceBlacklist?: Array<{ group?: string; kind?: string }>;
    roles?: Array<{ name: string; description?: string; policies?: string[] }>;
    syncWindows?: SyncWindow[];
  };
}

/** Live objects used to grow the resource tree below the objects Argo CD tracks. */
export interface PodJson extends KubeJson {
  spec?: {
    nodeName?: string;
    containers?: Array<{
      name: string;
      image?: string;
      resources?: {
        requests?: { cpu?: string; memory?: string };
        limits?: { cpu?: string; memory?: string };
      };
    }>;
  };
  status?: {
    phase?: string;
    reason?: string;
    podIP?: string;
    containerStatuses?: Array<{
      name?: string;
      ready?: boolean;
      restartCount?: number;
      state?: {
        waiting?: { reason?: string; message?: string };
        terminated?: { reason?: string; exitCode?: number };
        running?: object;
      };
      lastState?: {
        terminated?: { reason?: string; exitCode?: number; finishedAt?: string };
      };
    }>;
    initContainerStatuses?: Array<{
      name?: string;
      ready?: boolean;
      restartCount?: number;
      state?: {
        waiting?: { reason?: string; message?: string };
        terminated?: { reason?: string; exitCode?: number };
        running?: object;
      };
      lastState?: {
        terminated?: { reason?: string; exitCode?: number; finishedAt?: string };
      };
    }>;
  };
}

export interface ReplicaSetJson extends KubeJson {
  spec?: { replicas?: number };
  status?: { replicas?: number; readyReplicas?: number };
}

/** AppProject sync window (allow or deny syncs on a cron schedule). */
export interface SyncWindow {
  kind?: string;
  schedule?: string;
  duration?: string;
  applications?: string[];
  namespaces?: string[];
  clusters?: string[];
  manualSync?: boolean;
  timeZone?: string;
}

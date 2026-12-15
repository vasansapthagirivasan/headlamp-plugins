/**
 * The parts of the Kubernetes objects this plugin reads. Only what the page shows or needs to
 * join objects is typed; everything else is ignored.
 */

export interface ObjectMeta {
  name: string;
  namespace?: string;
  uid?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  creationTimestamp?: string;
}

export interface Condition {
  type: string;
  status: string;
  reason?: string;
  message?: string;
  lastTransitionTime?: string;
}

/** One entry of a HelmRelease's `status.history`, newest first. */
export interface Snapshot {
  version?: number;
  name?: string;
  namespace?: string;
  status?: string;
  action?: string;
  chartName?: string;
  chartVersion?: string;
  appVersion?: string;
  firstDeployed?: string;
  lastDeployed?: string;
  deleted?: string;
}

/** A HelmRelease-style release object (helm.toolkit.fluxcd.io v2, v2beta2 or v2beta1). */
export interface ReleaseJson {
  apiVersion?: string;
  kind?: string;
  metadata: ObjectMeta;
  spec?: {
    releaseName?: string;
    targetNamespace?: string;
    suspend?: boolean;
    values?: unknown;
    chart?: { spec?: { chart?: string; version?: string } };
    chartRef?: { kind?: string; name?: string; namespace?: string };
  };
  status?: {
    conditions?: Condition[];
    history?: Snapshot[];
    /** The objects the release created, as "namespace_name_group_kind". */
    inventory?: { entries?: Array<{ id: string; v?: string }> };
    lastAttemptedRevision?: string;
    /** v2beta1 only. */
    lastAppliedRevision?: string;
  };
}

/** A Kubernetes Table response (Accept: application/json;as=Table;v=v1;g=meta.k8s.io). */
export interface KubeTable {
  kind?: string;
  columnDefinitions?: Array<{ name: string; type?: string }>;
  rows?: Array<{ cells: unknown[]; object?: { metadata?: ObjectMeta } }>;
  metadata?: { continue?: string };
}

/** A plain list response. */
export interface KubeList<T> {
  kind?: string;
  items?: T[];
  metadata?: { continue?: string };
}

export interface ContainerSpec {
  name: string;
  image?: string;
}

/** A Deployment, StatefulSet or DaemonSet as full JSON. */
export interface WorkloadJson {
  kind?: string;
  metadata: ObjectMeta;
  spec?: {
    replicas?: number;
    selector?: { matchLabels?: Record<string, string> };
    template?: {
      metadata?: { annotations?: Record<string, string> };
      spec?: { containers?: ContainerSpec[]; initContainers?: ContainerSpec[] };
    };
  };
  status?: {
    replicas?: number;
    readyReplicas?: number;
    updatedReplicas?: number;
    desiredNumberScheduled?: number;
    numberReady?: number;
    updatedNumberScheduled?: number;
  };
}

export interface PodJson {
  metadata: ObjectMeta;
  spec?: { containers?: ContainerSpec[] };
  status?: {
    phase?: string;
    startTime?: string;
    containerStatuses?: Array<{
      name: string;
      ready?: boolean;
      restartCount?: number;
      image?: string;
    }>;
  };
}

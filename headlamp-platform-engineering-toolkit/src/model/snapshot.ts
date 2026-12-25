/**
 * One immutable view of everything the toolkit has read. Models are pure functions of a
 * Snapshot, so they are unit-tested without a cluster and every module computes from the same
 * data. A list that could not be read is `null` (unknown), never `[]` (known empty).
 */
import {
  ArgoApplication,
  ControllerRevision,
  FluxHelmRelease,
  FluxKustomization,
  GitRepository,
} from './release/types';
import {
  CmCertificate,
  CmCertificateRequest,
  CmIssuer,
  CsiDriver,
  CsiNode,
  EndpointSlice,
  Gateway,
  Hpa,
  Ingress,
  KubeEvent,
  KubeObject,
  Namespace,
  NetworkPolicy,
  Node,
  Pdb,
  Pod,
  PodMetrics,
  Pv,
  Pvc,
  Route,
  SecretMeta,
  Service,
  ServiceAccount,
  StorageClass,
  VolumeAttachment,
  Workload,
} from './types';

export interface Snapshot {
  pods: Pod[] | null;
  services: Service[] | null;
  endpointSlices: EndpointSlice[] | null;
  nodes: Node[] | null;
  namespaces: Namespace[] | null;
  configMaps: KubeObject[] | null;
  secrets: SecretMeta[] | null;
  tlsSecrets: SecretMeta[] | null;
  serviceAccounts: ServiceAccount[] | null;
  pvcs: Pvc[] | null;
  pvs: Pv[] | null;
  storageClasses: StorageClass[] | null;
  csiDrivers: CsiDriver[] | null;
  csiNodes: CsiNode[] | null;
  volumeAttachments: VolumeAttachment[] | null;
  deployments: Workload[] | null;
  replicaSets: Workload[] | null;
  statefulSets: Workload[] | null;
  daemonSets: Workload[] | null;
  jobs: Workload[] | null;
  cronJobs: Workload[] | null;
  hpas: Hpa[] | null;
  pdbs: Pdb[] | null;
  ingresses: Ingress[] | null;
  ingressClasses: KubeObject[] | null;
  networkPolicies: NetworkPolicy[] | null;
  gateways: Gateway[] | null;
  gatewayClasses: KubeObject[] | null;
  httpRoutes: Route[] | null;
  grpcRoutes: Route[] | null;
  certificates: CmCertificate[] | null;
  issuers: CmIssuer[] | null;
  clusterIssuers: CmIssuer[] | null;
  certificateRequests: CmCertificateRequest[] | null;
  podMetrics: PodMetrics[] | null;
  events: KubeEvent[] | null;
  controllerRevisions: ControllerRevision[] | null;
  argoApplications: ArgoApplication[] | null;
  fluxHelmReleases: FluxHelmRelease[] | null;
  fluxKustomizations: FluxKustomization[] | null;
  gitRepositories: GitRepository[] | null;
}

export type SnapshotKey = keyof Snapshot;

export const EMPTY_SNAPSHOT: Snapshot = {
  pods: null,
  services: null,
  endpointSlices: null,
  nodes: null,
  namespaces: null,
  configMaps: null,
  secrets: null,
  tlsSecrets: null,
  serviceAccounts: null,
  pvcs: null,
  pvs: null,
  storageClasses: null,
  csiDrivers: null,
  csiNodes: null,
  volumeAttachments: null,
  deployments: null,
  replicaSets: null,
  statefulSets: null,
  daemonSets: null,
  jobs: null,
  cronJobs: null,
  hpas: null,
  pdbs: null,
  ingresses: null,
  ingressClasses: null,
  networkPolicies: null,
  gateways: null,
  gatewayClasses: null,
  httpRoutes: null,
  grpcRoutes: null,
  certificates: null,
  issuers: null,
  clusterIssuers: null,
  certificateRequests: null,
  podMetrics: null,
  events: null,
  controllerRevisions: null,
  argoApplications: null,
  fluxHelmReleases: null,
  fluxKustomizations: null,
  gitRepositories: null,
};

/** Builds a snapshot from partial lists (tests and fixtures). */
export const snapshotOf = (part: Partial<Snapshot>): Snapshot => ({ ...EMPTY_SNAPSHOT, ...part });

export const nsName = (o: KubeObject): string =>
  o.metadata.namespace ? `${o.metadata.namespace}/${o.metadata.name}` : o.metadata.name;

/** Index by "namespace/name" (or "name" for cluster-scoped objects). */
export function indexByName<T extends KubeObject>(items: T[] | null): Map<string, T> {
  return new Map((items ?? []).map(i => [nsName(i), i]));
}

/** Group by namespace, for same-namespace matching (selectors never cross namespaces). */
export function byNamespace<T extends KubeObject>(items: T[] | null): Map<string, T[]> {
  const out = new Map<string, T[]>();
  (items ?? []).forEach(i => {
    const ns = i.metadata.namespace ?? '';
    const list = out.get(ns);
    if (list) list.push(i);
    else out.set(ns, [i]);
  });
  return out;
}

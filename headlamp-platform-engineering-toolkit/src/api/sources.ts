/**
 * Every list the toolkit reads, in one registry. Pages ask for sources by key; the poll cache
 * shares one request per source across every module, so opening Pod Inspector after Service
 * Topology costs no extra API call.
 *
 * - `resourceVersion=0` lets the API server answer from its watch cache instead of etcd, which
 *   matters on clusters with tens of thousands of pods.
 * - `group` is checked against discovery first: a missing CRD (Gateway API, cert-manager) shows as
 *   "not installed" instead of a 404 error.
 * - ConfigMaps and generic Secrets are read as PartialObjectMetadataList: names and labels only,
 *   never values.
 */
import { SecretMeta } from '../model/types';

export interface Source {
  key: SourceKey;
  label: string;
  path: string;
  /** "group/version" that must be served (from /apis discovery); core API when absent. */
  groupVersion?: string;
  /** Refresh on the slow cadence (rarely changing objects). */
  slow?: boolean;
  /** Ask only for metadata (no data/spec), via the PartialObjectMetadataList content type. */
  metadataOnly?: boolean;
  /** Runs on the raw response BEFORE it is cached or rendered. */
  transform?: (raw: unknown) => unknown;
}

const LIST = 'resourceVersion=0';

interface RawSecretList {
  items?: Array<{
    metadata: SecretMeta['metadata'];
    type?: string;
    data?: Record<string, string>;
  }>;
}

/**
 * Keeps only the public certificate fields of kubernetes.io/tls Secrets. The private key never
 * leaves this function: it is not copied, cached, rendered or logged.
 */
export function stripSecretValues(raw: unknown): { items: SecretMeta[] } {
  const list = raw as RawSecretList;
  return {
    items: (list?.items ?? []).map(s => ({
      metadata: s.metadata,
      type: s.type,
      keys: Object.keys(s.data ?? {}),
      certs: {
        tlsCrt: s.data?.['tls.crt'],
        caCrt: s.data?.['ca.crt'],
      },
    })),
  };
}

export type SourceKey =
  | 'pods'
  | 'services'
  | 'endpointSlices'
  | 'nodes'
  | 'namespaces'
  | 'configMaps'
  | 'secrets'
  | 'tlsSecrets'
  | 'serviceAccounts'
  | 'pvcs'
  | 'pvs'
  | 'storageClasses'
  | 'csiDrivers'
  | 'csiNodes'
  | 'volumeAttachments'
  | 'deployments'
  | 'replicaSets'
  | 'statefulSets'
  | 'daemonSets'
  | 'jobs'
  | 'cronJobs'
  | 'hpas'
  | 'pdbs'
  | 'ingresses'
  | 'ingressClasses'
  | 'networkPolicies'
  | 'gateways'
  | 'gatewayClasses'
  | 'httpRoutes'
  | 'grpcRoutes'
  | 'certificates'
  | 'issuers'
  | 'clusterIssuers'
  | 'certificateRequests'
  | 'podMetrics'
  | 'events'
  | 'controllerRevisions'
  | 'argoApplications'
  | 'fluxHelmReleases'
  | 'fluxKustomizations'
  | 'gitRepositories';

const GATEWAY = 'gateway.networking.k8s.io/v1';
const CERT_MANAGER = 'cert-manager.io/v1';
const ARGO = 'argoproj.io/v1alpha1';
const FLUX_HELM = 'helm.toolkit.fluxcd.io/v2';
const FLUX_KUSTOMIZE = 'kustomize.toolkit.fluxcd.io/v1';
const FLUX_SOURCE = 'source.toolkit.fluxcd.io/v1';

const defs: Array<Omit<Source, 'key'> & { key: SourceKey }> = [
  { key: 'pods', label: 'Pods', path: `/api/v1/pods?${LIST}` },
  { key: 'services', label: 'Services', path: `/api/v1/services?${LIST}` },
  {
    key: 'endpointSlices',
    label: 'EndpointSlices',
    path: `/apis/discovery.k8s.io/v1/endpointslices?${LIST}`,
    groupVersion: 'discovery.k8s.io/v1',
  },
  { key: 'nodes', label: 'Nodes', path: `/api/v1/nodes?${LIST}` },
  { key: 'namespaces', label: 'Namespaces', path: `/api/v1/namespaces?${LIST}`, slow: true },
  {
    key: 'configMaps',
    label: 'ConfigMaps (names only)',
    path: `/api/v1/configmaps?${LIST}`,
    metadataOnly: true,
  },
  {
    key: 'secrets',
    label: 'Secrets (names only)',
    path: `/api/v1/secrets?${LIST}`,
    metadataOnly: true,
  },
  {
    key: 'tlsSecrets',
    label: 'TLS Secrets (public certificate only)',
    path: `/api/v1/secrets?${LIST}&fieldSelector=${encodeURIComponent('type=kubernetes.io/tls')}`,
    transform: stripSecretValues,
    slow: true,
  },
  {
    key: 'serviceAccounts',
    label: 'ServiceAccounts',
    path: `/api/v1/serviceaccounts?${LIST}`,
    metadataOnly: true,
    slow: true,
  },
  { key: 'pvcs', label: 'PersistentVolumeClaims', path: `/api/v1/persistentvolumeclaims?${LIST}` },
  { key: 'pvs', label: 'PersistentVolumes', path: `/api/v1/persistentvolumes?${LIST}` },
  {
    key: 'storageClasses',
    label: 'StorageClasses',
    path: `/apis/storage.k8s.io/v1/storageclasses?${LIST}`,
    groupVersion: 'storage.k8s.io/v1',
    slow: true,
  },
  {
    key: 'csiDrivers',
    label: 'CSIDrivers',
    path: `/apis/storage.k8s.io/v1/csidrivers?${LIST}`,
    groupVersion: 'storage.k8s.io/v1',
    slow: true,
  },
  {
    key: 'csiNodes',
    label: 'CSINodes',
    path: `/apis/storage.k8s.io/v1/csinodes?${LIST}`,
    groupVersion: 'storage.k8s.io/v1',
    slow: true,
  },
  {
    key: 'volumeAttachments',
    label: 'VolumeAttachments',
    path: `/apis/storage.k8s.io/v1/volumeattachments?${LIST}`,
    groupVersion: 'storage.k8s.io/v1',
  },
  {
    key: 'deployments',
    label: 'Deployments',
    path: `/apis/apps/v1/deployments?${LIST}`,
    groupVersion: 'apps/v1',
  },
  {
    key: 'replicaSets',
    label: 'ReplicaSets',
    path: `/apis/apps/v1/replicasets?${LIST}`,
    groupVersion: 'apps/v1',
  },
  {
    key: 'statefulSets',
    label: 'StatefulSets',
    path: `/apis/apps/v1/statefulsets?${LIST}`,
    groupVersion: 'apps/v1',
  },
  {
    key: 'daemonSets',
    label: 'DaemonSets',
    path: `/apis/apps/v1/daemonsets?${LIST}`,
    groupVersion: 'apps/v1',
  },
  { key: 'jobs', label: 'Jobs', path: `/apis/batch/v1/jobs?${LIST}`, groupVersion: 'batch/v1' },
  {
    key: 'cronJobs',
    label: 'CronJobs',
    path: `/apis/batch/v1/cronjobs?${LIST}`,
    groupVersion: 'batch/v1',
  },
  {
    key: 'hpas',
    label: 'HorizontalPodAutoscalers',
    path: `/apis/autoscaling/v2/horizontalpodautoscalers?${LIST}`,
    groupVersion: 'autoscaling/v2',
  },
  {
    key: 'pdbs',
    label: 'PodDisruptionBudgets',
    path: `/apis/policy/v1/poddisruptionbudgets?${LIST}`,
    groupVersion: 'policy/v1',
  },
  {
    key: 'ingresses',
    label: 'Ingresses',
    path: `/apis/networking.k8s.io/v1/ingresses?${LIST}`,
    groupVersion: 'networking.k8s.io/v1',
  },
  {
    key: 'ingressClasses',
    label: 'IngressClasses',
    path: `/apis/networking.k8s.io/v1/ingressclasses?${LIST}`,
    groupVersion: 'networking.k8s.io/v1',
    slow: true,
  },
  {
    key: 'networkPolicies',
    label: 'NetworkPolicies',
    path: `/apis/networking.k8s.io/v1/networkpolicies?${LIST}`,
    groupVersion: 'networking.k8s.io/v1',
  },
  {
    key: 'gateways',
    label: 'Gateways',
    path: `/apis/${GATEWAY}/gateways?${LIST}`,
    groupVersion: GATEWAY,
  },
  {
    key: 'gatewayClasses',
    label: 'GatewayClasses',
    path: `/apis/${GATEWAY}/gatewayclasses?${LIST}`,
    groupVersion: GATEWAY,
    slow: true,
  },
  {
    key: 'httpRoutes',
    label: 'HTTPRoutes',
    path: `/apis/${GATEWAY}/httproutes?${LIST}`,
    groupVersion: GATEWAY,
  },
  {
    key: 'grpcRoutes',
    label: 'GRPCRoutes',
    path: `/apis/${GATEWAY}/grpcroutes?${LIST}`,
    groupVersion: GATEWAY,
  },
  {
    key: 'certificates',
    label: 'cert-manager Certificates',
    path: `/apis/${CERT_MANAGER}/certificates?${LIST}`,
    groupVersion: CERT_MANAGER,
    slow: true,
  },
  {
    key: 'issuers',
    label: 'cert-manager Issuers',
    path: `/apis/${CERT_MANAGER}/issuers?${LIST}`,
    groupVersion: CERT_MANAGER,
    slow: true,
  },
  {
    key: 'clusterIssuers',
    label: 'cert-manager ClusterIssuers',
    path: `/apis/${CERT_MANAGER}/clusterissuers?${LIST}`,
    groupVersion: CERT_MANAGER,
    slow: true,
  },
  {
    key: 'certificateRequests',
    label: 'cert-manager CertificateRequests',
    path: `/apis/${CERT_MANAGER}/certificaterequests?${LIST}`,
    groupVersion: CERT_MANAGER,
    slow: true,
  },
  {
    key: 'podMetrics',
    label: 'Pod metrics (metrics.k8s.io)',
    path: '/apis/metrics.k8s.io/v1beta1/pods',
    groupVersion: 'metrics.k8s.io/v1beta1',
  },
  {
    key: 'events',
    label: 'Warning events',
    path: `/api/v1/events?${LIST}&fieldSelector=${encodeURIComponent('type=Warning')}`,
  },
  {
    key: 'controllerRevisions',
    label: 'ControllerRevisions',
    path: `/apis/apps/v1/controllerrevisions?${LIST}`,
    groupVersion: 'apps/v1',
  },
  {
    key: 'argoApplications',
    label: 'Argo CD Applications',
    path: `/apis/${ARGO}/applications?${LIST}`,
    groupVersion: ARGO,
  },
  {
    key: 'fluxHelmReleases',
    label: 'Flux HelmReleases',
    path: `/apis/${FLUX_HELM}/helmreleases?${LIST}`,
    groupVersion: FLUX_HELM,
  },
  {
    key: 'fluxKustomizations',
    label: 'Flux Kustomizations',
    path: `/apis/${FLUX_KUSTOMIZE}/kustomizations?${LIST}`,
    groupVersion: FLUX_KUSTOMIZE,
  },
  {
    key: 'gitRepositories',
    label: 'Flux GitRepositories',
    path: `/apis/${FLUX_SOURCE}/gitrepositories?${LIST}`,
    groupVersion: FLUX_SOURCE,
    slow: true,
  },
];

export const SOURCES = Object.fromEntries(defs.map(d => [d.key, d])) as Record<SourceKey, Source>;

/** The content type that makes the API server return names, labels and owners only. */
export const METADATA_ACCEPT =
  'application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1,application/json';

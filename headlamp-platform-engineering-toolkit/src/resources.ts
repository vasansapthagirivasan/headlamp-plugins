/** Route names, URLs and the module list shared by the sidebar, the tab strip and the overview. */
export const PLUGIN = 'platform-toolkit';
export const BASE = '/platform-toolkit';

export const ROUTES = {
  overview: 'pet-overview',
  pods: 'pet-pods',
  services: 'pet-services',
  network: 'pet-network',
  dependencies: 'pet-dependencies',
  intent: 'pet-intent',
  storage: 'pet-storage',
  certificates: 'pet-certificates',
  topology: 'pet-topology',
  releases: 'pet-releases',
} as const;

export type RouteName = (typeof ROUTES)[keyof typeof ROUTES];

export interface Module {
  route: RouteName;
  path: string;
  label: string;
  icon: string;
  /** One line for the overview card. */
  summary: string;
  /** Card accent, from the module palette. */
  accent: string;
}

export const NAV: Module[] = [
  {
    route: ROUTES.overview,
    path: '',
    label: 'Overview',
    icon: 'mdi:view-dashboard-outline',
    summary: 'Cluster-wide health, findings and entry points to every module',
    accent: '#64748B',
  },
  {
    route: ROUTES.pods,
    path: '/pods',
    label: 'Pod Inspector',
    icon: 'mdi:cube-outline',
    summary: 'Pod architecture: containers, sidecars, ports, volumes, probes, security',
    accent: '#3B82F6',
  },
  {
    route: ROUTES.services,
    path: '/services',
    label: 'Service Topology',
    icon: 'mdi:lan',
    summary: 'Service → EndpointSlice → Pod routing, port mapping and endpoint health',
    accent: '#06B6D4',
  },
  {
    route: ROUTES.network,
    path: '/network',
    label: 'Network Explorer',
    icon: 'mdi:wan',
    summary: 'Ingress, Gateway API, NetworkPolicies, host ports and DNS',
    accent: '#22C55E',
  },
  {
    route: ROUTES.dependencies,
    path: '/dependencies',
    label: 'Dependency Map',
    icon: 'mdi:graph-outline',
    summary: 'Resource relationships, broken references and impact analysis',
    accent: '#8B5CF6',
  },
  {
    route: ROUTES.intent,
    path: '/intent',
    label: 'Intent & Drift',
    icon: 'mdi:target-variant',
    summary: 'Desired versus actual state, stalled rollouts and configuration drift',
    accent: '#EC4899',
  },
  {
    route: ROUTES.releases,
    path: '/releases',
    label: 'Releases',
    icon: 'mdi:rocket-launch-outline',
    summary: 'Argo CD, Flux, Helm and rollout history: what changed, when, and what runs now',
    accent: '#F43F5E',
  },
  {
    route: ROUTES.storage,
    path: '/storage',
    label: 'Storage & PVCs',
    icon: 'mdi:database-outline',
    summary: 'PVC ↔ PV ↔ StorageClass ↔ CSI, mounts, pending claims and failures',
    accent: '#14B8A6',
  },
  {
    route: ROUTES.certificates,
    path: '/certificates',
    label: 'Certificates',
    icon: 'mdi:certificate-outline',
    summary: 'TLS Secrets, cert-manager Certificates and Issuers, expiry and usage',
    accent: '#F59E0B',
  },
  {
    route: ROUTES.topology,
    path: '/topology',
    label: 'Topology & Placement',
    icon: 'mdi:layers-triple-outline',
    summary: 'Zones, racks and nodes, replica spread, affinity, taints and tolerations',
    accent: '#6366F1',
  },
];

export const moduleOf = (route: RouteName): Module => NAV.find(n => n.route === route) ?? NAV[0];

/** Headlamp's own detail routes, for "open in Headlamp" links. */
export const HEADLAMP_ROUTE: Record<string, string> = {
  Pod: 'pod',
  Service: 'service',
  Ingress: 'ingress',
  Node: 'node',
  Deployment: 'deployment',
  StatefulSet: 'statefulSet',
  DaemonSet: 'daemonSet',
  ReplicaSet: 'replicaSet',
  Job: 'job',
  CronJob: 'cronJob',
  ConfigMap: 'configMap',
  Secret: 'secret',
  PersistentVolumeClaim: 'persistentVolumeClaim',
  PersistentVolume: 'persistentVolume',
  StorageClass: 'storageClass',
  NetworkPolicy: 'NetworkPolicy',
  ServiceAccount: 'serviceAccount',
  EndpointSlice: 'endpointslice',
  HorizontalPodAutoscaler: 'horizontalPodAutoscaler',
  PodDisruptionBudget: 'podDisruptionBudget',
  Gateway: 'gateway',
  HTTPRoute: 'httproute',
  GRPCRoute: 'grpcroute',
  IngressClass: 'ingressclass',
  GatewayClass: 'gatewayclass',
  ControllerRevision: 'controllerRevision',
};

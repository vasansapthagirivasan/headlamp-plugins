/**
 * One colour system for every module. Severity colours mean health only; kind colours identify
 * resource types in graphs and badges and never signal health.
 */
import { Severity } from '../model/findings';

export const SEVERITY_COLOR: Record<Severity, string> = {
  ok: '#22C55E',
  info: '#38BDF8',
  warning: '#F59E0B',
  error: '#EF4444',
};

export const NEUTRAL = '#9CA3AF';

export const SEVERITY_ICON: Record<Severity, string> = {
  ok: 'mdi:check-circle',
  info: 'mdi:information',
  warning: 'mdi:alert',
  error: 'mdi:alert-octagon',
};

export const SEVERITY_LABEL: Record<Severity, string> = {
  ok: 'Healthy',
  info: 'Info',
  warning: 'Warning',
  error: 'Critical',
};

/** Resource-usage colours (same meaning as the Node Resource Allocation plugin). */
export const USAGE_COLOR = { used: '#3B82F6', requested: '#8B5CF6', limit: '#9CA3AF' } as const;

/**
 * Direction of a relationship in the Pod architecture diagram: traffic configured to reach the
 * Pod, connections the Pod may open (inferred or allowed by policy), and volume mounts.
 */
export const FLOW_COLOR = {
  incoming: '#38BDF8',
  outgoing: '#F97316',
  policy: '#A78BFA',
  mount: '#14B8A6',
} as const;

/** Distinguishes configured (declared) relationships from observed (status-derived) ones. */
export const EVIDENCE_COLOR = { configured: '#8B5CF6', observed: '#22C55E' } as const;

interface KindStyle {
  icon: string;
  color: string;
}

const STYLE: Record<string, KindStyle> = {
  Pod: { icon: 'mdi:cube-outline', color: '#3B82F6' },
  Container: { icon: 'mdi:docker', color: '#3B82F6' },
  Service: { icon: 'mdi:lan', color: '#06B6D4' },
  EndpointSlice: { icon: 'mdi:lan-connect', color: '#06B6D4' },
  Ingress: { icon: 'mdi:web', color: '#22C55E' },
  IngressClass: { icon: 'mdi:web-box', color: '#22C55E' },
  Gateway: { icon: 'mdi:gate', color: '#22C55E' },
  GatewayClass: { icon: 'mdi:gate-open', color: '#22C55E' },
  HTTPRoute: { icon: 'mdi:routes', color: '#22C55E' },
  GRPCRoute: { icon: 'mdi:routes', color: '#22C55E' },
  NetworkPolicy: { icon: 'mdi:shield-lock-outline', color: '#10B981' },
  Deployment: { icon: 'mdi:rocket-launch-outline', color: '#8B5CF6' },
  ReplicaSet: { icon: 'mdi:content-copy', color: '#8B5CF6' },
  StatefulSet: { icon: 'mdi:database-cog-outline', color: '#8B5CF6' },
  DaemonSet: { icon: 'mdi:server-network', color: '#8B5CF6' },
  Job: { icon: 'mdi:briefcase-check-outline', color: '#8B5CF6' },
  CronJob: { icon: 'mdi:clock-outline', color: '#8B5CF6' },
  HorizontalPodAutoscaler: { icon: 'mdi:arrow-expand-horizontal', color: '#A855F7' },
  PodDisruptionBudget: { icon: 'mdi:shield-half-full', color: '#A855F7' },
  ConfigMap: { icon: 'mdi:file-cog-outline', color: '#F97316' },
  Secret: { icon: 'mdi:key-variant', color: '#F59E0B' },
  ServiceAccount: { icon: 'mdi:account-key-outline', color: '#F97316' },
  PersistentVolumeClaim: { icon: 'mdi:database-outline', color: '#14B8A6' },
  PersistentVolume: { icon: 'mdi:harddisk', color: '#14B8A6' },
  StorageClass: { icon: 'mdi:database-settings-outline', color: '#14B8A6' },
  CSIDriver: { icon: 'mdi:puzzle-outline', color: '#14B8A6' },
  Node: { icon: 'mdi:server', color: '#64748B' },
  Certificate: { icon: 'mdi:certificate-outline', color: '#EAB308' },
  Issuer: { icon: 'mdi:stamper', color: '#EAB308' },
  ClusterIssuer: { icon: 'mdi:stamper', color: '#EAB308' },
  Namespace: { icon: 'mdi:folder-outline', color: '#64748B' },
  External: { icon: 'mdi:cloud-outline', color: '#64748B' },
  Client: { icon: 'mdi:account-outline', color: '#64748B' },
  Application: { icon: 'mdi:source-branch-sync', color: '#F43F5E' },
  HelmRelease: { icon: 'mdi:ship-wheel', color: '#F43F5E' },
  Kustomization: { icon: 'mdi:layers-outline', color: '#F43F5E' },
  ControllerRevision: { icon: 'mdi:history', color: '#8B5CF6' },
};

export const kindStyle = (kind: string): KindStyle =>
  STYLE[kind] ?? { icon: 'mdi:shape-outline', color: NEUTRAL };

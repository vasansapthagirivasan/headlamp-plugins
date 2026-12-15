/**
 * Which Headlamp cluster an application deploys to, and which workloads use a ConfigMap or Secret.
 * Pure: no Headlamp imports.
 */
import { IN_CLUSTER } from './app';
import { AppDestination, KubeJson } from './types';

/** A cluster Headlamp knows: its name and, when known, its API server URL. */
export interface KnownCluster {
  name: string;
  server?: string;
}

/** API server URL in a comparable form: lower-case scheme and host, no trailing slash. */
export function normalizeServer(server?: string): string {
  if (!server) return '';
  const s = server.trim().replace(/\/+$/, '');
  try {
    const u = new URL(s);
    const port = u.port && u.port !== '443' ? `:${u.port}` : '';
    return `${u.protocol}//${u.hostname}${port}${u.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return s.toLowerCase();
  }
}

export interface DestinationTarget {
  /** Headlamp cluster to read the app's live objects from, or null when none matches. */
  cluster: string | null;
  /** What the destination asks for, to name it when nothing matches. */
  wanted: string;
}

/**
 * Maps an app's destination to a Headlamp cluster:
 * - `https://kubernetes.default.svc` or the name `in-cluster` is the cluster the app lives on;
 * - otherwise a Headlamp cluster with the destination's name;
 * - otherwise a Headlamp cluster with the same API server URL.
 * Argo CD's own cluster names live in Secrets the plugin does not read, so a cluster that Argo CD
 * and Headlamp name differently, at different URLs, does not match.
 */
export function destinationCluster(
  dest: AppDestination | undefined,
  appCluster: string,
  clusters: KnownCluster[]
): DestinationTarget {
  if (!dest) return { cluster: null, wanted: '?' };
  const server = normalizeServer(dest.server);
  const wanted = dest.name || dest.server || '?';
  if (server === IN_CLUSTER || (!dest.server && dest.name === 'in-cluster')) {
    return { cluster: appCluster, wanted };
  }
  if (dest.name) {
    const byName = clusters.find(c => c.name === dest.name);
    if (byName) return { cluster: byName.name, wanted };
  }
  if (server) {
    const byServer = clusters.filter(c => normalizeServer(c.server) === server);
    // Prefer the app's own cluster when several entries point at the same API server.
    const hit = byServer.find(c => c.name === appCluster) || byServer[0];
    if (hit) return { cluster: hit.name, wanted };
  }
  return { cluster: null, wanted };
}

// ----- Used by -----

interface Container {
  envFrom?: Array<{ configMapRef?: { name?: string }; secretRef?: { name?: string } }>;
  env?: Array<{
    valueFrom?: { configMapKeyRef?: { name?: string }; secretKeyRef?: { name?: string } };
  }>;
}

export interface PodSpec {
  containers?: Container[];
  initContainers?: Container[];
  imagePullSecrets?: Array<{ name?: string }>;
  serviceAccountName?: string;
  volumes?: Array<{
    configMap?: { name?: string };
    secret?: { secretName?: string };
    persistentVolumeClaim?: { claimName?: string };
    projected?: {
      sources?: Array<{ configMap?: { name?: string }; secret?: { name?: string } }>;
    };
  }>;
}

type WithSpec = KubeJson & { spec?: Record<string, unknown> };

/** The pod spec of a Pod, a workload's template, or a CronJob's job template. */
export function podSpecOf(obj: KubeJson): PodSpec | undefined {
  const spec = (obj as WithSpec).spec as
    | {
        template?: { spec?: PodSpec };
        jobTemplate?: { spec?: { template?: { spec?: PodSpec } } };
        containers?: unknown;
      }
    | undefined;
  if (!spec) return undefined;
  if (obj.kind === 'Pod') return spec as PodSpec;
  return spec.template?.spec || spec.jobTemplate?.spec?.template?.spec;
}

/** Names of the ConfigMaps or Secrets a pod spec refers to (volumes, envFrom, env, pull secrets). */
export function referencedNames(
  spec: PodSpec | undefined,
  kind: 'ConfigMap' | 'Secret'
): Set<string> {
  const names = new Set<string>();
  const add = (n?: string) => n && names.add(n);
  if (!spec) return names;
  const cm = kind === 'ConfigMap';
  for (const v of spec.volumes || []) {
    add(cm ? v.configMap?.name : v.secret?.secretName);
    for (const s of v.projected?.sources || []) add(cm ? s.configMap?.name : s.secret?.name);
  }
  for (const c of [...(spec.containers || []), ...(spec.initContainers || [])]) {
    for (const e of c.envFrom || []) add(cm ? e.configMapRef?.name : e.secretRef?.name);
    for (const e of c.env || []) {
      add(cm ? e.valueFrom?.configMapKeyRef?.name : e.valueFrom?.secretKeyRef?.name);
    }
  }
  if (!cm) for (const s of spec.imagePullSecrets || []) add(s.name);
  return names;
}

/**
 * Objects in the same namespace whose pod spec uses the given ConfigMap or Secret. Pods that a
 * workload in the list owns are left out: the workload already stands for them.
 */
export function usedBy(
  kind: 'ConfigMap' | 'Secret',
  name: string,
  namespace: string | undefined,
  candidates: KubeJson[]
): KubeJson[] {
  return candidates.filter(o => {
    if ((o.metadata.namespace || '') !== (namespace || '')) return false;
    if (o.kind === 'Pod' && (o.metadata as { ownerReferences?: unknown[] }).ownerReferences?.length)
      return false;
    return referencedNames(podSpecOf(o), kind).has(name);
  });
}

/**
 * Reliability signals derived from data the plugin already lists. Each finding states its source;
 * nothing here is inferred beyond what the API reports.
 *
 *  - OOMKilled: container state / lastState.terminated.reason (kubelet-reported).
 *  - Eviction exposure: kubelet memory-pressure eviction ranks Pods whose usage EXCEEDS their
 *    request first, then by priority, then by how far above request they are.
 *  - Near limits: PodMetrics usage vs. the container's limit (memory = OOM risk; CPU = throttling
 *    likely, but CFS throttling itself is not in the Metrics API, so it is never claimed as measured).
 *  - Disruptions: DisruptionTarget condition and Failed/Evicted Pods.
 */
import { Disruption, PodRow } from './adapters';
import { countsTowardNode, podKey, Usage } from './aggregate';
import { containerFigures, podResources } from './podResources';
import { percent } from './quantity';

/** Usage at or above this share of the limit is flagged. */
export const NEAR_LIMIT_PCT = 90;

export interface OomFinding {
  key: string;
  namespace: string;
  pod: string;
  container: string;
  node?: string;
  restarts: number;
  /** When the OOM kill happened (container finishedAt). */
  at?: string;
  /** True when the container is terminated right now (not just in lastState). */
  current: boolean;
  memoryLimit: number | null;
  memoryRequest: number | null;
  memoryUsage: number | null;
}

export function oomFindings(
  pods: PodRow[],
  containerUsage: Map<string, Usage> | null
): OomFinding[] {
  return pods.flatMap(pod => {
    const figures = containerFigures(pod.spec);
    const statuses = [
      ...(pod.status?.containerStatuses ?? []),
      ...(pod.status?.initContainerStatuses ?? []),
    ];
    return statuses
      .map(cs => {
        const now = cs.state?.terminated;
        const last = cs.lastState?.terminated;
        const hit = [now, last].find(t => t?.reason === 'OOMKilled') ?? null;
        return { cs, hit, current: now?.reason === 'OOMKilled' };
      })
      .filter(e => e.hit)
      .map(({ cs, hit, current }) => {
        const name = cs.name ?? '';
        const f = figures.get(name);
        const u = containerUsage?.get(`${pod.namespace}/${pod.name}/${name}`);
        return {
          key: `${pod.uid ?? podKey(pod.namespace, pod.name)}/${name}`,
          namespace: pod.namespace,
          pod: pod.name,
          container: name,
          node: pod.nodeName,
          restarts: cs.restartCount ?? 0,
          at: hit?.finishedAt,
          current,
          memoryLimit: f?.memoryLimit ?? null,
          memoryRequest: f?.memoryRequest ?? null,
          memoryUsage: u ? u.memoryBytes : null,
        };
      });
  });
}

export interface EvictionExposure {
  key: string;
  namespace: string;
  pod: string;
  node: string;
  qos: string;
  priority: number;
  memoryRequest: number;
  memoryUsage: number;
  /** usage - request; the kubelet's tie-breaker within the same priority. */
  aboveRequest: number;
}

/**
 * Pods using more memory than they request, ordered the way the kubelet picks memory-pressure
 * victims: priority ascending, then usage above request descending.
 */
export function evictionExposure(
  pods: PodRow[],
  podUsage: Map<string, Usage> | null
): EvictionExposure[] {
  if (!podUsage) return [];
  return pods
    .filter(countsTowardNode)
    .map(pod => {
      const u = podUsage.get(podKey(pod.namespace, pod.name));
      const req = podResources(pod.spec, pod.status).memoryRequest.value;
      return { pod, u, req };
    })
    .filter((e): e is { pod: PodRow; u: Usage; req: number } => !!e.u && e.u.memoryBytes > e.req)
    .map(({ pod, u, req }) => ({
      key: pod.uid ?? podKey(pod.namespace, pod.name),
      namespace: pod.namespace,
      pod: pod.name,
      node: pod.nodeName ?? '',
      qos: pod.qosClass ?? 'Unknown',
      priority: pod.spec?.priority ?? 0,
      memoryRequest: req,
      memoryUsage: u.memoryBytes,
      aboveRequest: u.memoryBytes - req,
    }))
    .sort((a, b) => a.priority - b.priority || b.aboveRequest - a.aboveRequest);
}

export type LimitResource = 'memory' | 'cpu';

export interface NearLimit {
  key: string;
  namespace: string;
  pod: string;
  container: string;
  node?: string;
  resource: LimitResource;
  usage: number;
  limit: number;
  pct: number;
}

export function nearLimits(
  pods: PodRow[],
  containerUsage: Map<string, Usage> | null,
  thresholdPct: number = NEAR_LIMIT_PCT
): NearLimit[] {
  if (!containerUsage) return [];
  return pods
    .filter(countsTowardNode)
    .flatMap(pod =>
      [...containerFigures(pod.spec).entries()].flatMap(([container, f]) => {
        const u = containerUsage.get(`${pod.namespace}/${pod.name}/${container}`);
        if (!u) return [];
        const base = { namespace: pod.namespace, pod: pod.name, container, node: pod.nodeName };
        const id = `${pod.uid ?? podKey(pod.namespace, pod.name)}/${container}`;
        const candidates: Array<NearLimit | null> = [
          f.memoryLimit
            ? {
                ...base,
                key: `${id}/memory`,
                resource: 'memory',
                usage: u.memoryBytes,
                limit: f.memoryLimit,
                pct: percent(u.memoryBytes, f.memoryLimit) ?? 0,
              }
            : null,
          f.cpuLimit
            ? {
                ...base,
                key: `${id}/cpu`,
                resource: 'cpu',
                usage: u.cpuMilli,
                limit: f.cpuLimit,
                pct: percent(u.cpuMilli, f.cpuLimit) ?? 0,
              }
            : null,
        ];
        return candidates.filter((c): c is NearLimit => !!c && c.pct >= thresholdPct);
      })
    )
    .sort((a, b) => b.pct - a.pct);
}

export interface DisruptionFinding {
  key: string;
  namespace: string;
  pod: string;
  node?: string;
  reason: string;
  message?: string;
  at?: string;
  phase?: string;
}

/** Human labels for DisruptionTarget reasons and the Evicted status reason. */
export const DISRUPTION_LABEL: Record<string, string> = {
  PreemptionByScheduler: 'Preempted by a higher-priority Pod',
  PreemptionByKubeScheduler: 'Preempted by a higher-priority Pod',
  DeletionByTaintManager: 'Deleted by taint manager (NoExecute taint)',
  EvictionByEvictionAPI: 'Evicted via Eviction API (drain, descheduler)',
  DeletionByPodGC: 'Deleted by Pod GC (orphaned node)',
  TerminationByKubelet: 'Terminated by kubelet (node pressure or shutdown)',
  Evicted: 'Evicted by kubelet (node pressure)',
};

const toFinding = (
  pod: PodRow,
  d: Disruption | { reason: string; message?: string }
): DisruptionFinding => ({
  key: pod.uid ?? podKey(pod.namespace, pod.name),
  namespace: pod.namespace,
  pod: pod.name,
  node: pod.nodeName,
  reason: d.reason,
  message: d.message,
  at: 'at' in d ? d.at : undefined,
  phase: pod.phase,
});

/** Pods carrying a disruption signal, newest first. `failed` is the optional Failed-pods list. */
export function disruptions(pods: PodRow[], failed: PodRow[]): DisruptionFinding[] {
  const seen = new Set<string>();
  return [...pods, ...failed]
    .map(pod => {
      if (pod.disruption) return toFinding(pod, pod.disruption);
      if (pod.statusReason === 'Evicted') {
        return toFinding(pod, { reason: 'Evicted', message: pod.statusMessage });
      }
      return null;
    })
    .filter((f): f is DisruptionFinding => {
      if (!f || seen.has(f.key)) return false;
      seen.add(f.key);
      return true;
    })
    .sort((a, b) => (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0));
}

/** Which resource an eviction message names ("The node was low on resource: memory."). */
export function evictedResource(message: string | undefined): string | null {
  // Accepts "low on resource: memory." / "low on resource: ephemeral-storage"; rejects "low on disk".
  // https://regex101.com/?regex=low%20on%20resource%3A%20%28%5B%5Cw-%5D%2B%29&testString=The%20node%20was%20low%20on%20resource%3A%20memory.
  const m = /low on resource: ([\w-]+)/.exec(message ?? '');
  return m ? m[1] : null;
}

/** Container restarts at or above this count are listed. */
export const RESTARTS_LISTED = 3;

export interface RestartFinding {
  key: string;
  namespace: string;
  pod: string;
  container: string;
  node?: string;
  restarts: number;
  /** CrashLoopBackOff, Error, OOMKilled, ...: waiting reason now, else last termination reason. */
  reason: string;
  exitCode?: number;
  at?: string;
}

/** Containers that keep restarting: kubelet-reported restartCount and last state. */
export function restartFindings(pods: PodRow[], min: number = RESTARTS_LISTED): RestartFinding[] {
  return pods
    .flatMap(pod =>
      [...(pod.status?.containerStatuses ?? []), ...(pod.status?.initContainerStatuses ?? [])]
        .filter(
          cs => (cs.restartCount ?? 0) >= min || cs.state?.waiting?.reason === 'CrashLoopBackOff'
        )
        .map(cs => {
          const last = cs.lastState?.terminated;
          return {
            key: `${pod.uid ?? podKey(pod.namespace, pod.name)}/${cs.name}`,
            namespace: pod.namespace,
            pod: pod.name,
            container: cs.name ?? '',
            node: pod.nodeName,
            restarts: cs.restartCount ?? 0,
            reason: cs.state?.waiting?.reason ?? last?.reason ?? 'Restarted',
            exitCode: last?.exitCode,
            at: last?.finishedAt,
          };
        })
    )
    .sort((a, b) => b.restarts - a.restarts);
}

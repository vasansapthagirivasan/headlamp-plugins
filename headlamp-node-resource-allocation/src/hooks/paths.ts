/**
 * Every API path the plugin polls. Lists carry resourceVersion=0 so the API server answers from
 * its watch cache instead of a quorum read from etcd: on a 100-node cluster the 30 s pod list is
 * the plugin's heaviest call, and a dashboard does not need linearizable reads.
 */
const list = (base: string, params: Record<string, string> = {}): string =>
  `${base}?${new URLSearchParams({ ...params, resourceVersion: '0' })}`;

export const PATHS = {
  nodes: list('/api/v1/nodes'),
  /** Terminal Pods never count toward node requests, so they are filtered server-side. */
  activePods: list('/api/v1/pods', {
    fieldSelector: 'status.phase!=Succeeded,status.phase!=Failed',
  }),
  /** Failed Pods (evictions keep their status until Pod GC); used by the Reliability page only. */
  failedPods: list('/api/v1/pods', { fieldSelector: 'status.phase=Failed' }),
  nodePods: (node: string) => list('/api/v1/pods', { fieldSelector: `spec.nodeName=${node}` }),
  node: (node: string) => `/api/v1/nodes/${encodeURIComponent(node)}`,
  failedScheduling: list('/api/v1/events', { fieldSelector: 'reason=FailedScheduling' }),
  /** Sandbox failures, filtered client-side to IP exhaustion. */
  sandboxFailures: list('/api/v1/events', { fieldSelector: 'reason=FailedCreatePodSandBox' }),
  podEvents: (namespace: string, name: string) =>
    list(`/api/v1/namespaces/${encodeURIComponent(namespace)}/events`, {
      fieldSelector: `involvedObject.name=${name}`,
    }),
  namespaceEvents: (namespace: string) =>
    list(`/api/v1/namespaces/${encodeURIComponent(namespace)}/events`),
  deployments: list('/apis/apps/v1/deployments'),
  statefulSets: list('/apis/apps/v1/statefulsets'),
  daemonSets: list('/apis/apps/v1/daemonsets'),
  /** Requested metadata-only, and only when Pods belong to ReplicaSets of no Deployment. */
  replicaSets: list('/apis/apps/v1/replicasets'),
  jobs: list('/apis/batch/v1/jobs'),
  cronJobs: list('/apis/batch/v1/cronjobs'),
  hpas: list('/apis/autoscaling/v2/horizontalpodautoscalers'),
  pdbs: list('/apis/policy/v1/poddisruptionbudgets'),
  pvcs: (namespace: string) =>
    list(`/api/v1/namespaces/${encodeURIComponent(namespace)}/persistentvolumeclaims`),
  services: list('/api/v1/services'),
  nodeMetrics: '/apis/metrics.k8s.io/v1beta1/nodes',
  nodeMetric: (node: string) => `/apis/metrics.k8s.io/v1beta1/nodes/${encodeURIComponent(node)}`,
  podMetrics: '/apis/metrics.k8s.io/v1beta1/pods',
  /** Kubelet Summary API through the API server's node proxy (needs get on nodes/proxy). */
  nodeStats: (node: string) => `/api/v1/nodes/${encodeURIComponent(node)}/proxy/stats/summary`,
};

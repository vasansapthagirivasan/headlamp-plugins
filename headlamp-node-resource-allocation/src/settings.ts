/** Refresh cadence. Node-level data is cheap (3 lists); per-pod metrics are the heavy call. */
export const REFRESH = {
  /** Nodes, Pods and node metrics. */
  listsMs: 30_000,
  /** Cluster-wide PodMetrics (can be thousands of objects), used by the node page. */
  podMetricsMs: 120_000,
};

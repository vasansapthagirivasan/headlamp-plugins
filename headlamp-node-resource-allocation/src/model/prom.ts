/**
 * Optional Prometheus / VictoriaMetrics history, read through the Kubernetes service proxy
 * (/api/v1/namespaces/<ns>/services/<svc>:<port>/proxy/...) so the user's own RBAC applies and
 * no extra backend is needed. Pure helpers: endpoint detection, PromQL, response parsing.
 *
 * Metrics used (cAdvisor via the kubelet, present in every standard Prometheus setup):
 *   container_cpu_usage_seconds_total, container_memory_working_set_bytes,
 *   container_cpu_cfs_throttled_periods_total, container_cpu_cfs_periods_total
 * and, when kube-state-metrics is installed, kube_pod_container_resource_requests,
 * kube_node_status_allocatable, kube_pod_status_phase.
 */
import { PromEndpoint } from '../settings';

export interface ServiceLike {
  namespace: string;
  name: string;
  ports: Array<{ name?: string; port: number }>;
}

// Service names that serve the Prometheus query API: accepts "prometheus-server",
// "kube-prometheus-stack-prometheus", "vmsingle-vm", "vmselect-vm", "thanos-query";
// rejects "prometheus-node-exporter", "alertmanager-operated".
// https://regex101.com/?regex=prometheus%7Cvmsingle%7Cvmselect%7Cvictoria-metrics%7Cthanos-query&testString=kube-prometheus-stack-prometheus
const QUERY_SERVICE_RE = /prometheus|vmsingle|vmselect|victoria-metrics|thanos-query/;
// Components that share the name but do not answer PromQL: accepts "prometheus-node-exporter",
// "prometheus-kube-state-metrics", "prometheus-operator"; rejects "prometheus-server".
// https://regex101.com/?regex=exporter%7Calertmanager%7Cpushgateway%7Coperator%24%7Ckube-state-metrics%7Cadapter%7Cwebhook&testString=prometheus-node-exporter
const NO_QUERY = /exporter|alertmanager|pushgateway|operator$|kube-state-metrics|adapter|webhook/;

const PROMETHEUS_PORT = 9090;
const VMSINGLE_PORT = 8428;
const VMSELECT_PORT = 8481;
const THANOS_QUERY_PORT = 10902;
const PROMETHEUS_ALT_PORT = 9091;
const HTTP_PORT = 80;
const HTTP_ALT_PORT = 8080;
const QUERY_PORTS = [
  PROMETHEUS_PORT,
  VMSINGLE_PORT,
  VMSELECT_PORT,
  THANOS_QUERY_PORT,
  PROMETHEUS_ALT_PORT,
  HTTP_PORT,
  HTTP_ALT_PORT,
];
/** Preferred services first: the operator's headless service is the most common. */
const PREFERRED = ['prometheus-operated', 'prometheus-server', 'prometheus-k8s', 'vmsingle'];

export interface Candidate extends PromEndpoint {
  label: string;
}

const preference = (name: string): number => {
  const i = PREFERRED.findIndex(p => name === p || name.startsWith(`${p}-`) || name.endsWith(p));
  return i < 0 ? PREFERRED.length : i;
};

/** Services that look like a Prometheus-compatible query endpoint, best guess first. */
export function detectCandidates(services: ServiceLike[]): Candidate[] {
  return services
    .filter(s => QUERY_SERVICE_RE.test(s.name) && !NO_QUERY.test(s.name))
    .map(s => {
      const port =
        s.ports.find(p => QUERY_PORTS.includes(p.port) && p.name !== 'reloader-web') ?? s.ports[0];
      const prefix = s.name.includes('vmselect') ? '/select/0/prometheus' : '';
      return port
        ? {
            namespace: s.namespace,
            service: s.name,
            port: String(port.port),
            prefix,
            label: `${s.namespace}/${s.name}:${port.port}`,
          }
        : null;
    })
    .filter((c): c is Candidate => c !== null)
    .sort((a, b) => preference(a.service) - preference(b.service));
}

export const proxyBase = (e: PromEndpoint): string =>
  `/api/v1/namespaces/${encodeURIComponent(e.namespace)}/services/${encodeURIComponent(
    e.service
  )}:${encodeURIComponent(e.port)}/proxy${e.prefix}`;

export const instantPath = (e: PromEndpoint, query: string): string =>
  `${proxyBase(e)}/api/v1/query?${new URLSearchParams({ query })}`;

export const rangePath = (
  e: PromEndpoint,
  query: string,
  startSec: number,
  endSec: number,
  stepSec: number
): string =>
  `${proxyBase(e)}/api/v1/query_range?${new URLSearchParams({
    query,
    start: String(startSec),
    end: String(endSec),
    step: String(stepSec),
  })}`;

export interface PromSeries {
  labels: Record<string, string>;
  /** [unix seconds, value]; NaN and Inf values are dropped. */
  values: Array<[number, number]>;
}

interface RawPromResponse {
  status?: string;
  error?: string;
  data?: {
    resultType?: string;
    result?: Array<{
      metric?: Record<string, string>;
      value?: [number, string];
      values?: Array<[number, string]>;
    }>;
  };
}

/** Parses instant (vector) and range (matrix) results into one shape. */
export function parsePromResponse(raw: unknown): PromSeries[] {
  const r = raw as RawPromResponse;
  if (r?.status !== 'success') throw new Error(r?.error ?? 'Query failed');
  return (r.data?.result ?? []).map(item => {
    const pairs = item.values ?? (item.value ? [item.value] : []);
    return {
      labels: item.metric ?? {},
      values: pairs
        .map(([t, v]) => [Number(t), Number(v)] as [number, number])
        .filter(([, v]) => Number.isFinite(v)),
    };
  });
}

export const lastValue = (s: PromSeries | undefined): number | null =>
  s && s.values.length ? s.values[s.values.length - 1][1] : null;

// ---------------------------------------------------------------------------------------------
// Time windows

export interface Window {
  id: string;
  label: string;
  seconds: number;
  /** Range-query step for charts: keeps the point count bounded. */
  stepSec: number;
  /**
   * Subquery resolution for right-sizing. Subqueries evaluate on step-aligned timestamps, so a
   * coarse step silently drops workloads younger than one step: keep it at the 5m rate window.
   */
  subStepSec: number;
}

const HOUR = 3600;
const DAY = 86_400;
const MIN5 = 300;
const MIN1 = 60;
const MIN15 = 900;
const HOUR6 = 21_600;
const WEEK = 604_800;
const MONTH = 2_592_000;
const STEP_7D = 1800;
const STEP_30D = 7200;

export const WINDOWS: Window[] = [
  { id: '1h', label: 'Last 1 hour', seconds: HOUR, stepSec: MIN1, subStepSec: MIN1 },
  { id: '6h', label: 'Last 6 hours', seconds: HOUR6, stepSec: MIN5, subStepSec: MIN5 },
  { id: '24h', label: 'Last 24 hours', seconds: DAY, stepSec: MIN15, subStepSec: MIN5 },
  { id: '7d', label: 'Last 7 days', seconds: WEEK, stepSec: STEP_7D, subStepSec: MIN5 },
  { id: '30d', label: 'Last 30 days', seconds: MONTH, stepSec: STEP_30D, subStepSec: MIN15 },
];

/** Right-sizing evaluates longer windows on a coarser subquery step to bound the cost. */
export const RIGHT_SIZING_WINDOWS = WINDOWS.filter(w => w.seconds >= DAY);

export const promDuration = (seconds: number): string =>
  seconds % DAY === 0 ? `${seconds / DAY}d` : `${Math.round(seconds / MIN1)}m`;

// ---------------------------------------------------------------------------------------------
// PromQL

const CONTAINER = 'container!="",container!="POD"';
const BY_CONTAINER = 'namespace,pod,container';

/** Per-container CPU cores, smoothed over 5m. */
const cpuRate = `sum by (${BY_CONTAINER}) (rate(container_cpu_usage_seconds_total{${CONTAINER}}[5m]))`;
const memWs = `max by (${BY_CONTAINER}) (container_memory_working_set_bytes{${CONTAINER}})`;

/** Subquery resolution used by rightSizingQueries (samples × step = observed seconds). */
export const subqueryStep = (w: Window): number => w.subStepSec;

export function rightSizingQueries(
  w: Window
): Record<'cpuP95' | 'cpuMax' | 'memMax' | 'memP95' | 'samples' | 'throttled', string> {
  const range = promDuration(w.seconds);
  const step = promDuration(subqueryStep(w));
  const sub = `[${range}:${step}]`;
  return {
    cpuP95: `quantile_over_time(0.95, (${cpuRate})${sub})`,
    cpuMax: `max_over_time((${cpuRate})${sub})`,
    memMax: `max_over_time((${memWs})${sub})`,
    memP95: `quantile_over_time(0.95, (${memWs})${sub})`,
    samples: `count_over_time((${memWs})${sub})`,
    throttled: `sum by (${BY_CONTAINER}) (increase(container_cpu_cfs_throttled_periods_total{${CONTAINER}}[${range}])) / sum by (${BY_CONTAINER}) (increase(container_cpu_cfs_periods_total{${CONTAINER}}[${range}]))`,
  };
}

/**
 * 1 for pods that hold node resources: bound to a node and not finished. Unscheduled Pending
 * pods are excluded, exactly as the scheduler and the rest of the plugin count requests.
 */
const ON_NODE =
  '(max by (namespace,pod) (kube_pod_status_phase{phase=~"Pending|Running"}) * on(namespace,pod) max by (namespace,pod) (kube_pod_status_scheduled{condition="true"}))';

export const TREND_QUERIES = {
  cpuUsage: `sum(rate(container_cpu_usage_seconds_total{${CONTAINER}}[5m]))`,
  memoryUsage: `sum(container_memory_working_set_bytes{${CONTAINER}})`,
  cpuThrottled: `sum(rate(container_cpu_cfs_throttled_periods_total{${CONTAINER}}[5m])) / sum(rate(container_cpu_cfs_periods_total{${CONTAINER}}[5m]))`,
  cpuRequests: `sum(kube_pod_container_resource_requests{resource="cpu"} * on(namespace,pod) group_left() ${ON_NODE})`,
  memoryRequests: `sum(kube_pod_container_resource_requests{resource="memory"} * on(namespace,pod) group_left() ${ON_NODE})`,
  cpuAllocatable: 'sum(kube_node_status_allocatable{resource="cpu"})',
  memoryAllocatable: 'sum(kube_node_status_allocatable{resource="memory"})',
  pendingPods: 'sum(kube_pod_status_phase{phase="Pending"})',
  nodes: 'count(kube_node_info)',
};

/** Per-namespace CPU and memory, for the top-N trend chart. */
export const namespaceUsageQuery = (resource: 'cpu' | 'memory', topN: number): string =>
  resource === 'cpu'
    ? `topk(${topN}, sum by (namespace) (rate(container_cpu_usage_seconds_total{${CONTAINER}}[5m])))`
    : `topk(${topN}, sum by (namespace) (container_memory_working_set_bytes{${CONTAINER}}))`;

/** Replicas of one workload over time (kube-state-metrics), by pod-name prefix. */
export const workloadPodsQuery = (namespace: string, name: string): string =>
  `count(kube_pod_info{namespace="${namespace}",pod=~"${name}-.*"})`;

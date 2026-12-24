/**
 * Service topology: Service → (selector) → Pods and Service → EndpointSlices → endpoints, with
 * per-port targetPort resolution. "Configured" (selector, ports) and "observed" (EndpointSlice
 * readiness, maintained by the endpoint controller) are kept apart: nothing here claims traffic.
 */
import { Finding, preview, Severity, worst } from './findings';
import { mapSelectorMatches } from './labels';
import { byNamespace, Snapshot } from './snapshot';
import { EndpointSlice, Pod, Service, ServicePort } from './types';

export const SERVICE_NAME_LABEL = 'kubernetes.io/service-name';

export interface EndpointRow {
  address: string;
  ready: boolean;
  serving: boolean;
  terminating: boolean;
  pod?: string;
  node?: string;
  zone?: string;
  slice: string;
}

export interface PortMapping {
  name?: string;
  protocol: string;
  port: number;
  nodePort?: number;
  targetPort: string;
  /** Container port each selected pod resolves to; null when a named port is missing. */
  resolved: Array<{ pod: string; container?: string; port: number | null; declared: boolean }>;
  appProtocol?: string;
}

export interface ServiceView {
  svc: Service;
  namespace: string;
  name: string;
  type: string;
  headless: boolean;
  pods: Pod[];
  endpoints: EndpointRow[];
  slices: EndpointSlice[];
  ready: number;
  notReady: number;
  terminating: number;
  ports: PortMapping[];
  findings: Finding[];
  /** "ok" when every port resolves and there is at least one ready endpoint. */
  health: Severity;
  dnsName: string;
  externalAddresses: string[];
}

/** Which container port a Service targetPort reaches on a pod. */
export function resolveTargetPort(
  p: ServicePort,
  pod: Pod
): { container?: string; port: number | null; declared: boolean } {
  const target = p.targetPort ?? p.port;
  const protocol = p.protocol ?? 'TCP';
  const containers = pod.spec.containers ?? [];
  // A numeric targetPort, possibly sent as a string: accepts "8080"; rejects "http", "80a".
  // https://regex101.com/?regex=%5E%5Cd%2B%24&testString=8080
  if (typeof target === 'number' || /^\d+$/.test(String(target))) {
    const n = Number(target);
    const owner = containers.find(c =>
      (c.ports ?? []).some(cp => cp.containerPort === n && (cp.protocol ?? 'TCP') === protocol)
    );
    // An undeclared numeric port still receives traffic if the process listens on it.
    return { container: owner?.name, port: n, declared: !!owner };
  }
  const hit = containers
    .flatMap(c => (c.ports ?? []).map(cp => ({ c, cp })))
    .find(({ cp }) => cp.name === target && (cp.protocol ?? 'TCP') === protocol);
  return hit
    ? { container: hit.c.name, port: hit.cp.containerPort, declared: true }
    : { port: null, declared: false };
}

const isReady = (p: Pod) =>
  p.status?.conditions?.some(c => c.type === 'Ready' && c.status === 'True') ?? false;

export const isTerminal = (p: Pod) =>
  p.status?.phase === 'Succeeded' || p.status?.phase === 'Failed';

export interface ServiceIndex {
  podsByNs: Map<string, Pod[]>;
  slicesByService: Map<string, EndpointSlice[]>;
}

export function serviceIndex(s: Snapshot): ServiceIndex {
  const slicesByService = new Map<string, EndpointSlice[]>();
  (s.endpointSlices ?? []).forEach(es => {
    const svc = es.metadata.labels?.[SERVICE_NAME_LABEL];
    if (!svc) return;
    const key = `${es.metadata.namespace}/${svc}`;
    slicesByService.set(key, [...(slicesByService.get(key) ?? []), es]);
  });
  return { podsByNs: byNamespace(s.pods), slicesByService };
}

export function selectedPods(svc: Service, idx: ServiceIndex): Pod[] {
  if (!svc.spec?.selector || !Object.keys(svc.spec.selector).length) return [];
  return (idx.podsByNs.get(svc.metadata.namespace ?? '') ?? []).filter(
    p => !isTerminal(p) && mapSelectorMatches(svc.spec?.selector, p.metadata.labels)
  );
}

function endpointRows(slices: EndpointSlice[]): EndpointRow[] {
  return slices.flatMap(es =>
    (es.endpoints ?? []).flatMap(e =>
      e.addresses.map(address => ({
        address,
        // Absent ready means ready (EndpointSlice API semantics).
        ready: e.conditions?.ready !== false,
        serving: e.conditions?.serving ?? e.conditions?.ready !== false,
        terminating: e.conditions?.terminating === true,
        pod: e.targetRef?.kind === 'Pod' ? e.targetRef.name : undefined,
        node: e.nodeName,
        zone: e.zone,
        slice: es.metadata.name,
      }))
    )
  );
}

export function viewService(svc: Service, idx: ServiceIndex, clusterDomain = 'cluster.local') {
  const namespace = svc.metadata.namespace ?? '';
  const name = svc.metadata.name;
  const type = svc.spec?.type ?? 'ClusterIP';
  const headless = svc.spec?.clusterIP === 'None';
  const pods = selectedPods(svc, idx);
  const slices = idx.slicesByService.get(`${namespace}/${name}`) ?? [];
  const endpoints = endpointRows(slices);
  // Dual-stack slices list the same pod twice (IPv4 and IPv6): count pods, not addresses.
  const uniq = (rows: EndpointRow[]) => new Set(rows.map(r => r.pod ?? r.address)).size;
  const ready = uniq(endpoints.filter(e => e.ready && !e.terminating));
  const terminating = uniq(endpoints.filter(e => e.terminating));
  const notReady = uniq(endpoints.filter(e => !e.ready && !e.terminating));
  const ports: PortMapping[] = (svc.spec?.ports ?? []).map(p => ({
    name: p.name,
    protocol: p.protocol ?? 'TCP',
    port: p.port,
    nodePort: p.nodePort,
    appProtocol: p.appProtocol,
    targetPort: String(p.targetPort ?? p.port),
    resolved: pods.map(pod => ({ pod: pod.metadata.name, ...resolveTargetPort(p, pod) })),
  }));

  const findings: Finding[] = [];
  const hasSelector = !!svc.spec?.selector && Object.keys(svc.spec.selector).length > 0;
  if (type === 'ExternalName') {
    findings.push({
      severity: 'info',
      text: `ExternalName: DNS CNAME to ${svc.spec?.externalName}; no endpoints, no proxying.`,
    });
  } else if (!hasSelector) {
    findings.push({
      severity: endpoints.length ? 'info' : 'warning',
      text: endpoints.length
        ? 'No selector: endpoints are managed manually or by another controller.'
        : 'No selector and no EndpointSlices: the Service has no backends.',
    });
  } else if (!pods.length) {
    findings.push({
      severity: 'error',
      text: 'The selector matches no running pod in the namespace: traffic has nowhere to go.',
    });
  }
  if (hasSelector && pods.length && ready === 0)
    findings.push({
      severity: 'error',
      text: `${pods.length} pod(s) match but none is a ready endpoint (readiness probes failing?).`,
    });
  else if (ready > 0 && notReady > 0)
    findings.push({
      severity: 'warning',
      text: `${notReady} of ${ready + notReady} endpoint(s) are not ready and receive no traffic.`,
    });
  ports.forEach(p => {
    const missing = p.resolved.filter(r => r.port === null);
    if (missing.length)
      findings.push({
        severity: 'error',
        text: `Port ${p.name ?? p.port}: named targetPort "${p.targetPort}" is not declared on ${
          missing.length
        } pod(s) (${preview(missing.map(m => m.pod))}).`,
      });
    const undeclared = p.resolved.filter(r => r.port !== null && !r.declared);
    if (undeclared.length && undeclared.length === p.resolved.length)
      findings.push({
        severity: 'info',
        text: `Port ${p.name ?? p.port}: targetPort ${
          p.targetPort
        } is not declared as a containerPort (works only if the process listens on it).`,
      });
  });
  if (svc.spec?.publishNotReadyAddresses)
    findings.push({
      severity: 'info',
      text: 'publishNotReadyAddresses: not-ready pods are published in DNS.',
    });

  const health: Severity = worst(findings.filter(f => f.severity !== 'info'));

  return {
    svc,
    namespace,
    name,
    type,
    headless,
    pods,
    endpoints,
    slices,
    ready,
    notReady,
    terminating,
    ports,
    findings,
    health,
    dnsName: `${name}.${namespace}.svc.${clusterDomain}`,
    externalAddresses: [
      ...(svc.status?.loadBalancer?.ingress ?? []).map(i => i.ip ?? i.hostname ?? ''),
      ...(svc.spec?.externalIPs ?? []),
    ].filter(Boolean),
  } satisfies ServiceView;
}

/** Services whose selector matches the pod. */
export function servicesForPod(pod: Pod, services: Service[] | null): Service[] {
  return (services ?? []).filter(
    s =>
      s.metadata.namespace === pod.metadata.namespace &&
      mapSelectorMatches(s.spec?.selector, pod.metadata.labels)
  );
}

export { isReady as podIsReady };

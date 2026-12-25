/**
 * Incoming and outgoing relationships of one Pod, each labelled with its evidence:
 *   - configured: declared objects that route to the Pod (Ingress/Route → Service → Pod),
 *   - observed:   EndpointSlice readiness maintained by the endpoint controller,
 *   - inferred:   a Service name found in an environment variable value (a hint, not proof),
 *   - policy:     NetworkPolicy egress rules that constrain where the Pod may connect.
 * No flow telemetry is read: actual traffic is never claimed.
 */
import { isolationOf, peerText, portsText } from './netpol';
import { RouteEdge } from './routing';
import { selectedPods, ServiceIndex } from './services';
import { NetworkPolicy, Pod, Service } from './types';

export type Evidence = 'configured' | 'observed' | 'inferred' | 'policy';

export interface IncomingPath {
  service: Service;
  /** Ready endpoint for this pod in the Service's EndpointSlices (observed). */
  endpointReady: boolean | null;
  ports: string[];
  routes: RouteEdge[];
}

export function incomingPaths(
  pod: Pod,
  services: Service[] | null,
  idx: ServiceIndex,
  routes: RouteEdge[]
): IncomingPath[] {
  return (services ?? [])
    .filter(s => s.metadata.namespace === pod.metadata.namespace)
    .filter(s => selectedPods(s, idx).some(p => p.metadata.name === pod.metadata.name))
    .map(service => {
      const key = `${service.metadata.namespace}/${service.metadata.name}`;
      const eps = (idx.slicesByService.get(key) ?? []).flatMap(es => es.endpoints ?? []);
      const mine = eps.filter(e => e.targetRef?.name === pod.metadata.name);
      return {
        service,
        endpointReady: mine.length ? mine.some(e => e.conditions?.ready !== false) : null,
        ports: (service.spec?.ports ?? []).map(
          p => `${p.port}→${p.targetPort ?? p.port}/${p.protocol ?? 'TCP'}`
        ),
        routes: routes.filter(
          r =>
            r.serviceNamespace === service.metadata.namespace && r.service === service.metadata.name
        ),
      };
    });
}

export interface OutgoingTarget {
  evidence: Evidence;
  kind: 'Service' | 'External' | 'Policy';
  name: string;
  namespace?: string;
  port?: string;
  detail: string;
  /** The container whose environment names the target (inferred targets). */
  container?: string;
}

// Host and optional port inside an env value: accepts "postgres://db:5432/app", "redis:6379",
// "http://api.shop.svc.cluster.local"; rejects "true", "/var/data".
// https://regex101.com/?regex=%28%3F%3A%5Ba-z%5D%2B%3A%5C%2F%5C%2F%29%3F%28%3F%3A%5B%5E%40%5Cs%2F%5D%2B%40%29%3F%28%5Ba-z0-9%5D%5B-a-z0-9.%5D*%29%3A%28%5Cd%2B%29&testString=postgres%3A%2F%2Fdb%3A5432%2Fapp
const HOST_PORT = /(?:[a-z]+:\/\/)?(?:[^@\s/]+@)?([a-z0-9][-a-z0-9.]*):(\d+)/g;
// URL without a port: accepts "http://api.shop.svc"; rejects "api.shop.svc" (no scheme).
// https://regex101.com/?regex=%5Ba-z%5D%2B%3A%5C%2F%5C%2F%28%3F%3A%5B%5E%40%5Cs%2F%5D%2B%40%29%3F%28%5Ba-z0-9%5D%5B-a-z0-9.%5D*%29&testString=http%3A%2F%2Fapi.shop.svc
const URL_HOST = /[a-z]+:\/\/(?:[^@\s/]+@)?([a-z0-9][-a-z0-9.]*)/g;

const CLUSTER_SUFFIX = '.svc';

/** Resolves a hostname to a Service: "db", "db.shop", "db.shop.svc", "db.shop.svc.cluster.local". */
function serviceForHost(host: string, podNs: string, services: Service[]): Service | undefined {
  const parts = host.toLowerCase().split('.');
  const [name, ns = podNs, svc] = parts;
  // Three or more labels must be <name>.<namespace>.svc[...]; anything else is not a Service.
  if (svc !== undefined && `.${svc}` !== CLUSTER_SUFFIX) return undefined;
  return services.find(s => s.metadata.name === name && s.metadata.namespace === ns);
}

export function outgoingTargets(
  pod: Pod,
  services: Service[] | null,
  policies: NetworkPolicy[] | null
): OutgoingTarget[] {
  const ns = pod.metadata.namespace ?? '';
  const all = services ?? [];
  const found = new Map<string, OutgoingTarget>();
  pod.spec.containers
    .flatMap(c => (c.env ?? []).map(e => ({ c: c.name, e })))
    .filter(({ e }) => typeof e.value === 'string' && e.value.length > 0)
    .forEach(({ c, e }) => {
      const value = (e.value ?? '').toLowerCase();
      const hits = [
        ...[...value.matchAll(HOST_PORT)].map(m => ({ host: m[1], port: m[2] })),
        ...[...value.matchAll(URL_HOST)].map(m => ({ host: m[1], port: undefined })),
      ];
      // A bare value equal to a Service name in the namespace (e.g. DB_HOST=postgres).
      const bare = all.find(s => s.metadata.namespace === ns && s.metadata.name === value);
      if (bare) hits.push({ host: value, port: undefined });
      hits.forEach(h => {
        const svc = serviceForHost(h.host, ns, all);
        const isExternal = !svc && h.host.includes('.') && !h.host.includes(CLUSTER_SUFFIX);
        if (!svc && !isExternal) return;
        const key = svc ? `svc/${svc.metadata.namespace}/${svc.metadata.name}` : `ext/${h.host}`;
        const prev = found.get(key);
        if (prev && (prev.port || !h.port)) return;
        found.set(key, {
          evidence: 'inferred',
          kind: svc ? 'Service' : 'External',
          name: svc ? svc.metadata.name : h.host,
          namespace: svc?.metadata.namespace,
          port: h.port,
          detail: `${e.name} (${c})`,
          container: c,
        });
      });
    });

  const iso = isolationOf(pod, policies);
  const policyTargets: OutgoingTarget[] = iso.egress
    ? iso.policies.flatMap(p =>
        (p.spec?.egress ?? []).map(r => ({
          evidence: 'policy' as const,
          kind: 'Policy' as const,
          name: r.to?.length ? r.to.map(peerText).join('; ') : 'anywhere',
          port: portsText(r.ports),
          detail: `allowed by ${p.metadata.name}`,
        }))
      )
    : [];
  return [...found.values(), ...policyTargets];
}

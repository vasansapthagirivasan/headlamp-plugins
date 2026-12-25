/**
 * DNS and NetworkPolicy view of one Pod, computed statically from the API:
 *
 * - DNS: the resolver configuration the kubelet writes for the Pod's dnsPolicy and dnsConfig,
 *   the names the Pod is reachable by, and whether its own egress policy lets it reach the
 *   cluster DNS Pods on port 53. The node's resolv.conf (used by dnsPolicy Default) and the
 *   CoreDNS configuration are not in the API and are reported as unknown.
 * - Policy: which policies isolate the Pod per direction, which Pods may connect to each of its
 *   declared ports, and which Services it may reach. These are evaluations of NetworkPolicy
 *   objects, not observed traffic, and assume the CNI enforces NetworkPolicy.
 */
import { Connectivity, connectivity, policiesFor, policyTypes } from './netpol';
import { resolveTargetPort, selectedPods, ServiceIndex } from './services';
import { Snapshot } from './snapshot';
import { NetworkPolicy, Pod, Service } from './types';

export const DEFAULT_CLUSTER_DOMAIN = 'cluster.local';
const DNS_PORT = 53;
const DEFAULT_NDOTS = 5;
const DNS_NAMESPACE = 'kube-system';
const DNS_SERVICE = 'kube-dns';
const DNS_APP_LABEL = 'k8s-app';
const HOSTNAME_MAX = 63;

export interface ResolverLine {
  value: string;
  /** Where the value comes from. */
  source: string;
  known: boolean;
}

export interface DnsView {
  policy: string;
  /** The policy that applies (ClusterFirst falls back to Default with hostNetwork). */
  effective: string;
  fallback: boolean;
  nameservers: ResolverLine[];
  searches: ResolverLine[];
  options: ResolverLine[];
  hostname: string;
  /** hostname.subdomain.ns.svc.<domain>, when a headless Service of that name exists. */
  fqdn?: string;
  subdomainProblem?: string;
  /** <ip>.<ns>.pod.<domain>: depends on the CoreDNS "pods" option, so never asserted. */
  podRecord?: string;
  hostAliases: string[];
  /** Egress to the cluster DNS Pods, per protocol, according to NetworkPolicies. */
  egress: Array<{ protocol: string; verdict: Connectivity | null; reason?: string }>;
  domainAssumed: boolean;
}

export function dnsService(services: Service[] | null): Service | undefined {
  return (services ?? []).find(
    s =>
      s.metadata.namespace === DNS_NAMESPACE &&
      (s.metadata.name === DNS_SERVICE || s.metadata.labels?.[DNS_APP_LABEL] === DNS_SERVICE)
  );
}

function clusterFirst(pod: Pod, dns: Service | undefined, domain: string) {
  const ns = pod.metadata.namespace ?? '';
  return {
    nameservers: [
      dns?.spec?.clusterIP
        ? {
            value: dns.spec.clusterIP,
            source: `Service ${DNS_NAMESPACE}/${dns.metadata.name}`,
            known: true,
          }
        : { value: 'cluster DNS Service IP', source: 'kube-dns Service not visible', known: false },
    ],
    searches: [`${ns}.svc.${domain}`, `svc.${domain}`, domain].map(value => ({
      value,
      source: 'cluster domain',
      known: true,
    })),
    options: [{ value: `ndots:${DEFAULT_NDOTS}`, source: 'kubelet default', known: true }],
  };
}

const NODE_RESOLV = { value: "node's resolv.conf", source: 'not visible in the API', known: false };

export function dnsView(
  pod: Pod,
  s: Pick<Snapshot, 'services' | 'pods' | 'networkPolicies' | 'namespaces'>,
  idx: ServiceIndex,
  domain = DEFAULT_CLUSTER_DOMAIN,
  domainAssumed = true
): DnsView {
  const spec = pod.spec;
  const ns = pod.metadata.namespace ?? '';
  const policy = spec.dnsPolicy ?? 'ClusterFirst';
  const fallback = policy === 'ClusterFirst' && !!spec.hostNetwork;
  const effective = fallback ? 'Default' : policy;
  const dns = dnsService(s.services);
  let base: Pick<DnsView, 'nameservers' | 'searches' | 'options'> = {
    nameservers: [],
    searches: [],
    options: [],
  };
  if (effective === 'ClusterFirst' || effective === 'ClusterFirstWithHostNet')
    base = clusterFirst(pod, dns, domain);
  if (effective === 'Default')
    base = { nameservers: [NODE_RESOLV], searches: [NODE_RESOLV], options: [] };
  const cfg = spec.dnsConfig;
  const extra = (values: string[] | undefined) =>
    (values ?? []).map(value => ({ value, source: 'dnsConfig', known: true }));
  const options = [
    ...base.options.filter(o => !(cfg?.options ?? []).some(x => o.value.startsWith(`${x.name}:`))),
    ...(cfg?.options ?? []).map(o => ({
      value: o.value === undefined ? o.name : `${o.name}:${o.value}`,
      source: 'dnsConfig',
      known: true,
    })),
  ];
  const hostname = (spec.hostname ?? pod.metadata.name).slice(0, HOSTNAME_MAX);
  const sub = spec.subdomain;
  const headless = sub
    ? (s.services ?? []).find(x => x.metadata.namespace === ns && x.metadata.name === sub)
    : undefined;
  let subdomainProblem: string | undefined;
  if (sub && s.services !== null && !headless)
    subdomainProblem = `No Service named "${sub}" in ${ns}: the hostname is not published in DNS.`;
  else if (headless && headless.spec?.clusterIP !== 'None')
    subdomainProblem = `Service "${sub}" is not headless (clusterIP is set): per-Pod records are not created.`;
  const ip = pod.status?.podIP;
  return {
    policy,
    effective,
    fallback,
    nameservers: [...base.nameservers, ...extra(cfg?.nameservers)],
    searches: [...base.searches, ...extra(cfg?.searches)],
    options,
    hostname,
    fqdn: headless && !subdomainProblem ? `${hostname}.${sub}.${ns}.svc.${domain}` : undefined,
    subdomainProblem,
    podRecord:
      ip && !ip.includes(':') ? `${ip.split('.').join('-')}.${ns}.pod.${domain}` : undefined,
    hostAliases: (spec.hostAliases ?? []).map(h => `${h.ip} ${(h.hostnames ?? []).join(' ')}`),
    egress: dnsEgress(pod, dns, s, idx, effective),
    domainAssumed,
  };
}

function dnsEgress(
  pod: Pod,
  dns: Service | undefined,
  s: Pick<Snapshot, 'networkPolicies' | 'namespaces'>,
  idx: ServiceIndex,
  effective: string
): DnsView['egress'] {
  const protocols = ['UDP', 'TCP'];
  if (effective === 'Default' || effective === 'None')
    return protocols.map(protocol => ({
      protocol,
      verdict: null,
      reason: 'Resolver is not the cluster DNS Service',
    }));
  if (s.networkPolicies === null)
    return protocols.map(protocol => ({
      protocol,
      verdict: null,
      reason: 'NetworkPolicies not readable',
    }));
  const backends = dns ? selectedPods(dns, idx) : [];
  if (!backends.length)
    return protocols.map(protocol => ({
      protocol,
      verdict: null,
      reason: dns ? 'No DNS Pod visible behind the Service' : 'kube-dns Service not visible',
    }));
  return protocols.map(protocol => {
    const sp = (dns?.spec?.ports ?? []).find(p => (p.protocol ?? 'TCP') === protocol);
    const port = sp ? resolveTargetPort(sp, backends[0]).port ?? DNS_PORT : DNS_PORT;
    // Allowed when the Pod may reach at least one DNS backend.
    const verdicts = backends.map(b =>
      connectivity({ pod }, { pod: b }, port, protocol, s.networkPolicies, s.namespaces)
    );
    return { protocol, verdict: verdicts.find(v => v.allowed) ?? verdicts[0] };
  });
}

// ---------------------------------------------------------------------------------------------
// Policy evaluation

export interface PortAccess {
  container: string;
  port: number;
  protocol: string;
  name?: string;
  /** Running Pods that may open this port according to the policies. */
  allowedPods: Pod[];
  deniedPods: number;
  /** Policies that allow it. */
  allowedBy: string[];
}

export interface ServiceAccess {
  service: Service;
  port: number;
  protocol: string;
  verdict: Connectivity;
}

export interface PolicyView {
  ingressIsolatedBy: NetworkPolicy[];
  egressIsolatedBy: NetworkPolicy[];
  ports: PortAccess[];
  services: ServiceAccess[];
  /** Pods without an IP (pending) are left out of the evaluation. */
  evaluatedPods: number;
}

const running = (p: Pod) => !!p.status?.podIP && p.status?.phase === 'Running';

export function policyView(
  pod: Pod,
  s: Pick<Snapshot, 'pods' | 'services' | 'networkPolicies' | 'namespaces'>,
  idx: ServiceIndex
): PolicyView {
  const policies = policiesFor(pod, s.networkPolicies);
  const others = (s.pods ?? []).filter(p => running(p) && p.metadata.uid !== pod.metadata.uid);
  const ports = pod.spec.containers.flatMap(c =>
    (c.ports ?? []).map(cp => {
      const protocol = cp.protocol ?? 'TCP';
      const verdicts = others.map(o => ({
        o,
        v: connectivity(
          { pod: o },
          { pod },
          cp.containerPort,
          protocol,
          s.networkPolicies,
          s.namespaces
        ),
      }));
      const allowed = verdicts.filter(x => x.v.allowed);
      return {
        container: c.name,
        port: cp.containerPort,
        protocol,
        name: cp.name,
        allowedPods: allowed.map(x => x.o),
        deniedPods: verdicts.length - allowed.length,
        allowedBy: [...new Set(allowed.flatMap(x => x.v.ingress.allowedBy))],
      };
    })
  );
  const services = (s.services ?? [])
    .filter(svc => svc.spec?.selector && svc.spec.type !== 'ExternalName')
    .flatMap(svc => {
      const backend = selectedPods(svc, idx).find(running);
      if (!backend || backend.metadata.uid === pod.metadata.uid) return [];
      return (svc.spec?.ports ?? []).map(sp => {
        const port = resolveTargetPort(sp, backend).port;
        const protocol = sp.protocol ?? 'TCP';
        return {
          service: svc,
          port: sp.port,
          protocol,
          verdict: connectivity(
            { pod },
            { pod: backend },
            port,
            protocol,
            s.networkPolicies,
            s.namespaces
          ),
        };
      });
    });
  return {
    ingressIsolatedBy: policies.filter(p => policyTypes(p).includes('ingress')),
    egressIsolatedBy: policies.filter(p => policyTypes(p).includes('egress')),
    ports,
    services,
    evaluatedPods: others.length,
  };
}

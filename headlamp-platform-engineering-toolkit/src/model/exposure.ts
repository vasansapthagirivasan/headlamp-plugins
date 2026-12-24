/**
 * Node-level exposure: hostPort, hostNetwork and NodePort/LoadBalancer Services, and the port
 * conflicts between them. A hostPort or hostNetwork container port binds on the node, so two
 * pods on the same node cannot both bind it; NodePorts bind on every node via kube-proxy.
 */
import { Finding } from './findings';
import { isTerminal } from './services';
import { Pod, Service } from './types';

export interface NodePortUse {
  node: string;
  port: number;
  protocol: string;
  /** "hostPort", "hostNetwork" or "NodePort". */
  via: 'hostPort' | 'hostNetwork' | 'NodePort';
  owner: string;
  namespace: string;
}

/** Ports bound on nodes by pods (hostPort / hostNetwork). */
export function podHostPorts(pods: Pod[] | null): NodePortUse[] {
  return (pods ?? [])
    .filter(p => p.spec.nodeName && !isTerminal(p))
    .flatMap(p =>
      p.spec.containers.flatMap(c =>
        (c.ports ?? [])
          .filter(cp => cp.hostPort || p.spec.hostNetwork)
          .map(cp => ({
            node: p.spec.nodeName ?? '',
            port: cp.hostPort ?? cp.containerPort,
            protocol: cp.protocol ?? 'TCP',
            via: p.spec.hostNetwork ? ('hostNetwork' as const) : ('hostPort' as const),
            owner: p.metadata.name,
            namespace: p.metadata.namespace ?? '',
          }))
      )
    );
}

/** NodePorts of NodePort / LoadBalancer Services (bound on every node). */
export function serviceNodePorts(services: Service[] | null): Array<Omit<NodePortUse, 'node'>> {
  return (services ?? []).flatMap(s =>
    (s.spec?.ports ?? [])
      .filter(p => p.nodePort)
      .map(p => ({
        port: p.nodePort ?? 0,
        protocol: p.protocol ?? 'TCP',
        via: 'NodePort' as const,
        owner: s.metadata.name,
        namespace: s.metadata.namespace ?? '',
      }))
  );
}

export interface PortConflict {
  node: string;
  port: number;
  protocol: string;
  users: NodePortUse[];
}

/** Two different pods binding the same node port + protocol, or a pod binding a NodePort. */
export function portConflicts(pods: Pod[] | null, services: Service[] | null): PortConflict[] {
  const host = podHostPorts(pods);
  const nodes = [...new Set(host.map(h => h.node))];
  const np = serviceNodePorts(services);
  const byKey = new Map<string, NodePortUse[]>();
  [...host, ...nodes.flatMap(node => np.map(n => ({ ...n, node })))].forEach(u => {
    const key = `${u.node}|${u.port}|${u.protocol}`;
    byKey.set(key, [...(byKey.get(key) ?? []), u]);
  });
  return [...byKey.values()]
    .filter(users => new Set(users.map(u => `${u.namespace}/${u.owner}`)).size > 1)
    .map(users => ({
      node: users[0].node,
      port: users[0].port,
      protocol: users[0].protocol,
      users,
    }));
}

export interface ExposureSummary {
  hostNetworkPods: number;
  hostPortPods: number;
  nodePortServices: number;
  loadBalancers: number;
  externalNames: number;
  conflicts: PortConflict[];
  findings: Finding[];
}

export function exposureSummary(pods: Pod[] | null, services: Service[] | null): ExposureSummary {
  const live = (pods ?? []).filter(p => !isTerminal(p));
  const conflicts = portConflicts(pods, services);
  const lbs = (services ?? []).filter(s => s.spec?.type === 'LoadBalancer');
  const pendingLb = lbs.filter(s => !(s.status?.loadBalancer?.ingress ?? []).length);
  const findings: Finding[] = [
    ...conflicts.map(c => ({
      severity: 'error' as const,
      text: `Port ${c.port}/${c.protocol} on ${c.node} is bound by ${c.users
        .map(u => `${u.via} ${u.namespace}/${u.owner}`)
        .join(' and ')}.`,
    })),
    ...pendingLb.map(s => ({
      severity: 'warning' as const,
      text: `LoadBalancer ${s.metadata.namespace}/${s.metadata.name} has no external address yet.`,
    })),
  ];
  return {
    hostNetworkPods: live.filter(p => p.spec.hostNetwork).length,
    hostPortPods: live.filter(p =>
      p.spec.containers.some(c => (c.ports ?? []).some(cp => cp.hostPort))
    ).length,
    nodePortServices: (services ?? []).filter(s => s.spec?.type === 'NodePort').length,
    loadBalancers: lbs.length,
    externalNames: (services ?? []).filter(s => s.spec?.type === 'ExternalName').length,
    conflicts,
    findings,
  };
}

export interface DnsView {
  policy: string;
  effective: string;
  nameservers: string[];
  searches: string[];
  options: string[];
  hostname?: string;
  finding?: Finding;
}

const DNS_EXPLAIN: Record<string, string> = {
  ClusterFirst: 'cluster DNS first, then the node upstream for other names',
  ClusterFirstWithHostNet: 'cluster DNS for a hostNetwork pod',
  Default: "the node's resolv.conf: cluster Service names do NOT resolve",
  None: 'only the dnsConfig below',
};

/** Effective DNS behaviour of a pod (the kubelet's dnsPolicy rules). */
export function dnsOf(pod: Pod, clusterDomain = 'cluster.local'): DnsView {
  const policy = pod.spec.dnsPolicy ?? 'ClusterFirst';
  const ns = pod.metadata.namespace ?? 'default';
  // ClusterFirst on a hostNetwork pod falls back to Default (node resolv.conf).
  const effective = pod.spec.hostNetwork && policy === 'ClusterFirst' ? 'Default' : policy;
  const cluster = effective === 'ClusterFirst' || effective === 'ClusterFirstWithHostNet';
  const searches = [
    ...(cluster ? [`${ns}.svc.${clusterDomain}`, `svc.${clusterDomain}`, clusterDomain] : []),
    ...(pod.spec.dnsConfig?.searches ?? []),
  ];
  return {
    policy,
    effective: `${effective}: ${DNS_EXPLAIN[effective] ?? 'custom'}`,
    nameservers: [
      ...(cluster ? ['cluster DNS Service (kube-dns)'] : []),
      ...(pod.spec.dnsConfig?.nameservers ?? []),
    ],
    searches,
    options: (pod.spec.dnsConfig?.options ?? []).map(o =>
      o.value ? `${o.name}:${o.value}` : o.name
    ),
    hostname:
      pod.spec.hostname && pod.spec.subdomain
        ? `${pod.spec.hostname}.${pod.spec.subdomain}.${ns}.svc.${clusterDomain}`
        : undefined,
    finding:
      effective === 'Default' && pod.spec.hostNetwork && policy === 'ClusterFirst'
        ? {
            severity: 'warning',
            text: 'hostNetwork with dnsPolicy ClusterFirst falls back to the node resolver; use ClusterFirstWithHostNet to resolve Services.',
          }
        : undefined,
  };
}

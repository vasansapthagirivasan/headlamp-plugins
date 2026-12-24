/**
 * NetworkPolicy semantics (networking.k8s.io/v1), evaluated statically from the policies:
 *   - a pod is isolated for ingress (egress) once ANY policy selecting it has that policy type;
 *   - an isolated direction allows only the union of every selecting policy's rules;
 *   - traffic needs the source's egress AND the destination's ingress to allow it.
 * This is CONFIGURED intent. Whether the CNI enforces NetworkPolicy at all is not visible in the
 * API, and the result says so.
 */
import { selectorMatches, selectorText } from './labels';
import { Namespace, NetworkPolicy, NetworkPolicyPeer, NetworkPolicyPort, Pod } from './types';

export type Direction = 'ingress' | 'egress';

export function policyTypes(p: NetworkPolicy): Direction[] {
  const declared = p.spec?.policyTypes;
  if (declared?.length) return declared.map(t => t.toLowerCase() as Direction);
  // Defaults: Ingress always; Egress only when the policy has egress rules.
  return p.spec?.egress ? ['ingress', 'egress'] : ['ingress'];
}

export const selectsPod = (p: NetworkPolicy, pod: Pod): boolean =>
  p.metadata.namespace === pod.metadata.namespace &&
  selectorMatches(p.spec?.podSelector ?? {}, pod.metadata.labels);

export function policiesFor(pod: Pod, policies: NetworkPolicy[] | null): NetworkPolicy[] {
  return (policies ?? []).filter(p => selectsPod(p, pod));
}

export interface Isolation {
  ingress: boolean;
  egress: boolean;
  policies: NetworkPolicy[];
}

export function isolationOf(pod: Pod, policies: NetworkPolicy[] | null): Isolation {
  const sel = policiesFor(pod, policies);
  return {
    ingress: sel.some(p => policyTypes(p).includes('ingress')),
    egress: sel.some(p => policyTypes(p).includes('egress')),
    policies: sel,
  };
}

export function portsText(ports: NetworkPolicyPort[] | undefined): string {
  if (!ports?.length) return 'all ports';
  return ports
    .map(p => {
      const proto = p.protocol ?? 'TCP';
      if (p.port === undefined) return `all ${proto}`;
      return `${proto} ${p.port}${p.endPort ? `-${p.endPort}` : ''}`;
    })
    .join(', ');
}

export function peerText(peer: NetworkPolicyPeer): string {
  if (peer.ipBlock)
    return `CIDR ${peer.ipBlock.cidr}${
      peer.ipBlock.except?.length ? ` except ${peer.ipBlock.except.join(', ')}` : ''
    }`;
  const pods = peer.podSelector
    ? `pods ${selectorText(peer.podSelector) === 'all' ? '(all)' : selectorText(peer.podSelector)}`
    : 'all pods';
  if (!peer.namespaceSelector) return `${pods} in the same namespace`;
  const ns =
    selectorText(peer.namespaceSelector) === 'all'
      ? 'every namespace'
      : `namespaces ${selectorText(peer.namespaceSelector)}`;
  return `${pods} in ${ns}`;
}

export interface RuleText {
  direction: Direction;
  peers: string;
  ports: string;
}

/** Plain-language rules of one policy, "deny all" when a direction has no rules. */
export function describePolicy(p: NetworkPolicy): RuleText[] {
  return policyTypes(p).flatMap(direction => {
    const rules = direction === 'ingress' ? p.spec?.ingress : p.spec?.egress;
    if (!rules?.length) return [{ direction, peers: 'nothing (deny all)', ports: '—' }];
    return rules.map(r => {
      const peers =
        direction === 'ingress'
          ? (r as { from?: NetworkPolicyPeer[] }).from
          : (r as { to?: NetworkPolicyPeer[] }).to;
      return {
        direction,
        peers: peers?.length ? peers.map(peerText).join('; ') : 'anywhere',
        ports: portsText(r.ports),
      };
    });
  });
}

export interface Endpoint {
  pod?: Pod;
  /** IP for external endpoints (ipBlock matching). */
  ip?: string;
}

const nsLabels = (ns: string, namespaces: Namespace[] | null): Record<string, string> => {
  const found = (namespaces ?? []).find(n => n.metadata.name === ns);
  // kubernetes.io/metadata.name is set on every namespace since 1.21.
  return { 'kubernetes.io/metadata.name': ns, ...(found?.metadata.labels ?? {}) };
};

const IPV4_BITS = 32;
const OCTETS = 4;
const BASE = 2;
const OCTET_MAX = 255;

/** IPv4 CIDR containment; IPv6 is reported as not evaluated (null). */
export function cidrContains(cidr: string, ip: string): boolean | null {
  const [base, bitsText] = cidr.split('/');
  const toInt = (a: string): number | null => {
    const parts = a.split('.').map(Number);
    if (parts.length !== OCTETS || parts.some(n => !Number.isInteger(n) || n < 0 || n > OCTET_MAX))
      return null;
    return parts.reduce((acc, n) => acc * (OCTET_MAX + 1) + n, 0);
  };
  const b = toInt(base);
  const x = toInt(ip);
  if (b === null || x === null) return null;
  const bits = bitsText === undefined ? IPV4_BITS : Number(bitsText);
  const size = BASE ** (IPV4_BITS - bits);
  return Math.floor(b / size) === Math.floor(x / size);
}

function peerMatches(
  peer: NetworkPolicyPeer,
  policyNs: string,
  other: Endpoint,
  namespaces: Namespace[] | null
): boolean {
  if (peer.ipBlock) {
    const ip = other.ip ?? other.pod?.status?.podIP;
    if (!ip) return false;
    const inBlock = cidrContains(peer.ipBlock.cidr, ip);
    const excepted = (peer.ipBlock.except ?? []).some(e => cidrContains(e, ip));
    return !!inBlock && !excepted;
  }
  const pod = other.pod;
  if (!pod) return false;
  const podNs = pod.metadata.namespace ?? '';
  const nsOk = peer.namespaceSelector
    ? selectorMatches(peer.namespaceSelector, nsLabels(podNs, namespaces))
    : podNs === policyNs;
  const podOk = peer.podSelector ? selectorMatches(peer.podSelector, pod.metadata.labels) : true;
  return nsOk && podOk;
}

function portMatches(
  ports: NetworkPolicyPort[] | undefined,
  port: number | null,
  protocol: string,
  pod?: Pod
): boolean {
  if (!ports?.length) return true;
  return ports.some(p => {
    if ((p.protocol ?? 'TCP') !== protocol) return false;
    if (p.port === undefined) return true;
    if (port === null) return false;
    if (typeof p.port === 'number')
      return p.endPort ? port >= p.port && port <= p.endPort : port === p.port;
    // Named port: resolved on the destination pod.
    const named = (pod?.spec.containers ?? [])
      .flatMap(c => c.ports ?? [])
      .find(cp => cp.name === p.port);
    return named?.containerPort === port;
  });
}

export interface DirectionVerdict {
  isolated: boolean;
  allowed: boolean;
  /** Policies that allow it (empty when not isolated or denied). */
  allowedBy: string[];
  /** Policies that isolate the pod in this direction. */
  isolatedBy: string[];
}

function evaluate(
  subject: Pod,
  direction: Direction,
  other: Endpoint,
  port: number | null,
  protocol: string,
  policies: NetworkPolicy[] | null,
  namespaces: Namespace[] | null,
  portPod?: Pod
): DirectionVerdict {
  const selecting = policiesFor(subject, policies).filter(p => policyTypes(p).includes(direction));
  if (!selecting.length) return { isolated: false, allowed: true, allowedBy: [], isolatedBy: [] };
  const allowedBy = selecting
    .filter(p =>
      (direction === 'ingress' ? p.spec?.ingress : p.spec?.egress)?.some(r => {
        const peers =
          direction === 'ingress'
            ? (r as { from?: NetworkPolicyPeer[] }).from
            : (r as { to?: NetworkPolicyPeer[] }).to;
        const peerOk =
          !peers?.length ||
          peers.some(peer => peerMatches(peer, p.metadata.namespace ?? '', other, namespaces));
        return peerOk && portMatches(r.ports, port, protocol, portPod);
      })
    )
    .map(p => p.metadata.name);
  return {
    isolated: true,
    allowed: allowedBy.length > 0,
    allowedBy,
    isolatedBy: selecting.map(p => p.metadata.name),
  };
}

export interface Connectivity {
  allowed: boolean;
  egress: DirectionVerdict;
  ingress: DirectionVerdict;
  explanation: string;
}

/** Can `from` open a connection to `to` on port/protocol, according to the policies? */
export function connectivity(
  from: Endpoint,
  to: Endpoint,
  port: number | null,
  protocol: string,
  policies: NetworkPolicy[] | null,
  namespaces: Namespace[] | null
): Connectivity {
  const open: DirectionVerdict = { isolated: false, allowed: true, allowedBy: [], isolatedBy: [] };
  const egress = from.pod
    ? evaluate(from.pod, 'egress', to, port, protocol, policies, namespaces, to.pod)
    : open;
  const ingress = to.pod
    ? evaluate(to.pod, 'ingress', from, port, protocol, policies, namespaces, to.pod)
    : open;
  const allowed = egress.allowed && ingress.allowed;
  const part = (v: DirectionVerdict, side: string, dir: Direction) => {
    if (!v.isolated) return `${side}: not isolated (no policy selects the pod for ${dir})`;
    return v.allowed
      ? `${side}: allowed by ${v.allowedBy.join(', ')}`
      : `${side}: DENIED (isolated by ${v.isolatedBy.join(', ')}; no rule matches)`;
  };
  return {
    allowed,
    egress,
    ingress,
    explanation: `${part(egress, 'Egress of source', 'egress')}. ${part(
      ingress,
      'Ingress of destination',
      'ingress'
    )}.`,
  };
}

export interface NamespacePosture {
  namespace: string;
  pods: number;
  policies: number;
  ingressIsolated: number;
  egressIsolated: number;
  defaultDenyIngress: boolean;
  defaultDenyEgress: boolean;
}

/** Per-namespace isolation summary. */
export function namespacePosture(
  pods: Pod[] | null,
  policies: NetworkPolicy[] | null,
  namespaces: string[]
): NamespacePosture[] {
  return namespaces.map(ns => {
    const nsPods = (pods ?? []).filter(p => p.metadata.namespace === ns);
    const nsPol = (policies ?? []).filter(p => p.metadata.namespace === ns);
    const iso = nsPods.map(p => isolationOf(p, nsPol));
    const denyAll = (dir: Direction) =>
      nsPol.some(
        p =>
          selectorText(p.spec?.podSelector ?? {}) === 'all' &&
          policyTypes(p).includes(dir) &&
          !(dir === 'ingress' ? p.spec?.ingress : p.spec?.egress)?.length
      );
    return {
      namespace: ns,
      pods: nsPods.length,
      policies: nsPol.length,
      ingressIsolated: iso.filter(i => i.ingress).length,
      egressIsolated: iso.filter(i => i.egress).length,
      defaultDenyIngress: denyAll('ingress'),
      defaultDenyEgress: denyAll('egress'),
    };
  });
}

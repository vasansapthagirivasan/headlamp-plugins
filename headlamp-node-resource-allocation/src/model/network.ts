/**
 * Network CAPACITY of a node, from objects the plugin already reads: Pod IPs (spec.podCIDRs vs
 * Pods on the Pod network), host ports, the network-plugin agent Pod, and IP-allocation failure
 * events. Throughput lives in storage.ts (kubelet counters). Pure, so it is unit-tested.
 */
import { PodRow } from './adapters';
import { countsTowardNode } from './aggregate';
import { EventLike } from './pending';

export { podIpCapacity } from './cidr';

/** Pods that hold a Pod IP on their node: scheduled, not terminal, not hostNetwork. */
export const usesPodIp = (pod: PodRow): boolean => countsTowardNode(pod) && !pod.spec?.hostNetwork;

export interface HostPort {
  port: number;
  protocol: string;
  namespace: string;
  pod: string;
  mode: 'hostPort' | 'hostNetwork';
}

/**
 * Ports a Pod occupies on its node. A hostNetwork Pod binds every containerPort on the node; a
 * normal Pod only the ports with hostPort set. Another Pod asking for the same port cannot land.
 */
export function hostPortsOf(pod: PodRow): HostPort[] {
  if (!countsTowardNode(pod)) return [];
  const host = !!pod.spec?.hostNetwork;
  return (pod.spec?.containers ?? []).flatMap(c =>
    (c.ports ?? [])
      .map(p => ({ port: host ? p.hostPort ?? p.containerPort : p.hostPort, protocol: p.protocol }))
      .filter((p): p is { port: number; protocol: string | undefined } => !!p.port)
      .map(p => ({
        port: p.port,
        protocol: p.protocol ?? 'TCP',
        namespace: pod.namespace,
        pod: pod.name,
        mode: host ? ('hostNetwork' as const) : ('hostPort' as const),
      }))
  );
}

const CNI_AGENT =
  // DaemonSet names of common network plugins (Cilium, Calico, Flannel, Canal, AWS VPC CNI, Azure
  // CNS, Weave, Antrea, Kube-OVN, OVN-Kubernetes, OpenShift SDN, kube-router). Accepts "cilium",
  // "calico-node", "kube-flannel-ds", "aws-node", "ovnkube-node"; rejects "cilium-operator",
  // "node-exporter".
  // https://regex101.com/?regex=%5E%28cilium%7Ccalico-node%7Ckube-flannel%28-ds%29%3F%7Cflannel%7Ccanal%7Caws-node%7Cazure-cns%7Cweave-net%7Cantrea-agent%7Ckube-ovn-cni%7Covnkube-node%7Csdn%7Ckube-router%29%24&testString=calico-node
  /^(cilium|calico-node|kube-flannel(-ds)?|flannel|canal|aws-node|azure-cns|weave-net|antrea-agent|kube-ovn-cni|ovnkube-node|sdn|kube-router)$/;

export interface AgentState {
  /** The DaemonSet name, e.g. "cilium". */
  name: string;
  pod: string;
  ready: boolean;
  restarts: number;
}

const isReady = (pod: PodRow): boolean =>
  (pod.status?.conditions ?? []).some(c => c.type === 'Ready' && c.status === 'True');

/**
 * The network-plugin agent Pod on each node, matched by DaemonSet name. This is an inference
 * (the UI says so): a cluster may run an agent this list does not know, and then nothing is shown.
 */
export function networkAgents(pods: PodRow[]): Map<string, AgentState> {
  return pods
    .filter(p => p.owner?.kind === 'DaemonSet' && CNI_AGENT.test(p.owner.name) && p.nodeName)
    .filter(p => !p.deleting)
    .reduce((m, p) => {
      const restarts = (p.status?.containerStatuses ?? []).reduce(
        (s, c) => s + (c.restartCount ?? 0),
        0
      );
      m.set(p.nodeName as string, {
        name: p.owner?.name ?? '',
        pod: p.name,
        ready: isReady(p),
        restarts,
      });
      return m;
    }, new Map<string, AgentState>());
}

const IP_EXHAUSTED =
  // Sandbox failures caused by Pod IP exhaustion, across CNIs. Accepts "failed to allocate for range
  // 0: no IP addresses available in range set", "range is full", "failed to assign an IP address to
  // container"; rejects "failed to pull image".
  // https://regex101.com/?regex=no%20ip%20addresses%20available%7Crange%20is%20full%7Cfailed%20to%20(allocate%7Cassign)%5B%5E.%5D*%5Cbip%5Cb%7Cip%20address%20exhaust&flags=i&testString=range%20is%20full
  /no ip addresses available|range is full|failed to (allocate|assign)[^.]*\bip\b|ip address exhaust/i;

export interface IpFailure {
  namespace: string;
  pod: string;
  message: string;
  count: number;
  last?: string;
}

/** FailedCreatePodSandBox events that name IP exhaustion, newest first. */
export function ipAllocationFailures(events: Array<EventLike & { count?: number }>): IpFailure[] {
  return events
    .filter(e => e.reason === 'FailedCreatePodSandBox' && IP_EXHAUSTED.test(e.message ?? ''))
    .map(e => ({
      namespace: e.involvedObject?.namespace ?? '',
      pod: e.involvedObject?.name ?? '',
      message: e.message ?? '',
      count: e.count ?? 1,
      last: e.lastTimestamp ?? e.eventTime ?? e.creationTimestamp,
    }))
    .sort((a, b) => (b.last ?? '').localeCompare(a.last ?? ''));
}

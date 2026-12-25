/**
 * The complete port chain of one Pod, with each hop labelled by its evidence:
 *
 *   external address (LoadBalancer / externalIPs) ─┐
 *   node:NodePort ─────────────────────────────────┼─► Service clusterIP:port ─► targetPort
 *                                                  ┘      ─► container port (declared?)
 *
 * - declared:   the container spec lists the port (says nothing about a listening process),
 *   configured: a Service port whose targetPort resolves to this Pod,
 *   verified:   the Pod is an endpoint of that Service in its EndpointSlices (and whether ready),
 *   observed:   traffic actually flowing. The toolkit reads no flow telemetry, so it is never set.
 */
import { resolveTargetPort, selectedPods, ServiceIndex } from './services';
import { EndpointSlice, Pod, Service, ServicePort } from './types';

export type EndpointState =
  | 'ready'
  | 'serving'
  | 'terminating'
  | 'not-ready'
  | 'no-port'
  | 'absent';

export const ENDPOINT_TEXT: Record<EndpointState, string> = {
  ready: 'Ready endpoint',
  serving: 'Serving (terminating)',
  terminating: 'Terminating',
  'not-ready': 'Endpoint not ready',
  'no-port': 'Endpoint without this port',
  absent: 'Not in EndpointSlices',
};

export interface PortHop {
  service: Service;
  type: string;
  clusterIP?: string;
  servicePort: ServicePort;
  /** targetPort as written (number or name). */
  targetPort: string;
  /** Container port the targetPort resolves to on this Pod; null when a named port is missing. */
  containerPort: number | null;
  container?: string;
  /** The container spec declares that port. */
  declared: boolean;
  nodePort?: number;
  /** status.loadBalancer.ingress and spec.externalIPs. */
  external: string[];
  /** LoadBalancer requested but no address assigned yet. */
  lbPending: boolean;
  endpoint: EndpointState;
  externalTrafficPolicy?: string;
}

export interface DeclaredPort {
  container: string;
  name?: string;
  port: number;
  protocol: string;
  hostPort?: number;
  /** Service ports that reach it. */
  hops: PortHop[];
}

export interface PortChain {
  declared: DeclaredPort[];
  /** Service ports that reach this Pod on a port no container declares, or a missing name. */
  undeclared: PortHop[];
  hops: PortHop[];
  /** Flow telemetry: not read by this toolkit. */
  observed: null;
}

const TCP = 'TCP';

const isPod = (pod: Pod) => (e: NonNullable<EndpointSlice['endpoints']>[number]) =>
  e.targetRef?.kind === 'Pod' && e.targetRef.name === pod.metadata.name;

/**
 * This Pod's endpoint for one Service port. EndpointSlice ports carry the Service port name, and
 * a Pod whose named targetPort cannot be resolved is listed in a slice without that port: it
 * then receives no traffic on it, so there is no fallback to other slices.
 */
function endpointState(slices: EndpointSlice[], pod: Pod, sp: ServicePort): EndpointState {
  const mine = slices.filter(es =>
    (es.ports ?? []).some(
      p => (p.name ?? '') === (sp.name ?? '') && (p.protocol ?? TCP) === (sp.protocol ?? TCP)
    )
  );
  const eps = mine.flatMap(es => (es.endpoints ?? []).filter(isPod(pod)));
  if (!eps.length)
    return slices.some(es => (es.endpoints ?? []).some(isPod(pod))) ? 'no-port' : 'absent';
  if (eps.some(e => e.conditions?.ready !== false)) return 'ready';
  if (eps.some(e => e.conditions?.serving)) return 'serving';
  if (eps.some(e => e.conditions?.terminating)) return 'terminating';
  return 'not-ready';
}

function externalOf(svc: Service): string[] {
  const lb = (svc.status?.loadBalancer?.ingress ?? []).map(i => i.ip ?? i.hostname ?? '');
  return [...lb, ...(svc.spec?.externalIPs ?? [])].filter(Boolean);
}

export function portChain(pod: Pod, services: Service[] | null, idx: ServiceIndex): PortChain {
  const ns = pod.metadata.namespace ?? '';
  const selecting = (services ?? []).filter(
    s =>
      s.metadata.namespace === ns &&
      selectedPods(s, idx).some(p => p.metadata.name === pod.metadata.name)
  );
  const hops: PortHop[] = selecting.flatMap(svc => {
    const slices = idx.slicesByService.get(`${ns}/${svc.metadata.name}`) ?? [];
    const type = svc.spec?.type ?? 'ClusterIP';
    const external = externalOf(svc);
    return (svc.spec?.ports ?? []).map(sp => {
      const r = resolveTargetPort(sp, pod);
      return {
        service: svc,
        type,
        clusterIP: svc.spec?.clusterIP,
        servicePort: sp,
        targetPort: String(sp.targetPort ?? sp.port),
        containerPort: r.port,
        container: r.container,
        declared: r.declared,
        nodePort: sp.nodePort,
        external,
        lbPending: type === 'LoadBalancer' && !external.length,
        endpoint: endpointState(slices, pod, sp),
        externalTrafficPolicy: svc.spec?.externalTrafficPolicy,
      };
    });
  });
  const containers = [...(pod.spec.initContainers ?? []), ...pod.spec.containers];
  const declared: DeclaredPort[] = containers.flatMap(c =>
    (c.ports ?? []).map(p => {
      const protocol = p.protocol ?? TCP;
      return {
        container: c.name,
        name: p.name,
        port: p.containerPort,
        protocol,
        hostPort: p.hostPort,
        hops: hops.filter(
          h =>
            h.declared &&
            h.container === c.name &&
            h.containerPort === p.containerPort &&
            (h.servicePort.protocol ?? TCP) === protocol
        ),
      };
    })
  );
  return { declared, undeclared: hops.filter(h => !h.declared), hops, observed: null };
}

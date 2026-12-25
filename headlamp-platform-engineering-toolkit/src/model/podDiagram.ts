/**
 * The Pod architecture diagram as data. Anchors name what a connector can attach to (a Service
 * port, a container port socket, a container, a role group, the Pod, a volume, an outgoing
 * target). Every connector lists its anchors most specific first, so it still lands somewhere
 * sensible when a card is collapsed or filtered out. Connectors keep their evidence:
 * Service → container connectors are configuration plus EndpointSlice state, outgoing ones are
 * inferred from env values or NetworkPolicy rules. None of them is observed traffic.
 */
import { Severity } from './findings';
import { ContainerRole, ContainerView, PodView } from './podArch';
import { ENDPOINT_TEXT, PortChain, PortHop } from './podPorts';
import { IncomingPath, OutgoingTarget } from './podTraffic';
import { VolumeRow } from './podVolumes';
import { ServicePort } from './types';

const TCP = 'TCP';

export const anchorOf = {
  pod: 'pod',
  /** The node, for hostPort / hostNetwork exposure. */
  host: 'host',
  group: (role: ContainerRole) => `g:${role}`,
  container: (name: string) => `c:${name}`,
  socket: (container: string, port: number, protocol: string) =>
    `cp:${container}:${port}/${protocol}`,
  service: (name: string) => `svc:${name}`,
  servicePort: (service: string, p: ServicePort) =>
    `sp:${service}:${p.name ?? ''}:${p.port}/${p.protocol ?? TCP}`,
  volume: (name: string) => `v:${name}`,
  target: (i: number) => `o:${i}`,
};

export type ConnectorKind = 'in' | 'out' | 'mount';
export type ConnectorTone = 'ok' | 'warning' | 'error' | 'inferred' | 'policy' | 'rw' | 'ro';

export interface Connector {
  id: string;
  kind: ConnectorKind;
  /** Anchor candidates, most specific first: the first one on screen is used. */
  from: string[];
  to: string[];
  tone: ConnectorTone;
  dashed: boolean;
  /** Focusing an anchor with one of these keys highlights the connector. */
  keys: string[];
  title: string;
  /** Mount of the projected service-account token volume Kubernetes adds. */
  system?: boolean;
}

type HopTone = 'ok' | 'warning' | 'error';

export interface ServicePortRow {
  anchor: string;
  hop: PortHop;
  tone: HopTone;
  /** ":80 → http (8080)". */
  text: string;
  /** Endpoint state or the configuration problem. */
  state: string;
}

export interface ServiceEntry {
  name: string;
  anchor: string;
  path: IncomingPath;
  ports: ServicePortRow[];
}

export interface Socket {
  anchor: string;
  name?: string;
  port: number;
  protocol: string;
  hostPort?: number;
  /** Service ports that reach this container port. */
  from: Array<{ service: string; port: number; tone: HopTone }>;
}

export type VolumeAccess = 'RO' | 'RW' | 'mixed' | 'unmounted';

export interface VolumeEntry {
  anchor: string;
  row: VolumeRow;
  containers: string[];
  /** Mounted by more than one container (data shared inside the Pod). */
  shared: boolean;
  access: VolumeAccess;
}

export interface TargetEntry {
  anchor: string;
  target: OutgoingTarget;
}

export interface PodDiagram {
  services: ServiceEntry[];
  sockets: Map<string, Socket[]>;
  targets: TargetEntry[];
  volumes: VolumeEntry[];
  connectors: Connector[];
}

/** How a Service port reaches the Pod; problems first, then the observed endpoint state. */
export function hopTone(h: PortHop): { tone: HopTone; dashed: boolean; state: string } {
  if (h.containerPort === null)
    return {
      tone: 'error',
      dashed: true,
      state: `targetPort "${h.targetPort}" matches no container port`,
    };
  if (h.endpoint === 'no-port')
    return { tone: 'error', dashed: true, state: ENDPOINT_TEXT['no-port'] };
  if (!h.declared)
    return {
      tone: 'warning',
      dashed: true,
      state: `port ${h.containerPort} is not declared by any container`,
    };
  if (h.endpoint === 'ready') return { tone: 'ok', dashed: false, state: ENDPOINT_TEXT.ready };
  return { tone: 'warning', dashed: h.endpoint === 'absent', state: ENDPOINT_TEXT[h.endpoint] };
}

function hopText(h: PortHop): string {
  const proto = (h.servicePort.protocol ?? TCP) === TCP ? '' : `/${h.servicePort.protocol}`;
  const resolved =
    h.containerPort !== null && String(h.containerPort) !== h.targetPort
      ? ` (${h.containerPort})`
      : '';
  return `:${h.servicePort.port}${proto} → ${h.targetPort}${resolved}`;
}

/** Fallback chain for a container: its card, its role group, the Pod. */
function containerAnchors(c: string, roles: Map<string, ContainerRole>): string[] {
  const role = roles.get(c);
  return [anchorOf.container(c), ...(role ? [anchorOf.group(role)] : []), anchorOf.pod];
}

function incomingConnectors(
  services: ServiceEntry[],
  roles: Map<string, ContainerRole>
): Connector[] {
  return services.flatMap(s =>
    s.ports.map(row => {
      const h = row.hop;
      const t = hopTone(h);
      const reaches = h.declared && h.container !== undefined && h.containerPort !== null;
      const to = reaches
        ? [
            anchorOf.socket(h.container ?? '', h.containerPort ?? 0, h.servicePort.protocol ?? TCP),
            ...containerAnchors(h.container ?? '', roles),
          ]
        : [anchorOf.pod];
      const target = reaches ? `${h.container}:${h.containerPort}` : 'the Pod';
      return {
        id: `in:${row.anchor}`,
        kind: 'in' as const,
        from: [row.anchor, s.anchor],
        to,
        tone: t.tone,
        dashed: t.dashed,
        keys: [
          s.anchor,
          row.anchor,
          ...(reaches ? [to[0], anchorOf.container(h.container ?? '')] : []),
        ],
        title: `Service ${s.name} ${hopText(h)} → ${target}: ${t.state}`,
      };
    })
  );
}

/** hostPort (or every port under hostNetwork) exposes a container port on the node directly. */
function hostConnectors(
  view: PodView,
  sockets: Map<string, Socket[]>,
  roles: Map<string, ContainerRole>
): Connector[] {
  const everyPort = !!view.pod.spec.hostNetwork;
  return [...sockets.entries()].flatMap(([container, list]) =>
    list
      .filter(s => everyPort || s.hostPort)
      .map(s => ({
        id: `host:${s.anchor}`,
        kind: 'in' as const,
        from: [anchorOf.host],
        to: [s.anchor, ...containerAnchors(container, roles)],
        tone: 'ok' as const,
        dashed: false,
        keys: [anchorOf.host, s.anchor, anchorOf.container(container)],
        title: `Node ${view.node ?? ''}:${s.hostPort ?? s.port} → ${container}:${s.port} (${
          everyPort ? 'hostNetwork' : 'hostPort'
        }, bypasses Services)`,
      }))
  );
}

function outgoingConnectors(
  targets: TargetEntry[],
  roles: Map<string, ContainerRole>
): Connector[] {
  return targets.map(({ anchor, target }) => {
    const policy = target.evidence === 'policy';
    const from =
      !policy && target.container ? containerAnchors(target.container, roles) : [anchorOf.pod];
    return {
      id: `out:${anchor}`,
      kind: 'out' as const,
      from,
      to: [anchor],
      tone: policy ? 'policy' : 'inferred',
      dashed: true,
      keys: [anchor, policy ? anchorOf.pod : from[0]],
      title: policy
        ? `Egress allowed to ${target.name}${target.port ? ` (${target.port})` : ''} ${
            target.detail
          }: a policy rule, not observed traffic`
        : `${target.container} may connect to ${target.name}${
            target.port ? `:${target.port}` : ''
          }: inferred from ${target.detail}`,
    };
  });
}

function mountConnectors(volumes: VolumeEntry[], roles: Map<string, ContainerRole>): Connector[] {
  return volumes.flatMap(v =>
    v.containers.map(c => {
      const mounts = v.row.mounts.filter(m => m.container === c);
      const rw = mounts.some(m => m.access === 'RW');
      return {
        id: `mount:${v.row.name}:${c}`,
        kind: 'mount' as const,
        from: containerAnchors(c, roles),
        to: [v.anchor],
        tone: rw ? 'rw' : 'ro',
        dashed: !rw,
        keys: [anchorOf.container(c), v.anchor],
        title: `${c} mounts ${v.row.name} at ${mounts.map(m => m.path).join(', ')} (${
          rw ? 'read-write' : 'read-only'
        })`,
        system: v.row.system,
      };
    })
  );
}

function accessOf(row: VolumeRow): VolumeAccess {
  if (!row.mounts.length) return 'unmounted';
  const rw = row.mounts.some(m => m.access === 'RW');
  const ro = row.mounts.some(m => m.access === 'RO');
  if (rw && ro) return 'mixed';
  return rw ? 'RW' : 'RO';
}

export function podDiagram(input: {
  view: PodView;
  chain: PortChain;
  incoming: IncomingPath[];
  outgoing: OutgoingTarget[];
  volumes: VolumeRow[];
}): PodDiagram {
  const roles = new Map(input.view.containers.map(c => [c.name, c.role]));
  const services: ServiceEntry[] = input.incoming.map(path => {
    const name = path.service.metadata.name;
    return {
      name,
      anchor: anchorOf.service(name),
      path,
      ports: input.chain.hops
        .filter(h => h.service.metadata.name === name)
        .map(hop => ({
          anchor: anchorOf.servicePort(name, hop.servicePort),
          hop,
          tone: hopTone(hop).tone,
          text: hopText(hop),
          state: hopTone(hop).state,
        })),
    };
  });
  const sockets = new Map(
    input.view.containers.map(c => [
      c.name,
      c.ports.map(p => ({
        anchor: anchorOf.socket(c.name, p.port, p.protocol),
        name: p.name,
        port: p.port,
        protocol: p.protocol,
        hostPort: p.hostPort,
        from: input.chain.hops
          .filter(
            h =>
              h.declared &&
              h.container === c.name &&
              h.containerPort === p.port &&
              (h.servicePort.protocol ?? TCP) === p.protocol
          )
          .map(h => ({
            service: h.service.metadata.name,
            port: h.servicePort.port,
            tone: hopTone(h).tone,
          })),
      })),
    ])
  );
  const targets = input.outgoing.map((target, i) => ({ anchor: anchorOf.target(i), target }));
  const volumes: VolumeEntry[] = input.volumes.map(row => {
    const containers = [...new Set(row.mounts.map(m => m.container))];
    return {
      anchor: anchorOf.volume(row.name),
      row,
      containers,
      shared: containers.length > 1,
      access: accessOf(row),
    };
  });
  return {
    services,
    sockets,
    targets,
    volumes,
    connectors: [
      ...incomingConnectors(services, roles),
      ...hostConnectors(input.view, sockets, roles),
      ...outgoingConnectors(targets, roles),
      ...mountConnectors(volumes, roles),
    ],
  };
}

/** Connectors and anchors related to a focused anchor (hover / selection). */
export function relatedTo(
  connectors: Connector[],
  focus: string | null
): { connectors: Set<string>; anchors: Set<string> } | null {
  if (!focus) return null;
  const hit = connectors.filter(c => c.keys.includes(focus));
  return {
    connectors: new Set(hit.map(c => c.id)),
    anchors: new Set([focus, ...hit.flatMap(c => [...c.keys, ...c.from, ...c.to])]),
  };
}

export interface Stage {
  role: ContainerRole;
  total: number;
  /** Containers per severity of their current state. */
  counts: Record<Severity, number>;
  restarts: number;
}

const STAGE_ORDER: ContainerRole[] = ['init', 'sidecar', 'app', 'ephemeral'];

/** Startup order of the Pod: init containers, then native sidecars, then the app (and debug). */
export function stagesOf(containers: ContainerView[]): Stage[] {
  return STAGE_ORDER.map(role => {
    const list = containers.filter(c => c.role === role);
    const counts: Record<Severity, number> = { ok: 0, info: 0, warning: 0, error: 0 };
    list.forEach(c => {
      counts[c.stateSeverity] += 1;
    });
    return {
      role,
      total: list.length,
      counts,
      restarts: list.reduce((n, c) => n + c.restarts, 0),
    };
  }).filter(s => s.total > 0);
}

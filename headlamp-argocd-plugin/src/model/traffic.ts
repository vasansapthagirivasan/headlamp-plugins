/**
 * The "Traffic" view of an application: Ingress → Service → workload → pods, left to right,
 * with what each workload uses, why it is unhealthy, and the objects that carry no traffic
 * counted aside. Built from the resource tree and the live objects; laid out here too, so the
 * view only draws. Pure: no Headlamp imports.
 */
import { podSpecOf } from './destination';
import { appChecks, appProblems, Problem } from './display';
import { below, RelatedObject, relatedObjects, trackedOwner, WORKLOAD_KINDS } from './lanes';
import { LiveObjects, nodeId, Tree, TreeNode } from './tree';
import { KubeJson } from './types';
import { CATEGORIES, Category, categoryOf, ingressBackends, NetEdge } from './view';

export interface TrafficWorkload {
  node: TreeNode;
  /** Pods below the workload, problem pods first. */
  pods: TreeNode[];
  /** Pods of the newest ReplicaSet while older ones still run (a rollout); else empty. */
  newPods: Set<string>;
  revision?: string;
  images: string[];
  uses: RelatedObject[];
  problems: Problem[];
  /** A Service sends it traffic. */
  exposed: boolean;
}

export interface TrafficService {
  node: TreeNode;
  type: string;
  ports: string;
  /** Workloads it sends traffic to. */
  targets: string[];
  ready: number;
  total: number;
  /** No selector: endpoints are managed elsewhere. */
  external: boolean;
}

export interface TrafficRoute {
  host: string;
  path: string;
  service: string;
}

export interface TrafficIngress {
  node: TreeNode;
  routes: TrafficRoute[];
  /** Service node ids it sends traffic to (those in the app). */
  services: string[];
}

export interface TrafficModel {
  ingresses: TrafficIngress[];
  services: TrafficService[];
  workloads: TrafficWorkload[];
  /** Objects that carry no traffic, by category (config, access, policy, …). */
  side: Array<{ category: Category; nodes: TreeNode[] }>;
  /** Ids of side objects a workload uses (the rest are unused). */
  usedIds: Set<string>;
  checks: Problem[];
}

type Spec = {
  spec?: {
    type?: string;
    selector?: Record<string, string>;
    ports?: Array<{ port?: number; targetPort?: number | string; nodePort?: number }>;
    rules?: Array<{
      host?: string;
      http?: { paths?: Array<{ path?: string; backend?: { service?: { name?: string } } }> };
    }>;
    defaultBackend?: { service?: { name?: string } };
  };
};

const REVISION = 'deployment.kubernetes.io/revision';
const HEALTH_RANK: Record<string, number> = { Degraded: 0, Missing: 1, Progressing: 2, Unknown: 3 };
const rank = (n: TreeNode) => HEALTH_RANK[n.health || ''] ?? 9;

function podReady(n: TreeNode): boolean {
  const cs = n.pod?.status?.containerStatuses || [];
  return cs.length > 0 && cs.every(c => c.ready);
}

function servicePorts(s: Spec['spec']): string {
  return (s?.ports || [])
    .map(p => {
      const target =
        p.targetPort !== undefined && `${p.targetPort}` !== `${p.port}` ? `→${p.targetPort}` : '';
      return `${p.port}${target}${p.nodePort ? ` (node ${p.nodePort})` : ''}`;
    })
    .join(', ');
}

function routesOf(ingress: KubeJson): TrafficRoute[] {
  const spec = (ingress as Spec).spec;
  const out: TrafficRoute[] = [];
  if (spec?.defaultBackend?.service?.name)
    out.push({ host: '*', path: '(default)', service: spec.defaultBackend.service.name });
  for (const r of spec?.rules || [])
    for (const p of r.http?.paths || [])
      if (p.backend?.service?.name)
        out.push({ host: r.host || '*', path: p.path || '/', service: p.backend.service.name });
  return out;
}

export function trafficModel(
  full: Tree,
  live: LiveObjects | null | undefined,
  links: NetEdge[],
  now = Date.now()
): TrafficModel {
  const tracked = [...full.nodes.values()].filter(n => n.tracked && n.id !== full.root);
  const problems = appProblems(full, now);
  const used = new Set<string>();

  // Services and what they send traffic to.
  const services: TrafficService[] = tracked
    .filter(n => n.kind === 'Service')
    .map(n => {
      const spec = (n.live as Spec | undefined)?.spec;
      const podTargets = links.filter(l => l.from === n.id).map(l => full.nodes.get(l.to));
      const pods = podTargets.filter((p): p is TreeNode => p?.kind === 'Pod');
      const targets = [
        ...new Set(
          podTargets
            .map(p => (p ? trackedOwner(full, p.id)?.id : undefined))
            .filter((id): id is string => !!id)
        ),
      ];
      used.add(n.id);
      return {
        node: n,
        type: spec?.type || 'ClusterIP',
        ports: servicePorts(spec),
        targets,
        ready: pods.filter(podReady).length,
        total: pods.length,
        external: !Object.keys(spec?.selector || {}).length,
      };
    });
  const exposed = new Set(services.flatMap(s => s.targets));

  const ingresses: TrafficIngress[] = tracked
    .filter(n => n.kind === 'Ingress')
    .map(n => {
      used.add(n.id);
      const routes = n.live ? routesOf(n.live) : [];
      const ids = (n.live ? ingressBackends(n.live) : [])
        .map(name => nodeId('Service', name, n.namespace, ''))
        .filter(id => full.nodes.has(id));
      return { node: n, routes, services: [...new Set(ids)] };
    });

  const workloads: TrafficWorkload[] = tracked
    .filter(n => WORKLOAD_KINDS.has(n.kind) || n.kind === 'Application')
    .map(n => {
      used.add(n.id);
      const kids = below(full, n.id).map(id => full.nodes.get(id)!);
      const pods = kids
        .filter(k => k.kind === 'Pod')
        .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
      // A rollout: more than one ReplicaSet still has pods; the newest revision is "new".
      const sets = kids.filter(k => k.kind === 'ReplicaSet' && k.children.length);
      let newPods = new Set<string>();
      if (sets.length > 1) {
        const rev = (k: TreeNode) => Number(k.live?.metadata.annotations?.[REVISION] || 0);
        const newest = sets.reduce((a, b) => (rev(b) > rev(a) ? b : a));
        newPods = new Set(newest.children);
      }
      const spec = n.live ? podSpecOf(n.live) : undefined;
      const images = ((spec?.containers || []) as Array<{ image?: string }>)
        .map(c => c.image || '')
        .filter(Boolean);
      return {
        node: n,
        pods,
        newPods,
        revision: n.live?.metadata.annotations?.[REVISION],
        images,
        uses: relatedObjects(full, links, n.id).filter(r => r.relation === 'uses'),
        problems: problems.filter(p => p.node.id === n.id || p.owner?.id === n.id),
        exposed: exposed.has(n.id),
      };
    });
  workloads.forEach(w => w.uses.forEach(u => used.add(u.id)));

  const side = CATEGORIES.map(category => ({
    category,
    nodes: tracked.filter(
      n =>
        !used.has(n.id) &&
        categoryOf(n.kind) === category &&
        n.kind !== 'Service' &&
        n.kind !== 'Ingress'
    ),
  })).filter(g => g.nodes.length);
  // Config and the like used by a workload count too, under their category.
  for (const n of tracked) {
    if (
      !used.has(n.id) ||
      WORKLOAD_KINDS.has(n.kind) ||
      ['Service', 'Ingress', 'Application'].includes(n.kind)
    )
      continue;
    const cat = categoryOf(n.kind);
    const g = side.find(x => x.category === cat);
    if (g) g.nodes.push(n);
    else side.push({ category: cat, nodes: [n] });
  }
  side.sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category));

  const usedIds = new Set(workloads.flatMap(w => w.uses.map(u => u.id)));
  return {
    ingresses,
    services,
    workloads,
    side,
    usedIds,
    checks: appChecks(full, live, links, now),
  };
}

// ----- Layout -----

export const TRAFFIC = {
  ingress: 230,
  service: 240,
  workload: 400,
  pods: 320,
  side: 230,
  gap: 72,
  rowGap: 14,
  top: 30,
};

/** How a workload's pods are drawn, by how many there are. */
export type PodMode = 'list' | 'grid' | 'summary';

export function podMode(count: number): PodMode {
  if (count <= 6) return 'list';
  if (count <= 300) return 'grid';
  return 'summary';
}

/** Grid squares per row in the pods box. */
export const GRID_COLS = 21;

export function podsBoxHeight(w: TrafficWorkload): number {
  const n = w.pods.length;
  if (n === 0) return 0;
  const mode = podMode(n);
  const problemLines = Math.min(3, w.pods.filter(p => p.health && p.health !== 'Healthy').length);
  if (mode === 'list') return 16 + n * 24;
  const grid = mode === 'grid' ? Math.ceil(n / GRID_COLS) * 13 + 6 : 0;
  return 16 + 8 + 20 + grid + problemLines * 17 + 20;
}

export function workloadHeight(w: TrafficWorkload, usage: boolean): number {
  return (
    52 +
    (w.images.length ? 17 : 0) +
    (w.problems.length ? 19 : 0) +
    (usage && w.pods.length ? 19 : 0) +
    (w.uses.length ? 26 : 0)
  );
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TrafficLayout {
  columns: Array<{ x: number; label: string }>;
  ingress: Map<string, Box>;
  service: Map<string, Box>;
  workload: Map<string, Box>;
  pods: Map<string, Box>;
  side: Box;
  width: number;
  height: number;
}

const SERVICE_H = 64;

function ingressHeight(i: TrafficIngress): number {
  const oneHost = new Set(i.routes.map(r => r.host)).size === 1 && i.routes[0]?.host !== '*';
  return (
    50 + (oneHost ? 17 : 0) + Math.min(4, i.routes.length) * 17 + (i.routes.length > 4 ? 17 : 0)
  );
}

/** Puts boxes at their wanted centres, top to bottom, without overlapping. */
function settle(items: Array<{ id: string; want: number; h: number }>, top: number, gap: number) {
  const out = new Map<string, { y: number; h: number }>();
  let next = top;
  for (const it of [...items].sort((a, b) => a.want - b.want)) {
    const y = Math.max(next, it.want - it.h / 2);
    out.set(it.id, { y, h: it.h });
    next = y + it.h + gap;
  }
  return out;
}

/**
 * Workloads stacked in the order traffic reaches them (by Ingress, then Service, then the
 * unexposed ones), each with its pods beside it; Services and Ingresses centred on what they
 * serve. Columns without anything are left out.
 */
export function layoutTraffic(m: TrafficModel, usage: boolean): TrafficLayout {
  const T = TRAFFIC;
  const order: string[] = [];
  const push = (id: string) => !order.includes(id) && order.push(id);
  const svcById = new Map(m.services.map(s => [s.node.id, s]));
  for (const i of m.ingresses) for (const s of i.services) svcById.get(s)?.targets.forEach(push);
  for (const s of m.services) s.targets.forEach(push);
  for (const w of m.workloads) push(w.node.id);
  const wById = new Map(m.workloads.map(w => [w.node.id, w]));

  const hasIngress = m.ingresses.length > 0;
  const hasServices = m.services.length > 0;
  const columns: Array<{ x: number; label: string }> = [];
  let x = 0;
  const colX = (label: string, width: number) => {
    columns.push({ x, label });
    const at = x;
    x += width + T.gap;
    return at;
  };
  const xi = hasIngress ? colX('Ingress', T.ingress) : 0;
  const xs = hasServices ? colX('Services', T.service) : 0;
  const xw = colX('Workloads', T.workload);
  const xp = colX('Pods', T.pods);
  const xside = x;

  const workload = new Map<string, Box>();
  const pods = new Map<string, Box>();
  let y = T.top;
  for (const id of order) {
    const w = wById.get(id)!;
    const hw = workloadHeight(w, usage);
    const hp = podsBoxHeight(w);
    workload.set(id, { x: xw, y, w: T.workload, h: hw });
    if (hp) pods.set(id, { x: xp, y, w: T.pods, h: hp });
    y += Math.max(hw, hp) + T.rowGap;
  }
  const centre = (b?: Box) => (b ? b.y + b.h / 2 : y);

  const service = new Map<string, Box>();
  const svcPlaced = settle(
    m.services.map(s => {
      const cs = s.targets.map(t => centre(workload.get(t)));
      return {
        id: s.node.id,
        want: cs.length ? cs.reduce((a, b) => a + b, 0) / cs.length : y + SERVICE_H,
        h: SERVICE_H,
      };
    }),
    T.top,
    T.rowGap
  );
  for (const [id, p] of svcPlaced) service.set(id, { x: xs, y: p.y, w: T.service, h: p.h });

  const ingress = new Map<string, Box>();
  const ingPlaced = settle(
    m.ingresses.map(i => {
      const cs = i.services.map(s => centre(service.get(s)));
      return {
        id: i.node.id,
        want: cs.length ? cs.reduce((a, b) => a + b, 0) / cs.length : T.top,
        h: ingressHeight(i),
      };
    }),
    T.top,
    T.rowGap
  );
  for (const [id, p] of ingPlaced) ingress.set(id, { x: xi, y: p.y, w: T.ingress, h: p.h });

  const bottoms = [
    ...workload.values(),
    ...pods.values(),
    ...service.values(),
    ...ingress.values(),
  ].map(b => b.y + b.h);
  const sideH =
    40 + m.side.length * 30 + (m.checks.length ? 30 + Math.min(4, m.checks.length) * 18 : 0);
  const side = { x: xside, y: T.top, w: T.side, h: sideH };
  return {
    columns: [...columns, { x: xside, label: 'Not in traffic' }],
    ingress,
    service,
    workload,
    pods,
    side,
    width: xside + T.side,
    height: Math.max(T.top + sideH, ...bottoms) + 8,
  };
}

/**
 * Only what has problems: unhealthy workloads, the Services and Ingresses leading to them, and
 * the checks; the rest of the side panel is dropped.
 */
export function problemsOnlyTraffic(m: TrafficModel): TrafficModel {
  const bad = (w: TrafficWorkload) =>
    w.problems.length > 0 || (!!w.node.health && w.node.health !== 'Healthy');
  const workloads = m.workloads.filter(bad);
  const keep = new Set(workloads.map(w => w.node.id));
  const services = m.services
    .filter(s => s.targets.some(t => keep.has(t)) || m.checks.some(c => c.node.id === s.node.id))
    .map(s => ({ ...s, targets: s.targets.filter(t => keep.has(t)) }));
  const svcIds = new Set(services.map(s => s.node.id));
  const ingresses = m.ingresses
    .filter(i => i.services.some(s => svcIds.has(s)) || m.checks.some(c => c.node.id === i.node.id))
    .map(i => ({ ...i, services: i.services.filter(s => svcIds.has(s)) }));
  return { ...m, workloads, services, ingresses, side: [] };
}

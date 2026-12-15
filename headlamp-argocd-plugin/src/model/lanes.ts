/**
 * Lane layout of the resource tree: the workload flow (Application → workloads → ReplicaSets →
 * pods) on the left, then one rail of supporting objects (networking, storage, config, access,
 * policy): a compact section per category that shows its count and opens to one row per object.
 * And the objects related to a selected one (what a workload uses and what exposes it), to
 * highlight them across the view.
 * Pure: no Headlamp imports.
 */
import { podSpecOf, referencedNames } from './destination';
import { Layout, layoutTree, nodeId, Placed, Tree, TreeNode } from './tree';
import { CATEGORIES, Category, categoryOf, NetEdge } from './view';

export interface Lane {
  x: number;
  label: string;
  /** Objects in the column; undefined for the application's own column. */
  count?: number;
  /** The rail of supporting objects rather than a level of the workload flow. */
  side: boolean;
}

/** Sizes of the supporting-objects rail: section header, object row, padding, gaps. */
export const RAIL = { w: 300, head: 52, row: 40, pad: 4, gap: 10, indent: 14 };

export interface RailRow {
  node: TreeNode;
  y: number;
  /** 0 for an object of the app, 1 for what it owns, and so on. */
  level: number;
}

export interface RailSection {
  category: Category;
  /** The group standing for the folded category; undefined when the category is open. */
  group?: TreeNode;
  /** The category's objects, whether folded or open. */
  members: TreeNode[];
  y: number;
  height: number;
  /** Open categories: one row per object and per object it owns. */
  rows: RailRow[];
}

/** Where a node is drawn, to attach traffic lines to it. */
export interface Slot {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LaneLayout extends Layout {
  lanes: Lane[];
  /** Room above the cards for the lane headers. */
  top: number;
  rail: { x: number; sections: RailSection[] } | null;
  /** Every node on screen: flow cards, folded sections and rows. */
  slots: Map<string, Slot>;
}

const HEADER = 30;
/** Room right of the rail for a line between two of its rows (Ingress → Service). */
const LOOP = 44;

const categoryOfNode = (n: TreeNode): Category =>
  n.kind === 'Group' ? (n.category as Category) : categoryOf(n.kind);

const PLURAL: Record<string, string> = {
  Application: 'Applications',
  Deployment: 'Deployments',
  StatefulSet: 'StatefulSets',
  DaemonSet: 'DaemonSets',
  ReplicaSet: 'ReplicaSets',
  Job: 'Jobs',
  CronJob: 'CronJobs',
  Pod: 'Pods',
  Rollout: 'Rollouts',
};

function columnLabel(nodes: TreeNode[], depth: number): string {
  if (depth === 0) return 'Application';
  const kinds = [...new Set(nodes.map(n => (n.kind === 'Group' ? 'Workloads' : n.kind)))];
  if (kinds.length > 2) return 'Workloads';
  return kinds.map(k => PLURAL[k] || `${k}s`).join(' and ');
}

export function layoutLanes(
  view: Tree,
  visible: Set<string> | null,
  size: { w: number; h: number; colGap: number; rowGap: number },
  heightOf: (n: TreeNode) => number
): LaneLayout {
  const root = view.nodes.get(view.root)!;
  const shown = (id: string) => !visible || visible.has(id);
  const main = root.children.filter(id => categoryOfNode(view.nodes.get(id)!) === 'workloads');
  const side = root.children.filter(id => !main.includes(id) && shown(id));

  // The workload flow, laid out as a tree.
  const mainTree: Tree = {
    root: view.root,
    nodes: new Map(view.nodes).set(view.root, { ...root, children: main }),
  };
  const flow = layoutTree(mainTree, visible, size, heightOf, true);
  const placed: Placed[] = flow.placed.map(p => ({ ...p, y: p.y + HEADER }));
  const byDepth = new Map<number, TreeNode[]>();
  for (const p of placed) byDepth.set(p.node.depth, [...(byDepth.get(p.node.depth) || []), p.node]);
  const depths = [...byDepth.keys()].sort((a, b) => a - b);
  const col = (i: number) => i * (size.w + size.colGap);
  const lanes: Lane[] = depths.map(d => ({
    x: col(d),
    label: columnLabel(byDepth.get(d)!, d),
    count: d === 0 ? undefined : byDepth.get(d)!.length,
    side: false,
  }));
  const byId = new Map(placed.map(p => [p.node.id, p]));
  const edges = flow.edges.map(e => ({
    from: byId.get(e.from.node.id)!,
    to: byId.get(e.to.node.id)!,
  }));
  const slots = new Map<string, Slot>(
    placed.map(p => [p.node.id, { x: p.x, y: p.y, w: size.w, h: size.h }])
  );

  // The supporting objects: one rail, a section per category, an open one listing its objects.
  const railX = col((depths[depths.length - 1] ?? 0) + 1);
  const sections: RailSection[] = [];
  let y = HEADER;
  for (const category of CATEGORIES) {
    if (category === 'workloads') continue;
    const items = side.map(id => view.nodes.get(id)!).filter(n => categoryOfNode(n) === category);
    if (!items.length) continue;
    const group = items.find(n => n.kind === 'Group');
    const top = y;
    const rows: RailRow[] = [];
    const add = (n: TreeNode, level: number) => {
      rows.push({ node: n, level, y: top + RAIL.head + rows.length * RAIL.row });
      for (const c of n.children) if (shown(c)) add(view.nodes.get(c)!, level + 1);
    };
    if (!group) items.forEach(n => add(n, 0));
    const height = RAIL.head + (rows.length ? rows.length * RAIL.row + RAIL.pad : 0);
    sections.push({ category, group, members: group?.members || items, y: top, height, rows });
    if (group) slots.set(group.id, { x: railX, y: top, w: RAIL.w, h: RAIL.head });
    for (const r of rows) slots.set(r.node.id, { x: railX, y: r.y, w: RAIL.w, h: RAIL.row });
    y += height + RAIL.gap;
  }
  if (sections.length) {
    lanes.push({
      x: railX,
      label: 'Supporting objects',
      count: sections.reduce((n, s) => n + s.members.length, 0),
      side: true,
    });
  }
  const flowWidth = depths.length * size.w + Math.max(depths.length - 1, 0) * size.colGap;
  return {
    placed,
    edges,
    lanes,
    top: HEADER,
    rail: sections.length ? { x: railX, sections } : null,
    slots,
    width: sections.length ? railX + RAIL.w + LOOP : flowWidth,
    height: Math.max(flow.height + HEADER, sections.length ? y - RAIL.gap : 0),
  };
}

/** The node standing for an object in the view: itself, or the collapsed group holding it. */
function inView(view: Tree, id: string): string | undefined {
  if (view.nodes.has(id)) return id;
  for (const n of view.nodes.values())
    if (n.kind === 'Group' && n.members?.some(m => m.id === id)) return n.id;
  return undefined;
}

export const WORKLOAD_KINDS = new Set([
  'Deployment',
  'StatefulSet',
  'DaemonSet',
  'ReplicaSet',
  'Job',
  'CronJob',
  'Pod',
  'Rollout',
]);

/** What a pod spec uses: ConfigMaps, Secrets, its ServiceAccount and PVCs, as node ids. */
function usesOf(n: TreeNode): string[] {
  const obj = n.pod || n.live;
  const spec = obj ? podSpecOf(obj) : undefined;
  if (!spec) return [];
  const ns = n.namespace;
  const ids: string[] = [];
  for (const name of referencedNames(spec, 'ConfigMap'))
    ids.push(nodeId('ConfigMap', name, ns, ''));
  for (const name of referencedNames(spec, 'Secret')) ids.push(nodeId('Secret', name, ns, ''));
  ids.push(nodeId('ServiceAccount', spec.serviceAccountName || 'default', ns, ''));
  for (const v of spec.volumes || [])
    if (v.persistentVolumeClaim?.claimName)
      ids.push(nodeId('PersistentVolumeClaim', v.persistentVolumeClaim.claimName, ns, ''));
  return ids;
}

export function below(full: Tree, id: string): string[] {
  const n = full.nodes.get(id);
  return n ? n.children.flatMap(c => [c, ...below(full, c)]) : [];
}

export type Relation = 'uses' | 'exposed by' | 'used by' | 'sends traffic to';

export interface RelatedObject {
  id: string;
  kind: string;
  name: string;
  namespace?: string;
  relation: Relation;
  /** The object in the application's tree; undefined for objects outside it (kube-root-ca.crt). */
  node?: TreeNode;
}

function parseId(id: string) {
  const [, kind, namespace, name] = id.split('/');
  return { kind, name, namespace: namespace || undefined };
}

/** The tracked object a pod or ReplicaSet belongs to, for a readable traffic target. */
export function trackedOwner(full: Tree, id: string): TreeNode | undefined {
  let n = full.nodes.get(id);
  while (n && !n.tracked) n = n.parent ? full.nodes.get(n.parent) : undefined;
  return n && n.kind !== 'Application' ? n : undefined;
}

/**
 * Objects related to the selected one: for a workload or pod, the ConfigMaps, Secrets,
 * ServiceAccount and PVCs it uses and the Services and Ingresses that send it traffic; for a
 * supporting object, the workloads that use it or that it sends traffic to.
 */
export function relatedObjects(
  full: Tree,
  links: NetEdge[],
  selectedId: string | null
): RelatedObject[] {
  const sel = selectedId ? full.nodes.get(selectedId) : undefined;
  if (!sel || sel.kind === 'Application' || sel.kind === 'Group') return [];
  const out = new Map<string, RelatedObject>();
  const add = (id: string, relation: Relation) => {
    if (id === sel.id || out.has(id)) return;
    const node = full.nodes.get(id);
    const p = node ? { kind: node.kind, name: node.name, namespace: node.namespace } : parseId(id);
    out.set(id, { id, ...p, relation, node });
  };
  if (WORKLOAD_KINDS.has(sel.kind)) {
    usesOf(sel).forEach(id => add(id, 'uses'));
    // Traffic: Services pointing at the workload or anything below it, and their Ingresses.
    const mine = new Set([sel.id, ...below(full, sel.id), sel.parent || '']);
    const services = links.filter(l => mine.has(l.to)).map(l => l.from);
    services.forEach(id => add(id, 'exposed by'));
    links.filter(l => services.includes(l.to)).forEach(l => add(l.from, 'exposed by'));
    return [...out.values()];
  }
  const myId = nodeId(sel.kind, sel.name, sel.namespace, '');
  const workloads = [...full.nodes.values()].filter(n => WORKLOAD_KINDS.has(n.kind) && n.tracked);
  for (const w of workloads) if (usesOf(w).includes(myId)) add(w.id, 'used by');
  // Traffic from this Service or Ingress, two steps (Ingress → Service → pods).
  const first = links.filter(l => l.from === sel.id).map(l => l.to);
  const second = links.filter(l => first.includes(l.from)).map(l => l.to);
  for (const id of [...first, ...second]) {
    const n = full.nodes.get(id);
    if (n?.kind === 'Service') add(id, 'sends traffic to');
    else add(trackedOwner(full, id)?.id || id, 'sends traffic to');
  }
  links.filter(l => l.to === sel.id).forEach(l => add(l.from, 'exposed by'));
  return [...out.values()];
}

/** The related objects as ids of the view (a collapsed group stands for its members). */
export function relatedIds(
  view: Tree,
  full: Tree,
  links: NetEdge[],
  selectedId: string | null
): Set<string> {
  const out = new Set<string>();
  for (const r of relatedObjects(full, links, selectedId)) {
    const v = inView(view, r.id);
    if (v && v !== selectedId) out.add(v);
  }
  return out;
}

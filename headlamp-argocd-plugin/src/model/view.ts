/**
 * How the resource tree is shown, derived from the full tree: resources grouped by category (some
 * collapsed to one node with a count), pods folded into the workload that owns them, and network
 * links (Ingress → Service → pods). Pure: no Headlamp imports.
 */
import { HEALTH_ORDER } from './app';
import { LiveObjects, nodeId, Tree, TreeNode } from './tree';
import { HealthStatus, KubeJson, SyncStatus } from './types';

export type Category =
  | 'workloads'
  | 'networking'
  | 'storage'
  | 'config'
  | 'access'
  | 'policy'
  | 'other';

/** Display order of the categories. */
export const CATEGORIES: Category[] = [
  'workloads',
  'networking',
  'storage',
  'config',
  'access',
  'policy',
  'other',
];

export const CATEGORY_LABEL: Record<Category, string> = {
  workloads: 'Workloads',
  networking: 'Networking',
  storage: 'Storage',
  config: 'Config',
  access: 'Access',
  policy: 'Policy',
  other: 'Other',
};

/** Categories collapsed by default: supporting objects, not what usually needs attention. */
export const DEFAULT_COLLAPSED: Category[] = ['config', 'access', 'policy'];

const KIND_CATEGORY: Record<string, Category> = {
  Deployment: 'workloads',
  StatefulSet: 'workloads',
  DaemonSet: 'workloads',
  ReplicaSet: 'workloads',
  Job: 'workloads',
  CronJob: 'workloads',
  Pod: 'workloads',
  Rollout: 'workloads',
  HorizontalPodAutoscaler: 'workloads',
  Application: 'workloads',
  Service: 'networking',
  Ingress: 'networking',
  IngressClass: 'networking',
  Gateway: 'networking',
  HTTPRoute: 'networking',
  GRPCRoute: 'networking',
  TCPRoute: 'networking',
  TLSRoute: 'networking',
  Endpoints: 'networking',
  EndpointSlice: 'networking',
  PersistentVolumeClaim: 'storage',
  PersistentVolume: 'storage',
  StorageClass: 'storage',
  ConfigMap: 'config',
  Secret: 'config',
  ExternalSecret: 'config',
  SealedSecret: 'config',
  ServiceAccount: 'access',
  Role: 'access',
  RoleBinding: 'access',
  ClusterRole: 'access',
  ClusterRoleBinding: 'access',
  PodDisruptionBudget: 'policy',
  PriorityClass: 'policy',
  NetworkPolicy: 'policy',
  LimitRange: 'policy',
  ResourceQuota: 'policy',
};

export function categoryOf(kind: string): Category {
  return KIND_CATEGORY[kind] || 'other';
}

/** Worst health of a set of nodes (Degraded before Missing before Progressing …). */
export function worstHealth(nodes: TreeNode[]): HealthStatus | undefined {
  let worst: HealthStatus | undefined;
  for (const n of nodes) {
    if (!n.health) continue;
    if (!worst || HEALTH_ORDER.indexOf(n.health) < HEALTH_ORDER.indexOf(worst)) worst = n.health;
  }
  return worst;
}

function groupSync(nodes: TreeNode[]): SyncStatus | undefined {
  if (nodes.some(n => n.sync === 'OutOfSync')) return 'OutOfSync';
  if (nodes.length > 0 && nodes.every(n => n.sync === 'Synced')) return 'Synced';
  return nodes.find(n => n.sync)?.sync;
}

export interface ViewOptions {
  /** Categories shown as one node with a count. A category with a single member is never folded. */
  collapsed: Set<Category>;
  /** Show the pods of a ReplicaSet, StatefulSet, DaemonSet or Job inside its node. */
  foldPods: boolean;
}

/**
 * The tree as displayed. Group nodes have kind "Group", the id `group:<category>` and their
 * members in `members`; workloads with folded pods carry them in `pods`.
 */
export function viewTree(tree: Tree, opts: ViewOptions): Tree {
  const nodes = new Map<string, TreeNode>();
  const root = tree.nodes.get(tree.root)!;
  const rootCopy: TreeNode = { ...root, children: [], depth: 0 };
  nodes.set(root.id, rootCopy);

  const addSubtree = (id: string, parentId: string, depth: number) => {
    const n = tree.nodes.get(id)!;
    const kids = n.children.map(c => tree.nodes.get(c)!);
    const podKids = opts.foldPods ? kids.filter(k => k.kind === 'Pod') : [];
    const copy: TreeNode = {
      ...n,
      parent: parentId,
      depth,
      children: [],
      ...(podKids.length ? { pods: podKids } : {}),
    };
    nodes.set(id, copy);
    nodes.get(parentId)!.children.push(id);
    for (const k of kids) if (!podKids.includes(k)) addSubtree(k.id, id, depth + 1);
  };

  const byCategory = new Map<Category, TreeNode[]>();
  for (const id of root.children) {
    const n = tree.nodes.get(id)!;
    const cat = categoryOf(n.kind);
    byCategory.set(cat, [...(byCategory.get(cat) || []), n]);
  }
  for (const cat of CATEGORIES) {
    const members = byCategory.get(cat) || [];
    if (members.length === 0) continue;
    if (opts.collapsed.has(cat) && members.length > 1) {
      const id = `group:${cat}`;
      nodes.set(id, {
        id,
        kind: 'Group',
        name: CATEGORY_LABEL[cat],
        info: [summarizeKinds(members)],
        health: worstHealth(members),
        sync: groupSync(members),
        requiresPruning: members.some(m => m.requiresPruning),
        parent: root.id,
        children: [],
        depth: 1,
        tracked: false,
        category: cat,
        members,
      });
      rootCopy.children.push(id);
    } else {
      for (const m of members) addSubtree(m.id, root.id, 1);
    }
  }
  return { root: root.id, nodes };
}

/** "3 ConfigMaps, 1 Secret". */
export function summarizeKinds(nodes: TreeNode[]): string {
  const counts = new Map<string, number>();
  for (const n of nodes) counts.set(n.kind, (counts.get(n.kind) || 0) + 1);
  return [...counts.entries()].map(([k, c]) => `${c} ${k}${c === 1 ? '' : 's'}`).join(', ');
}

/** Categories that contain a node matching the search, so a search can open them. */
export function categoriesMatching(tree: Tree, q: string): Set<Category> {
  const found = new Set<Category>();
  if (!q) return found;
  const root = tree.nodes.get(tree.root)!;
  const hit = (n: TreeNode): boolean =>
    n.name.toLowerCase().includes(q) ||
    n.kind.toLowerCase().includes(q) ||
    n.children.some(c => hit(tree.nodes.get(c)!));
  for (const id of root.children) {
    const n = tree.nodes.get(id)!;
    if (hit(n)) found.add(categoryOf(n.kind));
  }
  return found;
}

// ----- Network links -----

interface IngressSpec {
  defaultBackend?: { service?: { name?: string } };
  rules?: Array<{ http?: { paths?: Array<{ backend?: { service?: { name?: string } } }> } }>;
}

/** Services an Ingress sends traffic to (default backend and every path backend). */
export function ingressBackends(ingress: KubeJson): string[] {
  const spec = (ingress as KubeJson & { spec?: IngressSpec }).spec;
  const names = new Set<string>();
  if (spec?.defaultBackend?.service?.name) names.add(spec.defaultBackend.service.name);
  for (const r of spec?.rules || [])
    for (const p of r.http?.paths || [])
      if (p.backend?.service?.name) names.add(p.backend.service.name);
  return [...names];
}

/** True when every label of a non-empty selector is on the object. */
export function selects(selector: Record<string, string> | undefined, obj: KubeJson): boolean {
  if (!selector || Object.keys(selector).length === 0) return false;
  const labels = obj.metadata.labels || {};
  return Object.entries(selector).every(([k, v]) => labels[k] === v);
}

export interface NetEdge {
  from: string;
  to: string;
}

/**
 * Traffic edges between displayed nodes: Ingress → Service by backend name, Service → pod by
 * label selector. A pod folded into its workload links to that workload's node instead.
 */
export function networkEdges(
  view: Tree,
  full: Tree,
  live: LiveObjects | null | undefined
): NetEdge[] {
  if (!live) return [];
  const edges: NetEdge[] = [];
  const seen = new Set<string>();
  const push = (from: string, to: string) => {
    const k = `${from}->${to}`;
    if (from === to || seen.has(k) || !view.nodes.has(from) || !view.nodes.has(to)) return;
    seen.add(k);
    edges.push({ from, to });
  };
  for (const n of view.nodes.values()) {
    if (n.kind === 'Ingress' && n.live) {
      for (const svc of ingressBackends(n.live))
        push(n.id, nodeId('Service', svc, n.namespace, ''));
    }
    if (n.kind === 'Service' && n.live) {
      const selector = (n.live as KubeJson & { spec?: { selector?: Record<string, string> } }).spec
        ?.selector;
      for (const pod of live.pods) {
        if ((pod.metadata.namespace || '') !== (n.namespace || '') || !selects(selector, pod))
          continue;
        const podId = nodeId('Pod', pod.metadata.name, pod.metadata.namespace);
        if (view.nodes.has(podId)) push(n.id, podId);
        else {
          const parent = full.nodes.get(podId)?.parent;
          if (parent) push(n.id, parent);
        }
      }
    }
  }
  return edges;
}

/** Shortens a long name in the middle, keeping its end, where generated names differ. */
export function middleEllipsis(s: string, max: number): string {
  if (s.length <= max) return s;
  const keep = max - 1;
  const head = Math.ceil(keep * 0.4);
  return `${s.slice(0, head)}…${s.slice(s.length - (keep - head))}`;
}

/**
 * Name for a node card, without the longest given prefix it starts with (the parent's name for a
 * ReplicaSet or pod, the application's name for objects of a chart that prefixes every name with
 * the release), then shortened in the middle.
 */
export function shortName(name: string, prefixes: string[], max: number): string {
  const strip = prefixes
    .filter(p => p && name.length > p.length + 1 && name.startsWith(`${p}-`))
    .sort((a, b) => b.length - a.length)[0];
  return middleEllipsis(strip ? `…${name.slice(strip.length)}` : name, max);
}

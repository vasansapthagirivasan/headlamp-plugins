/**
 * Resource tree of an application: the Application, the objects Argo CD tracks
 * (status.resources) and, when the live objects are available, what those own through
 * ownerReferences (Deployment → ReplicaSet → Pod, CronJob → Job → Pod, StatefulSet → Pod, …).
 * Pure: no Headlamp imports.
 */
import { liveHealth } from './health';
import {
  ApplicationJson,
  HealthStatus,
  KubeJson,
  PodJson,
  ReplicaSetJson,
  SyncStatus,
} from './types';

export interface TreeNode {
  id: string;
  kind: string;
  group?: string;
  name: string;
  namespace?: string;
  health?: HealthStatus;
  healthMessage?: string;
  sync?: SyncStatus;
  /** Short facts shown under the name ("1/1 ready", "3 restarts", …). */
  info: string[];
  parent?: string;
  children: string[];
  depth: number;
  /** Tracked by Argo CD (status.resources) as opposed to discovered through owners. */
  tracked: boolean;
  requiresPruning?: boolean;
  pod?: PodJson;
  /** The live object behind the node, when loaded. */
  live?: KubeJson;
  /** View only: pods folded into this workload's node. */
  pods?: TreeNode[];
  /** View only: the category of a group node and the resources it stands for. */
  category?: string;
  members?: TreeNode[];
}

export interface Tree {
  root: string;
  nodes: Map<string, TreeNode>;
}

export interface LiveObjects {
  pods: PodJson[];
  replicaSets: ReplicaSetJson[];
  jobs: KubeJson[];
  /** Live copies of tracked objects (Deployments, Services, …) for health and links. */
  objects?: KubeJson[];
}

/** The live object Argo CD tracks as `kind/namespace/name`, if loaded. */
export function findLive(
  live: LiveObjects | null | undefined,
  kind: string,
  name: string,
  namespace?: string
): KubeJson | undefined {
  if (!live) return undefined;
  const pool =
    kind === 'Pod'
      ? live.pods
      : kind === 'ReplicaSet'
      ? live.replicaSets
      : kind === 'Job'
      ? live.jobs
      : live.objects || [];
  return pool.find(
    o =>
      o.metadata.name === name &&
      (o.metadata.namespace || '') === (namespace || '') &&
      (!o.kind || o.kind === kind)
  );
}

export const nodeId = (kind: string, name: string, namespace?: string, group?: string) =>
  `${group || ''}/${kind}/${namespace || ''}/${name}`;

function owned(obj: KubeJson, kind: string, name: string): boolean {
  return (obj.metadata.ownerReferences || []).some(o => o.kind === kind && o.name === name);
}

/** "Running", "CrashLoopBackOff", "Completed", … as kubectl shows it. */
export function podStatus(pod: PodJson): string {
  const cs = pod.status?.containerStatuses || [];
  const reason = cs
    .map(c => c.state?.waiting?.reason || c.state?.terminated?.reason)
    .find(r => r && r !== 'Completed');
  if (reason) return reason;
  if (pod.metadata.deletionTimestamp) return 'Terminating';
  if (pod.status?.phase === 'Succeeded') return 'Completed';
  return pod.status?.reason || pod.status?.phase || 'Unknown';
}

/** How long after a container crash a running pod still counts as crash-looping. */
const CRASH_WINDOW_MS = 10 * 60 * 1000;

/** Restarts after which a container that keeps exiting cleanly counts as a restart loop. */
const LOOP_RESTARTS = 3;

/**
 * Reason of a container's last crash when it happened recently ("Error", "OOMKilled"), so a
 * crash-looping pod is not reported healthy in the minutes it runs between restarts. A container
 * that keeps exiting with code 0 is restarted all the same (Kubernetes backs it off as
 * CrashLoopBackOff), so after a few restarts a recent clean exit counts too.
 */
export function recentCrash(pod: PodJson, now = Date.now()): string | undefined {
  for (const c of pod.status?.containerStatuses || []) {
    const t = c.lastState?.terminated;
    if (!t) continue;
    const clean = t.reason === 'Completed' || t.exitCode === 0;
    if (clean && (c.restartCount || 0) < LOOP_RESTARTS) continue;
    const at = Date.parse(t.finishedAt || '');
    if (Number.isNaN(at) || now - at >= CRASH_WINDOW_MS) continue;
    return clean ? 'exit code 0' : t.reason || `exit code ${t.exitCode}`;
  }
  return undefined;
}

/**
 * Why a container has no logs yet: it never started (image pull, pending pod, init containers
 * still running). Undefined once it has run, even if it is waiting to restart now.
 */
export function containerNotStarted(pod: PodJson, container: string): string | undefined {
  const all = [
    ...(pod.status?.containerStatuses || []),
    ...(pod.status?.initContainerStatuses || []),
  ];
  const s = all.find(c => c.name === container);
  if (!s) return pod.status?.phase === 'Pending' ? 'the pod is pending' : undefined;
  if (s.state?.running || s.state?.terminated || s.lastState?.terminated) return undefined;
  if ((s.restartCount || 0) > 0) return undefined;
  const w = s.state?.waiting;
  if (!w) return undefined;
  return [w.reason, w.message].filter(Boolean).join(': ') || 'waiting';
}

export function podHealth(pod: PodJson, now = Date.now()): HealthStatus {
  const s = podStatus(pod);
  const cs = pod.status?.containerStatuses || [];
  if (s === 'Completed') return 'Healthy';
  if (s === 'Running' && recentCrash(pod, now)) return 'Degraded';
  if (s === 'Running') return cs.every(c => c.ready) ? 'Healthy' : 'Progressing';
  if (['Pending', 'ContainerCreating', 'PodInitializing', 'Terminating'].includes(s))
    return 'Progressing';
  if (s === 'Unknown') return 'Unknown';
  return 'Degraded';
}

export function podFacts(pod: PodJson): string[] {
  const cs = pod.status?.containerStatuses || [];
  const restarts = cs.reduce((n, c) => n + (c.restartCount || 0), 0);
  // A pod that is not scheduled yet has no container statuses: count the containers in its spec.
  const total = Math.max(cs.length, pod.spec?.containers?.length || 0);
  const facts = [`${cs.filter(c => c.ready).length}/${total} ready`];
  if (restarts > 0) facts.push(`${restarts} restart${restarts === 1 ? '' : 's'}`);
  return facts;
}

export function buildTree(app: ApplicationJson, live?: LiveObjects | null): Tree {
  const nodes = new Map<string, TreeNode>();
  const rootId = nodeId('Application', app.metadata.name, app.metadata.namespace, 'argoproj.io');
  nodes.set(rootId, {
    id: rootId,
    kind: 'Application',
    group: 'argoproj.io',
    name: app.metadata.name,
    namespace: app.metadata.namespace,
    health: app.status?.health?.status,
    healthMessage: app.status?.health?.message,
    sync: app.status?.sync?.status,
    info: [],
    children: [],
    depth: 0,
    tracked: true,
  });

  const add = (parentId: string, n: Omit<TreeNode, 'children' | 'depth' | 'parent'>) => {
    if (nodes.has(n.id)) return nodes.get(n.id)!;
    const parent = nodes.get(parentId)!;
    const node: TreeNode = { ...n, parent: parentId, children: [], depth: parent.depth + 1 };
    nodes.set(n.id, node);
    parent.children.push(n.id);
    return node;
  };

  const addPods = (parentId: string, ownerKind: string, ownerName: string, ns?: string) => {
    for (const pod of (live?.pods || []).filter(
      p => p.metadata.namespace === ns && owned(p, ownerKind, ownerName)
    )) {
      add(parentId, {
        id: nodeId('Pod', pod.metadata.name, ns),
        kind: 'Pod',
        name: pod.metadata.name,
        namespace: ns,
        health: podHealth(pod),
        healthMessage: recentCrash(pod)
          ? `${podStatus(pod)} · restart loop (last: ${recentCrash(pod)})`
          : podStatus(pod),
        info: podFacts(pod),
        tracked: false,
        pod,
        live: pod,
      });
    }
  };

  const tracked = [...(app.status?.resources || [])].sort(
    (a, b) => kindRank(a.kind) - kindRank(b.kind) || (a.name || '').localeCompare(b.name || '')
  );
  for (const r of tracked) {
    const { kind, name } = r;
    if (!kind || !name) continue;
    const id = nodeId(kind, name, r.namespace, r.group);
    const obj = findLive(live, kind, name, r.namespace);
    const computed = obj ? liveHealth(kind, obj) : undefined;
    add(rootId, {
      id,
      kind,
      group: r.group,
      name,
      namespace: r.namespace,
      // Argo CD 3.x stores no per-resource health by default: fall back to the live object.
      health: r.health?.status || computed?.status,
      healthMessage: r.health?.message || computed?.message,
      sync: r.status,
      info: computed?.facts || [],
      tracked: true,
      requiresPruning: r.requiresPruning,
      live: obj,
    });
    if (!live) continue;
    const ns = r.namespace;
    if (kind === 'Deployment' && !r.group?.includes('.')) {
      const sets = live.replicaSets.filter(
        rs => rs.metadata.namespace === ns && owned(rs, 'Deployment', name)
      );
      for (const rs of sets) {
        const hasPods = live.pods.some(
          p => p.metadata.namespace === ns && owned(p, 'ReplicaSet', rs.metadata.name)
        );
        // Old revisions scaled to zero are noise; Argo CD hides them too.
        if (!hasPods && !(rs.status?.replicas || rs.spec?.replicas)) continue;
        const rsId = nodeId('ReplicaSet', rs.metadata.name, ns, 'apps');
        const rev = rs.metadata.annotations?.['deployment.kubernetes.io/revision'];
        add(id, {
          id: rsId,
          kind: 'ReplicaSet',
          group: 'apps',
          name: rs.metadata.name,
          namespace: ns,
          health:
            (rs.status?.readyReplicas || 0) >= (rs.spec?.replicas || 0) ? 'Healthy' : 'Progressing',
          info: [
            ...(rev ? [`rev ${rev}`] : []),
            `${rs.status?.readyReplicas || 0}/${rs.spec?.replicas ?? 0} ready`,
          ],
          tracked: false,
          live: rs,
        });
        addPods(rsId, 'ReplicaSet', rs.metadata.name, ns);
      }
    } else if (kind === 'CronJob') {
      for (const job of live.jobs.filter(
        j => j.metadata.namespace === ns && owned(j, 'CronJob', name)
      )) {
        const jobId = nodeId('Job', job.metadata.name, ns, 'batch');
        add(id, {
          id: jobId,
          kind: 'Job',
          group: 'batch',
          name: job.metadata.name,
          namespace: ns,
          ...jobHealth(job),
          tracked: false,
          live: job,
        });
        addPods(jobId, 'Job', job.metadata.name, ns);
      }
    } else if (['StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job'].includes(kind)) {
      addPods(id, kind, name, ns);
    }
  }
  return { root: rootId, nodes };
}

function jobHealth(job: KubeJson): Pick<TreeNode, 'health' | 'healthMessage' | 'info'> {
  const h = liveHealth('Job', job);
  return { health: h?.status, healthMessage: h?.message, info: h?.facts || [] };
}

/** Workloads first, then networking, config and the rest (Argo CD orders similarly). */
const KIND_RANK = [
  'Namespace',
  'Deployment',
  'StatefulSet',
  'DaemonSet',
  'ReplicaSet',
  'CronJob',
  'Job',
  'Pod',
  'Service',
  'Ingress',
  'HTTPRoute',
  'ConfigMap',
  'Secret',
  'PersistentVolumeClaim',
  'ServiceAccount',
];

function kindRank(kind?: string): number {
  const i = KIND_RANK.indexOf(kind || '');
  return i === -1 ? KIND_RANK.length : i;
}

/** Keeps the nodes that are unhealthy / out of sync, plus their ancestors. */
export function filterTree(tree: Tree, keep: (n: TreeNode) => boolean): Set<string> {
  const visible = new Set<string>([tree.root]);
  for (const n of tree.nodes.values()) {
    if (!keep(n)) continue;
    let cur: TreeNode | undefined = n;
    while (cur && !visible.has(cur.id)) {
      visible.add(cur.id);
      cur = cur.parent ? tree.nodes.get(cur.parent) : undefined;
    }
  }
  return visible;
}

export function isProblem(n: TreeNode): boolean {
  return (
    (n.health !== undefined && n.health !== 'Healthy') ||
    n.sync === 'OutOfSync' ||
    !!n.requiresPruning
  );
}

export interface Placed {
  node: TreeNode;
  x: number;
  y: number;
}

export interface Layout {
  placed: Placed[];
  edges: Array<{ from: Placed; to: Placed }>;
  width: number;
  height: number;
}

/**
 * Left-to-right tidy layout: one column per depth, leaves stacked top to bottom and every parent
 * centred on its children.
 */
export function layoutTree(
  tree: Tree,
  visible: Set<string> | null,
  size = { w: 240, h: 56, colGap: 70, rowGap: 14 },
  /** Height of a node, when nodes differ (a workload showing its pods is taller). */
  heightOf: (n: TreeNode) => number = () => size.h,
  /** Put the root next to its first child instead of in the middle of all of them. */
  rootTop = false
): Layout {
  const pos = new Map<string, Placed>();
  let next = 0; // top of the next free row
  let maxDepth = 0;
  // Returns the vertical centre of the node; leaves take the next free row.
  const place = (id: string): number => {
    const node = tree.nodes.get(id)!;
    maxDepth = Math.max(maxDepth, node.depth);
    const kids = node.children.filter(c => !visible || visible.has(c));
    const h = heightOf(node);
    let centre: number;
    if (kids.length === 0) {
      centre = next + h / 2;
      next += h + size.rowGap;
    } else {
      const start = next;
      const cs = kids.map(place);
      centre = id === tree.root && rootTop ? cs[0] : (cs[0] + cs[cs.length - 1]) / 2;
      // A tall parent with few children needs room of its own.
      if (next - size.rowGap - start < h) next = start + h + size.rowGap;
    }
    pos.set(id, { node, x: node.depth * (size.w + size.colGap), y: centre - h / 2 });
    return centre;
  };
  place(tree.root);
  const placed = [...pos.values()];
  const edges = placed
    .filter(p => p.node.parent && pos.has(p.node.parent))
    .map(p => ({ from: pos.get(p.node.parent!)!, to: p }));
  return {
    placed,
    edges,
    width: (maxDepth + 1) * size.w + maxDepth * size.colGap,
    height: Math.max(
      Math.max(next - size.rowGap, size.h),
      ...placed.map(p => p.y + heightOf(p.node))
    ),
  };
}

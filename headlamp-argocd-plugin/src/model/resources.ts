/**
 * Every resource tracked by every application (status.resources), for a cross-application
 * resource search. Built from the Application objects alone, so it costs no extra request.
 * Pods are not tracked by Argo CD (their workloads are), so they are added separately from the
 * live resource tree when asked for.
 * Pure: no Headlamp imports.
 */
import { clusterOf } from './app';
import { Tree, TreeNode } from './tree';
import { ApplicationJson, HealthStatus, SyncStatus } from './types';

export interface ResourceRow {
  key: string;
  group: string;
  kind: string;
  name: string;
  namespace: string;
  /** Argo CD's name for the destination cluster ("in-cluster", a name or a server URL). */
  cluster: string;
  sync?: SyncStatus;
  health?: HealthStatus;
  requiresPruning?: boolean;
  app: ApplicationJson;
  /** Read from the cluster rather than from the Application (pods). */
  live?: boolean;
  /** The tracked workload a pod belongs to. */
  owner?: string;
  /** Pod status as kubectl shows it ("Running", "CrashLoopBackOff", …). */
  detail?: string;
}

export function resourceRows(apps: ApplicationJson[]): ResourceRow[] {
  const rows: ResourceRow[] = [];
  for (const app of apps)
    for (const r of app.status?.resources || []) {
      if (!r.kind || !r.name) continue;
      rows.push({
        key: `${app.metadata.namespace}/${app.metadata.name}|${r.group || ''}/${r.kind}/${
          r.namespace || ''
        }/${r.name}`,
        group: r.group || '',
        kind: r.kind,
        name: r.name,
        namespace: r.namespace || '',
        cluster: clusterOf(app),
        sync: r.status,
        health: r.health?.status,
        requiresPruning: r.requiresPruning,
        app,
      });
    }
  return rows;
}

/** Pods of an application's live tree, each with the tracked workload it belongs to. */
export function podResourceRows(app: ApplicationJson, tree: Tree): ResourceRow[] {
  const rows: ResourceRow[] = [];
  for (const node of tree.nodes.values()) {
    if (node.kind !== 'Pod') continue;
    let w: TreeNode | undefined = node;
    while (w && !w.tracked) w = w.parent ? tree.nodes.get(w.parent) : undefined;
    rows.push({
      key: `${app.metadata.namespace}/${app.metadata.name}|/Pod/${node.namespace || ''}/${
        node.name
      }`,
      group: '',
      kind: 'Pod',
      name: node.name,
      namespace: node.namespace || '',
      cluster: clusterOf(app),
      health: node.health,
      app,
      live: true,
      owner: w && w.kind !== 'Application' ? `${w.kind}/${w.name}` : undefined,
      detail: node.healthMessage,
    });
  }
  return rows;
}

export interface ResourceFilter {
  search?: string;
  kind?: string;
  namespace?: string;
  cluster?: string;
  sync?: string;
}

export function matchesResource(r: ResourceRow, f: ResourceFilter): boolean {
  if (f.kind && r.kind !== f.kind) return false;
  if (f.namespace && r.namespace !== f.namespace) return false;
  if (f.cluster && r.cluster !== f.cluster) return false;
  if (f.sync === 'OutOfSync' && r.sync !== 'OutOfSync') return false;
  if (f.sync === 'Prune' && !r.requiresPruning) return false;
  if (f.sync === 'Unhealthy' && (!r.health || r.health === 'Healthy')) return false;
  const q = f.search?.trim().toLowerCase();
  if (!q) return true;
  const text = [r.name, r.kind, r.namespace, r.app.metadata.name, r.group, r.owner, r.detail]
    .join(' ')
    .toLowerCase();
  // Every word must match somewhere, as in the application search.
  return q.split(/\s+/).every(w => text.includes(w));
}

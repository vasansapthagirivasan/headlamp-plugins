/**
 * Compact text for busy tables: short repository, source and image names, when an application
 * last changed, and in a few words why it is not healthy (from its live resource tree).
 * Pure: no Headlamp imports.
 */
import { LiveObjects, recentCrash, Tree, TreeNode } from './tree';
import { ApplicationJson as AppJson } from './types';
import { ApplicationJson, AppSource, PodJson } from './types';
import { ingressBackends, NetEdge, networkEdges } from './view';

/** Last path segment of a repository URL without ".git" ("…/team/web.git" → "web"). */
export function repoName(url?: string): string {
  if (!url) return '-';
  const clean = url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\.git$/, '');
  const parts = clean
    .replace(/^[a-z+]+:\/\//, '')
    .split(/[/:]/)
    .filter(Boolean);
  return parts[parts.length - 1] || clean;
}

/** "web › deploy/prod", "postgres chart", or "web (ref: values)". */
export function sourceShort(s: AppSource): string {
  if (s.chart) return `${s.chart} chart`;
  if (s.ref && !s.path) return `${repoName(s.repoURL)} (ref: ${s.ref})`;
  return `${repoName(s.repoURL)} › ${s.path || '.'}`;
}

/** Image without its registry and path ("registry/a/b/web:1.2" → "web:1.2"). */
export function imageShort(image: string): string {
  const [ref, digest] = image.split('@');
  const parts = ref.split('/');
  // Keep the parent when the last segment alone says nothing ("…/nginx/1.30.3:1" → "nginx/1.30.3:1").
  const name =
    /^[0-9]/.test(parts[parts.length - 1]) && parts.length > 1
      ? parts.slice(-2).join('/')
      : parts[parts.length - 1];
  return digest ? `${name}@${digest.replace(/^sha256:/, '').slice(0, 12)}` : name;
}

export interface LastChange {
  at: string;
  /** What the time is: the last sync, the last deployment in history, or the last comparison. */
  kind: 'sync' | 'deploy' | 'reconcile';
}

/** When the application last changed: its last sync, else its last deployment, else reconcile. */
export function lastChange(app: ApplicationJson): LastChange | undefined {
  const op = app.status?.operationState;
  if (op?.finishedAt || op?.startedAt)
    return { at: (op.finishedAt || op.startedAt)!, kind: 'sync' };
  const last = [...(app.status?.history || [])]
    .filter(h => h.deployedAt)
    .sort((a, b) => b.deployedAt!.localeCompare(a.deployedAt!))[0];
  if (last) return { at: last.deployedAt!, kind: 'deploy' };
  if (app.status?.reconciledAt) return { at: app.status.reconciledAt, kind: 'reconcile' };
  return undefined;
}

export interface Problem {
  node: TreeNode;
  /** The tracked object it belongs to (a pod's Deployment), when different. */
  owner?: TreeNode;
  reason: string;
  /** When the object was created, for "for 5d". */
  since?: string;
}

/** How long a pod may be pending or starting before it counts as a problem. */
const SLOW_START_MS = 10 * 60 * 1000;

function created(n: TreeNode): string | undefined {
  return (n.pod || n.live)?.metadata?.creationTimestamp;
}

/**
 * Why an application is not healthy, in a few lines: the deepest unhealthy objects of its tree
 * (a pod stuck in ImagePullBackOff rather than its ReplicaSet and Deployment), worst first.
 * Pods that are still starting count once they have been at it for more than ten minutes.
 */
export function appProblems(tree: Tree, now = Date.now()): Problem[] {
  const bad = (n: TreeNode): boolean => {
    if (n.id === tree.root || n.kind === 'Application') return false;
    if (n.health === 'Degraded' || n.health === 'Missing') return true;
    if (n.health !== 'Progressing' || n.kind !== 'Pod') return false;
    const at = Date.parse(created(n) || '');
    return !Number.isNaN(at) && now - at > SLOW_START_MS;
  };
  // Whether something below the node is a problem too (a Deployment above its stuck pod).
  const badBelow = (n: TreeNode): boolean =>
    n.children.some(id => {
      const c = tree.nodes.get(id);
      return !!c && (bad(c) || badBelow(c));
    });
  const out: Problem[] = [];
  for (const n of tree.nodes.values()) {
    if (!bad(n)) continue;
    // Report the deepest object only: a Deployment is degraded because of its pod.
    if (badBelow(n)) continue;
    let owner: TreeNode | undefined = n;
    while (owner && !owner.tracked) owner = owner.parent ? tree.nodes.get(owner.parent) : undefined;
    out.push({
      node: n,
      owner: owner && owner !== n && owner.kind !== 'Application' ? owner : undefined,
      reason: (n.healthMessage || n.health || 'Unhealthy').split('\n')[0],
      since: created(n),
    });
  }
  const rank = (p: Problem) =>
    p.node.health === 'Degraded' ? 0 : p.node.health === 'Missing' ? 1 : 2;
  return out.sort((a, b) => rank(a) - rank(b) || a.node.name.localeCompare(b.node.name));
}

export interface PodSummary {
  total: number;
  ready: number;
  restarts: number;
  /** A container restarted in the last minutes (crash or restart loop). */
  looping: boolean;
  pods: PodJson[];
}

/** Pods of an application's tree: how many are ready, restarts, and whether one is looping. */
export function podSummary(tree: Tree, now = Date.now()): PodSummary {
  const pods = [...tree.nodes.values()].filter(n => n.kind === 'Pod' && n.pod).map(n => n.pod!);
  let ready = 0;
  let restarts = 0;
  let looping = false;
  for (const p of pods) {
    const cs = p.status?.containerStatuses || [];
    if (cs.length > 0 && cs.every(c => c.ready)) ready++;
    restarts += cs.reduce((sum, c) => sum + (c.restartCount || 0), 0);
    if (recentCrash(p, now)) looping = true;
  }
  return { total: pods.length, ready, restarts, looping, pods };
}

/**
 * Problems Argo CD reports as healthy: a Service whose selector matches no pod (no endpoints),
 * an Ingress sending traffic to a Service that does not exist, a PVC still not bound.
 */
export function appChecks(
  tree: Tree,
  live: LiveObjects | null | undefined,
  links: NetEdge[],
  now = Date.now()
): Problem[] {
  if (!live) return [];
  const out: Problem[] = [];
  const services = new Set(
    (live.objects || [])
      .filter(o => o.kind === 'Service')
      .map(o => `${o.metadata.namespace || ''}/${o.metadata.name}`)
  );
  for (const n of tree.nodes.values()) {
    if (!n.live) continue;
    const spec = (n.live as { spec?: { selector?: Record<string, string>; type?: string } }).spec;
    if (
      n.kind === 'Service' &&
      spec?.type !== 'ExternalName' &&
      Object.keys(spec?.selector || {}).length
    ) {
      if (!links.some(l => l.from === n.id))
        out.push({ node: n, reason: 'selects no pods (no endpoints)', since: created(n) });
    }
    if (n.kind === 'Ingress') {
      for (const svc of ingressBackends(n.live))
        if (!services.has(`${n.namespace || ''}/${svc}`))
          out.push({ node: n, reason: `routes to Service ${svc}, which does not exist` });
    }
    if (n.kind === 'PersistentVolumeClaim') {
      const phase = (n.live as { status?: { phase?: string } }).status?.phase;
      const at = Date.parse(created(n) || '');
      if (phase === 'Pending' && !Number.isNaN(at) && now - at > SLOW_START_MS)
        out.push({ node: n, reason: 'Pending: no volume bound', since: created(n) });
    }
  }
  return out;
}

/**
 * The phase of a sync result: "Sync" for an ordinary resource, "PreSync / Succeeded" for a hook.
 * Argo CD puts a placeholder "Running" hook phase on ordinary resources, which would read as if
 * a finished sync were still going.
 */
export function resultPhase(r: {
  syncPhase?: string;
  hookType?: string;
  hookPhase?: string;
}): string {
  const hook = r.hookType || (r.hookPhase && r.hookPhase !== 'Running') ? r.hookPhase : '';
  return [r.syncPhase, hook].filter(Boolean).join(' / ') || '-';
}

/**
 * Argo CD's health message for an app that cannot be explained from live objects
 * ("Caused by apps/Deployment:ns/name") as the object it points at; undefined for any other text.
 */
export function causedBy(message?: string): { kind: string; name: string } | undefined {
  const m = /^Caused by (?:[\w.-]+\/)?([A-Za-z]+):[^/\s]+\/(\S+)$/.exec((message || '').trim());
  return m ? { kind: m[1], name: m[2] } : undefined;
}

/**
 * What to tell about an application: why it is unhealthy (when it is) and the checks Argo CD
 * does not make, worst first.
 */
export function appIssues(
  app: AppJson,
  tree: Tree,
  live: LiveObjects | null | undefined,
  now = Date.now()
): Problem[] {
  const health = app.status?.health?.status;
  const why = health && health !== 'Healthy' ? appProblems(tree, now) : [];
  const links = live ? networkEdges(tree, tree, live) : [];
  const seen = new Set(why.map(p => p.node.id));
  return [...why, ...appChecks(tree, live, links, now).filter(p => !seen.has(p.node.id))];
}

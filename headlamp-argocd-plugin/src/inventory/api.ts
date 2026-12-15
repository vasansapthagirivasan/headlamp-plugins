/**
 * Every read the plugin makes, through Headlamp's cluster proxy with the signed-in user's token.
 * Reads only: no watch, no write, no Secret. Answers are kept for 45 seconds, so going back to
 * the page or changing a filter costs nothing; Refresh asks again.
 */
import { ApiProxy } from '@kinvolk/headlamp-plugin/lib';
import {
  RELEASE_GROUP,
  RELEASE_NAME_LABEL,
  RELEASE_PLURAL,
  RELEASE_VERSIONS,
  TRACKED,
  TrackedKind,
} from './model/release';
import { KubeList, KubeTable, PodJson, ReleaseJson, WorkloadJson } from './model/types';
import { LoadState, Workload, workloadsFrom } from './model/workloads';

/** Rows with only names, ready counts and images, instead of whole objects. */
const TABLE = 'application/json;as=Table;v=v1;g=meta.k8s.io,application/json';
export const FRESH_MS = 45_000;
const DISCOVERY_MS = 10 * 60_000;
const PAGE = 500;
/** Release objects read per scope at most. */
export const MAX_RELEASES = 2000;
/** Namespaces whose workloads are read without asking, for All namespaces. */
export const MAX_NAMESPACES = 25;
const PARALLEL = 6;

export const httpStatus = (e: unknown): number | undefined => (e as { status?: number })?.status;
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Entry {
  at: number;
  p: Promise<unknown>;
}
const cache = new Map<string, Entry>();

/** Counts the API calls one load actually sends (cache hits are not counted). */
export interface Counter {
  n: number;
}

function get(
  cluster: string,
  path: string,
  opts: { accept?: string; force?: boolean; ttl?: number; counter?: Counter } = {}
) {
  const key = `${cluster}|${opts.accept || ''}|${path}`;
  const hit = cache.get(key);
  if (!opts.force && hit && Date.now() - hit.at < (opts.ttl ?? FRESH_MS)) return hit.p;
  if (opts.counter) opts.counter.n++;
  const p: Promise<unknown> = ApiProxy.clusterRequest(path, {
    cluster,
    ...(opts.accept ? { headers: { Accept: opts.accept } } : {}),
  });
  cache.set(key, { at: Date.now(), p });
  p.catch(() => {
    if (cache.get(key)?.p === p) cache.delete(key);
  });
  return p;
}

/** When a cached answer was fetched, if it is still fresh. */
function freshAt(cluster: string, path: string): number | undefined {
  const hit = cache.get(`${cluster}||${path}`);
  return hit && Date.now() - hit.at < FRESH_MS ? hit.at : undefined;
}

/** Runs the tasks with at most PARALLEL in flight. */
export async function pool<T, R>(items: T[], run: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await run(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker));
  return out;
}

/** The served HelmRelease version, or undefined when the cluster has none. */
export async function releaseVersion(
  cluster: string,
  counter?: Counter
): Promise<string | undefined> {
  try {
    const g = (await get(cluster, `/apis/${RELEASE_GROUP}`, { ttl: DISCOVERY_MS, counter })) as {
      versions?: Array<{ version: string }>;
    };
    const served = new Set((g.versions || []).map(v => v.version));
    return RELEASE_VERSIONS.find(v => served.has(v));
  } catch (e) {
    if (httpStatus(e) === 404) return undefined;
    // Discovery is open to every signed-in user; on any other error try the current version.
    return RELEASE_VERSIONS[0];
  }
}

const releasesPath = (version: string, namespace?: string) =>
  `/apis/${RELEASE_GROUP}/${version}/${
    namespace ? `namespaces/${namespace}/` : ''
  }${RELEASE_PLURAL}`;

export interface ReleaseList {
  items: ReleaseJson[];
  /** Stopped at MAX_RELEASES. */
  truncated: boolean;
  fetchedAt: number;
}

/** The release objects of one namespace. A fresh cluster-wide answer is reused for it. */
export async function listReleases(
  cluster: string,
  version: string,
  namespace: string | undefined,
  force: boolean,
  counter?: Counter
): Promise<ReleaseList> {
  if (namespace && !force) {
    const all = releasesPath(version) + `?limit=${PAGE}`;
    const at = freshAt(cluster, all);
    if (at) {
      const whole = await listAll(cluster, version, false, counter);
      if (!whole.truncated)
        return { ...whole, items: whole.items.filter(r => r.metadata.namespace === namespace) };
    }
  }
  if (!namespace) return listAll(cluster, version, force, counter);
  const path = releasesPath(version, namespace);
  const l = (await get(cluster, path, { force, counter })) as KubeList<ReleaseJson>;
  return {
    items: l.items || [],
    truncated: false,
    fetchedAt: freshAt(cluster, path) || Date.now(),
  };
}

async function listAll(
  cluster: string,
  version: string,
  force: boolean,
  counter?: Counter
): Promise<ReleaseList> {
  const items: ReleaseJson[] = [];
  let cont = '';
  let first = 0;
  do {
    const path =
      releasesPath(version) +
      `?limit=${PAGE}` +
      (cont ? `&continue=${encodeURIComponent(cont)}` : '');
    const l = (await get(cluster, path, { force, counter })) as KubeList<ReleaseJson>;
    if (!first) first = freshAt(cluster, path) || Date.now();
    items.push(...(l.items || []));
    cont = l.metadata?.continue || '';
  } while (cont && items.length < MAX_RELEASES);
  return { items, truncated: !!cont, fetchedAt: first };
}

/**
 * The workloads of one kind in a namespace that a release controller created (they carry its
 * label), as Table rows; with labels only when releases without an object list need them.
 */
export async function listWorkloads(
  cluster: string,
  kind: TrackedKind,
  namespace: string,
  labels: boolean,
  force: boolean,
  counter?: Counter
): Promise<{ state: LoadState; items: Workload[]; error?: string }> {
  const path =
    `/apis/apps/v1/namespaces/${namespace}/${TRACKED[kind]}` +
    `?labelSelector=${encodeURIComponent(RELEASE_NAME_LABEL)}` +
    `&includeObject=${labels ? 'Metadata' : 'None'}`;
  try {
    const body = await get(cluster, path, { accept: TABLE, force, counter });
    return { state: 'ok', items: workloadsFrom(kind, namespace, body) };
  } catch (e) {
    return { state: httpStatus(e) === 403 ? 'forbidden' : 'error', items: [], error: errorText(e) };
  }
}

/** Namespace names for the picker: listed when allowed, else Headlamp's allowed namespaces. */
export async function namespaceNames(cluster: string): Promise<string[]> {
  try {
    const t = (await get(cluster, '/api/v1/namespaces?includeObject=None', {
      accept: TABLE,
      ttl: 5 * 60_000,
    })) as KubeTable & KubeList<{ metadata: { name: string } }>;
    if (t.kind === 'Table') {
      const i = (t.columnDefinitions || []).findIndex(c => c.name.toLowerCase() === 'name');
      return (t.rows || []).map(r => String(r.cells[i < 0 ? 0 : i])).filter(Boolean);
    }
    return (t.items || []).map(n => n.metadata.name);
  } catch {
    return allowedNamespaces(cluster);
  }
}

/** The namespaces set in Headlamp's settings for this cluster, if any. */
export function allowedNamespaces(cluster: string): string[] {
  try {
    const s = JSON.parse(localStorage.getItem(`cluster_settings.${cluster}`) || '{}');
    return Array.isArray(s.allowedNamespaces) ? s.allowedNamespaces.filter(Boolean) : [];
  } catch {
    return [];
  }
}

// ----- Row detail -----

export async function getWorkload(
  cluster: string,
  kind: TrackedKind,
  namespace: string,
  name: string
) {
  return (await get(
    cluster,
    `/apis/apps/v1/namespaces/${namespace}/${TRACKED[kind]}/${name}`
  )) as WorkloadJson;
}

export async function listPods(
  cluster: string,
  namespace: string,
  matchLabels: Record<string, string>
) {
  const selector = Object.entries(matchLabels)
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  if (!selector) return [];
  const l = (await get(
    cluster,
    `/api/v1/namespaces/${namespace}/pods?labelSelector=${encodeURIComponent(selector)}`
  )) as KubeList<PodJson>;
  return l.items || [];
}

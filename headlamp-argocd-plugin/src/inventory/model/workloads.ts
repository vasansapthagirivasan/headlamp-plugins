/**
 * Workloads as the table needs them (ready counts, containers, images), read from Kubernetes
 * Table responses or, when the server does not answer in Table format, from plain lists; and
 * the join of workloads to the release that created them. Pure: no Headlamp imports.
 */
import {
  isTracked,
  isWorkload,
  ObjectRef,
  RELEASE_NAME_LABEL,
  RELEASE_NAMESPACE_LABEL,
  TrackedKind,
} from './release';
import { KubeList, KubeTable, ReleaseJson, WorkloadJson } from './types';

export interface Workload {
  kind: TrackedKind;
  namespace: string;
  name: string;
  ready: number;
  desired: number;
  /** Replicas already on the newest template; unknown for StatefulSets in Table format. */
  updated?: number;
  containers: Array<{ name: string; image: string }>;
  /** Only when the list was asked for with metadata (label join). */
  labels?: Record<string, string>;
}

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

/** "2/3" → [2, 3]. */
function fraction(v: unknown): [number, number] | undefined {
  if (typeof v !== 'string') return undefined;
  const m = /^(\d+)\/(\d+)$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2])] : undefined;
}

const list = (v: unknown) =>
  typeof v === 'string' && v && v !== '<none>' ? v.split(',').map(s => s.trim()) : [];

function zipContainers(names: string[], images: string[]) {
  return names.map((name, i) => ({ name, image: images[i] || '' }));
}

/** Rows of a Table response; columns are found by name, so their order does not matter. */
function fromTable(kind: TrackedKind, namespace: string, t: KubeTable): Workload[] {
  const cols = (t.columnDefinitions || []).map(c => c.name.toLowerCase());
  const at = (cells: unknown[], name: string) => {
    const i = cols.indexOf(name);
    return i >= 0 ? cells[i] : undefined;
  };
  return (t.rows || []).flatMap(row => {
    const cells = row.cells || [];
    const meta = row.object?.metadata;
    const name = meta?.name || String(at(cells, 'name') ?? '');
    if (!name) return [];
    let ready = 0;
    let desired = 0;
    let updated: number | undefined;
    if (kind === 'DaemonSet') {
      desired = num(at(cells, 'desired')) ?? 0;
      ready = num(at(cells, 'ready')) ?? 0;
      updated = num(at(cells, 'up-to-date'));
    } else {
      const f = fraction(at(cells, 'ready'));
      if (f) [ready, desired] = f;
      updated = num(at(cells, 'up-to-date'));
    }
    return [
      {
        kind,
        namespace: meta?.namespace || namespace,
        name,
        ready,
        desired,
        updated,
        containers: zipContainers(list(at(cells, 'containers')), list(at(cells, 'images'))),
        labels: meta?.labels,
      },
    ];
  });
}

function fromObject(kind: TrackedKind, namespace: string, o: WorkloadJson): Workload {
  const s = o.status || {};
  const containers = (o.spec?.template?.spec?.containers || []).map(c => ({
    name: c.name,
    image: c.image || '',
  }));
  const base = {
    kind,
    namespace: o.metadata.namespace || namespace,
    name: o.metadata.name,
    containers,
    labels: o.metadata.labels,
  };
  if (kind === 'DaemonSet')
    return {
      ...base,
      desired: s.desiredNumberScheduled ?? 0,
      ready: s.numberReady ?? 0,
      updated: s.updatedNumberScheduled,
    };
  return {
    ...base,
    desired: o.spec?.replicas ?? s.replicas ?? 0,
    ready: s.readyReplicas ?? 0,
    updated: s.updatedReplicas,
  };
}

/** Workloads from a list response, whichever format the server answered in. */
export function workloadsFrom(kind: TrackedKind, namespace: string, body: unknown): Workload[] {
  const b = body as KubeTable & KubeList<WorkloadJson>;
  if (b?.kind === 'Table') return fromTable(kind, namespace, b);
  return (b?.items || []).map(o => fromObject(kind, namespace, o));
}

/** Whether a workload list could be read. */
export type LoadState = 'ok' | 'forbidden' | 'error' | 'skipped';

export const loadKey = (kind: string, namespace: string) => `${kind}|${namespace}`;
const workloadKey = (kind: string, namespace: string, name: string) =>
  `${kind}|${namespace}|${name}`;

export interface WorkloadIndex {
  byKey: Map<string, Workload>;
  all: Workload[];
  /** Per loadKey(kind, namespace). */
  loads: Map<string, LoadState>;
}

export function indexWorkloads(
  lists: Array<{ kind: TrackedKind; namespace: string; state: LoadState; items: Workload[] }>
): WorkloadIndex {
  const byKey = new Map<string, Workload>();
  const loads = new Map<string, LoadState>();
  const all: Workload[] = [];
  for (const l of lists) {
    loads.set(loadKey(l.kind, l.namespace), l.state);
    for (const w of l.items) {
      const k = workloadKey(w.kind, w.namespace, w.name);
      if (byKey.has(k)) continue;
      byKey.set(k, w);
      all.push(w);
    }
  }
  return { byKey, all, loads };
}

export interface Joined {
  workloads: Workload[];
  /** Listed by the release but not found, although their list was read. */
  missing: ObjectRef[];
  /** Workload kinds the table does not track (Jobs, CronJobs, bare ReplicaSets and Pods). */
  untracked: ObjectRef[];
  /** A list the join needed answered 403. */
  forbidden: boolean;
  /** A list the join needed failed or was not loaded. */
  unknown: boolean;
}

/**
 * The workloads of one release: those its object list names, matched by namespace and name;
 * without an object list, those carrying its release labels.
 */
export function joinWorkloads(
  r: ReleaseJson,
  objects: ObjectRef[] | null,
  index: WorkloadIndex,
  namespaces: string[]
): Joined {
  const out: Joined = {
    workloads: [],
    missing: [],
    untracked: [],
    forbidden: false,
    unknown: false,
  };
  const note = (kind: string, ns: string) => {
    const s = index.loads.get(loadKey(kind, ns));
    if (s === 'forbidden') out.forbidden = true;
    else if (s !== 'ok') out.unknown = true;
    return s;
  };
  if (objects) {
    for (const o of objects.filter(isWorkload)) {
      if (!isTracked(o)) {
        out.untracked.push(o);
        continue;
      }
      const w = index.byKey.get(workloadKey(o.kind, o.namespace, o.name));
      if (w) out.workloads.push(w);
      else if (note(o.kind, o.namespace) === 'ok') out.missing.push(o);
    }
    return out;
  }
  const name = r.metadata.name;
  const ns = r.metadata.namespace || '';
  for (const w of index.all) {
    const l = w.labels || {};
    if (l[RELEASE_NAME_LABEL] !== name) continue;
    if (
      l[RELEASE_NAMESPACE_LABEL]
        ? l[RELEASE_NAMESPACE_LABEL] !== ns
        : !namespaces.includes(w.namespace)
    )
      continue;
    out.workloads.push(w);
  }
  if (!out.workloads.length)
    for (const n of namespaces)
      for (const k of ['Deployment', 'StatefulSet', 'DaemonSet']) note(k, n);
  return out;
}

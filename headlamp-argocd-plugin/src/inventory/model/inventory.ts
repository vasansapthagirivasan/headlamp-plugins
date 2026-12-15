/**
 * The inventory: one row per release object, classified as runtime or config-only, joined to its
 * workloads, with the business fields (software, client, instance) the rules give it; plus the
 * workload lists a set of releases needs, and filtering and sorting. Pure: no Headlamp imports.
 */
import {
  Facts,
  factsOf,
  isTracked,
  isWorkload,
  ObjectRef,
  renderedObjects,
  Status,
  StatusKind,
  statusOf,
  targetNamespace,
  TRACKED_KINDS,
  TrackedKind,
} from './release';
import {
  DEFAULT_CLIENT_FROM,
  DEFAULT_INSTANCE_FROM,
  readField,
  Rule,
  ruleFor,
  VersionFrom,
} from './rules';
import { Images, imagesOf, imageTag, Running, RunningKind, runningOf } from './running';
import { ReleaseJson } from './types';
import { Joined, joinWorkloads, WorkloadIndex } from './workloads';

/** How a row was classified (state machine D of the design). */
export type Inclusion =
  | 'runtime' // the object list names a workload, or labelled workloads were found
  | 'config-only' // the object list names only configuration
  | 'inferred-runtime' // no object list, nothing found, but the release is not healthy
  | 'inferred-config'; // no object list, nothing found, release healthy

export interface Row extends Facts {
  key: string;
  name: string;
  /** The release object's namespace. */
  namespace: string;
  /** Where its workloads run. */
  target: string;
  software: string;
  client?: string;
  clientFrom?: string;
  instance: string;
  instanceFrom?: string;
  /** The version the Version column shows, and what it is. */
  shown?: string;
  shownFrom: VersionFrom;
  status: Status;
  inclusion: Inclusion;
  configOnly: boolean;
  objects: ObjectRef[] | null;
  joined: Joined;
  running: Running;
  images: Images;
  duplicate: boolean;
  release: ReleaseJson;
}

export interface Fields {
  rules: Rule[];
  clientFrom: string[];
  instanceFrom: string[];
}

export const DEFAULT_FIELDS: Fields = {
  rules: [],
  clientFrom: DEFAULT_CLIENT_FROM,
  instanceFrom: DEFAULT_INSTANCE_FROM,
};

export const rowKey = (r: ReleaseJson) => `${r.metadata.namespace || ''}/${r.metadata.name}`;

export function classify(
  objects: ObjectRef[] | null,
  joined: Joined,
  status: StatusKind
): Inclusion {
  if (objects) return objects.some(isWorkload) ? 'runtime' : 'config-only';
  if (joined.workloads.length) return 'runtime';
  // Nothing to go by: a release that is not healthy is never hidden.
  return status === 'healthy' || status === 'suspended' ? 'inferred-config' : 'inferred-runtime';
}

export function buildRows(releases: ReleaseJson[], index: WorkloadIndex, fields: Fields): Row[] {
  const rows = releases.map(r => {
    const facts = factsOf(r);
    const status = statusOf(r);
    const objects = renderedObjects(r);
    const target = targetNamespace(r);
    const namespaces = [...new Set([target, r.metadata.namespace || ''])].filter(Boolean);
    const joined = joinWorkloads(r, objects, index, namespaces);
    const inclusion = classify(objects, joined, status.kind);
    const configOnly = inclusion === 'config-only' || inclusion === 'inferred-config';
    // An unreadable workload list must not make a runtime release look config-only.
    const unknownJoin =
      !objects && !joined.workloads.length && (joined.forbidden || joined.unknown);
    const rule = ruleFor(fields.rules, r, facts.chart);
    const client = readField(r, rule?.client || fields.clientFrom, facts.chart);
    const instance = readField(r, rule?.instance || fields.instanceFrom, facts.chart);
    const images = imagesOf(r.metadata.name, joined.workloads);
    const shownFrom = rule?.version || 'chart';
    const shown =
      shownFrom === 'app'
        ? facts.appVersion
        : shownFrom === 'image' && images.main
        ? imageTag(images.main.image)
        : facts.version;
    return {
      ...facts,
      key: rowKey(r),
      name: r.metadata.name,
      namespace: r.metadata.namespace || '',
      target,
      software: rule?.software || facts.chart || r.metadata.name,
      client: client?.value,
      clientFrom: client?.from,
      instance: instance?.value || r.metadata.name,
      instanceFrom: instance?.from,
      shown,
      shownFrom,
      status,
      inclusion: unknownJoin ? 'inferred-runtime' : inclusion,
      configOnly: unknownJoin ? false : configOnly,
      objects,
      joined,
      running: runningOf(unknownJoin ? false : configOnly, joined, status),
      images,
      duplicate: false,
      release: r,
    } as Row;
  });
  const seen = new Map<string, number>();
  for (const row of rows) seen.set(row.instance, (seen.get(row.instance) || 0) + 1);
  for (const row of rows) row.duplicate = (seen.get(row.instance) || 0) > 1;
  return rows;
}

/** One workload list to read: a kind in a namespace, with labels when a release needs them. */
export interface ListNeed {
  kind: TrackedKind;
  namespace: string;
  /** Labels are needed to join releases without an object list. */
  labels: boolean;
}

/**
 * The workload lists the given releases need: for releases with an object list, only the kinds
 * and namespaces it names; for the others, all tracked kinds in their namespaces, with labels.
 */
export function listsNeeded(releases: ReleaseJson[]): ListNeed[] {
  const needs = new Map<string, ListNeed>();
  const add = (kind: TrackedKind, namespace: string, labels: boolean) => {
    if (!namespace) return;
    const k = `${kind}|${namespace}`;
    const had = needs.get(k);
    needs.set(k, { kind, namespace, labels: labels || !!had?.labels });
  };
  for (const r of releases) {
    const objects = renderedObjects(r);
    if (objects) {
      for (const o of objects) if (isTracked(o)) add(o.kind as TrackedKind, o.namespace, false);
    } else {
      for (const ns of new Set([targetNamespace(r), r.metadata.namespace || '']))
        for (const k of TRACKED_KINDS) add(k, ns, true);
    }
  }
  return [...needs.values()].sort(
    (a, b) => a.namespace.localeCompare(b.namespace) || a.kind.localeCompare(b.kind)
  );
}

// ----- Filters -----

export type Within = '' | '24h' | '7d' | '30d';
export const WITHIN_MS: Record<Exclude<Within, ''>, number> = {
  '24h': 24 * 3600e3,
  '7d': 7 * 24 * 3600e3,
  '30d': 30 * 24 * 3600e3,
};

/** Running filter values: a chip kind, or "notready" for ready rows with replicas missing. */
export type RunningFilter = '' | RunningKind | 'notready';

export interface Filters {
  software?: string;
  client?: string;
  status?: StatusKind | '';
  running?: RunningFilter;
  within?: Within;
  q?: string;
  /** Show config-only releases too. */
  configOnly?: boolean;
}

export const isNotReady = (r: Row) =>
  (r.running.kind === 'ready' && (r.running.tone === 'warn' || r.running.tone === 'bad')) ||
  (r.running.kind === 'none' && !r.configOnly);

function runningMatches(r: Row, f: RunningFilter): boolean {
  if (!f) return true;
  if (f === 'notready') return isNotReady(r);
  if (f === 'ready') return r.running.kind === 'ready' && r.running.tone === 'ok';
  return r.running.kind === f;
}

const searchText = (r: Row) =>
  [
    r.software,
    r.name,
    r.namespace,
    r.target,
    r.client,
    r.instance,
    r.chart,
    r.version,
    r.appVersion,
    ...r.images.all.map(i => `${i.container} ${i.image}`),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

export function filterRows(rows: Row[], f: Filters, now = Date.now()): Row[] {
  const terms = (f.q || '').toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter(r => {
    if (!f.configOnly && r.configOnly) return false;
    if (f.software && r.software !== f.software) return false;
    if (f.client && (r.client || '') !== f.client) return false;
    if (f.status && r.status.kind !== f.status) return false;
    if (!runningMatches(r, f.running || '')) return false;
    if (f.within) {
      const t = r.deployedAt ? Date.parse(r.deployedAt) : NaN;
      if (Number.isNaN(t) || now - t > WITHIN_MS[f.within]) return false;
    }
    if (terms.length) {
      const text = searchText(r);
      if (!terms.every(t => text.includes(t))) return false;
    }
    return true;
  });
}

// ----- Sorting -----

export type SortKey =
  | 'software'
  | 'name'
  | 'client'
  | 'instance'
  | 'namespace'
  | 'version'
  | 'running'
  | 'status'
  | 'deployed';

const STATUS_ORDER: Record<StatusKind, number> = {
  failed: 0,
  progressing: 1,
  unknown: 2,
  suspended: 3,
  healthy: 4,
};

/** Worst first: nothing ready, partly ready, rolling out, unknown, no permission, ready. */
function runningRank(r: Row): number {
  const x = r.running;
  if (x.kind === 'ready')
    return x.tone === 'bad' ? 0 : x.tone === 'warn' ? 1 : x.tone === 'idle' ? 5 : 6;
  if (x.kind === 'none') return r.configOnly ? 7 : 0;
  return { progressing: 2, unknown: 3, forbidden: 4 }[x.kind];
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function sortRows(rows: Row[], key: SortKey, desc: boolean): Row[] {
  const val = (r: Row): string | number => {
    switch (key) {
      case 'software':
        return r.software;
      case 'name':
        return r.name;
      case 'client':
        return r.client || '';
      case 'instance':
        return r.instance;
      case 'namespace':
        return r.target;
      case 'version':
        return r.shown || '';
      case 'running':
        return runningRank(r);
      case 'status':
        return STATUS_ORDER[r.status.kind];
      case 'deployed':
        return r.deployedAt ? Date.parse(r.deployedAt) || 0 : 0;
    }
  };
  const out = [...rows].sort((a, b) => {
    const x = val(a);
    const y = val(b);
    const c =
      typeof x === 'number' && typeof y === 'number'
        ? x - y
        : collator.compare(String(x), String(y));
    return c || collator.compare(a.key, b.key);
  });
  return desc ? out.reverse() : out;
}

/** Values of a field with how many rows have each, for the filter dropdowns. */
export function facet(rows: Row[], pick: (r: Row) => string | undefined): Array<[string, number]> {
  const m = new Map<string, number>();
  for (const r of rows) {
    const v = pick(r);
    if (v) m.set(v, (m.get(v) || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => collator.compare(a[0], b[0]));
}

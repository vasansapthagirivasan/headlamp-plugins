/**
 * Field-level differences between two versions of an object (a Pod template, a rendered
 * manifest). Objects are flattened to "path → value"; list items with a name are keyed by it
 * ("containers[web].image"), so a reordered list is not a change. Server-managed noise
 * (managedFields, resourceVersion, status, rollout hashes) is ignored.
 */

export type ChangeKind = 'added' | 'removed' | 'changed';

export interface FieldChange {
  path: string;
  kind: ChangeKind;
  from?: string;
  to?: string;
}

const IGNORED_PREFIXES = [
  'metadata.managedFields',
  'metadata.resourceVersion',
  'metadata.uid',
  'metadata.generation',
  'metadata.creationTimestamp',
  'metadata.ownerReferences',
  'metadata.labels.pod-template-hash',
  'metadata.labels.controller-revision-hash',
  'metadata.annotations.deployment.kubernetes.io/revision',
  'metadata.annotations.kubectl.kubernetes.io/last-applied-configuration',
  'metadata.annotations.kubectl.kubernetes.io/restartedAt',
  'status',
  '$patch',
];

/** Fields whose change matters more than others, shown first. */
const KEY_FIELDS = ['image', 'replicas', 'env', 'resources', 'args', 'command', 'ports', 'version'];

const KEYS = ['name', 'mountPath', 'containerPort', 'key', 'path', 'ip', 'type'];

function itemKey(item: unknown, i: number): string {
  if (item && typeof item === 'object') {
    const o = item as Record<string, unknown>;
    const k = KEYS.find(x => typeof o[x] === 'string' || typeof o[x] === 'number');
    if (k) return String(o[k]);
  }
  return String(i);
}

const isIgnored = (path: string) =>
  IGNORED_PREFIXES.some(p => path === p || path.startsWith(`${p}.`) || path.startsWith(`${p}[`));

const join = (base: string, key: string) => (base ? `${base}.${key}` : key);

/** "path → value" for every leaf, values as compact JSON-ish strings. */
export function flatten(
  value: unknown,
  base = '',
  out = new Map<string, string>()
): Map<string, string> {
  if (isIgnored(base) || value === undefined) return out;
  if (Array.isArray(value)) {
    if (!value.length) out.set(base, '[]');
    const scalar = value.every(v => v === null || typeof v !== 'object');
    if (scalar && value.length) {
      out.set(base, value.map(String).join(', '));
      return out;
    }
    value.forEach((v, i) => flatten(v, `${base}[${itemKey(v, i)}]`, out));
    return out;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (!entries.length && base) out.set(base, '{}');
    entries.forEach(([k, v]) => flatten(v, join(base, k), out));
    return out;
  }
  if (base) out.set(base, value === null ? 'null' : String(value));
  return out;
}

const weight = (path: string) => {
  const leaf = path.split('.').pop() ?? '';
  const i = KEY_FIELDS.findIndex(k => leaf.startsWith(k) || path.includes(`.${k}`));
  return i < 0 ? KEY_FIELDS.length : i;
};

export function diffObjects(older: unknown, newer: unknown): FieldChange[] {
  const a = flatten(older);
  const b = flatten(newer);
  const changes: FieldChange[] = [];
  b.forEach((to, path) => {
    const from = a.get(path);
    if (from === undefined) changes.push({ path, kind: 'added', to });
    else if (from !== to) changes.push({ path, kind: 'changed', from, to });
  });
  a.forEach((from, path) => {
    if (!b.has(path)) changes.push({ path, kind: 'removed', from });
  });
  return changes.sort((x, y) => weight(x.path) - weight(y.path) || x.path.localeCompare(y.path));
}

/** Collapses "spec.containers[web].env[A].value" style paths for display. */
export function shortPath(path: string): string {
  const prefix = ['spec.template.spec.', 'spec.template.', 'spec.'].find(p => path.startsWith(p));
  return prefix ? path.slice(prefix.length) : path;
}

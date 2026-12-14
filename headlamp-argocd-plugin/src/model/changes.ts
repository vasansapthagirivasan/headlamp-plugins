/**
 * Who changed what in a live object, from metadata.managedFields: each field manager, its last
 * operation and time, and the field paths it owns. Used to explain drift ("someone scaled this
 * with kubectl") without a Git diff, which only argocd-server can compute.
 * Pure: no Headlamp imports.
 */

export interface ManagedFieldsEntry {
  manager?: string;
  operation?: string;
  time?: string;
  subresource?: string;
  fieldsV1?: Record<string, unknown>;
}

export interface FieldOwner {
  manager: string;
  operation: string;
  time?: string;
  subresource?: string;
  /** Owned field paths ("spec.replicas", "spec.template.spec.containers[name=web].image"). */
  fields: string[];
  /** Argo CD's own controller. */
  argo: boolean;
}

/** One fieldsV1 key as a path part: "f:spec" → "spec", 'k:{"name":"web"}' → "[name=web]". */
function part(key: string): string | null {
  if (key === '.') return null;
  if (key.startsWith('f:')) return key.slice(2);
  if (key.startsWith('k:')) {
    try {
      const o = JSON.parse(key.slice(2)) as Record<string, unknown>;
      return `[${Object.entries(o)
        .map(([k, v]) => `${k}=${v}`)
        .join(',')}]`;
    } catch {
      return `[${key.slice(2)}]`;
    }
  }
  if (key.startsWith('v:')) return `[${key.slice(2)}]`;
  if (key.startsWith('i:')) return `[${key.slice(2)}]`;
  return key;
}

const join = (base: string, p: string) =>
  !base ? p : p.startsWith('[') ? base + p : `${base}.${p}`;

/** Leaf paths of a fieldsV1 tree. */
export function fieldPaths(tree: Record<string, unknown> | undefined, base = ''): string[] {
  const out: string[] = [];
  for (const [key, child] of Object.entries(tree || {})) {
    const p = part(key);
    if (p === null) continue;
    const path = join(base, p);
    const sub = child && typeof child === 'object' ? (child as Record<string, unknown>) : {};
    const inner = Object.keys(sub).filter(k => k !== '.');
    if (inner.length) out.push(...fieldPaths(sub, path));
    else out.push(path);
  }
  return out;
}

/** Field managers of an object, newest change first. */
export function fieldOwners(entries: ManagedFieldsEntry[] | undefined): FieldOwner[] {
  return (entries || [])
    .map(e => ({
      manager: e.manager || '(unknown)',
      operation: e.operation || '',
      time: e.time,
      subresource: e.subresource,
      fields: fieldPaths(e.fieldsV1),
      argo: /argocd/i.test(e.manager || ''),
    }))
    .sort((a, b) => (b.time || '').localeCompare(a.time || ''));
}

/**
 * Fields that someone other than Argo CD changed after Argo CD last applied the object: the
 * likely cause of drift. Status updates and Kubernetes' own controllers are left out.
 */
export function suspectChanges(owners: FieldOwner[]): FieldOwner[] {
  const argoTime = owners.find(o => o.argo)?.time || '';
  return owners.filter(
    o =>
      !o.argo &&
      o.subresource !== 'status' &&
      o.operation !== '' &&
      !/^kube-|controller-manager$/.test(o.manager) &&
      (!argoTime || (o.time || '') > argoTime)
  );
}

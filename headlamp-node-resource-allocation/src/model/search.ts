/**
 * Multi-term workload search. Each chip in the search box is one term:
 *
 *   db          plain word: matches name, namespace, kind or a label (any word may match)
 *   ns:shop     namespace contains "shop" (several values: "ns:shop, team-a")
 *   kind:sts    kind starts with the value ("kind:StatefulSet", "kind:state")
 *   label:tier=db  a label "key=value" contains the value
 *   -test       excludes anything a plain "test" would match
 *
 * Values within one field are alternatives (or); different fields must all match (and).
 * Generated labels (UIDs, template hashes, Pod indexes) are never searched: a random UID such as
 * "1efdbbfc-…" would otherwise match short words like "db".
 */

export interface SearchQuery {
  words: string[];
  namespaces: string[];
  kinds: string[];
  labels: string[];
  exclude: string[];
}

export interface Searchable {
  name: string;
  namespace: string;
  kind: string;
  podLabels?: Record<string, string>;
}

export interface SearchResult {
  ok: boolean;
  /** Why the row matched the plain words, for example "label tier=db"; undefined without words. */
  reason?: string;
}

type Field = 'namespaces' | 'kinds' | 'labels';

const PREFIX: Record<string, Field> = {
  ns: 'namespaces',
  namespace: 'namespaces',
  kind: 'kinds',
  label: 'labels',
};

/** Labels Kubernetes or controllers generate per object or revision: never useful to search. */
const GENERATED_LABELS = new Set([
  'pod-template-hash',
  'rollouts-pod-template-hash',
  'controller-revision-hash',
  'pod-template-generation',
  'controller-uid',
  'batch.kubernetes.io/controller-uid',
  'batch.kubernetes.io/job-completion-index',
  'statefulset.kubernetes.io/pod-name',
  'apps.kubernetes.io/pod-index',
]);

// A Kubernetes UID: accepts "1efdbbfc-f6ee-4f57-9b82-9ff7a060982f", rejects "db-primary".
// https://regex101.com/?regex=%5E%5B0-9a-f%5D%7B8%7D-%5B0-9a-f%5D%7B4%7D-%5B0-9a-f%5D%7B4%7D-%5B0-9a-f%5D%7B4%7D-%5B0-9a-f%5D%7B12%7D%24&testString=1efdbbfc-f6ee-4f57-9b82-9ff7a060982f
const UID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isGeneratedLabel = (key: string, value: string): boolean =>
  GENERATED_LABELS.has(key) || UID_RE.test(value);

const EMPTY: SearchQuery = { words: [], namespaces: [], kinds: [], labels: [], exclude: [] };

const splitValues = (v: string): string[] =>
  v
    .split(',')
    .map(x => x.trim().toLowerCase())
    .filter(Boolean);

/** One chip -> the fields it adds to; unknown "x:y" prefixes are treated as plain words. */
function addTerm(q: SearchQuery, raw: string): SearchQuery {
  const term = raw.trim();
  if (!term) return q;
  if (term.startsWith('-') && term.length > 1) {
    return { ...q, exclude: [...q.exclude, ...splitValues(term.slice(1))] };
  }
  const colon = term.indexOf(':');
  const field = colon > 0 ? PREFIX[term.slice(0, colon).toLowerCase()] : undefined;
  if (field) return { ...q, [field]: [...q[field], ...splitValues(term.slice(colon + 1))] };
  return { ...q, words: [...q.words, ...splitValues(term)] };
}

export const parseTerms = (terms: string[]): SearchQuery => terms.reduce(addTerm, EMPTY);

export const isEmptyQuery = (q: SearchQuery): boolean =>
  Object.values(q).every(values => values.length === 0);

const searchableLabels = (w: Searchable): string[] =>
  Object.entries(w.podLabels ?? {})
    .filter(([k, v]) => !isGeneratedLabel(k, v))
    .map(([k, v]) => `${k}=${v}`.toLowerCase());

/** Where a plain word matches, as shown next to the row; null when it does not match. */
function wordReason(w: Searchable, labels: string[], word: string): string | null {
  if (w.name.toLowerCase().includes(word)) return word;
  if (w.namespace.toLowerCase().includes(word)) return `namespace ${w.namespace}`;
  if (w.kind.toLowerCase().includes(word)) return `kind ${w.kind}`;
  const label = labels.find(l => l.includes(word));
  return label ? `label ${label}` : null;
}

export function searchMatch(w: Searchable, q: SearchQuery): SearchResult {
  const labels = searchableLabels(w);
  const ns = w.namespace.toLowerCase();
  const kind = w.kind.toLowerCase();
  const fieldsOk =
    (!q.namespaces.length || q.namespaces.some(v => ns.includes(v))) &&
    (!q.kinds.length || q.kinds.some(v => kind.startsWith(v))) &&
    (!q.labels.length || q.labels.some(v => labels.some(l => l.includes(v)))) &&
    !q.exclude.some(v => wordReason(w, labels, v) !== null);
  if (!fieldsOk) return { ok: false };
  if (!q.words.length) return { ok: true };
  const reason = q.words.map(v => wordReason(w, labels, v)).find(r => r !== null);
  return reason ? { ok: true, reason } : { ok: false };
}

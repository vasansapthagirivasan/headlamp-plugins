/** Label selector semantics exactly as the API server applies them. */
import { LabelSelector, LabelSelectorRequirement } from './types';

type Labels = Record<string, string> | undefined;

const OPS: Record<
  string,
  (labels: Record<string, string>, r: LabelSelectorRequirement) => boolean
> = {
  In: (l, r) => r.key in l && (r.values ?? []).includes(l[r.key]),
  NotIn: (l, r) => !(r.key in l) || !(r.values ?? []).includes(l[r.key]),
  Exists: (l, r) => r.key in l,
  DoesNotExist: (l, r) => !(r.key in l),
  // Node selector operators (node affinity); values hold one integer.
  Gt: (l, r) => r.key in l && Number(l[r.key]) > Number(r.values?.[0]),
  Lt: (l, r) => r.key in l && Number(l[r.key]) < Number(r.values?.[0]),
};

export function requirementMatches(labels: Labels, r: LabelSelectorRequirement): boolean {
  const op = OPS[r.operator];
  return op ? op(labels ?? {}, r) : false;
}

/**
 * metav1.LabelSelector: an empty selector ({}) matches everything; a null selector matches
 * nothing. Unknown operators never match (fail closed).
 */
export function selectorMatches(
  selector: LabelSelector | null | undefined,
  labels: Labels
): boolean {
  if (!selector) return false;
  const l = labels ?? {};
  const byLabel = Object.entries(selector.matchLabels ?? {}).every(([k, v]) => l[k] === v);
  return byLabel && (selector.matchExpressions ?? []).every(r => requirementMatches(l, r));
}

/** Service-style selector (map): an empty map selects nothing (the Service has no endpoints). */
export function mapSelectorMatches(selector: Record<string, string> | undefined, labels: Labels) {
  const entries = Object.entries(selector ?? {});
  if (!entries.length) return false;
  const l = labels ?? {};
  return entries.every(([k, v]) => l[k] === v);
}

export function selectorText(selector: LabelSelector | null | undefined): string {
  if (!selector) return '(none)';
  const parts = [
    ...Object.entries(selector.matchLabels ?? {}).map(([k, v]) => `${k}=${v}`),
    ...(selector.matchExpressions ?? []).map(
      r => `${r.key} ${r.operator}${r.values?.length ? ` (${r.values.join(', ')})` : ''}`
    ),
  ];
  return parts.length ? parts.join(', ') : 'all';
}

export const mapSelectorText = (selector: Record<string, string> | undefined): string =>
  Object.entries(selector ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join(', ') || '(none)';

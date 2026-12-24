/**
 * Scheduling pre-check: re-runs the kube-scheduler FILTER plugins that are fully determined by the
 * Node and Pod objects we already hold. Anything that needs other state (other Pods' labels,
 * volumes, ports, devices) is reported as not evaluated rather than guessed.
 *
 *   NodeUnschedulable  · TaintToleration (NoSchedule, NoExecute)
 *   NodeAffinity (nodeSelector + required node affinity) · NodeResourcesFit (all resources + pods)
 *
 * NotReady nodes need no separate check: the node lifecycle controller taints them
 * node.kubernetes.io/not-ready / unreachable, which TaintToleration then rejects.
 */
import { NodeAllocation, Taint } from './aggregate';
import { NodeSelectorRequirement, NodeSelectorTerm, PodSpecLike, Toleration } from './podResources';

export type CheckId = 'unschedulable' | 'taints' | 'affinity' | 'resources';

export const CHECK_LABEL: Record<CheckId, string> = {
  unschedulable: 'Node cordoned',
  taints: 'Taints tolerated',
  affinity: 'Node selector / affinity',
  resources: 'Requested resources fit',
};

/** Filters the plugin cannot evaluate from Node and Pod objects alone. */
export const NOT_EVALUATED = [
  'Inter-pod affinity / anti-affinity',
  'Topology spread constraints',
  'Volumes (binding, zone, attach limits)',
  'Host ports',
  'Dynamic resource allocation (ResourceClaims)',
];

export interface CheckResult {
  id: CheckId;
  pass: boolean;
  /** Why it failed, in the scheduler's terms. */
  detail?: string;
}

export interface NodeVerdict {
  node: string;
  pass: boolean;
  checks: CheckResult[];
  /** Per resource: free minus request (negative = short by that much). */
  shortfall: Record<string, number>;
}

const UNSCHEDULABLE_TAINT: Taint = {
  key: 'node.kubernetes.io/unschedulable',
  effect: 'NoSchedule',
};

/** Toleration matching as in k8s.io/api/core/v1 Toleration.ToleratesTaint. */
export function tolerates(t: Toleration, taint: Taint): boolean {
  if (t.effect && t.effect !== taint.effect) return false;
  if (t.operator === 'Exists') return !t.key || t.key === taint.key;
  if (t.key !== taint.key) return false;
  return (t.operator ?? 'Equal') === 'Equal' && (t.value ?? '') === (taint.value ?? '');
}

const isHard = (t: Taint): boolean => t.effect === 'NoSchedule' || t.effect === 'NoExecute';

export function untoleratedTaints(tolerations: Toleration[], taints: Taint[]): Taint[] {
  return taints.filter(isHard).filter(taint => !tolerations.some(t => tolerates(t, taint)));
}

// Gt/Lt compare label values as integers: accepts "8" or "-3", rejects "8.5" and "eight".
// https://regex101.com/?regex=%5E-%3F%5Cd%2B%24&testString=-3
const INTEGER_RE = /^-?\d+$/;

const asNumber = (s: string | undefined): number | null => {
  if (s === undefined || !INTEGER_RE.test(s)) return null;
  return parseInt(s, 10);
};

const OPERATORS: Record<string, (v: string | undefined, values: string[]) => boolean> = {
  In: (v, values) => v !== undefined && values.includes(v),
  NotIn: (v, values) => v === undefined || !values.includes(v),
  Exists: v => v !== undefined,
  DoesNotExist: v => v === undefined,
  Gt: (v, values) => {
    const n = asNumber(v);
    const bound = asNumber(values[0]);
    return n !== null && bound !== null && n > bound;
  },
  Lt: (v, values) => {
    const n = asNumber(v);
    const bound = asNumber(values[0]);
    return n !== null && bound !== null && n < bound;
  },
};

function requirementMatches(req: NodeSelectorRequirement, value: string | undefined): boolean {
  const op = OPERATORS[req.operator];
  return op ? op(value, req.values ?? []) : false;
}

/** Terms are ORed; expressions and fields inside a term are ANDed. An empty term matches nothing. */
export function termMatches(term: NodeSelectorTerm, node: NodeAllocation): boolean {
  const exprs = term.matchExpressions ?? [];
  const fields = term.matchFields ?? [];
  if (exprs.length === 0 && fields.length === 0) return false;
  return (
    exprs.every(r => requirementMatches(r, node.labels[r.key])) &&
    fields.every(r => requirementMatches(r, r.key === 'metadata.name' ? node.name : undefined))
  );
}

function affinityCheck(spec: PodSpecLike, node: NodeAllocation): CheckResult {
  const selector = Object.entries(spec.nodeSelector ?? {});
  const mismatch = selector.filter(([k, v]) => node.labels[k] !== v);
  if (mismatch.length) {
    return {
      id: 'affinity',
      pass: false,
      detail: `nodeSelector ${mismatch.map(([k, v]) => `${k}=${v}`).join(', ')} not on node`,
    };
  }
  const terms =
    spec.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms;
  if (terms && terms.length && !terms.some(t => termMatches(t, node))) {
    return { id: 'affinity', pass: false, detail: 'required node affinity matches no term' };
  }
  return { id: 'affinity', pass: true };
}

/** Free minus requested per resource the Pod asks for; resources the node lacks count as 0 free. */
export function resourceShortfall(
  need: Record<string, number>,
  node: NodeAllocation
): Record<string, number> {
  const entries = Object.entries(need)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => [k, (node.allocatableAll[k] ?? 0) - (node.requested[k] ?? 0) - v] as const);
  return Object.fromEntries(entries);
}

export function checkNode(
  spec: PodSpecLike,
  need: Record<string, number>,
  node: NodeAllocation
): NodeVerdict {
  const tolerations = spec.tolerations ?? [];
  const cordoned =
    !!node.info?.unschedulable && !tolerations.some(t => tolerates(t, UNSCHEDULABLE_TAINT));
  const blocking = untoleratedTaints(tolerations, node.taints);
  const shortfall = resourceShortfall(need, node);
  const short = Object.entries(shortfall).filter(([, v]) => v < 0);
  const checks: CheckResult[] = [
    { id: 'unschedulable', pass: !cordoned, detail: cordoned ? 'node is cordoned' : undefined },
    {
      id: 'taints',
      pass: blocking.length === 0,
      detail: blocking.length
        ? blocking.map(t => `${t.key}${t.value ? `=${t.value}` : ''}:${t.effect}`).join(', ')
        : undefined,
    },
    affinityCheck(spec, node),
    {
      id: 'resources',
      pass: short.length === 0,
      detail: short.length ? `Insufficient ${short.map(([k]) => k).join(', ')}` : undefined,
    },
  ];
  return { node: node.name, pass: checks.every(c => c.pass), checks, shortfall };
}

export function checkAllNodes(
  spec: PodSpecLike | undefined,
  need: Record<string, number>,
  nodes: NodeAllocation[]
): NodeVerdict[] {
  return nodes.map(n => checkNode(spec ?? {}, need, n));
}

/** How many nodes fail each check: the plugin's own "0/N nodes are available" breakdown. */
export function failureSummary(verdicts: NodeVerdict[]): Array<{ id: CheckId; nodes: number }> {
  const ids = Object.keys(CHECK_LABEL) as CheckId[];
  return ids
    .map(id => ({
      id,
      nodes: verdicts.filter(v => v.checks.some(c => c.id === id && !c.pass)).length,
    }))
    .filter(e => e.nodes > 0);
}

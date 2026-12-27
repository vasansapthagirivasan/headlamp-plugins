/**
 * Turns kube-scheduler FailedScheduling messages into reasons the UI can group by.
 * Message shape: "0/70 nodes are available: 62 Insufficient cpu, 6 node(s) had untolerated taint {k: v}. preemption: ..."
 */

export type ReasonCategory =
  | 'insufficient-cpu'
  | 'insufficient-memory'
  | 'insufficient-ephemeral'
  | 'insufficient-other'
  | 'taint'
  | 'node-affinity'
  | 'pod-affinity'
  | 'topology-spread'
  | 'volume'
  | 'node-unschedulable'
  | 'node-not-ready'
  | 'host-port'
  | 'pod-capacity'
  | 'scheduling-gated'
  | 'unknown';

export const REASON_LABEL: Record<ReasonCategory, string> = {
  'insufficient-cpu': 'Insufficient CPU',
  'insufficient-memory': 'Insufficient memory',
  'insufficient-ephemeral': 'Insufficient ephemeral storage',
  'insufficient-other': 'Insufficient extended resource',
  taint: 'Untolerated taint',
  'node-affinity': 'Node selector / affinity mismatch',
  'pod-affinity': 'Pod affinity / anti-affinity',
  'topology-spread': 'Topology spread constraints',
  volume: 'PersistentVolume binding',
  'node-unschedulable': 'Node unschedulable',
  'node-not-ready': 'Node not ready',
  'host-port': 'Host port conflict',
  'pod-capacity': 'Node pod limit reached',
  'scheduling-gated': 'Held by scheduling gates',
  unknown: 'Unknown',
};

/** What an operator usually does next, shown under each reason group. */
export const REASON_HINT: Record<ReasonCategory, string> = {
  'insufficient-cpu':
    'Requests exceed free allocatable CPU. Right-size requests (see Workloads efficiency), add or scale nodes, or check the cluster autoscaler.',
  'insufficient-memory':
    'Requests exceed free allocatable memory. Lower memory requests of idle workloads or add capacity.',
  'insufficient-ephemeral':
    'Requests exceed free allocatable ephemeral-storage (node disk minus system reservations). Lower ephemeral-storage requests, move scratch data to a volume, or add nodes with larger disks.',
  'insufficient-other':
    'An extended resource (GPU, hugepages, device) is exhausted or not advertised by any node.',
  taint:
    'Add a matching toleration, or remove the taint if the node should accept general workloads.',
  'node-affinity':
    'nodeSelector or required node affinity matches no node. Compare the Pod selector with node labels.',
  'pod-affinity':
    'Pod (anti-)affinity rules leave no eligible node. Relax required rules or use preferred.',
  'topology-spread':
    'whenUnsatisfiable: DoNotSchedule with maxSkew cannot be met. Add nodes in the missing domain or relax the constraint.',
  volume:
    'A PersistentVolumeClaim is unbound or its volume is pinned to another zone. Check the PVC and StorageClass.',
  'node-unschedulable': 'Nodes are cordoned. Uncordon them or add schedulable capacity.',
  'node-not-ready': 'Nodes are NotReady or unreachable. Check kubelet and node health.',
  'host-port': 'hostPort is already taken on candidate nodes. Avoid hostPort or spread the Pods.',
  'pod-capacity': 'Nodes hit their max-pods limit (allocatable.pods). Add nodes or raise max-pods.',
  'scheduling-gated':
    'Not a failure: spec.schedulingGates keeps the scheduler from trying until a controller (Kueue, a quota or admission system) removes the gate. Check that controller.',
  unknown: 'No scheduler message yet, or one this plugin does not recognise. Open the Pod events.',
};

/** Higher index wins a tie on node count. */
const PRIORITY: ReasonCategory[] = [
  'volume',
  'insufficient-memory',
  'insufficient-cpu',
  'insufficient-ephemeral',
  'insufficient-other',
  'topology-spread',
  'pod-affinity',
  'node-affinity',
  'taint',
  'host-port',
  'pod-capacity',
  'node-unschedulable',
  'node-not-ready',
];

const MATCHERS: Array<[RegExp, ReasonCategory]> = [
  [/insufficient cpu/i, 'insufficient-cpu'],
  [/insufficient memory/i, 'insufficient-memory'],
  // The scheduler's clause for local storage: accepts "3 Insufficient ephemeral-storage",
  // rejects "Insufficient memory".
  // https://regex101.com/?regex=insufficient%20ephemeral-storage&flags=i&testString=2%20Insufficient%20ephemeral-storage
  [/insufficient ephemeral-storage/i, 'insufficient-ephemeral'],
  [/insufficient [\w./-]+/i, 'insufficient-other'],
  [/untolerated taint|had taint .* that the pod didn't tolerate/i, 'taint'],
  [/pod topology spread|topology spread constraints/i, 'topology-spread'],
  [/pod affinity|pod anti-?affinity|affinity rules/i, 'pod-affinity'],
  [
    /persistentvolumeclaim|persistent volume|volume node affinity|unbound immediate|volume binding|volume zone/i,
    'volume',
  ],
  [/node affinity|node selector|affinity\/selector|didn't match pod's node/i, 'node-affinity'],
  [/unschedulable/i, 'node-unschedulable'],
  [/not ready|unreachable/i, 'node-not-ready'],
  [/free ports|host port/i, 'host-port'],
  [/too many pods/i, 'pod-capacity'],
  // Dynamic resource allocation (ResourceClaims) is a device shortage, like an extended resource.
  [/cannot allocate all claims|resourceclaim|device class/i, 'insufficient-other'],
];

export interface ReasonClause {
  category: ReasonCategory;
  /** Nodes rejected for this reason; 0 when the clause carries no count. */
  nodes: number;
  text: string;
}

export interface SchedulingFailure {
  primary: ReasonCategory;
  clauses: ReasonClause[];
  totalNodes: number | null;
  message: string;
}

function categorize(text: string): ReasonCategory {
  for (const [re, category] of MATCHERS) if (re.test(text)) return category;
  return 'unknown';
}

export function parseSchedulingMessage(message: string): SchedulingFailure {
  const totalMatch = /0\/(\d+) nodes are available/i.exec(message);
  const afterColon = message.includes('available:') ? message.split('available:')[1] : message;
  // Drop the trailing "preemption: ..." sentence, then split on commas outside {braces}.
  // Newer schedulers append sentences ("no new claims to deallocate", "not found"): keep only the
  // first one, which holds the per-node counts.
  const body = afterColon.split(/preemption:/i)[0].split(/\.\s/)[0];
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of body) {
    if (ch === '{') depth++;
    if (ch === '}') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);

  const clauses: ReasonClause[] = parts
    .map(p => p.trim().replace(/[.]+$/, ''))
    .filter(Boolean)
    .map(text => {
      const count = /^(\d+)\s/.exec(text);
      return { category: categorize(text), nodes: count ? parseInt(count[1], 10) : 0, text };
    });

  const ranked = [...clauses]
    .filter(c => c.category !== 'unknown')
    .sort(
      (a, b) => b.nodes - a.nodes || PRIORITY.indexOf(a.category) - PRIORITY.indexOf(b.category)
    );
  return {
    primary: ranked[0]?.category ?? 'unknown',
    clauses,
    totalNodes: totalMatch ? parseInt(totalMatch[1], 10) : null,
    message,
  };
}

export interface EventLike {
  reason?: string;
  message?: string;
  type?: string;
  lastTimestamp?: string;
  eventTime?: string;
  creationTimestamp?: string;
  involvedObject?: { kind?: string; name?: string; namespace?: string; uid?: string };
}

const eventTime = (e: EventLike): number =>
  Date.parse(e.lastTimestamp ?? e.eventTime ?? e.creationTimestamp ?? '') || 0;

/** Latest FailedScheduling event for a Pod, falling back to the PodScheduled condition message. */
export function failureForPod(
  pod: {
    uid?: string;
    namespace: string;
    name: string;
    conditionMessage?: string;
    conditionReason?: string;
    spec?: { schedulingGates?: Array<{ name: string }> };
  },
  events: EventLike[]
): SchedulingFailure | null {
  // A gated Pod has not been tried by the scheduler; any old FailedScheduling event is stale.
  const gates = pod.spec?.schedulingGates ?? [];
  if (gates.length || pod.conditionReason === 'SchedulingGated') {
    const text = gates.length
      ? `Waiting for gate${gates.length === 1 ? '' : 's'}: ${gates.map(g => g.name).join(', ')}`
      : 'Waiting for scheduling gates to be removed';
    return {
      primary: 'scheduling-gated',
      clauses: [{ category: 'scheduling-gated', nodes: 0, text }],
      totalNodes: null,
      message: pod.conditionMessage ?? text,
    };
  }
  const mine = events
    .filter(
      e =>
        e.reason === 'FailedScheduling' &&
        e.involvedObject?.kind !== 'Node' &&
        (e.involvedObject?.uid
          ? e.involvedObject.uid === pod.uid
          : e.involvedObject?.name === pod.name && e.involvedObject?.namespace === pod.namespace)
    )
    .sort((a, b) => eventTime(b) - eventTime(a));
  const message = mine[0]?.message ?? pod.conditionMessage;
  return message ? parseSchedulingMessage(message) : null;
}

export function groupByReason<T extends { failure: SchedulingFailure | null }>(
  items: T[]
): Map<ReasonCategory, T[]> {
  const groups = new Map<ReasonCategory, T[]>();
  for (const item of items) {
    const key = item.failure?.primary ?? 'unknown';
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return groups;
}

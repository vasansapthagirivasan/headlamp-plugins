/**
 * "Why can't this Pod schedule?": one plain-language answer built from the scheduler's own
 * message, the plugin's per-node pre-check and the Pod's PVCs. Resource-only checks are never
 * presented as a fit: when nodes pass every evaluable filter the text says what is NOT evaluated.
 */
import { REASON_LABEL } from './pending';
import { PendingRow } from './pendingInsight';
import { PodSpecLike } from './podResources';
import { formatCpu, formatMemory } from './quantity';
import { CheckId, NodeVerdict } from './scheduling';

export interface PvcLike {
  name: string;
  phase?: string;
  storageClass?: string;
  volumeName?: string;
  /** volume.kubernetes.io/selected-node: WaitForFirstConsumer picked a node. */
  selectedNode?: string;
}

export interface ClaimStatus {
  claim: string;
  state: 'bound' | 'pending' | 'missing' | 'lost' | 'unknown';
  detail: string;
}

/** Status of every PVC the Pod mounts. `pvcs` null = could not list PVCs (permission). */
export function claimStatuses(
  spec: PodSpecLike | undefined,
  pvcs: PvcLike[] | null
): ClaimStatus[] {
  const claims = (spec?.volumes ?? [])
    .map(v => v.persistentVolumeClaim?.claimName)
    .filter((c): c is string => !!c);
  return claims.map(claim => {
    if (pvcs === null)
      return { claim, state: 'unknown', detail: 'Cannot read PVCs in this namespace' };
    const pvc = pvcs.find(p => p.name === claim);
    if (!pvc)
      return { claim, state: 'missing', detail: 'PVC does not exist: the Pod waits for it' };
    if (pvc.phase === 'Bound')
      return { claim, state: 'bound', detail: `Bound to ${pvc.volumeName ?? 'a volume'}` };
    if (pvc.phase === 'Lost')
      return { claim, state: 'lost', detail: 'Its PersistentVolume is gone' };
    return {
      claim,
      state: 'pending',
      detail: `Pending${
        pvc.storageClass ? ` (StorageClass ${pvc.storageClass})` : ' with no StorageClass'
      }: no volume provisioned or matched yet`,
    };
  });
}

const MILLI_PER_CORE = 1000;
/** "64 cores" rather than a bare "64" next to the word cpu. */
const formatCores = (milli: number): string =>
  milli >= MILLI_PER_CORE ? `${formatCpu(milli)} cores` : formatCpu(milli);

const FORMAT: Record<string, (n: number) => string> = {
  cpu: formatCores,
  memory: formatMemory,
  'ephemeral-storage': formatMemory,
};
const fmt = (r: string, n: number) => (FORMAT[r] ?? ((x: number) => x.toLocaleString('en-US')))(n);

const failing = (v: NodeVerdict, id: CheckId) => v.checks.some(c => c.id === id && !c.pass);
const onlyResourcesFail = (v: NodeVerdict) => v.checks.every(c => c.pass || c.id === 'resources');

/** Largest free amount per short resource among nodes that pass every non-resource check. */
function bestFree(
  need: Record<string, number>,
  verdicts: NodeVerdict[]
): Array<{ r: string; need: number; free: number; node: string }> {
  const eligible = verdicts.filter(onlyResourcesFail);
  const short = [
    ...new Set(
      eligible.flatMap(v =>
        Object.entries(v.shortfall)
          .filter(([, d]) => d < 0)
          .map(([r]) => r)
      )
    ),
  ];
  return short.map(r => {
    const best = eligible.reduce(
      (acc, v) => {
        const free = (need[r] ?? 0) + (v.shortfall[r] ?? 0);
        return free > acc.free ? { free, node: v.node } : acc;
      },
      { free: -Infinity, node: '' }
    );
    return { r, need: need[r] ?? 0, free: Math.max(0, best.free), node: best.node };
  });
}

export interface Explanation {
  headline: string;
  points: string[];
  fixes: string[];
  /** True when the plugin's checks cannot account for the failure. */
  beyondChecks: boolean;
}

export function explain(
  row: PendingRow,
  verdicts: NodeVerdict[],
  claims: ClaimStatus[]
): Explanation {
  const total = verdicts.length;
  const passing = verdicts.filter(v => v.pass).length;
  const gates = row.pod.spec?.schedulingGates ?? [];
  const badClaims = claims.filter(c => c.state !== 'bound' && c.state !== 'unknown');
  const scheduler = row.failure
    ? `The scheduler says: ${
        row.failure.clauses.map(c => c.text).join('; ') || REASON_LABEL[row.failure.primary]
      }.`
    : '';

  if (gates.length) {
    return {
      headline: `Held by scheduling gate${gates.length > 1 ? 's' : ''} ${gates
        .map(g => g.name)
        .join(', ')}: the scheduler ignores the Pod until the gate is removed.`,
      points: ['This is intentional: a controller (for example a queueing system) owns the gate.'],
      fixes: ['Check the controller that added the gate; it removes it when the Pod may run.'],
      beyondChecks: false,
    };
  }
  if (row.nominatedNode) {
    return {
      headline: `Preempting on ${row.nominatedNode}: lower-priority Pods are being evicted to make room.`,
      points: ['The Pod binds as soon as the victims terminate (their grace period applies).'],
      fixes: [],
      beyondChecks: false,
    };
  }

  const points: string[] = [];
  const fixes: string[] = [];
  badClaims.forEach(c => {
    points.push(`PVC ${c.claim}: ${c.detail}.`);
    fixes.push(
      c.state === 'missing'
        ? `Create PVC ${c.claim} or fix the claim name in the Pod spec.`
        : `Check the StorageClass / provisioner of PVC ${c.claim}, or a zone mismatch with the nodes.`
    );
  });

  const cordoned = verdicts.filter(v => failing(v, 'unschedulable')).length;
  const tainted = verdicts.filter(v => failing(v, 'taints')).length;
  const affinity = verdicts.filter(v => failing(v, 'affinity')).length;
  if (affinity) {
    const sel = Object.entries(row.pod.spec?.nodeSelector ?? {}).map(([k, v]) => `${k}=${v}`);
    points.push(
      `${affinity} of ${total} nodes do not match the ${
        sel.length ? `nodeSelector ${sel.join(', ')}` : 'required node affinity'
      }.`
    );
    if (affinity === total)
      fixes.push('No node has the required labels: fix the selector / affinity, or label a node.');
  }
  if (tainted) {
    points.push(
      `${tainted} of ${total} nodes have a NoSchedule / NoExecute taint the Pod does not tolerate.`
    );
    if (tainted === total)
      fixes.push('Add a toleration for the taint, or untaint a node meant for this workload.');
  }
  if (cordoned) points.push(`${cordoned} of ${total} nodes are cordoned.`);
  const shortages = bestFree(row.need, verdicts);
  shortages.forEach(s => {
    points.push(
      `Needs ${fmt(s.r, s.need)} ${s.r}; the most free on any otherwise eligible node is ${fmt(
        s.r,
        s.free
      )}${s.node ? ` (${s.node})` : ''}.`
    );
  });
  if (shortages.length) {
    fixes.push(
      `Lower the ${shortages
        .map(s => s.r)
        .join(
          ' / '
        )} request, free capacity by right-sizing idle workloads, or add a node with enough free ${shortages
        .map(s => s.r)
        .join(' / ')}.`
    );
  }

  const spread = (row.pod.spec?.topologySpreadConstraints ?? []).filter(
    t => t.whenUnsatisfiable !== 'ScheduleAnyway'
  );
  const podAffinity =
    !!(row.pod.spec?.affinity as { podAffinity?: unknown; podAntiAffinity?: unknown } | undefined)
      ?.podAffinity ||
    !!(row.pod.spec?.affinity as { podAntiAffinity?: unknown } | undefined)?.podAntiAffinity;

  if (badClaims.length) {
    return {
      headline: `Waiting for storage: PVC ${badClaims.map(c => c.claim).join(', ')} ${
        badClaims.length > 1 ? 'are' : 'is'
      } not bound, so the Pod cannot be placed.`,
      points: scheduler ? [scheduler, ...points] : points,
      fixes,
      beyondChecks: false,
    };
  }
  if (passing > 0) {
    const notEvaluated = [
      spread.length ? `${spread.length} topology spread constraint(s) with DoNotSchedule` : '',
      podAffinity ? 'pod (anti-)affinity' : '',
      claims.length ? 'volume zone / attach limits' : '',
      'host ports',
    ].filter(Boolean);
    return {
      headline: `${passing} of ${total} node${
        passing === 1 ? ' passes' : 's pass'
      } every check this plugin can evaluate, so something it cannot evaluate is blocking. ${scheduler}`.trim(),
      points: [...points, `Not evaluated here: ${notEvaluated.join(', ')}.`],
      fixes: fixes.length
        ? fixes
        : ['Read the scheduler message and events below; they name the exact filter.'],
      beyondChecks: true,
    };
  }
  // The first finding becomes the headline; the rest stay as supporting points.
  const [first, ...rest] = points;
  return {
    headline: `No node passes: ${first ?? 'see the per-node checks below.'}`,
    points: scheduler ? [scheduler, ...rest] : rest,
    fixes,
    beyondChecks: false,
  };
}

/** Human-readable scheduling constraints of the Pod spec. */
export function constraintsOf(
  spec: PodSpecLike | undefined
): Array<{ label: string; values: string[] }> {
  const s = spec ?? {};
  const terms =
    s.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms ??
    [];
  const aff = s.affinity as { podAffinity?: unknown; podAntiAffinity?: unknown } | undefined;
  return [
    {
      label: 'Node selector',
      values: Object.entries(s.nodeSelector ?? {}).map(([k, v]) => `${k}=${v}`),
    },
    {
      label: 'Required node affinity',
      values: terms.map(
        t =>
          [...(t.matchExpressions ?? []), ...(t.matchFields ?? [])]
            .map(
              e => `${e.key} ${e.operator}${e.values?.length ? ` (${e.values.join(', ')})` : ''}`
            )
            .join(' AND ') || '(empty term)'
      ),
    },
    {
      label: 'Tolerations',
      values: (s.tolerations ?? []).map(
        t =>
          `${t.key ?? '*'}${t.operator === 'Exists' ? ' exists' : `=${t.value ?? ''}`}${
            t.effect ? `:${t.effect}` : ''
          }`
      ),
    },
    {
      label: 'Topology spread',
      values: (s.topologySpreadConstraints ?? []).map(
        t =>
          `${t.topologyKey} maxSkew ${t.maxSkew ?? 1} (${t.whenUnsatisfiable ?? 'DoNotSchedule'})`
      ),
    },
    {
      label: 'Pod affinity',
      values: [
        aff?.podAffinity ? 'podAffinity set' : '',
        aff?.podAntiAffinity ? 'podAntiAffinity set' : '',
      ].filter(Boolean),
    },
    {
      label: 'Priority',
      values: s.priorityClassName ? [`${s.priorityClassName} (${s.priority ?? 0})`] : [],
    },
  ];
}

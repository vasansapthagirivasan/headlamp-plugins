/**
 * Evidence-based request recommendations from usage HISTORY (Prometheus / VictoriaMetrics).
 *
 *   CPU request    = P95 of the 5m CPU rate over the window × (1 + CPU_HEADROOM)
 *   Memory request = peak working set over the window × (1 + MEMORY_HEADROOM)
 *
 * Rules that keep this safe:
 *  - A reduction is recommended only with at least MIN_REDUCTION_COVERAGE of observed history
 *    (confidence medium or high). With less, the row says "collect more history".
 *  - Increases (usage above request, OOM kills, heavy throttling) are recommended at any
 *    confidence: under-requesting is the risk that causes incidents.
 *  - Memory is sized from the PEAK, never an average or percentile: memory is not compressible.
 *  - Nothing is applied: the page shows the numbers and the evidence, the engineer decides.
 */
import { PodRow } from './adapters';
import { PromSeries } from './prom';
import { parseCpuMilli, parseMemoryBytes } from './quantity';
import { workloadKey } from './workloadObjects';
import { ownerOf, WorkloadRow } from './workloads';

export const CPU_HEADROOM = 0.15;
export const MEMORY_HEADROOM = 0.2;
/** CFS periods throttled at or above this share are reported. */
export const THROTTLE_WARN = 0.25;
/** Seconds of history required before a reduction is suggested (24 h). */
export const MIN_REDUCTION_COVERAGE = 86_400;
/** A window counts as fully observed at this share of its length. */
const FULL_COVERAGE = 0.9;
/** "High" confidence needs at least this window (7 d). */
const HIGH_CONFIDENCE_WINDOW = 604_800;
/** Changes smaller than this share of the current request are not worth a rollout. */
export const CHANGE_TOLERANCE = 0.1;
/** A reduction must cut at least this share of the request. */
export const REDUCTION_MIN_SHARE = 0.25;
const CPU_STEP_MILLI = 5;
const CPU_FLOOR_MILLI = 10;
/** 16 MiB rounding and 32 MiB floor, in bytes. */
const MEMORY_STEP = 16_777_216;
const MEMORY_FLOOR = 33_554_432;
const MILLI_PER_CORE = 1000;
const PERCENT = 100;

export type Confidence = 'high' | 'medium' | 'low';
export type Action = 'increase' | 'decrease' | 'keep' | 'set' | 'need-history';

export const ACTION_LABEL: Record<Action, string> = {
  increase: 'Increase',
  decrease: 'Decrease',
  keep: 'Keep',
  set: 'Set request',
  'need-history': 'Need more history',
};

export interface ContainerHistory {
  /** Cores. */
  cpuP95: number | null;
  cpuMax: number | null;
  /** Bytes. */
  memMax: number | null;
  memP95: number | null;
  /** Subquery steps with data. */
  samples: number;
  /** Throttled / total CFS periods over the window, 0..1; null without CFS metrics. */
  throttled: number | null;
}

export type HistoryKey = string;
export const historyKey = (ns: string, pod: string, container: string): HistoryKey =>
  `${ns}/${pod}/${container}`;

const seriesKey = (s: PromSeries): HistoryKey =>
  historyKey(s.labels.namespace ?? '', s.labels.pod ?? '', s.labels.container ?? '');

const toMap = (series: PromSeries[] | undefined): Map<HistoryKey, number> =>
  new Map(
    (series ?? [])
      .filter(s => s.values.length)
      .map(s => [seriesKey(s), s.values[s.values.length - 1][1]] as [HistoryKey, number])
  );

/** Joins the six instant-query results into one record per container. */
export function joinHistory(
  r: Partial<Record<keyof ContainerHistory | 'samples', PromSeries[]>>
): Map<HistoryKey, ContainerHistory> {
  const cpuP95 = toMap(r.cpuP95);
  const cpuMax = toMap(r.cpuMax);
  const memMax = toMap(r.memMax);
  const memP95 = toMap(r.memP95);
  const samples = toMap(r.samples);
  const throttled = toMap(r.throttled);
  const keys = new Set([...memMax.keys(), ...cpuP95.keys()]);
  return new Map(
    [...keys].map(k => [
      k,
      {
        cpuP95: cpuP95.get(k) ?? null,
        cpuMax: cpuMax.get(k) ?? null,
        memMax: memMax.get(k) ?? null,
        memP95: memP95.get(k) ?? null,
        samples: samples.get(k) ?? 0,
        throttled: throttled.get(k) ?? null,
      },
    ])
  );
}

export interface ContainerSpecNow {
  cpuRequest: number | null;
  cpuLimit: number | null;
  memoryRequest: number | null;
  memoryLimit: number | null;
}

export interface Recommendation {
  key: string;
  workloadKey: string;
  namespace: string;
  workload: string;
  kind: string;
  container: string;
  replicas: number;
  current: ContainerSpecNow;
  observed: ContainerHistory;
  /** Seconds of observed history (lower bound when pods were replaced). */
  coverageSec: number;
  confidence: Confidence;
  cpuRecommended: number | null;
  memoryRecommended: number | null;
  cpuAction: Action;
  memoryAction: Action;
  /** Request change per replica (recommended - current); null when not applicable. */
  cpuDelta: number | null;
  memoryDelta: number | null;
  evidence: string[];
  oomKilled: boolean;
}

const roundUp = (v: number, step: number, floor: number): number =>
  Math.max(floor, Math.ceil(v / step) * step);

export function confidenceOf(coverageSec: number, windowSec: number): Confidence {
  if (coverageSec >= windowSec * FULL_COVERAGE && windowSec >= HIGH_CONFIDENCE_WINDOW)
    return 'high';
  return coverageSec >= MIN_REDUCTION_COVERAGE ? 'medium' : 'low';
}

/**
 * The decision for one resource. `recommended` is already rounded; `current` null = no request.
 * `mustIncrease` forces an increase (OOM kill, heavy throttling) even when the P95 says keep.
 * `needed` is the unrounded observed need (usage × headroom): an increase must come from usage,
 * never from the rounding floor (a 16 MiB request using 1 MiB is not "under-requested").
 */
export function decide(
  current: number | null,
  recommended: number | null,
  confidence: Confidence,
  mustIncrease = false,
  needed: number | null = recommended
): Action {
  if (recommended === null) return 'keep';
  if (current === null || current === 0) return 'set';
  const grows = (needed ?? recommended) > current * (1 + CHANGE_TOLERANCE);
  if (mustIncrease || grows) return 'increase';
  if (recommended < current * (1 - REDUCTION_MIN_SHARE)) {
    return confidence === 'low' ? 'need-history' : 'decrease';
  }
  return 'keep';
}

function specOf(pod: PodRow | undefined, container: string): ContainerSpecNow {
  const c = pod?.spec?.containers?.find(x => x.name === container);
  const r = c?.resources;
  return {
    cpuRequest: parseCpuMilli(r?.requests?.cpu),
    cpuLimit: parseCpuMilli(r?.limits?.cpu),
    memoryRequest: parseMemoryBytes(r?.requests?.memory),
    memoryLimit: parseMemoryBytes(r?.limits?.memory),
  };
}

const maxOf = (a: number | null, b: number | null): number | null => {
  if (a === null) return b;
  return b === null ? a : Math.max(a, b);
};

function merge(a: ContainerHistory, b: ContainerHistory): ContainerHistory {
  return {
    cpuP95: maxOf(a.cpuP95, b.cpuP95),
    cpuMax: maxOf(a.cpuMax, b.cpuMax),
    memMax: maxOf(a.memMax, b.memMax),
    memP95: maxOf(a.memP95, b.memP95),
    samples: Math.max(a.samples, b.samples),
    throttled: maxOf(a.throttled, b.throttled),
  };
}

/**
 * Maps a (possibly deleted) pod to a current workload: exact for current pods, otherwise by the
 * longest workload name that prefixes "<name>-" in the same namespace (pods of earlier rollouts).
 */
export function podToWorkload(
  namespace: string,
  pod: string,
  current: Map<string, string>,
  byNamespace: Map<string, WorkloadRow[]>
): string | null {
  const exact = current.get(`${namespace}/${pod}`);
  if (exact) return exact;
  const candidates = (byNamespace.get(namespace) ?? [])
    .filter(w => w.kind !== 'Pod' && pod.startsWith(`${w.name}-`))
    .sort((a, b) => b.name.length - a.name.length);
  return candidates[0]?.key ?? null;
}

export function recommend(
  history: Map<HistoryKey, ContainerHistory>,
  workloads: WorkloadRow[],
  pods: PodRow[],
  windowSec: number,
  stepSec: number,
  cronOwners?: Map<string, string>
): Recommendation[] {
  const scheduled = pods.filter(p => p.spec?.nodeName);
  const podWorkload = new Map(
    scheduled.map(p => {
      const o = ownerOf(p, cronOwners);
      return [`${p.namespace}/${p.name}`, workloadKey(p.namespace, o.kind, o.name)] as [
        string,
        string
      ];
    })
  );
  const newestPod = new Map<string, PodRow>();
  scheduled.forEach(p => {
    const k = podWorkload.get(`${p.namespace}/${p.name}`) ?? '';
    const prev = newestPod.get(k);
    if (!prev || (p.createdAt ?? '') > (prev.createdAt ?? '')) newestPod.set(k, p);
  });
  const byNamespace = new Map<string, WorkloadRow[]>();
  workloads.forEach(w =>
    byNamespace.set(w.namespace, [...(byNamespace.get(w.namespace) ?? []), w])
  );
  const byKey = new Map(workloads.map(w => [w.key, w]));
  const ooms = new Set(
    pods.flatMap(p =>
      (p.status?.containerStatuses ?? [])
        .filter(
          cs =>
            cs.state?.terminated?.reason === 'OOMKilled' ||
            cs.lastState?.terminated?.reason === 'OOMKilled'
        )
        .map(cs => `${podWorkload.get(`${p.namespace}/${p.name}`)}/${cs.name}`)
    )
  );

  // Fold every pod's history into its workload + container.
  const folded = new Map<string, { w: string; container: string; h: ContainerHistory }>();
  history.forEach((h, k) => {
    const [ns, pod, container] = k.split('/');
    const wk = podToWorkload(ns, pod, podWorkload, byNamespace);
    if (!wk || !byKey.has(wk)) return;
    const key = `${wk}/${container}`;
    const prev = folded.get(key);
    folded.set(key, { w: wk, container, h: prev ? merge(prev.h, h) : h });
  });

  return [...folded.entries()]
    .map(([key, { w: wk, container, h }]) => {
      const w = byKey.get(wk)!;
      const current = specOf(newestPod.get(wk), container);
      const coverageSec = h.samples * stepSec;
      const confidence = confidenceOf(coverageSec, windowSec);
      const oom = ooms.has(`${wk}/${container}`);
      const throttledHard = h.throttled !== null && h.throttled >= THROTTLE_WARN;
      const cpuRec =
        h.cpuP95 === null
          ? null
          : roundUp(
              h.cpuP95 * MILLI_PER_CORE * (1 + CPU_HEADROOM),
              CPU_STEP_MILLI,
              CPU_FLOOR_MILLI
            );
      const memRec =
        h.memMax === null
          ? null
          : roundUp(h.memMax * (1 + MEMORY_HEADROOM), MEMORY_STEP, MEMORY_FLOOR);
      const cpuNeed = h.cpuP95 === null ? null : h.cpuP95 * MILLI_PER_CORE * (1 + CPU_HEADROOM);
      const memNeed = h.memMax === null ? null : h.memMax * (1 + MEMORY_HEADROOM);
      const cpuAction = decide(current.cpuRequest, cpuRec, confidence, false, cpuNeed);
      const memoryAction = decide(current.memoryRequest, memRec, confidence, oom, memNeed);
      const evidence = [
        oom
          ? 'OOMKilled recently: memory must not be reduced; raise the limit if the peak is near it'
          : '',
        throttledHard
          ? `CPU throttled in ${Math.round(
              (h.throttled ?? 0) * PERCENT
            )}% of CFS periods: the CPU limit is too low for bursts`
          : '',
        current.memoryLimit !== null && memRec !== null && memRec > current.memoryLimit
          ? 'Recommended memory exceeds the current limit: raise the limit with the request'
          : '',
        current.cpuRequest === null
          ? 'No CPU request: the scheduler cannot account for this container'
          : '',
        current.memoryRequest === null ? 'No memory request: first in line for eviction' : '',
        confidence === 'low' ? 'Less than 24 h of history: reductions are withheld' : '',
      ].filter(Boolean);
      return {
        key,
        workloadKey: wk,
        namespace: w.namespace,
        workload: w.name,
        kind: w.kind,
        container,
        replicas: Math.max(1, w.pods - w.pending),
        current,
        observed: h,
        coverageSec,
        confidence,
        cpuRecommended: cpuRec,
        memoryRecommended: memRec,
        cpuAction,
        memoryAction,
        cpuDelta:
          cpuRec !== null && current.cpuRequest !== null ? cpuRec - current.cpuRequest : null,
        memoryDelta:
          memRec !== null && current.memoryRequest !== null ? memRec - current.memoryRequest : null,
        evidence,
        oomKilled: oom,
      };
    })
    .sort(
      (a, b) => Math.abs(b.cpuDelta ?? 0) * b.replicas - Math.abs(a.cpuDelta ?? 0) * a.replicas
    );
}

/** Cluster-wide effect of applying only the actionable rows (requests × replicas). */
export function totals(rows: Recommendation[]): {
  cpuFreed: number;
  cpuAdded: number;
  memoryFreed: number;
  memoryAdded: number;
} {
  const sum = (pick: (r: Recommendation) => number) => rows.reduce((s, r) => s + pick(r), 0);
  const part = (r: Recommendation, d: number | null, a: Action, want: Action, sign: 1 | -1) =>
    a === want && d !== null ? Math.max(0, sign * d) * r.replicas : 0;
  return {
    cpuFreed: sum(r => part(r, r.cpuDelta, r.cpuAction, 'decrease', -1)),
    cpuAdded: sum(r => part(r, r.cpuDelta, r.cpuAction, 'increase', 1)),
    memoryFreed: sum(r => part(r, r.memoryDelta, r.memoryAction, 'decrease', -1)),
    memoryAdded: sum(r => part(r, r.memoryDelta, r.memoryAction, 'increase', 1)),
  };
}

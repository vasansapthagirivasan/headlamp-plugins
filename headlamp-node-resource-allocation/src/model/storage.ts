/**
 * Node filesystem and ephemeral-storage USAGE from the kubelet Summary API
 * (GET /api/v1/nodes/<node>/proxy/stats/summary). Two figures that must never be mixed:
 *
 *   Node disk         node.fs (the kubelet root filesystem) and, when it is a different
 *                     filesystem, runtime.imageFs (container images). Capacity / used / available
 *                     and inodes exactly as statfs reports them: used + available can be less than
 *                     capacity (reserved blocks), so nothing is derived from the other two.
 *   Ephemeral usage   the sum of every Pod's `ephemeral-storage.usedBytes`: writable layers, logs
 *                     and disk-backed emptyDirs, i.e. what the kubelet compares with ephemeral
 *                     limits when it evicts. It LIVES ON the node disk, so it is a part of
 *                     node.fs used, never something to add to it.
 *
 * Pure, so the shapes are unit-tested. null always means "not reported", never zero.
 */

export interface RawFsStats {
  time?: string;
  availableBytes?: number;
  capacityBytes?: number;
  usedBytes?: number;
  inodesFree?: number;
  inodes?: number;
  inodesUsed?: number;
}

export interface RawNetStats {
  time?: string;
  name?: string;
  rxBytes?: number;
  rxErrors?: number;
  txBytes?: number;
  txErrors?: number;
  interfaces?: RawNetStats[];
}

export interface RawStatsSummary {
  node?: {
    nodeName?: string;
    fs?: RawFsStats;
    runtime?: { imageFs?: RawFsStats; containerFs?: RawFsStats };
    /** Process limits: maxpid is the kernel limit, curproc the running processes. */
    rlimit?: { time?: string; maxpid?: number; curproc?: number };
    network?: RawNetStats;
  };
  pods?: Array<{
    podRef?: { name?: string; namespace?: string; uid?: string };
    'ephemeral-storage'?: RawFsStats;
    network?: RawNetStats;
  }>;
}

export interface FsStats {
  capacityBytes: number;
  usedBytes: number | null;
  availableBytes: number | null;
  /** used / capacity, as `df` shows it. */
  usedPct: number | null;
  inodes: number | null;
  inodesUsed: number | null;
  inodesUsedPct: number | null;
}

/** Cumulative network counters at one instant (bytes and error counts since boot). */
export interface NetSample {
  /** Epoch ms of the kubelet sample. */
  at: number;
  rxBytes: number;
  txBytes: number;
  errors: number;
}

export interface PodStorageSample {
  namespace: string;
  name: string;
  /** ephemeral-storage used (bytes), null when the kubelet did not report it. */
  ephemeralUsedBytes: number | null;
  net: NetSample | null;
}

export interface NodeStorage {
  /** Kubelet root filesystem (holds /var/lib/kubelet: logs, emptyDirs, often images too). */
  nodeFs: FsStats | null;
  /** Image filesystem, only when it is NOT the root filesystem (a dedicated disk). */
  imageFs: FsStats | null;
  /** Sum of Pod ephemeral-storage usage; null when the kubelet reported none for any Pod. */
  ephemeralUsedBytes: number | null;
  /** Pods with an ephemeral-storage figure, and all Pods in the summary. */
  ephemeralPodsReporting: number;
  podsInSummary: number;
  /** Sample time from the kubelet (ISO), for "as of" labels. */
  sampledAt?: string;
  /** Running processes and the kernel's PID limit; null when not reported. */
  pids: { running: number; max: number } | null;
  /** Node network counters summed over all interfaces; null when not reported. */
  net: NetSample | null;
  /** Per-Pod samples, for top consumers and near-limit checks. */
  pods: PodStorageSample[];
}

/** Storage per node name; null = the Summary API could not be read at all. */
export type StorageMap = Map<string, NodeStorage> | null;

const PCT = 100;
const MS_PER_SECOND = 1000;

const num = (v: number | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

const pct = (part: number | null, whole: number | null): number | null =>
  part === null || whole === null || whole <= 0 ? null : (part / whole) * PCT;

export function toFsStats(raw: RawFsStats | undefined): FsStats | null {
  const capacityBytes = num(raw?.capacityBytes);
  if (capacityBytes === null || capacityBytes <= 0) return null;
  const usedBytes = num(raw?.usedBytes);
  const inodes = num(raw?.inodes);
  const inodesFree = num(raw?.inodesFree);
  const reportedInodesUsed = num(raw?.inodesUsed);
  // Older kubelets omit inodesUsed on node.fs; inodes - inodesFree is the same statfs figure.
  const inodesUsed =
    reportedInodesUsed ?? (inodes !== null && inodesFree !== null ? inodes - inodesFree : null);
  return {
    capacityBytes,
    usedBytes,
    availableBytes: num(raw?.availableBytes),
    usedPct: pct(usedBytes, capacityBytes),
    inodes,
    inodesUsed,
    inodesUsedPct: pct(inodesUsed, inodes),
  };
}

function toPids(raw: { maxpid?: number; curproc?: number } | undefined): NodeStorage['pids'] {
  const max = num(raw?.maxpid);
  const running = num(raw?.curproc);
  return max === null || running === null || max <= 0 ? null : { running, max };
}

/**
 * The image filesystem is the root filesystem unless statfs says otherwise: on a shared disk the
 * kubelet reports identical capacity and available bytes for both (imageFs.usedBytes is then only
 * the images' share, which is already inside node.fs used).
 */
export function isSeparateFs(a: FsStats | null, b: FsStats | null): boolean {
  if (!a || !b) return false;
  return a.capacityBytes !== b.capacityBytes || a.availableBytes !== b.availableBytes;
}

const parseTime = (t: string | undefined): number | null => {
  const ms = t ? Date.parse(t) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/**
 * Network counters of one stats block. The node block carries every interface; summing them
 * counts each byte once per interface it crossed, which is what the node's NICs carried.
 */
export function toNetSample(raw: RawNetStats | undefined): NetSample | null {
  const at = parseTime(raw?.time);
  if (!raw || at === null) return null;
  const ifaces = raw.interfaces?.length ? raw.interfaces : [raw];
  const sum = (pick: (i: RawNetStats) => number | undefined) =>
    ifaces.reduce<number | null>((acc, i) => {
      const v = num(pick(i));
      return v === null ? acc : (acc ?? 0) + v;
    }, null);
  const rx = sum(i => i.rxBytes);
  const tx = sum(i => i.txBytes);
  if (rx === null || tx === null) return null;
  return {
    at,
    rxBytes: rx,
    txBytes: tx,
    errors: (sum(i => i.rxErrors) ?? 0) + (sum(i => i.txErrors) ?? 0),
  };
}

export interface NetRate {
  rxBytesPerSec: number;
  txBytesPerSec: number;
  /** Errors seen during the interval. */
  errors: number;
  seconds: number;
}

/**
 * Average throughput between two cumulative samples. null when the interval is not positive or
 * a counter went backwards (interface reset, container restart): never a negative or huge spike.
 */
export function netRate(prev: NetSample | null, next: NetSample | null): NetRate | null {
  if (!prev || !next) return null;
  const seconds = (next.at - prev.at) / MS_PER_SECOND;
  const drx = next.rxBytes - prev.rxBytes;
  const dtx = next.txBytes - prev.txBytes;
  if (seconds <= 0 || drx < 0 || dtx < 0) return null;
  return {
    rxBytesPerSec: drx / seconds,
    txBytesPerSec: dtx / seconds,
    errors: Math.max(0, next.errors - prev.errors),
    seconds,
  };
}

export function toNodeStorage(raw: RawStatsSummary | undefined): NodeStorage {
  const nodeFs = toFsStats(raw?.node?.fs);
  const imageFsRaw = toFsStats(raw?.node?.runtime?.imageFs);
  const pods = raw?.pods ?? [];
  const reported = pods
    .map(p => num(p['ephemeral-storage']?.usedBytes))
    .filter((v): v is number => v !== null);
  return {
    nodeFs,
    imageFs: isSeparateFs(nodeFs, imageFsRaw) ? imageFsRaw : null,
    // A real summary with no Pods is a measured zero; Pods without any figure is unknown.
    ephemeralUsedBytes:
      raw?.node && (reported.length > 0 || pods.length === 0)
        ? reported.reduce((s, v) => s + v, 0)
        : null,
    ephemeralPodsReporting: reported.length,
    podsInSummary: pods.length,
    sampledAt: raw?.node?.fs?.time,
    pids: toPids(raw?.node?.rlimit),
    net: toNetSample(raw?.node?.network),
    pods: pods
      .filter(p => p.podRef?.name)
      .map(p => ({
        namespace: p.podRef?.namespace ?? '',
        name: p.podRef?.name ?? '',
        ephemeralUsedBytes: num(p['ephemeral-storage']?.usedBytes),
        net: toNetSample(p.network),
      })),
  };
}

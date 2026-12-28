/**
 * Standalone Pods: no controller owns them, so nothing recreates them when their node is drained,
 * fails or is replaced. Static (mirror) Pods are owned by their Node and restarted by the kubelet,
 * so they are not standalone.
 */
import { PodRow } from './adapters';
import { EphemeralRow } from './ephemeralRisk';
import { podResources } from './podResources';
import { QoS, qosOf } from './qos';

const MS_PER_DAY = 86_400_000;
/** Older than this, a standalone Pod is probably a forgotten debug or test Pod. */
export const STALE_DAYS = 7;
/** Younger than this, it is probably still in use. */
const RECENT_DAYS = 1;

export interface StandalonePod {
  namespace: string;
  name: string;
  node: string | null;
  createdAt?: string;
  /** null when the creation time is unknown. */
  ageDays: number | null;
  createdBy: string;
  cpuRequest: number;
  memoryRequest: number;
  /** Disk-backed emptyDir volumes (medium "Memory" is RAM, not node disk). */
  emptyDirs: number;
  /** Ephemeral storage the kubelet measured for the Pod; null when not measured. */
  ephemeralUsedBytes: number | null;
  qos: QoS;
  risks: string[];
}

export interface StandaloneSummary {
  count: number;
  stale: number;
  withLocalData: number;
  cpuRequest: number;
  memoryRequest: number;
}

/** Field managers -> how a person would describe it. Unknown managers are shown as reported. */
const CREATOR: Record<string, string> = {
  'kubectl-run': 'kubectl run',
  'kubectl-debug': 'kubectl debug',
  'kubectl-create': 'kubectl create',
  'kubectl-client-side-apply': 'kubectl apply',
  kubectl: 'kubectl apply (server-side)',
};

/**
 * Managers without an explicit name are derived from the client's User-Agent, for example
 * "Headlamp unknown (linux/amd64) kubernetes/$Format": the first word names the client.
 */
const creatorOf = (manager: string | undefined): string => {
  const client = manager?.trim().split(' ')[0];
  return client ? CREATOR[client] ?? client : 'unknown';
};

const ageDaysOf = (createdAt: string | undefined, now: number): number | null => {
  const t = createdAt ? Date.parse(createdAt) : NaN;
  return Number.isNaN(t) ? null : Math.max(0, (now - t) / MS_PER_DAY);
};

export const isStandalone = (p: PodRow): boolean => !p.owner;

function risksOf(p: Omit<StandalonePod, 'risks'>): string[] {
  const age = p.ageDays;
  return [
    p.emptyDirs ? 'local emptyDir data is lost with the Pod' : '',
    age !== null && age >= STALE_DAYS ? `${Math.floor(age)} days old` : '',
    p.qos === 'BestEffort' ? 'BestEffort: evicted first under pressure' : '',
    age !== null && age < RECENT_DAYS ? 'recent' : '',
  ].filter(Boolean);
}

export function standalonePods(
  pods: PodRow[],
  ephRows: EphemeralRow[],
  now: number = Date.now()
): StandalonePod[] {
  const eph = new Map(ephRows.map(r => [`${r.namespace}/${r.name}`, r.usedBytes]));
  return pods
    .filter(isStandalone)
    .map(p => {
      const r = podResources(p.spec, p.status);
      const base = {
        namespace: p.namespace,
        name: p.name,
        node: p.nodeName ?? null,
        createdAt: p.createdAt,
        ageDays: ageDaysOf(p.createdAt, now),
        createdBy: creatorOf(p.createdBy),
        cpuRequest: r.cpuRequest.value,
        memoryRequest: r.memoryRequest.value,
        emptyDirs: (p.spec?.volumes ?? []).filter(v => v.emptyDir && v.emptyDir.medium !== 'Memory')
          .length,
        ephemeralUsedBytes: eph.get(`${p.namespace}/${p.name}`) ?? null,
        qos: qosOf(p),
      };
      return { ...base, risks: risksOf(base) };
    })
    .sort((a, b) => (b.ageDays ?? 0) - (a.ageDays ?? 0));
}

export function standaloneSummary(rows: StandalonePod[]): StandaloneSummary {
  return {
    count: rows.length,
    stale: rows.filter(r => r.ageDays !== null && r.ageDays >= STALE_DAYS).length,
    withLocalData: rows.filter(r => r.emptyDirs > 0).length,
    cpuRequest: rows.reduce((t, r) => t + r.cpuRequest, 0),
    memoryRequest: rows.reduce((t, r) => t + r.memoryRequest, 0),
  };
}

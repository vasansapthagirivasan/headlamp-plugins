/**
 * Effective Pod resource requests and limits with scheduler semantics:
 *
 *   effective = max( sum(app containers) + sum(restartable init containers),
 *                    peak of the init phase ) + pod overhead
 *
 * During init, a regular init container runs alone next to the sidecars started before it;
 * a restartable init container (restartPolicy: Always) keeps running for the Pod's lifetime.
 *
 * In-place resize (GA in 1.35): while a resize is in flight the scheduler and kubelet account for
 * max(spec, status.allocatedResources, status.resources) per container, and only the status
 * values when the resize is Infeasible. We mirror k8s.io/component-helpers/resource.
 */
import { parseCpuMilli, parseMemoryBytes } from './quantity';

type ResourceList = Record<string, string>;

export interface ContainerPort {
  containerPort?: number;
  hostPort?: number;
  protocol?: string;
}

export interface ContainerLike {
  name?: string;
  restartPolicy?: string;
  ports?: ContainerPort[];
  resources?: { requests?: ResourceList; limits?: ResourceList };
}

export interface PodSpecLike {
  nodeName?: string;
  /** Shares the node's network namespace: uses no Pod IP, and every containerPort is a host port. */
  hostNetwork?: boolean;
  containers?: ContainerLike[];
  initContainers?: ContainerLike[];
  overhead?: ResourceList;
  /** Pod-level resources (beta since 1.32); when set they replace the container sum. */
  resources?: { requests?: ResourceList; limits?: ResourceList };
  nodeSelector?: Record<string, string>;
  tolerations?: Toleration[];
  affinity?: { nodeAffinity?: NodeAffinity; [k: string]: unknown };
  schedulingGates?: Array<{ name: string }>;
  volumes?: Array<{
    name?: string;
    persistentVolumeClaim?: { claimName?: string };
    ephemeral?: unknown;
    emptyDir?: { medium?: string; sizeLimit?: string };
  }>;
  topologySpreadConstraints?: Array<{
    maxSkew?: number;
    topologyKey?: string;
    whenUnsatisfiable?: string;
    labelSelector?: unknown;
  }>;
  priority?: number;
  priorityClassName?: string;
}

export interface Toleration {
  key?: string;
  operator?: string;
  value?: string;
  effect?: string;
}

export interface NodeSelectorRequirement {
  key: string;
  operator: string;
  values?: string[];
}

export interface NodeSelectorTerm {
  matchExpressions?: NodeSelectorRequirement[];
  matchFields?: NodeSelectorRequirement[];
}

export interface NodeAffinity {
  requiredDuringSchedulingIgnoredDuringExecution?: { nodeSelectorTerms?: NodeSelectorTerm[] };
}

export interface ContainerStatusLike {
  name?: string;
  ready?: boolean;
  restartCount?: number;
  /** Requests the kubelet has admitted (in-place resize). */
  allocatedResources?: ResourceList;
  /** Resources actually applied to the running container. */
  resources?: { requests?: ResourceList; limits?: ResourceList };
  state?: Record<string, { reason?: string; exitCode?: number; finishedAt?: string } | undefined>;
  lastState?: Record<
    string,
    { reason?: string; exitCode?: number; finishedAt?: string } | undefined
  >;
}

export interface PodStatusLike {
  containerStatuses?: ContainerStatusLike[];
  initContainerStatuses?: ContainerStatusLike[];
  conditions?: Array<{ type?: string; status?: string; reason?: string; message?: string }>;
  /** Pre-1.33 resize status ("Proposed", "InProgress", "Infeasible", "Deferred"). */
  resize?: string;
}

export interface ResourceValue {
  /** Effective amount; 0 when nothing is set (check `defined`). */
  value: number;
  /** At least one container sets it, so N/A should not be shown. */
  defined: boolean;
  /** Some containers set it and some do not, so the total is a lower bound. */
  partial: boolean;
}

export interface PodResources {
  cpuRequest: ResourceValue;
  cpuLimit: ResourceValue;
  memoryRequest: ResourceValue;
  memoryLimit: ResourceValue;
  /** ephemeral-storage in bytes: writable layers, logs and disk-backed emptyDirs. */
  ephemeralRequest: ResourceValue;
  ephemeralLimit: ResourceValue;
}

/** The resource name the scheduler and kubelet use for local ephemeral storage. */
export const EPHEMERAL = 'ephemeral-storage';

type Kind = 'requests' | 'limits';

/** CPU in millicores; everything else (memory, GPUs, hugepages, pods) in base units. */
export const parseResource = (resource: string, raw: string | undefined): number | null =>
  resource === 'cpu' ? parseCpuMilli(raw) : parseMemoryBytes(raw);

const isSidecar = (c: ContainerLike): boolean => c.restartPolicy === 'Always';

const maxDefined = (...vs: Array<number | null>): number | null => {
  const present = vs.filter((v): v is number => v !== null);
  return present.length ? Math.max(...present) : null;
};

export function isResizeInfeasible(status: PodStatusLike | undefined): boolean {
  if (status?.resize === 'Infeasible') return true;
  return (status?.conditions ?? []).some(
    c => c.type === 'PodResizePending' && c.status === 'True' && c.reason === 'Infeasible'
  );
}

interface Ctx {
  statuses: Map<string, ContainerStatusLike>;
  infeasible: boolean;
}

function amount(c: ContainerLike, kind: Kind, resource: string, ctx: Ctx): number | null {
  const spec = parseResource(resource, c.resources?.[kind]?.[resource]);
  const cs = c.name ? ctx.statuses.get(c.name) : undefined;
  if (!cs) return spec;
  const actual = parseResource(resource, cs.resources?.[kind]?.[resource]);
  const allocated =
    kind === 'requests' ? parseResource(resource, cs.allocatedResources?.[resource]) : null;
  if (ctx.infeasible) return maxDefined(actual, allocated) ?? spec;
  return maxDefined(spec, actual, allocated);
}

function effective(spec: PodSpecLike, kind: Kind, resource: string, ctx: Ctx): ResourceValue {
  const apps = spec.containers ?? [];
  const inits = spec.initContainers ?? [];
  const overhead = parseResource(resource, spec.overhead?.[resource]) ?? 0;

  const podLevel = parseResource(resource, spec.resources?.[kind]?.[resource]);
  if (podLevel !== null) {
    return { value: podLevel + overhead, defined: true, partial: false };
  }

  const appValues = apps.map(c => amount(c, kind, resource, ctx));
  const initValues = inits.map(c => amount(c, kind, resource, ctx));
  const all = [...appValues, ...initValues];
  const defined = all.some(v => v !== null);
  const partial = defined && all.some(v => v === null);

  const appSum = appValues.reduce<number>((s, v) => s + (v ?? 0), 0);
  let sidecarSum = 0;
  let initPeak = 0;
  inits.forEach((c, i) => {
    const v = initValues[i] ?? 0;
    if (isSidecar(c)) {
      sidecarSum += v;
      initPeak = Math.max(initPeak, sidecarSum);
    } else {
      initPeak = Math.max(initPeak, v + sidecarSum);
    }
  });

  return { value: Math.max(appSum + sidecarSum, initPeak) + overhead, defined, partial };
}

function contextFor(status: PodStatusLike | undefined): Ctx {
  const all = [...(status?.containerStatuses ?? []), ...(status?.initContainerStatuses ?? [])];
  const statuses = new Map(
    all.filter(cs => cs.name).map(cs => [cs.name as string, cs] as [string, ContainerStatusLike])
  );
  return { statuses, infeasible: isResizeInfeasible(status) };
}

export function podResources(spec: PodSpecLike | undefined, status?: PodStatusLike): PodResources {
  const s = spec ?? {};
  const ctx = contextFor(status);
  return {
    cpuRequest: effective(s, 'requests', 'cpu', ctx),
    cpuLimit: effective(s, 'limits', 'cpu', ctx),
    memoryRequest: effective(s, 'requests', 'memory', ctx),
    memoryLimit: effective(s, 'limits', 'memory', ctx),
    ephemeralRequest: effective(s, 'requests', EPHEMERAL, ctx),
    ephemeralLimit: effective(s, 'limits', EPHEMERAL, ctx),
  };
}

/**
 * Effective requests for EVERY resource the Pod names (cpu in millicores, the rest in base units),
 * the way NodeResourcesFit sees them. `pods` is always 1: each Pod uses one slot.
 */
export function podRequestsAll(
  spec: PodSpecLike | undefined,
  status?: PodStatusLike
): Record<string, number> {
  const s = spec ?? {};
  const ctx = contextFor(status);
  const containers = [...(s.containers ?? []), ...(s.initContainers ?? [])];
  const names = new Set<string>([
    ...Object.keys(s.resources?.requests ?? {}),
    ...containers.flatMap(c => Object.keys(c.resources?.requests ?? {})),
    ...Object.keys(s.overhead ?? {}),
  ]);
  const entries = [...names]
    .map(name => [name, effective(s, 'requests', name, ctx)] as const)
    .filter(([, v]) => v.defined || v.value > 0)
    .map(([name, v]) => [name, v.value] as [string, number]);
  return { pods: 1, ...Object.fromEntries(entries) };
}

/** Per-container limits by name (cpu millicores, memory bytes), for risk analysis. */
export interface ContainerSpecFigures {
  cpuLimit: number | null;
  memoryLimit: number | null;
  memoryRequest: number | null;
}

export function containerFigures(spec: PodSpecLike | undefined): Map<string, ContainerSpecFigures> {
  const all = [...(spec?.containers ?? []), ...(spec?.initContainers ?? [])];
  return new Map(
    all
      .filter(c => c.name)
      .map(c => [
        c.name as string,
        {
          cpuLimit: parseCpuMilli(c.resources?.limits?.cpu),
          memoryLimit: parseMemoryBytes(c.resources?.limits?.memory),
          memoryRequest: parseMemoryBytes(c.resources?.requests?.memory),
        },
      ])
  );
}

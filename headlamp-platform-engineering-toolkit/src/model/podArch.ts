/**
 * Pod architecture: one structured view of a Pod spec + status, used by the Pod Inspector.
 * Every value comes from the Pod object (and metrics.k8s.io for usage); nothing is inferred
 * about the running process. Runtime listening sockets are explicitly NOT verified.
 */
import { Finding, plural, Severity, worst } from './findings';
import { exitMeaning } from './lifecycle';
import { parseCpuMilli, parseMemoryBytes } from './quantity';
import {
  Container,
  ContainerState,
  ContainerStatus,
  Pod,
  PodMetrics,
  Probe,
  SecurityContext,
  Volume,
} from './types';

export type ContainerRole = 'init' | 'sidecar' | 'app' | 'ephemeral';

export const ROLE_LABEL: Record<ContainerRole, string> = {
  init: 'Init container',
  sidecar: 'Sidecar (native)',
  app: 'Application container',
  ephemeral: 'Ephemeral (debug)',
};

export interface Resource {
  request: number | null;
  limit: number | null;
  usage: number | null;
}

export interface ContainerView {
  name: string;
  role: ContainerRole;
  image: string;
  /** Tag or digest part of the image reference. */
  tag: string;
  digest?: string;
  pullPolicy?: string;
  state: string;
  stateSeverity: Severity;
  ready: boolean | null;
  restarts: number;
  lastTermination?: string;
  ports: Array<{ name?: string; port: number; protocol: string; hostPort?: number }>;
  mounts: Array<{
    volume: string;
    path: string;
    readOnly: boolean;
    subPath?: string;
    type: string;
  }>;
  probes: { liveness?: string; readiness?: string; startup?: string };
  cpu: Resource;
  memory: Resource;
  security: SecurityContext;
  envRefs: number;
  command?: string;
  /** status.state.waiting, when the container waits. */
  waiting?: { reason?: string; message?: string };
  statusImage?: string;
  imageID?: string;
  env: EnvSummary[];
  workingDir?: string;
  /** Ephemeral containers: the container whose namespaces it joins. */
  target?: string;
}

/** An environment variable's name and where it comes from; values are never kept. */
export interface EnvSummary {
  name: string;
  from: 'value' | 'configMap' | 'secret' | 'field' | 'resource' | 'envFrom';
  ref?: string;
}

export type VolumeType =
  | 'persistentVolumeClaim'
  | 'configMap'
  | 'secret'
  | 'emptyDir'
  | 'hostPath'
  | 'projected'
  | 'downwardAPI'
  | 'csi'
  | 'ephemeral'
  | 'nfs'
  | 'other';

export const VOLUME_LABEL: Record<VolumeType, string> = {
  persistentVolumeClaim: 'PVC',
  configMap: 'ConfigMap',
  secret: 'Secret',
  emptyDir: 'emptyDir',
  hostPath: 'hostPath',
  projected: 'Projected',
  downwardAPI: 'Downward API',
  csi: 'CSI inline',
  ephemeral: 'Ephemeral PVC',
  nfs: 'NFS',
  other: 'Other',
};

export interface VolumeView {
  name: string;
  type: VolumeType;
  source: string;
  mountedBy: Array<{ container: string; path: string; readOnly: boolean }>;
}

export interface Check {
  id: string;
  label: string;
  severity: Severity;
  detail: string;
}

export interface PodView {
  pod: Pod;
  name: string;
  namespace: string;
  phase: string;
  ready: boolean;
  node?: string;
  ips: string[];
  hostIP?: string;
  qos?: string;
  serviceAccount: string;
  containers: ContainerView[];
  volumes: VolumeView[];
  restarts: number;
  security: Finding[];
  checks: Check[];
  health: Severity;
}

const VOLUME_TYPES: VolumeType[] = [
  'persistentVolumeClaim',
  'configMap',
  'secret',
  'emptyDir',
  'hostPath',
  'projected',
  'downwardAPI',
  'csi',
  'ephemeral',
  'nfs',
];

export function volumeType(v: Volume): VolumeType {
  return (
    VOLUME_TYPES.find(t => (v as unknown as Record<string, unknown>)[t] !== undefined) ?? 'other'
  );
}

const VOLUME_SOURCE: Record<VolumeType, (v: Volume) => string> = {
  persistentVolumeClaim: v => v.persistentVolumeClaim?.claimName ?? '',
  configMap: v => v.configMap?.name ?? '',
  secret: v => v.secret?.secretName ?? '',
  emptyDir: v => (v.emptyDir?.medium === 'Memory' ? 'tmpfs (memory)' : 'node disk'),
  hostPath: v => v.hostPath?.path ?? '',
  projected: v =>
    (v.projected?.sources ?? [])
      .map(s => {
        if (s.configMap) return `cm/${s.configMap.name}`;
        if (s.secret) return `secret/${s.secret.name}`;
        if (s.serviceAccountToken) return 'SA token';
        return 'downward API';
      })
      .join(', '),
  downwardAPI: () => 'pod fields',
  csi: v => v.csi?.driver ?? '',
  ephemeral: v => v.ephemeral?.volumeClaimTemplate?.spec?.storageClassName ?? 'default class',
  nfs: v => `${v.nfs?.server}:${v.nfs?.path}`,
  other: () => '',
};

/** "HTTP GET :8080/ready", "TCP :5432", "exec: pg_isready", "gRPC :9000". */
export function probeText(p: Probe | undefined): string | undefined {
  if (!p) return undefined;
  const timing = p.periodSeconds ? ` every ${p.periodSeconds}s` : '';
  if (p.httpGet)
    return `${p.httpGet.scheme === 'HTTPS' ? 'HTTPS' : 'HTTP'} GET :${p.httpGet.port}${
      p.httpGet.path ?? '/'
    }${timing}`;
  if (p.tcpSocket) return `TCP :${p.tcpSocket.port}${timing}`;
  if (p.grpc) return `gRPC :${p.grpc.port}${timing}`;
  if (p.exec) return `exec: ${(p.exec.command ?? []).join(' ')}${timing}`;
  return `configured${timing}`;
}

/** "SIGKILL (exit 137) at …"; a bare "Exit 3" label already names its code. */
function terminationText(t: NonNullable<ContainerState['terminated']>): string {
  const label = exitMeaning(t.exitCode, t.reason).label;
  const code = label === `Exit ${t.exitCode}` ? '' : ` (exit ${t.exitCode ?? '?'})`;
  const at = t.finishedAt ? ` at ${new Date(t.finishedAt).toLocaleString()}` : '';
  return `${label}${code}${at}`;
}

/** Splits an image reference into tag (or "latest" when absent) and digest. */
export function imageParts(image: string): { tag: string; digest?: string } {
  const [ref, digest] = image.split('@');
  const lastSlash = ref.lastIndexOf('/');
  const colon = ref.lastIndexOf(':');
  if (colon > lastSlash) return { tag: ref.slice(colon + 1), digest };
  // No tag: pinned by digest alone, or the implicit (mutable) "latest".
  return { tag: digest ? '' : 'latest', digest };
}

const STATE_SEVERITY: Record<string, Severity> = {
  CrashLoopBackOff: 'error',
  ImagePullBackOff: 'error',
  ErrImagePull: 'error',
  CreateContainerConfigError: 'error',
  CreateContainerError: 'error',
  InvalidImageName: 'error',
  RunContainerError: 'error',
  OOMKilled: 'error',
  Error: 'error',
  ContainerCreating: 'info',
  PodInitializing: 'info',
  Completed: 'ok',
};

function stateOf(st: ContainerStatus | undefined, role: ContainerRole): [string, Severity] {
  if (!st) return ['Not started', 'info'];
  if (st.state?.running) {
    // Init and ephemeral containers have no readiness: running is their healthy state.
    if (st.ready || role === 'init' || role === 'ephemeral') return ['Running', 'ok'];
    return ['Running, not ready', 'warning'];
  }
  const waiting = st.state?.waiting?.reason;
  if (waiting) return [waiting, STATE_SEVERITY[waiting] ?? 'warning'];
  const term = st.state?.terminated;
  if (term) {
    const meaning = exitMeaning(term.exitCode, term.reason);
    const ok = term.exitCode === 0;
    return [
      `Terminated: ${meaning.label}${
        term.exitCode !== undefined ? ` (exit ${term.exitCode})` : ''
      }`,
      ok ? 'ok' : STATE_SEVERITY[term.reason ?? ''] ?? 'error',
    ];
  }
  return ['Unknown', 'warning'];
}

function usageOf(metrics: PodMetrics | undefined, name: string) {
  const u = metrics?.containers.find(c => c.name === name)?.usage;
  return { cpu: u ? parseCpuMilli(u.cpu) : null, memory: u ? parseMemoryBytes(u.memory) : null };
}

function containerView(
  c: Container,
  role: ContainerRole,
  st: ContainerStatus | undefined,
  pod: Pod,
  metrics: PodMetrics | undefined
): ContainerView {
  const [state, stateSeverity] = stateOf(st, role);
  const image = c.image ?? st?.image ?? '';
  const parts = imageParts(image);
  const digestFromStatus = st?.imageID?.includes('@') ? st.imageID.split('@')[1] : undefined;
  const volumes = new Map((pod.spec.volumes ?? []).map(v => [v.name, VOLUME_LABEL[volumeType(v)]]));
  const usage = usageOf(metrics, c.name);
  const last = st?.lastState?.terminated;
  return {
    name: c.name,
    role,
    image,
    tag: parts.tag,
    digest: parts.digest ?? digestFromStatus,
    pullPolicy: c.imagePullPolicy,
    state,
    stateSeverity,
    ready: st ? st.ready : null,
    restarts: st?.restartCount ?? 0,
    lastTermination: last ? terminationText(last) : undefined,
    ports: (c.ports ?? []).map(p => ({
      name: p.name,
      port: p.containerPort,
      protocol: p.protocol ?? 'TCP',
      hostPort: p.hostPort,
    })),
    mounts: (c.volumeMounts ?? []).map(m => ({
      volume: m.name,
      path: m.mountPath,
      readOnly: !!m.readOnly,
      subPath: m.subPath,
      type: volumes.get(m.name) ?? '?',
    })),
    probes: {
      liveness: probeText(c.livenessProbe),
      readiness: probeText(c.readinessProbe),
      startup: probeText(c.startupProbe),
    },
    cpu: {
      request: parseCpuMilli(c.resources?.requests?.cpu),
      limit: parseCpuMilli(c.resources?.limits?.cpu),
      usage: usage.cpu,
    },
    memory: {
      request: parseMemoryBytes(c.resources?.requests?.memory),
      limit: parseMemoryBytes(c.resources?.limits?.memory),
      usage: usage.memory,
    },
    // Container settings override the pod-level securityContext field by field.
    security: { ...(pod.spec.securityContext ?? {}), ...(c.securityContext ?? {}) },
    envRefs: (c.env ?? []).filter(e => e.valueFrom).length + (c.envFrom ?? []).length,
    command: [...(c.command ?? []), ...(c.args ?? [])].join(' ') || undefined,
    waiting: st?.state?.waiting,
    statusImage: st?.image,
    imageID: st?.imageID,
    env: envSummary(c),
    workingDir: c.workingDir,
    target: c.targetContainerName,
  };
}

function envSummary(c: Container): EnvSummary[] {
  const vars: EnvSummary[] = (c.env ?? []).map(e => {
    const v = e.valueFrom;
    if (v?.configMapKeyRef)
      return {
        name: e.name,
        from: 'configMap',
        ref: `${v.configMapKeyRef.name}/${v.configMapKeyRef.key}`,
      };
    if (v?.secretKeyRef)
      return { name: e.name, from: 'secret', ref: `${v.secretKeyRef.name}/${v.secretKeyRef.key}` };
    if (v?.fieldRef) return { name: e.name, from: 'field', ref: v.fieldRef.fieldPath };
    if (v?.resourceFieldRef)
      return { name: e.name, from: 'resource', ref: v.resourceFieldRef.resource };
    return { name: e.name, from: 'value' };
  });
  const bulk: EnvSummary[] = (c.envFrom ?? []).map(f => ({
    name: `${f.prefix ?? ''}*`,
    from: 'envFrom',
    ref: f.configMapRef ? `ConfigMap ${f.configMapRef.name}` : `Secret ${f.secretRef?.name}`,
  }));
  return [...vars, ...bulk];
}

const DANGEROUS_CAPS = [
  'SYS_ADMIN',
  'NET_ADMIN',
  'SYS_PTRACE',
  'SYS_MODULE',
  'ALL',
  'NET_RAW',
  'DAC_READ_SEARCH',
];

export function securityFindings(pod: Pod, containers: ContainerView[]): Finding[] {
  const f: Finding[] = [];
  const spec = pod.spec;
  if (spec.hostNetwork)
    f.push({
      severity: 'warning',
      text: 'hostNetwork: shares the node network namespace (ports bind on the node).',
    });
  if (spec.hostPID)
    f.push({ severity: 'error', text: 'hostPID: can see and signal every process on the node.' });
  if (spec.hostIPC)
    f.push({ severity: 'warning', text: 'hostIPC: shares the node IPC namespace.' });
  const hostPaths = (spec.volumes ?? []).filter(v => v.hostPath).map(v => v.hostPath?.path);
  if (hostPaths.length)
    f.push({ severity: 'warning', text: `hostPath volume(s): ${hostPaths.join(', ')}.` });
  const run = containers.filter(c => c.role !== 'ephemeral');
  const priv = run.filter(c => c.security.privileged);
  if (priv.length)
    f.push({ severity: 'error', text: `Privileged: ${priv.map(c => c.name).join(', ')}.` });
  const root = run.filter(
    c =>
      !c.security.runAsNonRoot && (c.security.runAsUser === undefined || c.security.runAsUser === 0)
  );
  if (root.length)
    f.push({
      severity: 'warning',
      text: `May run as root (no runAsNonRoot / runAsUser): ${root.map(c => c.name).join(', ')}.`,
    });
  const esc = run.filter(
    c => c.security.allowPrivilegeEscalation !== false && !c.security.privileged
  );
  if (esc.length)
    f.push({
      severity: 'info',
      text: `allowPrivilegeEscalation not set to false: ${esc.map(c => c.name).join(', ')}.`,
    });
  const caps = run.flatMap(c =>
    (c.security.capabilities?.add ?? [])
      .filter(cap => DANGEROUS_CAPS.includes(cap))
      .map(cap => `${c.name}:${cap}`)
  );
  if (caps.length) f.push({ severity: 'warning', text: `Added capabilities: ${caps.join(', ')}.` });
  const rw = run.filter(c => !c.security.readOnlyRootFilesystem);
  if (rw.length)
    f.push({
      severity: 'info',
      text: `Writable root filesystem: ${rw.map(c => c.name).join(', ')}.`,
    });
  const seccomp = run.filter(c => !c.security.seccompProfile?.type);
  if (seccomp.length === run.length && run.length)
    f.push({
      severity: 'info',
      text: 'No seccomp profile set (runtime default applies only if the kubelet enables it).',
    });
  if (spec.automountServiceAccountToken !== false)
    f.push({
      severity: 'info',
      text: 'ServiceAccount token is mounted (automountServiceAccountToken not false).',
    });
  return f;
}

const isReady = (p: Pod) =>
  p.status?.conditions?.some(c => c.type === 'Ready' && c.status === 'True') ?? false;

const RESTART_WARN = 3;

function statusDetail(problems: ContainerView[], total: number): string {
  if (!problems.length) return `All ${plural(total, 'container')} ready`;
  return problems.map(c => `${c.name}: ${c.state}`).join('; ');
}

function podIps(st: NonNullable<Pod['status']>): string[] {
  if (st.podIPs?.length) return st.podIPs.map(i => i.ip);
  return st.podIP ? [st.podIP] : [];
}

function checks(
  view: Omit<PodView, 'checks' | 'health'>,
  inServices: { total: number; asReady: number } | null
): Check[] {
  const apps = view.containers.filter(c => c.role === 'app' || c.role === 'sidecar');
  const bad = view.containers.filter(c => c.stateSeverity === 'error');
  const out: Check[] = [];
  out.push({
    id: 'status',
    label: 'Container status',
    severity: bad.length ? 'error' : worst(apps.map(c => ({ severity: c.stateSeverity }))),
    detail: statusDetail(bad.length ? bad : apps.filter(c => !c.ready), apps.length),
  });
  const noReadiness = view.containers.filter(c => c.role === 'app' && !c.probes.readiness);
  out.push({
    id: 'readiness',
    label: 'Readiness probe',
    severity: noReadiness.length ? 'warning' : 'ok',
    detail: noReadiness.length
      ? `Missing on ${noReadiness
          .map(c => c.name)
          .join(', ')}: traffic starts before the app is ready`
      : apps
          .filter(c => c.probes.readiness)
          .map(c => `${c.name}: ${c.probes.readiness}`)
          .join('; '),
  });
  const noLiveness = view.containers.filter(c => c.role === 'app' && !c.probes.liveness);
  out.push({
    id: 'liveness',
    label: 'Liveness probe',
    severity: noLiveness.length ? 'info' : 'ok',
    detail: noLiveness.length
      ? `Not configured on ${noLiveness.map(c => c.name).join(', ')} (hangs are not restarted)`
      : apps
          .filter(c => c.probes.liveness)
          .map(c => `${c.name}: ${c.probes.liveness}`)
          .join('; '),
  });
  out.push({
    id: 'restarts',
    label: 'Restarts',
    severity: view.restarts >= RESTART_WARN ? 'warning' : 'ok',
    detail: view.restarts
      ? `${view.restarts} restart(s)${
          view.containers.find(c => c.lastTermination)
            ? `; last: ${view.containers.find(c => c.lastTermination)?.lastTermination}`
            : ''
        }`
      : 'No restarts',
  });
  const noRequests = view.containers.filter(
    c =>
      c.role !== 'ephemeral' &&
      c.role !== 'init' &&
      (c.cpu.request === null || c.memory.request === null)
  );
  out.push({
    id: 'resources',
    label: 'Resource requests',
    severity: noRequests.length ? 'warning' : 'ok',
    detail: noRequests.length
      ? `No CPU/memory request on ${noRequests
          .map(c => c.name)
          .join(', ')} (BestEffort/Burstable scheduling)`
      : `Set on every container (QoS ${view.qos ?? '?'})`,
  });
  const latest = view.containers.filter(c => c.tag === 'latest' && !c.digest);
  out.push({
    id: 'images',
    label: 'Image pinning',
    severity: latest.length ? 'warning' : 'ok',
    detail: latest.length
      ? `Mutable tag "latest": ${latest.map(c => c.name).join(', ')}`
      : 'Every image has an explicit tag or digest',
  });
  if (inServices)
    out.push({
      id: 'endpoints',
      label: 'Service endpoints',
      severity: inServices.total && inServices.asReady < inServices.total ? 'warning' : 'ok',
      detail: inServices.total
        ? `Ready endpoint in ${inServices.asReady} of ${plural(
            inServices.total,
            'selecting Service'
          )}`
        : 'No Service selects this Pod',
    });
  const dns = view.pod.spec.dnsPolicy ?? 'ClusterFirst';
  out.push({
    id: 'dns',
    label: 'DNS policy',
    severity: view.pod.spec.hostNetwork && dns !== 'ClusterFirstWithHostNet' ? 'warning' : 'ok',
    detail:
      view.pod.spec.hostNetwork && dns !== 'ClusterFirstWithHostNet'
        ? `${dns} with hostNetwork: cluster DNS names do not resolve (use ClusterFirstWithHostNet)`
        : `${dns}${
            view.pod.spec.dnsConfig?.nameservers?.length
              ? ` + ${view.pod.spec.dnsConfig.nameservers.join(', ')}`
              : ''
          }`,
  });
  out.push({
    id: 'runtime',
    label: 'Runtime listening sockets',
    severity: 'info',
    detail: 'Not verified: the API shows declared ports only, not what the process listens on',
  });
  return out;
}

export function viewPod(
  pod: Pod,
  metrics?: PodMetrics,
  inServices: { total: number; asReady: number } | null = null
): PodView {
  const st = pod.status ?? {};
  const byName = (list: ContainerStatus[] | undefined) =>
    new Map((list ?? []).map(s => [s.name, s]));
  const initSt = byName(st.initContainerStatuses);
  const appSt = byName(st.containerStatuses);
  const ephSt = byName(st.ephemeralContainerStatuses);
  const containers = [
    ...(pod.spec.initContainers ?? []).map(c =>
      containerView(
        c,
        c.restartPolicy === 'Always' ? 'sidecar' : 'init',
        initSt.get(c.name),
        pod,
        metrics
      )
    ),
    ...pod.spec.containers.map(c => containerView(c, 'app', appSt.get(c.name), pod, metrics)),
    ...(pod.spec.ephemeralContainers ?? []).map(c =>
      containerView(c, 'ephemeral', ephSt.get(c.name), pod, metrics)
    ),
  ];
  const volumes: VolumeView[] = (pod.spec.volumes ?? []).map(v => {
    const type = volumeType(v);
    return {
      name: v.name,
      type,
      source: VOLUME_SOURCE[type](v),
      mountedBy: containers.flatMap(c =>
        c.mounts
          .filter(m => m.volume === v.name)
          .map(m => ({ container: c.name, path: m.path, readOnly: m.readOnly }))
      ),
    };
  });
  const base = {
    pod,
    name: pod.metadata.name,
    namespace: pod.metadata.namespace ?? '',
    phase: pod.metadata.deletionTimestamp ? 'Terminating' : st.phase ?? 'Unknown',
    ready: isReady(pod),
    node: pod.spec.nodeName,
    ips: podIps(st),
    hostIP: st.hostIP,
    qos: st.qosClass,
    serviceAccount: pod.spec.serviceAccountName ?? 'default',
    containers,
    volumes,
    restarts: containers.reduce((n, c) => n + c.restarts, 0),
    security: securityFindings(pod, containers),
  };
  const list = checks(base, inServices);
  const terminal = base.phase === 'Succeeded';
  return {
    ...base,
    checks: list,
    health: terminal ? 'ok' : worst(list.filter(c => c.id !== 'liveness' && c.id !== 'runtime')),
  };
}

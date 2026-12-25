/**
 * Pod security inspection: the Pod Security Standards (baseline and restricted, as enforced by
 * Pod Security Admission) evaluated against the Pod spec, the namespace's PSA labels, the
 * effective per-container security context, and the ServiceAccount token the Pod received.
 * Spec-level only: what the runtime or a policy engine (seccomp default, AppArmor, SELinux)
 * does on the node is not visible in the API.
 */
import { Container, Namespace, Pod, SecurityContext } from './types';

export type PssLevel = 'privileged' | 'baseline' | 'restricted';

export interface PssViolation {
  level: Exclude<PssLevel, 'privileged'>;
  check: string;
  detail: string;
}

/** Capabilities the baseline profile allows to be added. */
const BASELINE_CAPS = new Set([
  'AUDIT_WRITE',
  'CHOWN',
  'DAC_OVERRIDE',
  'FOWNER',
  'FSETID',
  'KILL',
  'MKNOD',
  'NET_BIND_SERVICE',
  'SETFCAP',
  'SETGID',
  'SETPCAP',
  'SETUID',
  'SYS_CHROOT',
]);
const SAFE_SYSCTLS = new Set([
  'kernel.shm_rmid_forced',
  'net.ipv4.ip_local_port_range',
  'net.ipv4.ip_unprivileged_port_start',
  'net.ipv4.tcp_syncookies',
  'net.ipv4.ping_group_range',
  'net.ipv4.ip_local_reserved_ports',
  'net.ipv4.tcp_keepalive_time',
  'net.ipv4.tcp_fin_timeout',
  'net.ipv4.tcp_keepalive_intvl',
  'net.ipv4.tcp_keepalive_probes',
]);
const SELINUX_TYPES = new Set([
  '',
  'container_t',
  'container_init_t',
  'container_kvm_t',
  'container_engine_t',
]);
const RESTRICTED_VOLUMES = [
  'configMap',
  'csi',
  'downwardAPI',
  'emptyDir',
  'ephemeral',
  'persistentVolumeClaim',
  'projected',
  'secret',
  'image',
];
const APPARMOR_PREFIX = 'container.apparmor.security.beta.kubernetes.io/';
const UNCONFINED = 'Unconfined';

interface Named {
  name: string;
  sc: SecurityContext;
}

function allContainers(pod: Pod): Container[] {
  return [
    ...(pod.spec.initContainers ?? []),
    ...pod.spec.containers,
    ...(pod.spec.ephemeralContainers ?? []),
  ];
}

const names = (list: Named[]) => list.map(c => c.name).join(', ');

function baseline(pod: Pod, cs: Named[]): PssViolation[] {
  const out: PssViolation[] = [];
  const add = (check: string, detail: string) => out.push({ level: 'baseline', check, detail });
  const spec = pod.spec;
  const hostNs = (['hostNetwork', 'hostPID', 'hostIPC'] as const).filter(k => spec[k]);
  if (hostNs.length) add('Host namespaces', `${hostNs.join(', ')} set to true`);
  const priv = cs.filter(c => c.sc.privileged);
  if (priv.length) add('Privileged containers', names(priv));
  const caps = cs.flatMap(c =>
    (c.sc.capabilities?.add ?? []).filter(x => !BASELINE_CAPS.has(x)).map(x => `${c.name}: ${x}`)
  );
  if (caps.length) add('Capabilities', `added beyond the baseline set: ${caps.join(', ')}`);
  const hostPaths = (spec.volumes ?? []).filter(v => v.hostPath);
  if (hostPaths.length)
    add('HostPath volumes', hostPaths.map(v => `${v.name} (${v.hostPath?.path})`).join(', '));
  const hostPorts = allContainers(pod).flatMap(c =>
    (c.ports ?? []).filter(p => p.hostPort).map(p => `${c.name}: ${p.hostPort}`)
  );
  if (hostPorts.length) add('Host ports', hostPorts.join(', '));
  const apparmor = cs.filter(c => c.sc.appArmorProfile?.type === UNCONFINED);
  const annotated = Object.entries(pod.metadata.annotations ?? {}).filter(
    ([k, v]) => k.startsWith(APPARMOR_PREFIX) && v === 'unconfined'
  );
  if (apparmor.length || annotated.length)
    add(
      'AppArmor',
      `unconfined: ${[
        ...apparmor.map(c => c.name),
        ...annotated.map(([k]) => k.slice(APPARMOR_PREFIX.length)),
      ].join(', ')}`
    );
  const selinux = cs.filter(
    c =>
      !SELINUX_TYPES.has(c.sc.seLinuxOptions?.type ?? '') ||
      c.sc.seLinuxOptions?.user ||
      c.sc.seLinuxOptions?.role
  );
  if (selinux.length) add('SELinux', `custom type, user or role: ${names(selinux)}`);
  const proc = cs.filter(c => c.sc.procMount && c.sc.procMount !== 'Default');
  if (proc.length) add('/proc mount', `non-default procMount: ${names(proc)}`);
  const seccomp = cs.filter(c => c.sc.seccompProfile?.type === UNCONFINED);
  if (seccomp.length) add('Seccomp', `Unconfined: ${names(seccomp)}`);
  const sysctls = (spec.securityContext?.sysctls ?? []).filter(s => !SAFE_SYSCTLS.has(s.name));
  if (sysctls.length) add('Sysctls', `unsafe: ${sysctls.map(s => s.name).join(', ')}`);
  return out;
}

function restricted(pod: Pod, cs: Named[]): PssViolation[] {
  const out: PssViolation[] = [];
  const add = (check: string, detail: string) => out.push({ level: 'restricted', check, detail });
  const spec = pod.spec;
  const vols = (spec.volumes ?? []).filter(
    v => !RESTRICTED_VOLUMES.some(t => (v as unknown as Record<string, unknown>)[t] !== undefined)
  );
  if (vols.length) add('Volume types', `not allowed: ${vols.map(v => v.name).join(', ')}`);
  const escalation = cs.filter(c => c.sc.allowPrivilegeEscalation !== false);
  if (escalation.length)
    add('Privilege escalation', `allowPrivilegeEscalation not false: ${names(escalation)}`);
  const nonRoot = cs.filter(c => c.sc.runAsNonRoot !== true);
  if (nonRoot.length) add('Running as non-root', `runAsNonRoot not true: ${names(nonRoot)}`);
  const root = cs.filter(c => c.sc.runAsUser === 0);
  if (root.length) add('Non-root user', `runAsUser 0: ${names(root)}`);
  const seccomp = cs.filter(
    c => c.sc.seccompProfile?.type !== 'RuntimeDefault' && c.sc.seccompProfile?.type !== 'Localhost'
  );
  if (seccomp.length) add('Seccomp', `RuntimeDefault or Localhost not set: ${names(seccomp)}`);
  const caps = cs.filter(
    c =>
      !(c.sc.capabilities?.drop ?? []).includes('ALL') ||
      (c.sc.capabilities?.add ?? []).some(x => x !== 'NET_BIND_SERVICE')
  );
  if (caps.length)
    add('Capabilities', `must drop ALL and add only NET_BIND_SERVICE: ${names(caps)}`);
  return out;
}

export interface PssResult {
  /** The strictest level the Pod satisfies. */
  level: PssLevel;
  violations: PssViolation[];
  /** Namespace PSA labels (enforce / audit / warn), when the namespace was read. */
  namespace: { enforce?: string; audit?: string; warn?: string } | null;
}

const PSA_LABEL = 'pod-security.kubernetes.io/';

/** Effective security context per container: container fields override the Pod's. */
export function effectiveContexts(pod: Pod): Named[] {
  const podSc = pod.spec.securityContext ?? {};
  return allContainers(pod).map(c => ({
    name: c.name,
    sc: {
      ...podSc,
      ...(c.securityContext ?? {}),
      seccompProfile: c.securityContext?.seccompProfile ?? podSc.seccompProfile,
      appArmorProfile: c.securityContext?.appArmorProfile ?? podSc.appArmorProfile,
      seLinuxOptions: c.securityContext?.seLinuxOptions ?? podSc.seLinuxOptions,
    },
  }));
}

export function podSecurityStandard(pod: Pod, namespaces: Namespace[] | null): PssResult {
  const cs = effectiveContexts(pod);
  const b = baseline(pod, cs);
  const r = restricted(pod, cs);
  const ns = namespaces?.find(n => n.metadata.name === pod.metadata.namespace);
  const label = (k: string) => ns?.metadata.labels?.[`${PSA_LABEL}${k}`];
  let level: PssLevel = 'restricted';
  if (b.length) level = 'privileged';
  else if (r.length) level = 'baseline';
  return {
    level,
    violations: [...b, ...r],
    namespace: ns
      ? { enforce: label('enforce'), audit: label('audit'), warn: label('warn') }
      : null,
  };
}

export interface TokenInfo {
  serviceAccount: string;
  /** spec.automountServiceAccountToken as written on the Pod. */
  podSetting?: boolean;
  /** A projected token volume is in the spec (admission added it): the token IS mounted. */
  mounted: boolean;
  volume?: string;
  expirationSeconds?: number;
  /** Containers that mount the token volume. */
  containers: string[];
}

export function tokenInfo(pod: Pod): TokenInfo {
  const vol = (pod.spec.volumes ?? []).find(v =>
    (v.projected?.sources ?? []).some(s => s.serviceAccountToken)
  );
  const sa = vol?.projected?.sources?.find(s => s.serviceAccountToken)?.serviceAccountToken;
  return {
    serviceAccount: pod.spec.serviceAccountName ?? 'default',
    podSetting: pod.spec.automountServiceAccountToken,
    mounted: !!vol,
    volume: vol?.name,
    expirationSeconds: sa?.expirationSeconds,
    containers: allContainers(pod)
      .filter(c => (c.volumeMounts ?? []).some(m => m.name === vol?.name))
      .map(c => c.name),
  };
}

/** Levels from least to most strict. */
const LEVELS: PssLevel[] = ['privileged', 'baseline', 'restricted'];

/** Would the namespace's enforce label reject this Pod if it were created now? */
export function violatesEnforce(res: PssResult): boolean {
  const enforce = res.namespace?.enforce as PssLevel | undefined;
  if (!enforce || !LEVELS.includes(enforce)) return false;
  return LEVELS.indexOf(res.level) < LEVELS.indexOf(enforce);
}

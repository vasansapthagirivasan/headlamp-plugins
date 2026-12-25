/**
 * Pod diagnostics in four classes, so a reader can tell what is known from what is suspected:
 *
 * - failure:     confirmed by Kubernetes (container status, Pod conditions, EndpointSlices,
 *                kubelet events): something is broken now.
 * - risk:        a property of the spec that can cause trouble (no readiness probe, mutable tag,
 *                privileged container…), not a failure.
 * - observation: informational facts worth knowing.
 * - unknown:     the API cannot answer (runtime sockets, flow traffic, the cause of a SIGKILL,
 *                lists the user cannot read).
 */
import type { EventRow } from '../api/useObjectEvents';
import { preview, Severity } from './findings';
import { ImageIntel } from './images';
import { Lifecycle } from './lifecycle';
import { ContainerView, PodView } from './podArch';
import { DnsView } from './podNetwork';
import { PortChain } from './podPorts';
import { PssResult, TokenInfo, violatesEnforce } from './podSecurity';
import { VolumeRow } from './podVolumes';

export type DiagnosisClass = 'failure' | 'risk' | 'observation' | 'unknown';

export const CLASS_LABEL: Record<DiagnosisClass, string> = {
  failure: 'Confirmed failures',
  risk: 'Potential risks',
  observation: 'Observations',
  unknown: 'Unknown / not verifiable',
};

/** "1 confirmed failure", "3 potential risks". */
export const CLASS_COUNT: Record<DiagnosisClass, [string, string]> = {
  failure: ['confirmed failure', 'confirmed failures'],
  risk: ['potential risk', 'potential risks'],
  observation: ['observation', 'observations'],
  unknown: ['unknown', 'unknowns'],
};

export const CLASS_ORDER: DiagnosisClass[] = ['failure', 'risk', 'observation', 'unknown'];

export interface Diagnosis {
  id: string;
  cls: DiagnosisClass;
  severity: Severity;
  title: string;
  detail: string;
  /** Where the conclusion comes from. */
  evidence: string;
  container?: string;
}

export interface DiagnosisInput {
  view: PodView;
  lifecycles: Map<string, Lifecycle>;
  images: Map<string, ImageIntel>;
  chain: PortChain;
  volumes: VolumeRow[];
  pss: PssResult;
  token: TokenInfo;
  dns: DnsView;
  /** Events of the Pod (all types), or null when they could not be read. */
  events: EventRow[] | null;
  /** metrics.k8s.io answered. */
  metricsAvailable: boolean;
}

const FAILING_WAIT = new Set([
  'CrashLoopBackOff',
  'ImagePullBackOff',
  'ErrImagePull',
  'CreateContainerConfigError',
  'CreateContainerError',
  'InvalidImageName',
  'RunContainerError',
  'PreCreateHookError',
  'PostStartHookError',
]);
const RESTART_RISK = 3;
const EVENT_LIMIT = 3;

type Push = (d: Diagnosis) => void;

function containerFailures(c: ContainerView, life: Lifecycle | undefined, push: Push) {
  const st = c.waiting;
  if (st?.reason && FAILING_WAIT.has(st.reason))
    push({
      id: `wait-${c.name}`,
      cls: 'failure',
      severity: 'error',
      title: `${c.name}: ${st.reason}`,
      detail: st.message ?? 'The kubelet reports the container cannot run.',
      evidence: 'container status (waiting)',
      container: c.name,
    });
  const now = life?.now;
  if (now && now.exitCode !== 0 && c.role !== 'init')
    push({
      id: `term-${c.name}`,
      cls: now.meaning.certainty === 'unknown' ? 'unknown' : 'failure',
      severity: now.meaning.severity,
      title: `${c.name}: ${now.meaning.label}`,
      detail: now.meaning.detail,
      evidence: 'container status (terminated)',
      container: c.name,
    });
  if (now && now.exitCode !== 0 && c.role === 'init')
    push({
      id: `init-${c.name}`,
      cls: 'failure',
      severity: 'error',
      title: `Init container ${c.name} failed: ${now.meaning.label}`,
      detail: `${now.meaning.detail} The application containers do not start until it succeeds.`,
      evidence: 'init container status',
      container: c.name,
    });
  const last = life?.last;
  // The current run ended the same way as the previous one: report it once.
  const repeat = !!now && now.meaning.label === last?.meaning.label;
  if (last && c.restarts > 0 && !repeat) {
    const killedUnknown = last.meaning.certainty === 'unknown';
    push({
      id: `last-${c.name}`,
      cls: killedUnknown ? 'unknown' : 'observation',
      severity: c.restarts >= RESTART_RISK ? 'warning' : 'info',
      title: `${c.name}: ${c.restarts} restart(s), last ended ${last.meaning.label}`,
      detail: last.meaning.detail,
      evidence: 'container status (lastState)',
      container: c.name,
    });
    if (last.reason === 'OOMKilled')
      push({
        id: `oom-${c.name}`,
        cls: 'failure',
        severity: 'error',
        title: `${c.name}: OOMKilled`,
        detail: `The runtime reported an out-of-memory kill${
          c.memory.limit ? '' : ' (no memory limit: the node ran out of memory)'
        }.`,
        evidence: 'container status (lastState.reason)',
        container: c.name,
      });
  }
  if (c.ready === false && c.role === 'app' && c.state.startsWith('Running'))
    push({
      id: `notready-${c.name}`,
      cls: 'failure',
      severity: 'warning',
      title: `${c.name}: running but not ready`,
      detail: 'The readiness probe is failing: the Pod is removed from Service endpoints.',
      evidence: 'container status (ready=false)',
      container: c.name,
    });
}

function podFailures(view: PodView, push: Push) {
  const st = view.pod.status;
  const sched = st?.conditions?.find(c => c.type === 'PodScheduled');
  if (sched?.status === 'False')
    push({
      id: 'unschedulable',
      cls: 'failure',
      severity: 'error',
      title: `Not scheduled: ${sched.reason ?? 'unknown reason'}`,
      detail: sched.message ?? 'The scheduler found no node for the Pod.',
      evidence: 'Pod condition PodScheduled',
    });
  if (st?.phase === 'Failed')
    push({
      id: 'failed',
      cls: 'failure',
      severity: 'error',
      title: `Pod failed${st.reason ? `: ${st.reason}` : ''}`,
      detail: st.message ?? 'All containers terminated and at least one failed.',
      evidence: 'Pod status',
    });
}

function eventFindings(events: EventRow[] | null, view: PodView, push: Push) {
  if (events === null) {
    push({
      id: 'events',
      cls: 'unknown',
      severity: 'info',
      title: 'Events not readable',
      detail: 'Probe failures, pull errors and kills recorded as events cannot be checked.',
      evidence: 'events API',
    });
    return;
  }
  const warn = events.filter(e => e.type === 'Warning');
  const byReason = new Map<string, EventRow[]>();
  warn.forEach(e => {
    const key = `${e.reason}|${e.container ?? ''}`;
    byReason.set(key, [...(byReason.get(key) ?? []), e]);
  });
  [...byReason.values()].slice(0, EVENT_LIMIT).forEach(rows => {
    const count = rows.reduce((n, r) => n + r.count, 0);
    const c = view.containers.find(x => x.name === rows[0].container);
    // A container that is running and ready now has recovered: the events are history.
    const recovered = !!c && c.ready === true && c.state === 'Running';
    push({
      id: `event-${rows[0].reason}-${rows[0].container ?? ''}`,
      cls: recovered ? 'risk' : 'failure',
      severity: 'warning',
      title: `${rows[0].reason} (${count}×)${recovered ? ', recovered' : ''}${
        rows[0].container ? ` on ${rows[0].container}` : ''
      }`,
      detail: `${rows[0].message}${
        recovered ? ' The container is ready now: these failures are intermittent.' : ''
      }`,
      evidence: `Warning event, last ${new Date(rows[0].last).toLocaleTimeString()}`,
      container: rows[0].container,
    });
  });
}

function serviceFindings(chain: PortChain, push: Push) {
  chain.undeclared
    .filter(h => h.containerPort === null)
    .forEach(h =>
      push({
        id: `named-${h.service.metadata.name}-${h.servicePort.port}`,
        cls: 'failure',
        severity: 'error',
        title: `Service ${h.service.metadata.name}:${h.servicePort.port} targets a port name this Pod lacks`,
        detail: `targetPort "${h.targetPort}" matches no container port name: the Pod is not an endpoint for this port.`,
        evidence: 'Service spec vs container ports',
      })
    );
  chain.undeclared
    .filter(h => h.containerPort !== null)
    .forEach(h =>
      push({
        id: `undeclared-${h.service.metadata.name}-${h.servicePort.port}`,
        cls: 'risk',
        severity: 'info',
        title: `Service ${h.service.metadata.name} sends to undeclared port ${h.containerPort}`,
        detail:
          'Traffic still arrives if the process listens there; declaring the port documents it and enables named ports.',
        evidence: 'Service spec vs container ports',
      })
    );
  chain.hops
    .filter(h => h.endpoint === 'no-port' && h.containerPort !== null)
    .slice(0, 1)
    .forEach(h =>
      push({
        id: `noport-${h.service.metadata.name}`,
        cls: 'failure',
        severity: 'warning',
        title: `Endpoint of ${h.service.metadata.name} lacks port ${h.servicePort.port}`,
        detail:
          'The EndpointSlice lists the Pod without this port: the Service does not send it traffic on it.',
        evidence: 'EndpointSlice ports',
      })
    );
  chain.hops
    .filter(h => h.endpoint === 'not-ready')
    .slice(0, 1)
    .forEach(h =>
      push({
        id: `ep-${h.service.metadata.name}`,
        cls: 'failure',
        severity: 'warning',
        title: `Not a ready endpoint of ${h.service.metadata.name}`,
        detail: 'The EndpointSlice marks this Pod not ready: the Service does not send it traffic.',
        evidence: 'EndpointSlice conditions',
      })
    );
  chain.hops
    .filter(h => h.lbPending)
    .slice(0, 1)
    .forEach(h =>
      push({
        id: `lb-${h.service.metadata.name}`,
        cls: 'failure',
        severity: 'warning',
        title: `LoadBalancer ${h.service.metadata.name} has no external address`,
        detail: 'No load-balancer controller has assigned an IP or hostname yet.',
        evidence: 'Service status.loadBalancer',
      })
    );
}

function specRisks(
  view: PodView,
  images: Map<string, ImageIntel>,
  input: DiagnosisInput,
  push: Push
) {
  const apps = view.containers.filter(c => c.role === 'app');
  const noReady = apps.filter(c => !c.probes.readiness);
  if (noReady.length && input.chain.hops.length)
    push({
      id: 'readiness',
      cls: 'risk',
      severity: 'warning',
      title: 'No readiness probe',
      detail: `${noReady
        .map(c => c.name)
        .join(', ')}: a Service sends traffic as soon as the container starts.`,
      evidence: 'container spec',
    });
  const noReq = view.containers.filter(
    c =>
      (c.role === 'app' || c.role === 'sidecar') &&
      (c.cpu.request === null || c.memory.request === null)
  );
  if (noReq.length)
    push({
      id: 'requests',
      cls: 'risk',
      severity: 'warning',
      title: 'Missing resource requests',
      detail: `${noReq
        .map(c => c.name)
        .join(', ')}: scheduling ignores their needs and they are evicted first.`,
      evidence: 'container spec',
    });
  const noMemLimit = view.containers.filter(c => c.role === 'app' && c.memory.limit === null);
  if (noMemLimit.length)
    push({
      id: 'memlimit',
      cls: 'observation',
      severity: 'info',
      title: 'No memory limit',
      detail: `${noMemLimit
        .map(c => c.name)
        .join(', ')} can use node memory until the node is under pressure.`,
      evidence: 'container spec',
    });
  const mutable = [...images.entries()].filter(([, i]) => i.tag === 'latest' && i.mutable);
  if (mutable.length)
    push({
      id: 'latest',
      cls: 'risk',
      severity: 'warning',
      title: 'Mutable image tag "latest"',
      detail: `${mutable.map(([n]) => n).join(', ')}: a restart can pull a different image.`,
      evidence: 'container spec',
    });
  const mismatch = [...images.entries()].filter(([, i]) => i.digestMismatch);
  if (mismatch.length)
    push({
      id: 'digest',
      cls: 'failure',
      severity: 'error',
      title: 'Running digest differs from the pinned digest',
      detail: mismatch.map(([n]) => n).join(', '),
      evidence: 'status.imageID vs spec',
    });
  if (violatesEnforce(input.pss))
    push({
      id: 'pss-enforce',
      cls: 'risk',
      severity: 'warning',
      title: `Below the namespace's enforced Pod Security level (${input.pss.namespace?.enforce})`,
      detail: `The Pod satisfies "${input.pss.level}". It exists (created before the label, or exempt) but would be rejected if re-created.`,
      evidence: 'Pod spec vs namespace PSA label',
    });
  if (input.pss.level === 'privileged')
    push({
      id: 'pss',
      cls: 'risk',
      severity: 'warning',
      title: 'Fails the baseline Pod Security Standard',
      detail: input.pss.violations
        .filter(v => v.level === 'baseline')
        .map(v => `${v.check}: ${v.detail}`)
        .join('; '),
      evidence: 'Pod spec',
    });
  if (input.token.mounted && input.token.podSetting === undefined)
    push({
      id: 'token',
      cls: 'observation',
      severity: 'info',
      title: `ServiceAccount token mounted (${input.token.serviceAccount})`,
      detail: `In ${
        preview(input.token.containers) || 'no container'
      }; set automountServiceAccountToken: false if the app does not call the API.`,
      evidence: 'projected token volume in the spec',
    });
  input.volumes
    .filter(v => v.source.missing)
    .forEach(v =>
      push({
        id: `vol-${v.name}`,
        cls: 'failure',
        severity: 'error',
        title: `Volume ${v.name}: ${v.source.refKind ?? 'source'} ${
          v.source.refName ?? ''
        } missing`,
        detail:
          'The referenced object does not exist; the Pod cannot start containers that mount it.',
        evidence: 'listed objects',
      })
    );
}

function dnsFindings(dns: DnsView, push: Push) {
  if (dns.fallback)
    push({
      id: 'dns-fallback',
      cls: 'risk',
      severity: 'warning',
      title: 'Cluster DNS not used (hostNetwork with ClusterFirst)',
      detail:
        'The Pod uses the node resolver; Service names do not resolve. Use ClusterFirstWithHostNet.',
      evidence: 'Pod spec',
    });
  if (dns.subdomainProblem)
    push({
      id: 'dns-subdomain',
      cls: 'risk',
      severity: 'warning',
      title: 'Hostname not published',
      detail: dns.subdomainProblem,
      evidence: 'Pod spec vs Services',
    });
  const blocked = dns.egress.filter(e => e.verdict && !e.verdict.allowed);
  if (blocked.length)
    push({
      id: 'dns-egress',
      cls: 'risk',
      severity: 'error',
      title: `Egress policy blocks DNS (${blocked.map(b => b.protocol).join(', ')} 53)`,
      detail: blocked[0].verdict?.explanation ?? '',
      evidence: 'NetworkPolicy evaluation (static)',
    });
}

function unknowns(input: DiagnosisInput, push: Push) {
  push({
    id: 'sockets',
    cls: 'unknown',
    severity: 'info',
    title: 'Listening sockets not verified',
    detail: 'The API shows declared ports only; whether a process listens on them is not visible.',
    evidence: 'not available in the API',
  });
  push({
    id: 'traffic',
    cls: 'unknown',
    severity: 'info',
    title: 'Observed traffic not available',
    detail:
      'No flow telemetry is read. Routes, Services and policies are configuration, not traffic.',
    evidence: 'no telemetry source',
  });
  if (!input.metricsAvailable)
    push({
      id: 'metrics',
      cls: 'unknown',
      severity: 'info',
      title: 'Resource usage unknown',
      detail:
        'metrics.k8s.io is not available or not readable: usage bars show requests and limits only.',
      evidence: 'metrics API',
    });
  if (input.dns.egress.some(e => !e.verdict && e.reason && !e.reason.startsWith('Resolver')))
    push({
      id: 'dns-unknown',
      cls: 'unknown',
      severity: 'info',
      title: 'DNS reachability not evaluated',
      detail: input.dns.egress.find(e => !e.verdict)?.reason ?? '',
      evidence: 'NetworkPolicy evaluation',
    });
}

export function diagnose(input: DiagnosisInput): Diagnosis[] {
  const out: Diagnosis[] = [];
  const seen = new Set<string>();
  const push: Push = d => {
    if (seen.has(d.id)) return;
    seen.add(d.id);
    out.push(d);
  };
  podFailures(input.view, push);
  input.view.containers.forEach(c => containerFailures(c, input.lifecycles.get(c.name), push));
  serviceFindings(input.chain, push);
  eventFindings(input.events, input.view, push);
  specRisks(input.view, input.images, input, push);
  dnsFindings(input.dns, push);
  unknowns(input, push);
  return out.sort((a, b) => CLASS_ORDER.indexOf(a.cls) - CLASS_ORDER.indexOf(b.cls));
}

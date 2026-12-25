/**
 * Container lifecycle: the current state, the last termination and what its exit code means,
 * lifecycle hooks, and the events the kubelet recorded for the container. An exit code alone
 * never names a cause the runtime did not report: 137 is "killed by SIGKILL", and only the
 * runtime's reason "OOMKilled" makes it an out-of-memory kill.
 */
import type { EventRow } from '../api/useObjectEvents';
import { Severity } from './findings';
import { Container, ContainerState, ContainerStatus, LifecycleHandler, Pod } from './types';

/** How sure a statement is: reported by Kubernetes, or a possibility the data cannot settle. */
export type Certainty = 'reported' | 'possible' | 'unknown';

export interface ExitMeaning {
  /** "OOMKilled", "SIGKILL", "Application error", … */
  label: string;
  detail: string;
  certainty: Certainty;
  severity: Severity;
}

const SIGNAL_BASE = 128;
const EXIT_OK = 0;
const EXIT_GENERIC = 1;
const EXIT_MISUSE = 2;
const EXIT_NOT_EXECUTABLE = 126;
const EXIT_NOT_FOUND = 127;
const SIGNAL_MAX = 64;

/** Linux signal names by number (index = signal). */
const SIGNALS = [
  '',
  'SIGHUP',
  'SIGINT',
  'SIGQUIT',
  'SIGILL',
  'SIGTRAP',
  'SIGABRT',
  'SIGBUS',
  'SIGFPE',
  'SIGKILL',
  'SIGUSR1',
  'SIGSEGV',
  'SIGUSR2',
  'SIGPIPE',
  'SIGALRM',
  'SIGTERM',
];
const SIGKILL = SIGNALS.indexOf('SIGKILL');
const SIGTERM = SIGNALS.indexOf('SIGTERM');
const SIGSEGV = SIGNALS.indexOf('SIGSEGV');
const SIGABRT = SIGNALS.indexOf('SIGABRT');

/** Runtime reasons that settle the cause on their own. */
const REASON_MEANING: Record<string, Omit<ExitMeaning, 'label'>> = {
  OOMKilled: {
    detail: 'The container runtime reported an out-of-memory kill (the memory limit was reached).',
    certainty: 'reported',
    severity: 'error',
  },
  ContainerCannotRun: {
    detail: 'The runtime could not start the process (bad command, entrypoint or permissions).',
    certainty: 'reported',
    severity: 'error',
  },
  StartError: {
    detail: 'The runtime failed to start the container.',
    certainty: 'reported',
    severity: 'error',
  },
  DeadlineExceeded: {
    detail: 'activeDeadlineSeconds was reached and the Pod was stopped.',
    certainty: 'reported',
    severity: 'error',
  },
  Evicted: {
    detail: 'The kubelet evicted the Pod (node pressure).',
    certainty: 'reported',
    severity: 'error',
  },
};

function signalMeaning(code: number, reason: string | undefined): ExitMeaning {
  const sig = code - SIGNAL_BASE;
  const name = SIGNALS[sig] || `signal ${sig}`;
  if (sig === SIGKILL)
    return {
      label: 'SIGKILL',
      detail: `Killed by SIGKILL (exit ${code}). Kubernetes did not report a cause${
        reason ? ` beyond "${reason}"` : ''
      }: the OOM killer, a liveness or startup probe failure past the grace period, eviction, preemption or a manual kill are all possible. Check events and memory usage.`,
      certainty: 'unknown',
      severity: 'warning',
    };
  if (sig === SIGTERM)
    return {
      label: 'SIGTERM',
      detail: `Stopped by SIGTERM (exit ${code}): a requested shutdown (rollout, scale down, deletion or probe restart).`,
      certainty: 'possible',
      severity: 'info',
    };
  if (sig === SIGSEGV || sig === SIGABRT)
    return {
      label: name,
      detail: `The process crashed with ${name} (exit ${code}).`,
      certainty: 'reported',
      severity: 'error',
    };
  return {
    label: name,
    detail: `The process ended on ${name} (exit ${code}).`,
    certainty: 'reported',
    severity: 'warning',
  };
}

const CODE_MEANING: Record<number, ExitMeaning> = {
  [EXIT_OK]: {
    label: 'Completed',
    detail: 'Exited successfully (exit 0).',
    certainty: 'reported',
    severity: 'ok',
  },
  [EXIT_GENERIC]: {
    label: 'Application error',
    detail: 'The process exited with code 1 (a generic application error). See the container logs.',
    certainty: 'reported',
    severity: 'error',
  },
  [EXIT_MISUSE]: {
    label: 'Usage error',
    detail: 'Exit 2: usually a bad command line or shell built-in misuse.',
    certainty: 'possible',
    severity: 'error',
  },
  [EXIT_NOT_EXECUTABLE]: {
    label: 'Not executable',
    detail: 'Exit 126: the command exists but cannot be executed (permissions or format).',
    certainty: 'possible',
    severity: 'error',
  },
  [EXIT_NOT_FOUND]: {
    label: 'Command not found',
    detail: 'Exit 127: the command or entrypoint was not found in the image.',
    certainty: 'possible',
    severity: 'error',
  },
};

/** What a termination means, without naming a cause the runtime did not report. */
export function exitMeaning(exitCode: number | undefined, reason?: string): ExitMeaning {
  if (reason && REASON_MEANING[reason]) return { label: reason, ...REASON_MEANING[reason] };
  if (exitCode === undefined)
    return {
      label: reason ?? 'Terminated',
      detail: 'No exit code was reported.',
      certainty: 'unknown',
      severity: 'warning',
    };
  const known = CODE_MEANING[exitCode];
  if (known) return known;
  if (exitCode > SIGNAL_BASE && exitCode <= SIGNAL_BASE + SIGNAL_MAX)
    return signalMeaning(exitCode, reason);
  return {
    label: `Exit ${exitCode}`,
    detail: `The process exited with code ${exitCode}; its meaning is application specific.`,
    certainty: 'reported',
    severity: 'error',
  };
}

export interface Termination {
  reason?: string;
  exitCode?: number;
  meaning: ExitMeaning;
  startedAt?: string;
  finishedAt?: string;
  /** How long that run lasted, in ms. */
  ranMs?: number;
  message?: string;
}

function terminationOf(t: ContainerState['terminated']): Termination | undefined {
  if (!t) return undefined;
  const start = Date.parse(t.startedAt ?? '');
  const end = Date.parse(t.finishedAt ?? '');
  return {
    reason: t.reason,
    exitCode: t.exitCode,
    meaning: exitMeaning(t.exitCode, t.reason),
    startedAt: t.startedAt,
    finishedAt: t.finishedAt,
    ranMs: Number.isNaN(start) || Number.isNaN(end) ? undefined : end - start,
    message: t.message,
  };
}

export interface HookText {
  postStart?: string;
  preStop?: string;
}

function hookText(h: LifecycleHandler | undefined): string | undefined {
  if (!h) return undefined;
  if (h.exec) return `exec: ${(h.exec.command ?? []).join(' ')}`;
  if (h.httpGet) return `HTTP GET :${h.httpGet.port}${h.httpGet.path ?? '/'}`;
  if (h.tcpSocket) return `TCP :${h.tcpSocket.port}`;
  if (h.sleep) return `sleep ${h.sleep.seconds}s`;
  return 'configured';
}

export interface Lifecycle {
  current: { kind: 'running' | 'waiting' | 'terminated' | 'unknown'; since?: string; text: string };
  restarts: number;
  /** The previous run's end (status.lastState.terminated): the reason for the last restart. */
  last?: Termination;
  /** The current run, when the container is terminated now. */
  now?: Termination;
  hooks: HookText;
  terminationMessagePolicy: string;
  /** Effective restart policy of this container. */
  restartPolicy: string;
  events: EventRow[];
}

// Container name in an event's involvedObject.fieldPath: accepts "spec.containers{web}",
// "spec.initContainers{migrate}"; rejects "spec.volumes{x}", "spec.containers".
// https://regex101.com/?regex=%5Espec%5C.%28%3F%3AinitContainers%7Ccontainers%7CephemeralContainers%29%5C%7B%28.%2B%29%5C%7D%24&testString=spec.containers%7Bweb%7D
const CONTAINER_FIELD = /^spec\.(?:initContainers|containers|ephemeralContainers)\{(.+)\}$/;

/** The container an event is about, from involvedObject.fieldPath. */
export function eventContainer(fieldPath: string | undefined): string | undefined {
  return fieldPath ? CONTAINER_FIELD.exec(fieldPath)?.[1] : undefined;
}

function currentOf(st: ContainerStatus | undefined): Lifecycle['current'] {
  if (!st?.state) return { kind: 'unknown', text: 'No status reported yet' };
  if (st.state.running)
    return { kind: 'running', since: st.state.running.startedAt, text: 'Running' };
  if (st.state.waiting)
    return { kind: 'waiting', text: `Waiting: ${st.state.waiting.reason ?? 'unknown reason'}` };
  if (st.state.terminated)
    return {
      kind: 'terminated',
      since: st.state.terminated.finishedAt,
      text: `Terminated: ${st.state.terminated.reason ?? `exit ${st.state.terminated.exitCode}`}`,
    };
  return { kind: 'unknown', text: 'Unknown' };
}

function restartPolicyOf(c: Container, pod: Pod, isInit: boolean): string {
  if (c.restartPolicy) return c.restartPolicy;
  const podPolicy = pod.spec.restartPolicy ?? 'Always';
  if (!isInit) return podPolicy;
  return podPolicy === 'Never'
    ? 'not retried: a failure fails the Pod (Pod restartPolicy Never)'
    : `retried until it succeeds (Pod restartPolicy ${podPolicy})`;
}

export function lifecycleOf(
  c: Container,
  st: ContainerStatus | undefined,
  pod: Pod,
  isInit: boolean,
  events: EventRow[]
): Lifecycle {
  return {
    current: currentOf(st),
    restarts: st?.restartCount ?? 0,
    last: terminationOf(st?.lastState?.terminated),
    now: terminationOf(st?.state?.terminated),
    hooks: { postStart: hookText(c.lifecycle?.postStart), preStop: hookText(c.lifecycle?.preStop) },
    terminationMessagePolicy: c.terminationMessagePolicy ?? 'File',
    restartPolicy: restartPolicyOf(c, pod, isInit),
    events: events.filter(e => e.container === c.name),
  };
}

const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;

/** "42s", "3m 5s", "2h 10m". */
export function durationText(ms: number | undefined): string {
  if (ms === undefined || ms < 0) return '—';
  const s = Math.round(ms / MS_PER_SECOND);
  if (s < SECONDS_PER_MINUTE) return `${s}s`;
  const m = Math.floor(s / SECONDS_PER_MINUTE);
  if (m < MINUTES_PER_HOUR) return `${m}m ${s % SECONDS_PER_MINUTE}s`;
  return `${Math.floor(m / MINUTES_PER_HOUR)}h ${m % MINUTES_PER_HOUR}m`;
}

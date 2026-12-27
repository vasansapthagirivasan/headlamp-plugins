/**
 * The node verdict ("Full on Memory: 1.2 GiB left to request") and the cluster's ranked "Needs
 * attention" list. Both only restate figures computed elsewhere; nothing here guesses a cause.
 */
import { NodeAllocation } from './aggregate';
import {
  BOTTLENECK_LABEL,
  BottleneckKind,
  bottleneckOf,
  ClusterBottlenecks,
  strandedOn,
} from './bottleneck';
import { EphemeralRow, IMMINENT_PCT } from './ephemeralRisk';
import { AgentState, IpFailure } from './network';
import { DISK_HIGH_PCT, memoryLimitPct, memoryOvercommitRisk } from './nodeFilters';
import { formatBytes, formatCpu, formatMemory, formatPercent } from './quantity';

export type Tone = 'critical' | 'warning' | 'info' | 'ok';

export interface Verdict {
  tone: Tone;
  /** Which resource the banner is about (drives the icon colour); null for status verdicts. */
  resource: BottleneckKind | null;
  title: string;
  detail: string;
}

const PCT = 100;

const remaining = (alloc: number | null, used: number): number | null =>
  alloc === null ? null : Math.max(0, alloc - used);

const LEFT_OF: Record<BottleneckKind, (n: NodeAllocation) => string> = {
  cpu: n => formatCpu(remaining(n.cpuAllocatable, n.cpuRequests)),
  memory: n => formatMemory(remaining(n.memoryAllocatable, n.memoryRequests)),
  ephemeral: n => formatBytes(remaining(n.ephemeralAllocatable, n.ephemeralRequests)),
  pods: n => `${remaining(n.podCapacity, n.podCount) ?? 'N/A'} Pod slots`,
  ips: n => `${remaining(n.ipCapacity, n.ipUsed) ?? 'N/A'} Pod IPs`,
};
const leftOf = (n: NodeAllocation, kind: BottleneckKind): string => LEFT_OF[kind](n);

/** One sentence per node: what blocks the next Pod here, and what that leaves unused. */
export function nodeVerdict(n: NodeAllocation): Verdict {
  if (!n.ready) {
    return {
      tone: 'critical',
      resource: null,
      title: 'NotReady: the scheduler places no new Pods here',
      detail:
        'The kubelet is not reporting Ready. Requests are still counted for the Pods bound here.',
    };
  }
  if (n.info?.unschedulable) {
    return {
      tone: 'warning',
      resource: null,
      title: 'Cordoned: no new Pods are scheduled here',
      detail: 'Running Pods stay. Free capacity on this node is not counted as schedulable.',
    };
  }
  const b = bottleneckOf(n);
  if (!b) {
    return {
      tone: 'info',
      resource: null,
      title: 'No allocatable reported',
      detail: 'The node does not report allocatable resources, so request shares are unknown.',
    };
  }
  const s = strandedOn(n);
  const strandedText = [
    s.cpu ? `${formatCpu(s.cpu)} CPU` : '',
    s.memory ? `${formatMemory(s.memory)} memory` : '',
    s.ephemeral ? `${formatBytes(s.ephemeral)} ephemeral storage` : '',
  ].filter(Boolean);
  const lim = memoryLimitPct(n);
  const overcommit = memoryOvercommitRisk(n)
    ? ` Memory limits are ${formatPercent(
        lim
      )} of allocatable: if Pods grow to their limits the node OOM-kills or evicts.`
    : '';
  const label = BOTTLENECK_LABEL[b.kind];
  if (b.full) {
    return {
      tone: 'warning',
      resource: b.kind,
      title: `Full on ${label}: ${leftOf(n, b.kind)} left`,
      detail:
        `A new Pod that needs more ${label.toLowerCase()} than that will not fit here.` +
        (strandedText.length ? ` ${strandedText.join(' and ')} stranded behind it.` : '') +
        overcommit,
    };
  }
  return {
    tone: overcommit ? 'warning' : 'ok',
    resource: b.kind,
    title: `Room for new Pods: ${label} fills first, at ${formatPercent(b.pct)}`,
    detail: `${leftOf(n, b.kind)} of ${label.toLowerCase()} left to request.${overcommit}`,
  };
}

export interface AttentionItem {
  tone: Exclude<Tone, 'ok'>;
  /** Icon / colour key. */
  kind: BottleneckKind | 'disk' | 'node' | 'pending' | 'network';
  title: string;
  detail: string;
  /** What the link does; the page maps it to a route or a table filter. */
  action:
    | { type: 'nodes'; names: string[] }
    | { type: 'node'; name: string }
    | { type: 'route'; route: string };
  /** Higher first within a tone. */
  weight: number;
}

export interface AttentionInput {
  nodes: NodeAllocation[];
  bottlenecks: ClusterBottlenecks;
  pendingPods: number;
  pendingSummary: string;
  nearLimit: EphemeralRow[];
  ipFailures: IpFailure[];
  agents: Map<string, AgentState>;
  routes: { pending: string; reliability: string };
}

const TONE_ORDER: Record<AttentionItem['tone'], number> = { critical: 0, warning: 1, info: 2 };
const IPS_EXHAUSTED_PCT = 98;
const PREVIEW = 3;

const names = (ns: NodeAllocation[]) => ns.map(n => n.name);
const preview = (list: string[]) =>
  list.slice(0, PREVIEW).join(', ') + (list.length > PREVIEW ? ` +${list.length - PREVIEW}` : '');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Ranked by tone, then impact. Each item restates figures shown elsewhere and links to them. */
export function attentionItems(i: AttentionInput): AttentionItem[] {
  const notReady = i.nodes.filter(n => !n.ready);
  const pressure = i.nodes.filter(n => (n.info?.pressures ?? []).length > 0);
  const ipsOut = i.nodes.filter(n => (n.ipPct ?? 0) >= IPS_EXHAUSTED_PCT);
  const overcommit = i.nodes.filter(memoryOvercommitRisk);
  const disk = i.nodes.filter(n => (n.disk?.usedPct ?? 0) >= DISK_HIGH_PCT);
  const agentsDown = [...i.agents.entries()].filter(([, a]) => !a.ready);
  const firstAgent = agentsDown.map(([, a]) => a.name)[0] ?? '';
  const cordoned = i.nodes.filter(n => n.info?.unschedulable);
  const imminent = i.nearLimit.filter(r => (r.pct ?? 0) >= IMMINENT_PCT);
  const fullKinds = (
    Object.entries(i.bottlenecks.fullOn) as Array<[BottleneckKind, number]>
  ).filter(([, c]) => c > 0);
  const items: Array<AttentionItem | null> = [
    notReady.length
      ? {
          tone: 'critical',
          kind: 'node',
          title: `${plural(notReady.length, 'node')} NotReady`,
          detail: preview(names(notReady)),
          action:
            notReady.length === 1
              ? { type: 'node', name: notReady[0].name }
              : { type: 'nodes', names: names(notReady) },
          weight: notReady.length,
        }
      : null,
    agentsDown.length
      ? {
          tone: 'critical',
          kind: 'network',
          title: `Network agent not Ready on ${plural(agentsDown.length, 'node')}`,
          detail: `${firstAgent} · ${preview(
            agentsDown.map(([n]) => n)
          )} · new Pods there may get no network`,
          action: { type: 'nodes', names: agentsDown.map(([n]) => n) },
          weight: agentsDown.length,
        }
      : null,
    ipsOut.length || i.ipFailures.length
      ? {
          tone: 'critical',
          kind: 'ips',
          title: ipsOut.length
            ? `${plural(ipsOut.length, 'node')} out of Pod IPs`
            : `${plural(i.ipFailures.length, 'Pod')} failed to get an IP`,
          detail: [
            ipsOut.length ? preview(names(ipsOut)) : '',
            i.ipFailures.length ? `${plural(i.ipFailures.length, 'IP allocation failure')}` : '',
          ]
            .filter(Boolean)
            .join(' · '),
          action: ipsOut.length
            ? { type: 'nodes', names: names(ipsOut) }
            : { type: 'route', route: i.routes.reliability },
          weight: ipsOut.length + i.ipFailures.length,
        }
      : null,
    pressure.length
      ? {
          tone: 'critical',
          kind: 'node',
          title: `${plural(pressure.length, 'node')} under pressure`,
          detail: pressure
            .map(n => `${n.name}: ${(n.info?.pressures ?? []).join(', ')}`)
            .slice(0, PREVIEW)
            .join(' · '),
          action: { type: 'nodes', names: names(pressure) },
          weight: pressure.length,
        }
      : null,
    ...fullKinds.map(([kind, count]): AttentionItem => {
      const full = i.nodes.filter(n => {
        const b = bottleneckOf(n);
        return n.open && b?.full && b.kind === kind;
      });
      const s = i.bottlenecks.stranded;
      const strandedText = [
        kind !== 'cpu' && s.cpu ? `${formatCpu(s.cpu)} CPU` : '',
        kind !== 'memory' && s.memory ? `${formatMemory(s.memory)} memory` : '',
      ].filter(Boolean);
      return {
        tone: 'warning',
        kind,
        title: `${plural(count, 'node')} full on ${BOTTLENECK_LABEL[kind]}`,
        detail: `≥ 90% requested${
          strandedText.length ? ` · ${strandedText.join(' and ')} stranded behind them` : ''
        }`,
        action: { type: 'nodes', names: names(full) },
        weight: count * PCT,
      };
    }),
    i.pendingPods
      ? {
          tone: 'warning',
          kind: 'pending',
          title: `${plural(i.pendingPods, 'Pod')} Pending`,
          detail: i.pendingSummary || 'waiting for a node',
          action: { type: 'route', route: i.routes.pending },
          weight: i.pendingPods,
        }
      : null,
    overcommit.length
      ? {
          tone: 'warning',
          kind: 'memory',
          title: `Memory overcommit on ${plural(overcommit.length, 'node')}`,
          detail:
            'Limits above 100% of allocatable with requests ≥ 90%: OOM-kill or eviction if Pods grow',
          action: { type: 'nodes', names: names(overcommit) },
          weight: overcommit.length,
        }
      : null,
    disk.length
      ? {
          tone: 'warning',
          kind: 'disk',
          title: `${plural(disk.length, 'node disk')} ≥ ${DISK_HIGH_PCT}% used`,
          detail: disk
            .map(n => `${n.name} ${formatPercent(n.disk?.usedPct ?? null)}`)
            .slice(0, PREVIEW)
            .join(' · '),
          action:
            disk.length === 1
              ? { type: 'node', name: disk[0].name }
              : { type: 'nodes', names: names(disk) },
          weight: disk.length,
        }
      : null,
    i.nearLimit.length
      ? {
          tone: imminent.length ? 'warning' : 'info',
          kind: 'ephemeral',
          title: `${plural(i.nearLimit.length, 'Pod')} near the ephemeral-storage limit`,
          detail: `${i.nearLimit[0].namespace}/${i.nearLimit[0].name} ${formatPercent(
            i.nearLimit[0].pct
          )} · evicted at 100%`,
          action: { type: 'route', route: i.routes.reliability },
          weight: i.nearLimit.length,
        }
      : null,
    cordoned.length
      ? {
          tone: 'info',
          kind: 'node',
          title: `${plural(cordoned.length, 'node')} cordoned`,
          detail: preview(names(cordoned)),
          action: { type: 'nodes', names: names(cordoned) },
          weight: cordoned.length,
        }
      : null,
  ];
  return items
    .filter((x): x is AttentionItem => x !== null)
    .sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone] || b.weight - a.weight);
}

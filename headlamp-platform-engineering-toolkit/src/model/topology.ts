/**
 * Placement: failure domains (zone → rack → node), where each workload's replicas actually run,
 * whether the spread meets the workload's own topologySpreadConstraints, and which nodes the
 * template is eligible for (nodeSelector, required node affinity, taints/tolerations, cordon).
 * Eligibility mirrors the scheduler's filters for these fields only; resources, pod
 * (anti-)affinity and volume topology are not evaluated here and the UI says so.
 */
import { Finding, plural, Severity, worst } from './findings';
import { requirementMatches } from './labels';
import { allWorkloads, ObjRef, ownerIndex, templateOf, workloadOf } from './owners';
import { Snapshot } from './snapshot';
import {
  NodeSelectorTerm,
  Pod,
  PodSpec,
  Taint,
  Toleration,
  TopologySpreadConstraint,
} from './types';

export const HOSTNAME_KEY = 'kubernetes.io/hostname';
export const UNLABELLED = '(none)';

export interface NodeInfo {
  name: string;
  zone: string;
  rack: string;
  ready: boolean;
  schedulable: boolean;
  taints: Taint[];
  labels: Record<string, string>;
  roles: string[];
  pods: number;
}

export interface Domain {
  zone: string;
  racks: Array<{ rack: string; nodes: NodeInfo[] }>;
}

const ROLE_PREFIX = 'node-role.kubernetes.io/';

export function nodeInfos(s: Snapshot, zoneLabel: string, rackLabels: string[]): NodeInfo[] {
  const pods = new Map<string, number>();
  (s.pods ?? [])
    .filter(p => p.spec.nodeName && p.status?.phase !== 'Succeeded' && p.status?.phase !== 'Failed')
    .forEach(p => pods.set(p.spec.nodeName ?? '', (pods.get(p.spec.nodeName ?? '') ?? 0) + 1));
  return (s.nodes ?? []).map(n => {
    const labels = n.metadata.labels ?? {};
    return {
      name: n.metadata.name,
      zone: labels[zoneLabel] ?? UNLABELLED,
      rack: rackLabels.map(l => labels[l]).find(Boolean) ?? UNLABELLED,
      ready: n.status?.conditions?.some(c => c.type === 'Ready' && c.status === 'True') ?? false,
      schedulable: !n.spec?.unschedulable,
      taints: n.spec?.taints ?? [],
      labels,
      roles: Object.keys(labels)
        .filter(k => k.startsWith(ROLE_PREFIX))
        .map(k => k.slice(ROLE_PREFIX.length)),
      pods: pods.get(n.metadata.name) ?? 0,
    };
  });
}

export function domains(nodes: NodeInfo[]): Domain[] {
  const zones = [...new Set(nodes.map(n => n.zone))].sort();
  return zones.map(zone => {
    const inZone = nodes.filter(n => n.zone === zone);
    const racks = [...new Set(inZone.map(n => n.rack))].sort();
    return {
      zone,
      racks: racks.map(rack => ({
        rack,
        nodes: inZone.filter(n => n.rack === rack).sort((a, b) => a.name.localeCompare(b.name)),
      })),
    };
  });
}

/** Toleration semantics of the scheduler (empty key + Exists tolerates everything). */
export function tolerates(t: Toleration, taint: Taint): boolean {
  if (t.effect && t.effect !== taint.effect) return false;
  if (!t.key) return t.operator === 'Exists';
  if (t.key !== taint.key) return false;
  return t.operator === 'Exists' || (t.value ?? '') === (taint.value ?? '');
}

const termMatches = (term: NodeSelectorTerm, node: NodeInfo): boolean =>
  (term.matchExpressions ?? []).every(r => requirementMatches(node.labels, r)) &&
  (term.matchFields ?? []).every(r => requirementMatches({ 'metadata.name': node.name }, r));

export interface Eligibility {
  eligible: boolean;
  reasons: string[];
}

/** Scheduler filters that depend only on the pod spec and the node object. */
export function eligibility(spec: PodSpec | undefined, node: NodeInfo): Eligibility {
  const reasons: string[] = [];
  if (!node.ready) reasons.push('node not Ready');
  if (!node.schedulable) reasons.push('cordoned');
  const sel = spec?.nodeSelector ?? {};
  const missing = Object.entries(sel).filter(([k, v]) => node.labels[k] !== v);
  if (missing.length)
    reasons.push(`nodeSelector ${missing.map(([k, v]) => `${k}=${v}`).join(', ')}`);
  const terms =
    spec?.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms;
  if (terms?.length && !terms.some(t => termMatches(t, node)))
    reasons.push('required node affinity');
  const untolerated = node.taints.filter(
    t =>
      (t.effect === 'NoSchedule' || t.effect === 'NoExecute') &&
      !(spec?.tolerations ?? []).some(tol => tolerates(tol, t))
  );
  if (untolerated.length)
    reasons.push(
      `taint ${untolerated
        .map(t => `${t.key}${t.value ? `=${t.value}` : ''}:${t.effect}`)
        .join(', ')}`
    );
  return { eligible: !reasons.length, reasons };
}

export interface Spread {
  key: string;
  counts: Record<string, number>;
  skew: number;
  maxSkew?: number;
  whenUnsatisfiable?: string;
  violated: boolean;
}

/** Skew = max − min replicas over the domains of eligible nodes (empty domains count as 0). */
export function spreadOf(
  pods: Pod[],
  nodes: NodeInfo[],
  eligibleNodes: NodeInfo[],
  key: string,
  c?: TopologySpreadConstraint
): Spread {
  const domainOf = (n: NodeInfo) => (key === HOSTNAME_KEY ? n.name : n.labels[key]);
  const domainsAll = [...new Set(eligibleNodes.map(domainOf).filter((d): d is string => !!d))];
  const counts: Record<string, number> = Object.fromEntries(domainsAll.map(d => [d, 0]));
  pods.forEach(p => {
    const n = nodes.find(x => x.name === p.spec.nodeName);
    const d = n ? domainOf(n) : undefined;
    if (d) counts[d] = (counts[d] ?? 0) + 1;
  });
  const values = Object.values(counts);
  const skew = values.length ? Math.max(...values) - Math.min(...values) : 0;
  return {
    key,
    counts,
    skew,
    maxSkew: c?.maxSkew,
    whenUnsatisfiable: c?.whenUnsatisfiable,
    violated: c ? skew > c.maxSkew : false,
  };
}

export interface Placement {
  ref: ObjRef;
  pods: Pod[];
  spec: PodSpec | undefined;
  nodesUsed: string[];
  zonesUsed: string[];
  maxPerNode: number;
  spreads: Spread[];
  eligibleNodes: number;
  findings: Finding[];
  severity: Severity;
}

/** Replica placement of every multi-pod workload (DaemonSets and Jobs excluded: by design). */
export function placements(s: Snapshot, nodes: NodeInfo[], zoneLabel: string): Placement[] {
  const idx = ownerIndex(s);
  const groups = new Map<string, { ref: ObjRef; pods: Pod[] }>();
  (s.pods ?? [])
    .filter(p => p.spec.nodeName && p.status?.phase === 'Running')
    .forEach(p => {
      const ref = workloadOf(p, idx);
      if (
        ref.kind === 'DaemonSet' ||
        ref.kind === 'Job' ||
        ref.kind === 'CronJob' ||
        ref.kind === 'Pod'
      )
        return;
      const id = `${ref.kind}/${ref.namespace}/${ref.name}`;
      const g = groups.get(id) ?? { ref, pods: [] };
      g.pods.push(p);
      groups.set(id, g);
    });
  const templates = new Map(
    allWorkloads(s).map(w => [
      `${w.kind}/${w.obj.metadata.namespace}/${w.obj.metadata.name}`,
      templateOf(w.kind, w.obj)?.spec,
    ])
  );
  const zones = new Set(nodes.filter(n => n.ready).map(n => n.zone));
  return [...groups.entries()].map(([id, g]) => {
    const spec = templates.get(id) ?? g.pods[0]?.spec;
    const eligible = nodes.filter(n => eligibility(spec, n).eligible);
    const perNode = new Map<string, number>();
    g.pods.forEach(p =>
      perNode.set(p.spec.nodeName ?? '', (perNode.get(p.spec.nodeName ?? '') ?? 0) + 1)
    );
    const nodesUsed = [...perNode.keys()];
    const zonesUsed = [
      ...new Set(nodesUsed.map(n => nodes.find(x => x.name === n)?.zone ?? UNLABELLED)),
    ];
    const constraints = spec?.topologySpreadConstraints ?? [];
    const keys = [...new Set([HOSTNAME_KEY, zoneLabel, ...constraints.map(c => c.topologyKey)])];
    const spreads = keys.map(k =>
      spreadOf(
        g.pods,
        nodes,
        eligible,
        k,
        constraints.find(c => c.topologyKey === k)
      )
    );
    const findings: Finding[] = [];
    const replicas = g.pods.length;
    if (replicas > 1 && nodesUsed.length === 1)
      findings.push({
        severity: eligible.length > 1 ? 'error' : 'warning',
        text: `All ${replicas} replicas run on one node (${
          nodesUsed[0]
        }): a single node failure takes the workload down${
          eligible.length > 1 ? `, although ${eligible.length} nodes are eligible` : ''
        }.`,
      });
    if (replicas > 1 && zones.size > 1 && zonesUsed.length === 1)
      findings.push({
        severity: 'warning',
        text: `All replicas are in zone ${zonesUsed[0]} while ${zones.size} zones exist.`,
      });
    spreads
      .filter(sp => sp.violated)
      .forEach(sp =>
        findings.push({
          severity: sp.whenUnsatisfiable === 'DoNotSchedule' ? 'error' : 'warning',
          text: `Spread on ${sp.key}: skew ${sp.skew} exceeds maxSkew ${sp.maxSkew} (${sp.whenUnsatisfiable}).`,
        })
      );
    const antiRequired = (
      spec?.affinity?.podAntiAffinity?.requiredDuringSchedulingIgnoredDuringExecution ?? []
    ).some(t => t.topologyKey === HOSTNAME_KEY);
    if (antiRequired && Math.max(...perNode.values()) > 1)
      findings.push({
        severity: 'error',
        text: 'Required pod anti-affinity on hostname, yet two replicas share a node (placed before the rule existed?).',
      });
    if (!eligible.length && spec)
      findings.push({
        severity: 'error',
        text: 'No node is eligible for the current template: new replicas cannot schedule.',
      });
    return {
      ref: g.ref,
      pods: g.pods,
      spec,
      nodesUsed,
      zonesUsed,
      maxPerNode: Math.max(0, ...perNode.values()),
      spreads,
      eligibleNodes: eligible.length,
      findings,
      severity: worst(findings),
    };
  });
}

export function clusterFindings(nodes: NodeInfo[], zoneLabel: string): Finding[] {
  const out: Finding[] = [];
  const ready = nodes.filter(n => n.ready);
  const zones = new Set(ready.map(n => n.zone));
  if (nodes.length && nodes.every(n => n.zone === UNLABELLED))
    out.push({
      severity: 'info',
      text: `No node has the ${zoneLabel} label: zone spread cannot be evaluated.`,
    });
  else if (zones.size === 1 && ready.length > 1)
    out.push({ severity: 'info', text: `All ready nodes are in one zone (${[...zones][0]}).` });
  const notReady = nodes.filter(n => !n.ready);
  if (notReady.length)
    out.push({
      severity: 'warning',
      text: `${plural(notReady.length, 'node')} not Ready: ${notReady
        .map(n => n.name)
        .join(', ')}.`,
    });
  const cordoned = nodes.filter(n => !n.schedulable);
  if (cordoned.length)
    out.push({
      severity: 'info',
      text: `${plural(cordoned.length, 'node')} cordoned: ${cordoned.map(n => n.name).join(', ')}.`,
    });
  return out;
}

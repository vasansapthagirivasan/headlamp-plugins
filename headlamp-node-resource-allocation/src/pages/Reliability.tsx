import { Icon } from '@iconify/react';
import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import { Alert, Box, Chip, Tab, Tabs, Tooltip, Typography } from '@mui/material';
import React, { useMemo, useState } from 'react';
import {
  MS_PER_MINUTE,
  MS_PER_SECOND,
  PAGE_MAX_WIDTH,
  PAGE_PAD,
  SECTION_GAP,
} from '../components/layout';
import { PageHeader, Panel, StatTile } from '../components/ui';
import { UsageBar } from '../components/UsageBar';
import { HealthChip } from '../components/WorkloadInsightTable';
import { useReliabilityData } from '../hooks/useReliabilityData';
import { formatAge } from '../model/age';
import { NodeAllocation } from '../model/aggregate';
import {
  EphemeralRow,
  IMMINENT_PCT as EPH_IMMINENT_PCT,
  NEAR_LIMIT_PCT as EPH_NEAR_PCT,
  nearLimit,
} from '../model/ephemeralRisk';
import { AgentState, IpFailure } from '../model/network';
import { formatBytes, formatCpu, formatMemory, formatPercent, percent } from '../model/quantity';
import {
  DISRUPTION_LABEL,
  DisruptionFinding,
  evictedResource,
  EvictionExposure,
  NEAR_LIMIT_PCT,
  NearLimit,
  OomFinding,
  RestartFinding,
  RESTARTS_LISTED,
} from '../model/risks';
import { STALE_DAYS, StandalonePod, standaloneSummary } from '../model/standalone';
import { HEALTH_SEVERITY, WorkloadInsight } from '../model/workloadInsights';
import { HpaInfo } from '../model/workloadObjects';
import { HEADLAMP_ROUTES, ROUTES } from '../resources';
import { REFRESH } from '../settings';

const { Loader, Table, Link } = CommonComponents;

type Section =
  | 'oom'
  | 'restarts'
  | 'workloads'
  | 'exposure'
  | 'limits'
  | 'disruptions'
  | 'nodes'
  | 'hpa'
  | 'ephemeral'
  | 'ips'
  | 'agents'
  | 'standalone';
type Cell<T> = { row: { original: T } };
const TILE_MIN = 200;
const ICON_GAP = 0.5;
const NOTE_ICON = 14;

type Tone = 'default' | 'danger' | 'warning';
/** Memory at a limit means OOM kills; CPU at a limit only throttles. */
const limitTone = (memory: number, cpu: number): Tone => {
  if (memory) return 'danger';
  return cpu ? 'warning' : 'default';
};

const PodLink = ({ namespace, name }: { namespace: string; name: string }) => (
  <Link routeName={HEADLAMP_ROUTES.pod} params={{ namespace, name }}>
    {name}
  </Link>
);

const NodeLink = ({ name }: { name?: string }) =>
  name ? (
    <Link routeName={ROUTES.node} params={{ name }}>
      {name}
    </Link>
  ) : (
    <>—</>
  );

const podColumns = <T extends { namespace: string; pod: string; node?: string }>() => [
  {
    id: 'pod',
    header: 'Pod',
    accessorFn: (r: T) => r.pod,
    Cell: ({ row }: Cell<T>) => (
      <PodLink namespace={row.original.namespace} name={row.original.pod} />
    ),
  },
  { id: 'namespace', header: 'Namespace', accessorFn: (r: T) => r.namespace },
  {
    id: 'node',
    header: 'Node',
    accessorFn: (r: T) => r.node ?? '',
    Cell: ({ row }: Cell<T>) => <NodeLink name={row.original.node} />,
  },
];

function OomTable({ rows }: { rows: OomFinding[] }) {
  const columns = useMemo(
    () => [
      ...podColumns<OomFinding>(),
      { id: 'container', header: 'Container', accessorFn: (r: OomFinding) => r.container },
      {
        id: 'when',
        header: 'Last OOM kill',
        accessorFn: (r: OomFinding) => Date.parse(r.at ?? '') || 0,
        Cell: ({ row }: Cell<OomFinding>) => (
          <Box display="flex" gap={ICON_GAP} alignItems="center">
            {row.original.at ? `${formatAge(row.original.at)} ago` : 'N/A'}
            {row.original.current && <Chip size="small" color="error" label="now" />}
          </Box>
        ),
      },
      { id: 'restarts', header: 'Restarts', accessorFn: (r: OomFinding) => r.restarts },
      {
        id: 'limit',
        header: 'Memory limit',
        accessorFn: (r: OomFinding) => r.memoryLimit ?? -1,
        Cell: ({ row }: Cell<OomFinding>) =>
          row.original.memoryLimit === null ? (
            <Tooltip title="No container limit: the kill came from the node or pod cgroup running out">
              <span>none</span>
            </Tooltip>
          ) : (
            formatMemory(row.original.memoryLimit)
          ),
      },
      {
        id: 'use',
        header: 'Using now',
        accessorFn: (r: OomFinding) => r.memoryUsage ?? -1,
        Cell: ({ row }: Cell<OomFinding>) => {
          const r = row.original;
          if (r.memoryUsage === null) return 'N/A';
          const pct = percent(r.memoryUsage, r.memoryLimit);
          return `${formatMemory(r.memoryUsage)}${pct === null ? '' : ` · ${formatPercent(pct)}`}`;
        },
      },
    ],
    []
  );
  return <Table data={rows} columns={columns as never} enableGlobalFilter={false} />;
}

function ExposureTable({ rows }: { rows: EvictionExposure[] }) {
  const columns = useMemo(
    () => [
      ...podColumns<EvictionExposure>(),
      { id: 'qos', header: 'QoS', accessorFn: (r: EvictionExposure) => r.qos },
      { id: 'priority', header: 'Priority', accessorFn: (r: EvictionExposure) => r.priority },
      {
        id: 'request',
        header: 'Memory request',
        accessorFn: (r: EvictionExposure) => r.memoryRequest,
        Cell: ({ row }: Cell<EvictionExposure>) =>
          row.original.memoryRequest ? formatMemory(row.original.memoryRequest) : 'none',
      },
      {
        id: 'usage',
        header: 'Using',
        accessorFn: (r: EvictionExposure) => r.memoryUsage,
        Cell: ({ row }: Cell<EvictionExposure>) => formatMemory(row.original.memoryUsage),
      },
      {
        id: 'above',
        header: 'Above request',
        accessorFn: (r: EvictionExposure) => r.aboveRequest,
        Cell: ({ row }: Cell<EvictionExposure>) => (
          <b>+{formatMemory(row.original.aboveRequest)}</b>
        ),
      },
    ],
    []
  );
  return <Table data={rows} columns={columns as never} enableGlobalFilter={false} />;
}

function LimitsTable({ rows }: { rows: NearLimit[] }) {
  const columns = useMemo(
    () => [
      ...podColumns<NearLimit>(),
      { id: 'container', header: 'Container', accessorFn: (r: NearLimit) => r.container },
      {
        id: 'resource',
        header: 'Resource',
        accessorFn: (r: NearLimit) => r.resource,
        Cell: ({ row }: Cell<NearLimit>) =>
          row.original.resource === 'memory' ? (
            <Chip size="small" color="error" variant="outlined" label="memory · OOM risk" />
          ) : (
            <Tooltip title="CFS throttling is not exposed by the Metrics API; usage at the limit means throttling is likely, not measured">
              <Chip
                size="small"
                color="warning"
                variant="outlined"
                label="CPU · throttling likely"
              />
            </Tooltip>
          ),
      },
      {
        id: 'pct',
        header: 'Of limit',
        accessorFn: (r: NearLimit) => r.pct,
        Cell: ({ row }: Cell<NearLimit>) => <UsageBar pct={row.original.pct} kind="usage" />,
      },
      {
        id: 'amounts',
        header: 'Usage / limit',
        accessorFn: (r: NearLimit) => r.usage,
        Cell: ({ row }: Cell<NearLimit>) => {
          const f = row.original.resource === 'memory' ? formatMemory : formatCpu;
          return `${f(row.original.usage)} / ${f(row.original.limit)}`;
        },
      },
    ],
    []
  );
  return <Table data={rows} columns={columns as never} enableGlobalFilter={false} />;
}

function DisruptionsTable({ rows }: { rows: DisruptionFinding[] }) {
  const columns = useMemo(
    () => [
      ...podColumns<DisruptionFinding>(),
      {
        id: 'reason',
        header: 'What happened',
        accessorFn: (r: DisruptionFinding) => r.reason,
        Cell: ({ row }: Cell<DisruptionFinding>) => {
          const res = evictedResource(row.original.message);
          return (
            <Box display="flex" gap={ICON_GAP} flexWrap="wrap" alignItems="center">
              {DISRUPTION_LABEL[row.original.reason] ?? row.original.reason}
              {res && <Chip size="small" variant="outlined" label={`low ${res}`} />}
            </Box>
          );
        },
      },
      {
        id: 'when',
        header: 'When',
        accessorFn: (r: DisruptionFinding) => Date.parse(r.at ?? '') || 0,
        Cell: ({ row }: Cell<DisruptionFinding>) =>
          row.original.at ? `${formatAge(row.original.at)} ago` : 'N/A',
      },
      {
        id: 'message',
        header: 'Message',
        accessorFn: (r: DisruptionFinding) => r.message ?? '',
        Cell: ({ row }: Cell<DisruptionFinding>) => (
          <Typography variant="body2" sx={{ whiteSpace: 'normal' }}>
            {row.original.message ?? '—'}
          </Typography>
        ),
      },
    ],
    []
  );
  return <Table data={rows} columns={columns as never} enableGlobalFilter={false} />;
}

type StandaloneRow = Omit<StandalonePod, 'node'> & { pod: string; node?: string };

function StandaloneTable({ rows }: { rows: StandalonePod[] }) {
  const data: StandaloneRow[] = useMemo(
    () => rows.map(r => ({ ...r, pod: r.name, node: r.node ?? undefined })),
    [rows]
  );
  const columns = useMemo(
    () => [
      ...podColumns<StandaloneRow>(),
      {
        id: 'age',
        header: 'Age',
        accessorFn: (r: StandaloneRow) => r.ageDays ?? -1,
        Cell: ({ row }: Cell<StandaloneRow>) => formatAge(row.original.createdAt),
      },
      { id: 'createdBy', header: 'Created by', accessorFn: (r: StandaloneRow) => r.createdBy },
      {
        id: 'requests',
        header: 'Requests',
        accessorFn: (r: StandaloneRow) => r.cpuRequest,
        Cell: ({ row }: Cell<StandaloneRow>) =>
          row.original.cpuRequest || row.original.memoryRequest
            ? `${formatCpu(row.original.cpuRequest)} · ${formatMemory(row.original.memoryRequest)}`
            : 'no requests',
      },
      {
        id: 'local',
        header: 'Local data',
        accessorFn: (r: StandaloneRow) => r.ephemeralUsedBytes ?? -1,
        Cell: ({ row }: Cell<StandaloneRow>) => {
          const r = row.original;
          const used =
            r.ephemeralUsedBytes === null ? '' : ` · ${formatBytes(r.ephemeralUsedBytes)} used`;
          return r.emptyDirs ? `${r.emptyDirs} emptyDir${used}` : `none${used}`;
        },
      },
      {
        id: 'risk',
        header: 'Risk',
        accessorFn: (r: StandaloneRow) => r.risks.join(' · '),
        Cell: ({ row }: Cell<StandaloneRow>) => (
          <Typography variant="body2" sx={{ whiteSpace: 'normal' }}>
            {row.original.risks.join(' · ') || '—'}
          </Typography>
        ),
      },
    ],
    []
  );
  return (
    <Table
      data={data}
      columns={columns as never}
      enableGlobalFilter={false}
      emptyMessage="Every Pod has a controller"
    />
  );
}

const SECTION_HELP: Record<Section, string> = {
  oom: 'Containers the kernel killed for exceeding their memory limit (state or lastState = OOMKilled). Raise the limit to cover the peak working set, or fix the leak. Restart count includes restarts for any reason.',
  exposure:
    'Pods using more memory than they request. Under node memory pressure the kubelet evicts these first: lowest priority first, then the furthest above request. Raising the memory request to the real working set takes a Pod off this list.',
  limits: `Containers at or above ${NEAR_LIMIT_PCT}% of a limit right now (PodMetrics snapshot). Memory at the limit is OOM-kill risk; CPU at the limit is throttled by CFS (likely, not measured).`,
  disruptions:
    'Pods Kubernetes disrupted: preemption, taint-based deletion, API evictions (drain, descheduler) and kubelet node-pressure evictions. Evicted Pods stay listed until Pod GC removes them.',
  restarts: `Containers with at least ${RESTARTS_LISTED} restarts or waiting in CrashLoopBackOff, from the kubelet's containerStatuses. The reason is the current waiting reason, else the last termination reason and exit code.`,
  workloads:
    'Workloads whose controller reports fewer ready replicas than desired, failed Jobs, stuck rollouts (Progressing=False), pending pods, crash loops or repeated restarts.',
  nodes:
    'Nodes that are NotReady, cordoned or report MemoryPressure, DiskPressure, PIDPressure or NetworkUnavailable. NotReady nodes are tainted by the node lifecycle controller and evict pods after the toleration period.',
  ephemeral: `Pods at or above ${EPH_NEAR_PCT}% of their ephemeral-storage limit (kubelet stats: writable layer, logs, disk-backed emptyDir). The kubelet evicts a Pod the moment it passes the limit.`,
  ips: 'FailedCreatePodSandBox events that name Pod IP exhaustion ("no IP addresses available", "range is full"). The node\'s Pod IP range is full: Pods stay ContainerCreating although CPU and memory fit.',
  agents:
    'The network-plugin agent Pod on each node, matched by its DaemonSet name (Cilium, Calico, Flannel, AWS VPC CNI and others). This is an inference: an agent this list does not know is not shown. A node whose agent is not Ready may give new Pods no network.',
  standalone: `Pods no controller owns (created with kubectl run, kubectl debug or a bare manifest). If their node is drained, fails or is replaced they are deleted and not recreated anywhere, and emptyDir data goes with them. Static (mirror) Pods are not listed: the kubelet restarts them. Older than ${STALE_DAYS} days usually means forgotten.`,
  hpa: 'HorizontalPodAutoscalers that cannot scale (AbleToScale=False), cannot read their metrics (ScalingActive=False), or are pinned at maxReplicas while limited.',
};

function RestartsTable({ rows }: { rows: RestartFinding[] }) {
  const columns = useMemo(
    () => [
      ...podColumns<RestartFinding>(),
      { id: 'container', header: 'Container', accessorFn: (r: RestartFinding) => r.container },
      { id: 'restarts', header: 'Restarts', accessorFn: (r: RestartFinding) => r.restarts },
      {
        id: 'reason',
        header: 'Reason',
        accessorFn: (r: RestartFinding) => r.reason,
        Cell: ({ row }: Cell<RestartFinding>) => (
          <Chip
            size="small"
            variant="outlined"
            color={
              row.original.reason === 'CrashLoopBackOff' || row.original.reason === 'OOMKilled'
                ? 'error'
                : 'warning'
            }
            label={`${row.original.reason}${
              row.original.exitCode !== undefined ? ` (exit ${row.original.exitCode})` : ''
            }`}
          />
        ),
      },
      {
        id: 'at',
        header: 'Last termination',
        accessorFn: (r: RestartFinding) => Date.parse(r.at ?? '') || 0,
        Cell: ({ row }: Cell<RestartFinding>) =>
          row.original.at ? `${formatAge(row.original.at)} ago` : '—',
      },
    ],
    []
  );
  return (
    <Table
      data={rows}
      columns={columns as never}
      initialState={{ sorting: [{ id: 'restarts', desc: true }] }}
      emptyMessage="No container restarting repeatedly"
    />
  );
}

function WorkloadHealthTable({ rows }: { rows: WorkloadInsight[] }) {
  const columns = useMemo(
    () => [
      { id: 'name', header: 'Workload', accessorFn: (w: WorkloadInsight) => w.name },
      { id: 'namespace', header: 'Namespace', accessorFn: (w: WorkloadInsight) => w.namespace },
      { id: 'kind', header: 'Kind', accessorFn: (w: WorkloadInsight) => w.kind },
      {
        id: 'replicas',
        header: 'Ready / desired',
        accessorFn: (w: WorkloadInsight) => w.ready,
        Cell: ({ row }: Cell<WorkloadInsight>) =>
          `${row.original.ready} / ${row.original.desired ?? row.original.pods}`,
      },
      {
        id: 'health',
        header: 'Health',
        accessorFn: (w: WorkloadInsight) => HEALTH_SEVERITY[w.health],
        Cell: ({ row }: Cell<WorkloadInsight>) => (
          <HealthChip health={row.original.health} reasons={row.original.healthReasons} />
        ),
      },
      {
        id: 'why',
        header: 'Why',
        accessorFn: (w: WorkloadInsight) => w.healthReasons.join(' · '),
        Cell: ({ row }: Cell<WorkloadInsight>) => (
          <Typography variant="caption">{row.original.healthReasons.join(' · ')}</Typography>
        ),
      },
    ],
    []
  );
  return <Table data={rows} columns={columns as never} emptyMessage="Every workload is healthy" />;
}

function EphemeralTable({ rows }: { rows: EphemeralRow[] }) {
  const columns = useMemo(
    () => [
      { id: 'pod', header: 'Pod', accessorFn: (r: EphemeralRow) => r.name },
      { id: 'ns', header: 'Namespace', accessorFn: (r: EphemeralRow) => r.namespace },
      {
        id: 'node',
        header: 'Node',
        accessorFn: (r: EphemeralRow) => r.node,
        Cell: ({ row }: Cell<EphemeralRow>) => <NodeLink name={row.original.node} />,
      },
      {
        id: 'used',
        header: 'Used / limit',
        accessorFn: (r: EphemeralRow) => r.usedBytes,
        Cell: ({ row }: Cell<EphemeralRow>) =>
          `${formatBytes(row.original.usedBytes)} / ${formatBytes(row.original.limitBytes)}`,
      },
      {
        id: 'pct',
        header: 'Of limit',
        accessorFn: (r: EphemeralRow) => r.pct ?? 0,
        Cell: ({ row }: Cell<EphemeralRow>) => (
          <Chip
            size="small"
            variant="outlined"
            color={(row.original.pct ?? 0) >= EPH_IMMINENT_PCT ? 'error' : 'warning'}
            label={`${formatPercent(row.original.pct)}${
              (row.original.pct ?? 0) >= EPH_IMMINENT_PCT ? ' · eviction imminent' : ''
            }`}
          />
        ),
      },
    ],
    []
  );
  return (
    <Table
      data={rows}
      columns={columns as never}
      emptyMessage="No Pod is near its ephemeral-storage limit"
    />
  );
}

function IpFailureTable({ rows }: { rows: IpFailure[] }) {
  const columns = useMemo(
    () => [
      { id: 'pod', header: 'Pod', accessorFn: (r: IpFailure) => r.pod },
      { id: 'ns', header: 'Namespace', accessorFn: (r: IpFailure) => r.namespace },
      {
        id: 'msg',
        header: 'Event',
        accessorFn: (r: IpFailure) => r.message,
        Cell: ({ row }: Cell<IpFailure>) => (
          <Typography variant="body2" sx={{ whiteSpace: 'normal' }}>
            {row.original.message}
          </Typography>
        ),
      },
      { id: 'count', header: 'Count', accessorFn: (r: IpFailure) => r.count },
      {
        id: 'last',
        header: 'Last seen',
        accessorFn: (r: IpFailure) => r.last ?? '',
        Cell: ({ row }: Cell<IpFailure>) =>
          row.original.last ? `${formatAge(row.original.last)} ago` : '—',
      },
    ],
    []
  );
  return <Table data={rows} columns={columns as never} emptyMessage="No IP allocation failures" />;
}

function AgentTable({ rows }: { rows: Array<[string, AgentState]> }) {
  const columns = useMemo(
    () => [
      {
        id: 'node',
        header: 'Node',
        accessorFn: (r: [string, AgentState]) => r[0],
        Cell: ({ row }: Cell<[string, AgentState]>) => <NodeLink name={row.original[0]} />,
      },
      { id: 'agent', header: 'Network agent', accessorFn: (r: [string, AgentState]) => r[1].name },
      { id: 'pod', header: 'Pod', accessorFn: (r: [string, AgentState]) => r[1].pod },
      {
        id: 'ready',
        header: 'Ready',
        accessorFn: (r: [string, AgentState]) => (r[1].ready ? 'Ready' : 'not Ready'),
        Cell: ({ row }: Cell<[string, AgentState]>) => (
          <Chip
            size="small"
            variant="outlined"
            color={row.original[1].ready ? 'success' : 'error'}
            label={row.original[1].ready ? 'Ready' : 'not Ready'}
          />
        ),
      },
      {
        id: 'restarts',
        header: 'Restarts',
        accessorFn: (r: [string, AgentState]) => r[1].restarts,
      },
    ],
    []
  );
  return (
    <Table
      data={rows}
      columns={columns as never}
      emptyMessage="No known network-plugin agent found (it may use a name this plugin does not know)"
    />
  );
}

function NodeHealthTable({ rows }: { rows: NodeAllocation[] }) {
  const columns = useMemo(
    () => [
      {
        id: 'node',
        header: 'Node',
        accessorFn: (n: NodeAllocation) => n.name,
        Cell: ({ row }: Cell<NodeAllocation>) => <NodeLink name={row.original.name} />,
      },
      {
        id: 'ready',
        header: 'Ready',
        accessorFn: (n: NodeAllocation) => (n.ready ? 'Ready' : 'NotReady'),
        Cell: ({ row }: Cell<NodeAllocation>) => (
          <Chip
            size="small"
            color={row.original.ready ? 'success' : 'error'}
            variant="outlined"
            label={row.original.ready ? 'Ready' : 'NotReady'}
          />
        ),
      },
      {
        id: 'cordoned',
        header: 'Cordoned',
        accessorFn: (n: NodeAllocation) => (n.info?.unschedulable ? 'yes' : 'no'),
      },
      {
        id: 'pressure',
        header: 'Pressure',
        accessorFn: (n: NodeAllocation) => (n.info?.pressures ?? []).join(', ') || '—',
      },
      { id: 'pods', header: 'Pods', accessorFn: (n: NodeAllocation) => n.podCount },
    ],
    []
  );
  return (
    <Table
      data={rows}
      columns={columns as never}
      emptyMessage="All nodes Ready, uncordoned and without pressure"
    />
  );
}

function HpaTable({ rows }: { rows: HpaInfo[] }) {
  const columns = useMemo(
    () => [
      { id: 'name', header: 'HPA', accessorFn: (h: HpaInfo) => h.name },
      { id: 'namespace', header: 'Namespace', accessorFn: (h: HpaInfo) => h.namespace },
      {
        id: 'target',
        header: 'Target',
        accessorFn: (h: HpaInfo) => `${h.targetKind}/${h.targetName}`,
      },
      {
        id: 'replicas',
        header: 'Current / desired (min–max)',
        accessorFn: (h: HpaInfo) => h.current ?? -1,
        Cell: ({ row }: Cell<HpaInfo>) =>
          `${row.original.current ?? '—'} / ${row.original.desired ?? '—'} (${row.original.min}–${
            row.original.max
          })`,
      },
      {
        id: 'problem',
        header: 'Problem',
        accessorFn: (h: HpaInfo) => h.problems.join(' · '),
        Cell: ({ row }: Cell<HpaInfo>) => (
          <Typography variant="caption">{row.original.problems.join(' · ')}</Typography>
        ),
      },
    ],
    []
  );
  return (
    <Table
      data={rows}
      columns={columns as never}
      emptyMessage="No HorizontalPodAutoscaler problems"
    />
  );
}

export function Reliability() {
  const d = useReliabilityData();
  const [section, setSection] = useState<Section>('oom');
  const memLimits = d.limits.filter(l => l.resource === 'memory').length;
  const cpuLimits = d.limits.length - memLimits;

  const unhealthy = d.insights.filter(w =>
    ['warning', 'error'].includes(HEALTH_SEVERITY[w.health])
  );
  const badNodes = d.allocations.filter(
    n => !n.ready || n.info?.unschedulable || (n.info?.pressures ?? []).length
  );
  const badHpas = d.objects.hpas.filter(h => h.problems.length);
  const ephNear = useMemo(() => nearLimit(d.ephRows), [d.ephRows]);
  const agents = useMemo(
    () => [...d.agents.entries()].sort((a, b) => Number(a[1].ready) - Number(b[1].ready)),
    [d.agents]
  );
  const agentsDown = agents.filter(([, a]) => !a.ready).length;
  const lone = useMemo(() => standaloneSummary(d.standalone), [d.standalone]);
  const tabs: Array<{ id: Section; label: string; count: number }> = [
    { id: 'oom', label: 'OOMKilled', count: d.oom.length },
    { id: 'restarts', label: 'Restarts', count: d.restarts.length },
    { id: 'workloads', label: 'Unhealthy workloads', count: unhealthy.length },
    { id: 'exposure', label: 'Eviction exposure', count: d.exposure.length },
    { id: 'limits', label: 'Near limits', count: d.limits.length },
    { id: 'disruptions', label: 'Evictions & disruptions', count: d.disrupted.length },
    { id: 'nodes', label: 'Node readiness', count: badNodes.length },
    { id: 'hpa', label: 'HPA problems', count: badHpas.length },
    { id: 'ephemeral', label: 'Near ephemeral limit', count: ephNear.length },
    { id: 'ips', label: 'IP allocation failures', count: d.ipFailures.length },
    { id: 'agents', label: 'Network agents', count: agentsDown },
    { id: 'standalone', label: 'Standalone Pods', count: d.standalone.length },
  ];

  const body: Record<Section, React.ReactNode> = {
    oom: <OomTable rows={d.oom} />,
    exposure: <ExposureTable rows={d.exposure} />,
    limits: <LimitsTable rows={d.limits} />,
    disruptions: <DisruptionsTable rows={d.disrupted} />,
    restarts: <RestartsTable rows={d.restarts} />,
    workloads: <WorkloadHealthTable rows={unhealthy} />,
    nodes: <NodeHealthTable rows={badNodes} />,
    ephemeral: d.storage.available ? (
      <EphemeralTable rows={ephNear} />
    ) : (
      <Alert severity="info">
        Needs kubelet stats (get on nodes/proxy){d.storage.note ? `: ${d.storage.note}` : '.'}
      </Alert>
    ),
    ips: d.eventsReadable ? (
      <IpFailureTable rows={d.ipFailures} />
    ) : (
      <Alert severity="info">Cannot read events (needs list on events).</Alert>
    ),
    agents: <AgentTable rows={agents} />,
    standalone: <StandaloneTable rows={d.standalone} />,
    hpa: d.objects.hpaAvailable ? (
      <HpaTable rows={badHpas} />
    ) : (
      <Alert severity="info">
        Cannot read HorizontalPodAutoscalers (needs list on autoscaling/v2).
      </Alert>
    ),
  };
  const needsMetrics = (section === 'exposure' || section === 'limits') && !d.podUsageAvailable;

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader
        icon="mdi:heart-pulse"
        title="Reliability"
        subtitle="OOM kills, restarts, eviction risk, containers at their limits, unhealthy workloads, node readiness and HPA problems"
        lastUpdated={d.lastUpdated}
        refreshLabel={`Pods every ${REFRESH.listsMs / MS_PER_SECOND}s, usage and evictions every ${
          REFRESH.podMetricsMs / MS_PER_MINUTE
        } min`}
        onRefresh={d.refresh}
        loading={d.loading}
      />
      {d.errors.map(e => (
        <Alert key={e.resource} severity="error" sx={{ mb: 1 }}>
          {e.kind === 'forbidden'
            ? `Permission denied reading ${e.resource}.`
            : `Could not load ${e.resource}: ${e.message}`}
        </Alert>
      ))}
      {d.podMetricsNote && (
        <Alert severity="warning" sx={{ mb: 1 }}>
          {d.podMetricsNote} Eviction exposure and near-limit checks need PodMetrics and are hidden.
        </Alert>
      )}
      {d.loading && d.pods.length === 0 ? (
        <Loader title="Loading pods" />
      ) : (
        <>
          <Box
            display="grid"
            gap={SECTION_GAP}
            gridTemplateColumns={`repeat(auto-fill, minmax(${TILE_MIN}px, 1fr))`}
            mb={SECTION_GAP}
          >
            <StatTile
              icon="mdi:skull-outline"
              label="OOMKilled containers"
              value={d.oom.length}
              tone={d.oom.length ? 'danger' : 'success'}
              sub={`${d.oom.filter(o => o.current).length} terminated right now`}
            />
            <StatTile
              icon="mdi:arrow-up-bold-circle-outline"
              label="Above memory request"
              value={d.podUsageAvailable ? d.exposure.length : 'N/A'}
              tone={d.exposure.length ? 'warning' : 'default'}
              sub="First in line for eviction"
            />
            <StatTile
              icon="mdi:gauge-full"
              label="Near a limit"
              value={d.podUsageAvailable ? d.limits.length : 'N/A'}
              tone={limitTone(memLimits, cpuLimits)}
              sub={`${memLimits} memory · ${cpuLimits} CPU`}
            />
            <StatTile
              icon="mdi:restart-alert"
              label="Restarting containers"
              value={d.restarts.length}
              tone={d.restarts.length ? 'warning' : 'success'}
              sub={`${
                d.restarts.filter(r => r.reason === 'CrashLoopBackOff').length
              } in CrashLoopBackOff · ≥ ${RESTARTS_LISTED} restarts`}
            />
            <StatTile
              icon="mdi:heart-broken-outline"
              label="Unhealthy workloads"
              value={unhealthy.length}
              tone={unhealthy.length ? 'danger' : 'success'}
              sub="Unavailable replicas, failed Jobs, stuck rollouts"
            />
            <StatTile
              icon="mdi:server-off"
              label="Node issues"
              value={badNodes.length}
              tone={badNodes.length ? 'warning' : 'success'}
              sub={`${d.allocations.filter(n => !n.ready).length} NotReady · ${
                d.allocations.filter(n => (n.info?.pressures ?? []).length).length
              } under pressure`}
            />
            <StatTile
              icon="mdi:clock-alert-outline"
              label="Failed scheduling"
              value={d.summary.pendingPods}
              tone={d.summary.pendingPods ? 'danger' : 'success'}
              sub={<Link routeName={ROUTES.pending}>Pending pods →</Link>}
            />
            <StatTile
              icon="mdi:exit-run"
              label="Disrupted pods"
              value={d.disrupted.length}
              tone={d.disrupted.length ? 'warning' : 'default'}
              sub="Preempted, evicted or drained"
            />
            <Box onClick={() => setSection('standalone')} sx={{ cursor: 'pointer' }}>
              <StatTile
                icon="mdi:link-variant-off"
                label="Standalone Pods"
                value={lone.count}
                tone={lone.stale || lone.withLocalData ? 'warning' : 'default'}
                sub={`Not recreated if their node goes · ${lone.stale} older than ${STALE_DAYS} days · ${lone.withLocalData} with emptyDir`}
              />
            </Box>
          </Box>

          <Panel pad={false}>
            <Box px={2} pt={0.5}>
              <Tabs
                value={section}
                onChange={(_, v: Section) => setSection(v)}
                variant="scrollable"
              >
                {tabs.map(t => (
                  <Tab key={t.id} value={t.id} label={`${t.label} (${t.count})`} />
                ))}
              </Tabs>
            </Box>
            <Box p={2}>
              <Typography
                variant="caption"
                color="text.secondary"
                component="p"
                mb={1.5}
                sx={{ display: 'flex', gap: ICON_GAP, alignItems: 'flex-start' }}
              >
                <Icon icon="mdi:information-outline" width={NOTE_ICON} /> {SECTION_HELP[section]}
              </Typography>
              {section === 'disruptions' && !!d.failedError && (
                <Alert severity="warning" sx={{ mb: 1 }}>
                  {d.failedErrorKind === 'forbidden'
                    ? 'No permission to list Failed pods; only disruptions of running pods are shown.'
                    : 'Could not load Failed pods; only disruptions of running pods are shown.'}
                </Alert>
              )}
              {needsMetrics ? (
                <Alert severity="info">Needs metrics-server (PodMetrics).</Alert>
              ) : (
                body[section]
              )}
            </Box>
          </Panel>
        </>
      )}
    </Box>
  );
}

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
import { useReliabilityData } from '../hooks/useReliabilityData';
import { formatAge } from '../model/age';
import { formatCpu, formatMemory, formatPercent, percent } from '../model/quantity';
import {
  DISRUPTION_LABEL,
  DisruptionFinding,
  evictedResource,
  EvictionExposure,
  NEAR_LIMIT_PCT,
  NearLimit,
  OomFinding,
} from '../model/risks';
import { HEADLAMP_ROUTES, ROUTES } from '../resources';
import { REFRESH } from '../settings';

const { Loader, Table, Link } = CommonComponents;

type Section = 'oom' | 'exposure' | 'limits' | 'disruptions';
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

const SECTION_HELP: Record<Section, string> = {
  oom: 'Containers the kernel killed for exceeding their memory limit (state or lastState = OOMKilled). Raise the limit to cover the peak working set, or fix the leak. Restart count includes restarts for any reason.',
  exposure:
    'Pods using more memory than they request. Under node memory pressure the kubelet evicts these first: lowest priority first, then the furthest above request. Raising the memory request to the real working set takes a Pod off this list.',
  limits: `Containers at or above ${NEAR_LIMIT_PCT}% of a limit right now (PodMetrics snapshot). Memory at the limit is OOM-kill risk; CPU at the limit is throttled by CFS (likely, not measured).`,
  disruptions:
    'Pods Kubernetes disrupted: preemption, taint-based deletion, API evictions (drain, descheduler) and kubelet node-pressure evictions. Evicted Pods stay listed until Pod GC removes them.',
};

export function Reliability() {
  const d = useReliabilityData();
  const [section, setSection] = useState<Section>('oom');
  const memLimits = d.limits.filter(l => l.resource === 'memory').length;
  const cpuLimits = d.limits.length - memLimits;

  const tabs: Array<{ id: Section; label: string; count: number }> = [
    { id: 'oom', label: 'OOMKilled', count: d.oom.length },
    { id: 'exposure', label: 'Eviction exposure', count: d.exposure.length },
    { id: 'limits', label: 'Near limits', count: d.limits.length },
    { id: 'disruptions', label: 'Evictions & disruptions', count: d.disrupted.length },
  ];

  const body: Record<Section, React.ReactNode> = {
    oom: <OomTable rows={d.oom} />,
    exposure: <ExposureTable rows={d.exposure} />,
    limits: <LimitsTable rows={d.limits} />,
    disruptions: <DisruptionsTable rows={d.disrupted} />,
  };
  const needsMetrics = (section === 'exposure' || section === 'limits') && !d.podUsageAvailable;

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader
        icon="mdi:heart-pulse"
        title="Reliability"
        subtitle="Memory kills, eviction risk and containers running at their limits"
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
              icon="mdi:exit-run"
              label="Disrupted pods"
              value={d.disrupted.length}
              tone={d.disrupted.length ? 'warning' : 'default'}
              sub="Preempted, evicted or drained"
            />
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

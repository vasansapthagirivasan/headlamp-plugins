import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import { Alert, Box, Tab, Tabs, Typography } from '@mui/material';
import React, { useMemo, useState } from 'react';
import { MS_PER_SECOND, PAGE_MAX_WIDTH, PAGE_PAD, SECTION_GAP } from '../components/layout';
import { ReplicaPlanner } from '../components/ReplicaPlanner';
import { Metric, PageHeader, Panel } from '../components/ui';
import { UsageBar } from '../components/UsageBar';
import { useClusterData } from '../hooks/useClusterData';
import {
  availableGroupings,
  FixedGroupBy,
  fragmentation,
  GROUP_LABEL,
  groupNodes,
  GroupRow,
  workloadShapes,
} from '../model/capacity';
import { formatCpu, formatMemory, formatPercent, percent } from '../model/quantity';
import { REFRESH } from '../settings';

const { Loader, Table } = CommonComponents;

/** A largest block under this share of the total free means capacity is scattered. */
const FRAGMENTED_PCT = 50;

type Cell = { row: { original: GroupRow } };

function FragmentationPanel({ f }: { f: ReturnType<typeof fragmentation> }) {
  const cpuShare = percent(f.cpuLargest?.value ?? 0, f.cpuFreeTotal);
  const memShare = percent(f.memoryLargest?.value ?? 0, f.memoryFreeTotal);
  const scattered = [cpuShare, memShare].some(p => p !== null && p < FRAGMENTED_PCT);
  return (
    <Panel title="Fragmentation" icon="mdi:puzzle-outline">
      <Typography variant="caption" color="text.secondary" component="p" mb={1.5}>
        Free capacity only helps a Pod if it sits on ONE node. A large gap between the total and the
        largest block is why a big Pod stays Pending while the cluster looks half empty.
      </Typography>
      <Box display="grid" gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))" gap={2}>
        <Metric label="Free CPU, open nodes" value={formatCpu(f.cpuFreeTotal)} />
        <Metric
          label="Largest CPU block"
          value={f.cpuLargest ? `${formatCpu(f.cpuLargest.value)} on ${f.cpuLargest.node}` : 'N/A'}
          hint={`${formatPercent(cpuShare)} of free CPU is on that one node`}
        />
        <Metric label="Free memory, open nodes" value={formatMemory(f.memoryFreeTotal)} />
        <Metric
          label="Largest memory block"
          value={
            f.memoryLargest
              ? `${formatMemory(f.memoryLargest.value)} on ${f.memoryLargest.node}`
              : 'N/A'
          }
          hint={`${formatPercent(memShare)} of free memory is on that one node`}
        />
        <Metric
          label="Best balanced node"
          value={
            f.largestPod
              ? `${formatCpu(f.largestPod.cpu)} + ${formatMemory(f.largestPod.memory)}`
              : 'N/A'
          }
          hint={
            f.largestPod
              ? `Most CPU and memory free together, on ${f.largestPod.node}: about the largest Pod that fits anywhere`
              : 'No open node has a free pod slot'
          }
        />
      </Box>
      {scattered && (
        <Alert severity="info" sx={{ mt: SECTION_GAP }}>
          Free capacity is scattered: no single node holds half of it. Large Pods may not fit even
          though the totals say they should. Use the planner above with the real Pod size.
        </Alert>
      )}
    </Panel>
  );
}

function GroupTable({ rows }: { rows: GroupRow[] }) {
  const columns = useMemo(
    () => [
      { id: 'key', header: 'Group', accessorFn: (r: GroupRow) => r.key },
      {
        id: 'nodes',
        header: 'Nodes (open)',
        accessorFn: (r: GroupRow) => r.nodes,
        Cell: ({ row }: Cell) => `${row.original.nodes} (${row.original.openNodes})`,
      },
      {
        id: 'cpu',
        header: 'CPU requested',
        accessorFn: (r: GroupRow) => r.cpuRequestPct ?? -1,
        Cell: ({ row }: Cell) => <UsageBar pct={row.original.cpuRequestPct} kind="request" />,
      },
      {
        id: 'mem',
        header: 'Memory requested',
        accessorFn: (r: GroupRow) => r.memoryRequestPct ?? -1,
        Cell: ({ row }: Cell) => <UsageBar pct={row.original.memoryRequestPct} kind="request" />,
      },
      {
        id: 'cpuFree',
        header: 'Free CPU',
        accessorFn: (r: GroupRow) => r.cpuFree,
        Cell: ({ row }: Cell) => formatCpu(row.original.cpuFree),
      },
      {
        id: 'memFree',
        header: 'Free memory',
        accessorFn: (r: GroupRow) => r.memoryFree,
        Cell: ({ row }: Cell) => formatMemory(row.original.memoryFree),
      },
      {
        id: 'used',
        header: 'CPU used',
        accessorFn: (r: GroupRow) => r.cpuUsage ?? -1,
        Cell: ({ row }: Cell) =>
          row.original.cpuUsage === null
            ? 'N/A'
            : `${formatCpu(row.original.cpuUsage)} · ${formatPercent(
                percent(row.original.cpuUsage, row.original.cpuAllocatable)
              )}`,
      },
      {
        id: 'pods',
        header: 'Pods',
        accessorFn: (r: GroupRow) => r.pods,
        Cell: ({ row }: Cell) => `${row.original.pods} / ${row.original.podCapacity || '?'}`,
      },
    ],
    []
  );
  return <Table data={rows} columns={columns as never} enableGlobalFilter={false} />;
}

export function Capacity() {
  const d = useClusterData();
  const groupings = useMemo(() => availableGroupings(d.allocations), [d.allocations]);
  const [by, setBy] = useState<FixedGroupBy | null>(null);
  const active = by && groupings.includes(by) ? by : groupings[0] ?? 'role';
  const groups = useMemo(() => groupNodes(d.allocations, active), [d.allocations, active]);
  const frag = useMemo(() => fragmentation(d.allocations), [d.allocations]);
  const shapes = useMemo(() => workloadShapes(d.pods), [d.pods]);

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader
        icon="mdi:chart-timeline-variant"
        title="Capacity"
        subtitle="How much more fits, where, and what runs out first. All figures are by requests."
        lastUpdated={d.lastUpdated}
        refreshLabel={`Refreshes every ${REFRESH.listsMs / MS_PER_SECOND}s`}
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
      {d.loading && d.nodes.length === 0 ? (
        <Loader title="Loading nodes and pods" />
      ) : (
        <Box display="grid" gap={SECTION_GAP}>
          <ReplicaPlanner nodes={d.allocations} workloads={shapes} />
          <FragmentationPanel f={frag} />
          <Panel pad={false} title="Breakdown" icon="mdi:group">
            <Box px={2}>
              <Tabs value={active} onChange={(_, v: FixedGroupBy) => setBy(v)}>
                {(groupings.length ? groupings : (['role'] as FixedGroupBy[])).map(g => (
                  <Tab key={g} value={g} label={GROUP_LABEL[g]} />
                ))}
              </Tabs>
            </Box>
            <Box p={2}>
              <GroupTable rows={groups} />
              <Typography variant="caption" color="text.secondary" component="p" mt={1}>
                Free = allocatable minus requests on open nodes only (Ready, uncordoned, no
                NoSchedule taint). Pools are read from Karpenter, GKE, EKS, eksctl and AKS labels.
              </Typography>
            </Box>
          </Panel>
        </Box>
      )}
    </Box>
  );
}

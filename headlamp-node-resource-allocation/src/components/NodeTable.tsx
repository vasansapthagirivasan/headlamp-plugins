import { Icon } from '@iconify/react';
import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import {
  Box,
  Button,
  Chip,
  FormControlLabel,
  IconButton,
  InputAdornment,
  MenuItem,
  Switch,
  TextField,
  Theme,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import React, { useMemo, useState } from 'react';
import { NodeAllocation } from '../model/aggregate';
import { downloadText, toCsv } from '../model/csv';
import {
  cpuLimitPct,
  DEFAULT_NODE_FILTER,
  filterNodes,
  HIGH_LIMIT_PCT,
  isDefaultFilter,
  memoryLimitPct,
  NodeFilter,
  nodeWarnings,
} from '../model/nodeFilters';
import { formatCpu, formatMemory, formatPercent } from '../model/quantity';
import { ROUTES } from '../resources';
import { AllocationBar } from './AllocationBar';
import { RequestChip } from './ui';

const CELL_MIN_WIDTH = 220;
const FULL = 100;

const { Table, Link } = CommonComponents;

/* eslint-disable @typescript-eslint/no-explicit-any */
type Cell = { row: { original: NodeAllocation } };

function ResourceCell({
  req,
  alloc,
  usage,
  reqPct,
  usagePct,
  fmt,
}: {
  req: number;
  alloc: number | null;
  usage: number | null;
  reqPct: number | null;
  usagePct: number | null;
  fmt: (n: number) => string;
}) {
  return (
    <Box minWidth={CELL_MIN_WIDTH}>
      <Box display="flex" justifyContent="space-between" alignItems="center" mb={0.5} gap={1}>
        <RequestChip pct={reqPct} />
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ fontVariantNumeric: 'tabular-nums' }}
          noWrap
        >
          used {usage === null ? 'n/a' : `${fmt(usage)} (${formatPercent(usagePct)})`}
        </Typography>
      </Box>
      <AllocationBar track={alloc} request={req} usage={usage} format={fmt} />
      <Typography variant="caption" color="text.secondary" component="div" mt={0.25} noWrap>
        {fmt(req)} requested of {alloc === null ? 'N/A' : fmt(alloc)}
      </Typography>
    </Box>
  );
}

const pctTone = (pct: number | null, theme: Theme): string => {
  if (pct === null) return theme.palette.text.secondary;
  if (pct > HIGH_LIMIT_PCT) return theme.palette.error.main;
  return pct > FULL ? theme.palette.warning.main : theme.palette.text.primary;
};

function LimitsCell({ n }: { n: NodeAllocation }) {
  const theme = useTheme();
  const cpu = cpuLimitPct(n);
  const mem = memoryLimitPct(n);
  return (
    <Tooltip
      title={`Sum of container limits ÷ allocatable. CPU ${formatCpu(
        n.cpuLimits
      )}, memory ${formatMemory(
        n.memoryLimits
      )}. Above 100% is overcommit: allowed, but a busy node throttles CPU and OOM-kills memory.`}
    >
      <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
        <Box component="span" color={pctTone(cpu, theme)} fontWeight={600}>
          {formatPercent(cpu)}
        </Box>
        {' / '}
        <Box component="span" color={pctTone(mem, theme)} fontWeight={600}>
          {formatPercent(mem)}
        </Box>
      </Typography>
    </Tooltip>
  );
}

function PressureCell({ n }: { n: NodeAllocation }) {
  const pressures = n.info?.pressures ?? [];
  if (!pressures.length) {
    return (
      <Typography variant="body2" color="text.secondary">
        —
      </Typography>
    );
  }
  return (
    <Box display="flex" gap={0.5} flexWrap="wrap">
      {pressures.map(p => (
        <Chip key={p} size="small" color="warning" label={p} />
      ))}
    </Box>
  );
}

function exportCsv(rows: NodeAllocation[]) {
  const header = [
    'node',
    'ready',
    'cordoned',
    'roles',
    'zone',
    'instanceType',
    'cpuAllocatableMilli',
    'cpuRequestsMilli',
    'cpuLimitsMilli',
    'cpuUsageMilli',
    'memoryAllocatableBytes',
    'memoryRequestsBytes',
    'memoryLimitsBytes',
    'memoryUsageBytes',
    'pods',
    'podCapacity',
    'pressures',
    'warnings',
  ];
  const body = rows.map(n => [
    n.name,
    n.ready,
    n.info?.unschedulable ?? false,
    (n.info?.roles ?? []).join(' '),
    n.info?.zone ?? '',
    n.info?.instanceType ?? '',
    n.cpuAllocatable,
    n.cpuRequests,
    n.cpuLimits,
    n.cpuUsage,
    n.memoryAllocatable,
    n.memoryRequests,
    n.memoryLimits,
    n.memoryUsage,
    n.podCount,
    n.podCapacity,
    (n.info?.pressures ?? []).join(' '),
    nodeWarnings(n).join('; '),
  ]);
  downloadText(`node-allocation-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(header, body));
}

const PCT_OPTIONS = [0, 50, 70, 85, 95];

function Filters({
  f,
  set,
  shown,
  total,
  onExport,
}: {
  f: NodeFilter;
  set: (f: NodeFilter) => void;
  shown: number;
  total: number;
  onExport: () => void;
}) {
  return (
    <Box display="flex" gap={1.5} flexWrap="wrap" alignItems="center" mb={1.5}>
      <TextField
        size="small"
        placeholder="Search node, role or zone"
        value={f.search}
        onChange={e => set({ ...f, search: e.target.value })}
        sx={{ minWidth: 240 }}
        InputProps={{
          startAdornment: (
            <InputAdornment position="start">
              <Icon icon="mdi:magnify" width={18} />
            </InputAdornment>
          ),
        }}
      />
      <TextField
        select
        size="small"
        label="Status"
        value={f.readiness}
        onChange={e => set({ ...f, readiness: e.target.value as NodeFilter['readiness'] })}
        sx={{ minWidth: 130 }}
      >
        <MenuItem value="all">All</MenuItem>
        <MenuItem value="ready">Ready</MenuItem>
        <MenuItem value="notready">NotReady</MenuItem>
      </TextField>
      <TextField
        select
        size="small"
        label="CPU requested ≥"
        value={f.minCpuPct}
        onChange={e => set({ ...f, minCpuPct: Number(e.target.value) })}
        sx={{ minWidth: 150 }}
      >
        {PCT_OPTIONS.map(p => (
          <MenuItem key={p} value={p}>
            {p === 0 ? 'Any' : `${p}%`}
          </MenuItem>
        ))}
      </TextField>
      <TextField
        select
        size="small"
        label="Memory requested ≥"
        value={f.minMemoryPct}
        onChange={e => set({ ...f, minMemoryPct: Number(e.target.value) })}
        sx={{ minWidth: 170 }}
      >
        {PCT_OPTIONS.map(p => (
          <MenuItem key={p} value={p}>
            {p === 0 ? 'Any' : `${p}%`}
          </MenuItem>
        ))}
      </TextField>
      <FormControlLabel
        control={
          <Switch
            size="small"
            checked={f.onlyWithWarnings}
            onChange={e => set({ ...f, onlyWithWarnings: e.target.checked })}
          />
        }
        label={<Typography variant="body2">Only nodes with warnings</Typography>}
      />
      <Button
        size="small"
        disabled={isDefaultFilter(f)}
        onClick={() => set(DEFAULT_NODE_FILTER)}
        startIcon={<Icon icon="mdi:filter-remove-outline" width={18} />}
      >
        Reset
      </Button>
      <Typography variant="body2" color="text.secondary" ml="auto">
        {shown} of {total} nodes
      </Typography>
      <Tooltip title="Download the filtered nodes as CSV (millicores and bytes)">
        <IconButton size="small" aria-label="Export CSV" onClick={onExport}>
          <Icon icon="mdi:download" width={20} />
        </IconButton>
      </Tooltip>
    </Box>
  );
}

export function NodeTable({
  rows,
  fitCounts,
  filter: controlled,
  onFilterChange,
}: {
  rows: NodeAllocation[];
  usageAvailable: boolean;
  fitCounts: Map<string, number>;
  /** Optional controlled filter, so summary cards can apply one. */
  filter?: NodeFilter;
  onFilterChange?: (f: NodeFilter) => void;
}) {
  const theme = useTheme();
  const [own, setOwn] = useState<NodeFilter>(DEFAULT_NODE_FILTER);
  const filter = controlled ?? own;
  const setFilter = onFilterChange ?? setOwn;
  const data = useMemo(() => filterNodes(rows, filter), [rows, filter]);

  const columns = useMemo(
    () => [
      {
        id: 'name',
        gridTemplate: 'minmax(180px, 1.3fr)',
        header: 'Node',
        accessorKey: 'name',
        Cell: ({ row }: Cell) => {
          const n = row.original;
          const warnings = nodeWarnings(n);
          return (
            <Box>
              <Box display="flex" alignItems="center" gap={0.75}>
                <Link routeName={ROUTES.node} params={{ name: n.name }}>
                  <b>{n.name}</b>
                </Link>
                {warnings.length > 0 && (
                  <Tooltip title={warnings.join(' · ')}>
                    <Box component="span" color={theme.palette.warning.main} display="inline-flex">
                      <Icon icon="mdi:alert-outline" width={16} />
                    </Box>
                  </Tooltip>
                )}
              </Box>
              <Typography variant="caption" color="text.secondary">
                {[...(n.info?.roles ?? []), n.info?.zone, n.info?.instanceType]
                  .filter(Boolean)
                  .join(' · ')}
              </Typography>
            </Box>
          );
        },
      },
      {
        id: 'ready',
        gridTemplate: 'minmax(100px, 0.6fr)',
        header: 'Status',
        accessorFn: (r: NodeAllocation) => (r.ready ? 'Ready' : 'NotReady'),
        Cell: ({ row }: Cell) => (
          <Box display="flex" gap={0.5} flexWrap="wrap">
            <Chip
              size="small"
              label={row.original.ready ? 'Ready' : 'NotReady'}
              color={row.original.ready ? 'success' : 'error'}
              variant="outlined"
            />
            {row.original.info?.unschedulable && (
              <Chip size="small" label="Cordoned" color="warning" variant="outlined" />
            )}
          </Box>
        ),
      },
      {
        id: 'cpuRequestPct',
        gridTemplate: 'minmax(250px, 2fr)',
        header: 'CPU allocation',
        accessorFn: (r: NodeAllocation) => r.cpuRequestPct ?? -1,
        Cell: ({ row }: Cell) => {
          const n = row.original;
          return (
            <ResourceCell
              req={n.cpuRequests}
              alloc={n.cpuAllocatable}
              usage={n.cpuUsage}
              reqPct={n.cpuRequestPct}
              usagePct={n.cpuUsagePct}
              fmt={formatCpu}
            />
          );
        },
      },
      {
        id: 'memoryRequestPct',
        gridTemplate: 'minmax(250px, 2fr)',
        header: 'Memory allocation',
        accessorFn: (r: NodeAllocation) => r.memoryRequestPct ?? -1,
        Cell: ({ row }: Cell) => {
          const n = row.original;
          return (
            <ResourceCell
              req={n.memoryRequests}
              alloc={n.memoryAllocatable}
              usage={n.memoryUsage}
              reqPct={n.memoryRequestPct}
              usagePct={n.memoryUsagePct}
              fmt={formatMemory}
            />
          );
        },
      },
      {
        id: 'pressure',
        gridTemplate: 'minmax(120px, 0.7fr)',
        header: 'Pressure',
        accessorFn: (r: NodeAllocation) => (r.info?.pressures ?? []).length,
        Cell: ({ row }: Cell) => <PressureCell n={row.original} />,
      },
      {
        id: 'limits',
        gridTemplate: 'minmax(130px, 0.8fr)',
        header: 'Limits (CPU / Mem)',
        accessorFn: (r: NodeAllocation) => memoryLimitPct(r) ?? -1,
        Cell: ({ row }: Cell) => <LimitsCell n={row.original} />,
      },
      {
        id: 'podCount',
        gridTemplate: 'minmax(80px, 0.5fr)',
        header: 'Pods',
        accessorFn: (r: NodeAllocation) => r.podCount,
        Cell: ({ row }: Cell) => {
          const n = row.original;
          return (
            <Tooltip title="Scheduled pods / allocatable pod slots (kubelet max-pods)">
              <Box minWidth={70}>
                <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                  {n.podCount}
                  <Typography component="span" variant="caption" color="text.secondary">
                    {' '}
                    / {n.podCapacity ?? '?'}
                  </Typography>
                </Typography>
              </Box>
            </Tooltip>
          );
        },
      },
      {
        id: 'pendingFit',
        gridTemplate: 'minmax(90px, 0.5fr)',
        header: 'Pending fit',
        accessorFn: (r: NodeAllocation) => fitCounts.get(r.name) ?? 0,
        Cell: ({ row }: Cell) => (
          <Tooltip title="Pending pods that pass every scheduler filter this plugin can evaluate here: cordon, taints, node selector and affinity, and all requested resources including max-pods. Pod affinity, topology spread and volumes are not evaluated.">
            <span>{fitCounts.get(row.original.name) ?? 0}</span>
          </Tooltip>
        ),
      },
      // Spec columns, hidden by default (use the column menu to show them).
      {
        id: 'cpuAllocatable',
        header: 'CPU allocatable',
        accessorFn: (r: NodeAllocation) => r.cpuAllocatable ?? -1,
        Cell: ({ row }: Cell) => formatCpu(row.original.cpuAllocatable),
      },
      {
        id: 'cpuRequests',
        header: 'CPU requests',
        accessorFn: (r: NodeAllocation) => r.cpuRequests,
        Cell: ({ row }: Cell) => formatCpu(row.original.cpuRequests),
      },
      {
        id: 'cpuLimits',
        header: 'CPU limits',
        accessorFn: (r: NodeAllocation) => r.cpuLimits,
        Cell: ({ row }: Cell) => formatCpu(row.original.cpuLimits),
      },
      {
        id: 'cpuUsage',
        header: 'Actual CPU',
        accessorFn: (r: NodeAllocation) => r.cpuUsage ?? -1,
        Cell: ({ row }: Cell) =>
          row.original.cpuUsage === null ? 'unavailable' : formatCpu(row.original.cpuUsage),
      },
      {
        id: 'memoryAllocatable',
        header: 'Memory allocatable',
        accessorFn: (r: NodeAllocation) => r.memoryAllocatable ?? -1,
        Cell: ({ row }: Cell) => formatMemory(row.original.memoryAllocatable),
      },
      {
        id: 'memoryRequests',
        header: 'Memory requests',
        accessorFn: (r: NodeAllocation) => r.memoryRequests,
        Cell: ({ row }: Cell) => formatMemory(row.original.memoryRequests),
      },
      {
        id: 'memoryLimits',
        header: 'Memory limits',
        accessorFn: (r: NodeAllocation) => r.memoryLimits,
        Cell: ({ row }: Cell) => formatMemory(row.original.memoryLimits),
      },
      {
        id: 'memoryUsage',
        header: 'Actual memory',
        accessorFn: (r: NodeAllocation) => r.memoryUsage ?? -1,
        Cell: ({ row }: Cell) =>
          row.original.memoryUsage === null
            ? 'unavailable'
            : formatMemory(row.original.memoryUsage),
      },
    ],
    [fitCounts, theme]
  );

  return (
    <>
      <Filters
        f={filter}
        set={setFilter}
        shown={data.length}
        total={rows.length}
        onExport={() => exportCsv(data)}
      />
      <Table
        data={data}
        columns={columns as any}
        initialState={{
          sorting: [{ id: 'cpuRequestPct', desc: true }],
          columnVisibility: {
            cpuAllocatable: false,
            cpuRequests: false,
            cpuLimits: false,
            cpuUsage: false,
            memoryAllocatable: false,
            memoryRequests: false,
            memoryLimits: false,
            memoryUsage: false,
          },
        }}
        emptyMessage="No nodes match the filters"
      />
    </>
  );
}

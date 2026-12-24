import { Icon } from '@iconify/react';
import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import {
  Box,
  Button,
  Chip,
  FormControlLabel,
  InputAdornment,
  MenuItem,
  Switch,
  TextField,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import React, { useMemo, useState } from 'react';
import { NodeAllocation } from '../model/aggregate';
import {
  DEFAULT_NODE_FILTER,
  filterNodes,
  isDefaultFilter,
  NodeFilter,
  nodeWarnings,
} from '../model/nodeFilters';
import { formatCpu, formatMemory, formatPercent } from '../model/quantity';
import { ROUTES } from '../resources';
import { CapacityBar } from './CapacityBar';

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
    <Box minWidth={170}>
      <Box display="flex" justifyContent="space-between" mb={0.5}>
        <Typography variant="body2" sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
          {formatPercent(reqPct)}
        </Typography>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ fontVariantNumeric: 'tabular-nums' }}
        >
          {fmt(req)} / {alloc === null ? 'N/A' : fmt(alloc)}
        </Typography>
      </Box>
      <CapacityBar requestPct={reqPct} usagePct={usagePct} height={8} />
      <Typography variant="caption" color="text.secondary" component="div" mt={0.25}>
        used {usage === null ? 'unavailable' : `${fmt(usage)} (${formatPercent(usagePct)})`}
      </Typography>
    </Box>
  );
}

const PCT_OPTIONS = [0, 50, 70, 85, 95];

function Filters({
  f,
  set,
  shown,
  total,
}: {
  f: NodeFilter;
  set: (f: NodeFilter) => void;
  shown: number;
  total: number;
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
    </Box>
  );
}

export function NodeTable({
  rows,
  fitCounts,
}: {
  rows: NodeAllocation[];
  usageAvailable: boolean;
  fitCounts: Map<string, number>;
}) {
  const theme = useTheme();
  const [filter, setFilter] = useState<NodeFilter>(DEFAULT_NODE_FILTER);
  const data = useMemo(() => filterNodes(rows, filter), [rows, filter]);

  const columns = useMemo(
    () => [
      {
        id: 'name',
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
        header: 'CPU (requested · used)',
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
        header: 'Memory (requested · used)',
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
        id: 'podCount',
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
        header: 'Pending that fit',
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
      <Filters f={filter} set={setFilter} shown={data.length} total={rows.length} />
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

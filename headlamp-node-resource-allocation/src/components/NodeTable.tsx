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
import { BOTTLENECK_LABEL, bottleneckOf, strandedOn } from '../model/bottleneck';
import { downloadText, toCsv } from '../model/csv';
import {
  cpuLimitPct,
  DEFAULT_NODE_FILTER,
  DISK_HIGH_PCT,
  ephemeralLimitPct,
  filterNodes,
  HIGH_LIMIT_PCT,
  isDefaultFilter,
  memoryLimitPct,
  NodeFilter,
  nodeWarnings,
} from '../model/nodeFilters';
import { formatBytes, formatCpu, formatMemory, formatPercent } from '../model/quantity';
import { FsStats } from '../model/storage';
import { ROUTES } from '../resources';
import { AllocationBar, FsBar } from './AllocationBar';
import { LONG_LIST_ROWS } from './layout';
import { BOTTLENECK_COLOR } from './overview';
import { RESOURCE_HUE, ResourceKind } from './palette';
import { RequestChip } from './ui';

const CELL_MIN_WIDTH = 172;
const BAR_HEIGHT = 12;
const NUMERIC = { fontVariantNumeric: 'tabular-nums' } as const;
const DOT = 8;
/** Pod IPs at or above this share are shown in the warning colour. */
const IP_WARN = 90;
/** Left / right text pair that wraps the right half below instead of clipping either one. */
const SPLIT_ROW = {
  display: 'flex',
  justifyContent: 'space-between',
  flexWrap: 'wrap',
  columnGap: 1,
} as const;
const LIMIT_LABEL_WIDTH = 26;
const FULL = 100;

const { Table, Link } = CommonComponents;

/* eslint-disable @typescript-eslint/no-explicit-any */
type Cell = { row: { original: NodeAllocation } };

/** Request / actual usage / limit of one resource against the node's allocatable. */
function ResourceCell({
  resource,
  req,
  lim,
  alloc,
  usage,
  reqPct,
  limPct,
  usagePct,
  fmt,
  usageMissing = 'n/a',
}: {
  resource: ResourceKind;
  req: number;
  lim: number;
  alloc: number | null;
  usage: number | null;
  reqPct: number | null;
  limPct: number | null;
  usagePct: number | null;
  fmt: (n: number) => string;
  /** What to show when usage is unknown (never a zero). */
  usageMissing?: string;
}) {
  const theme = useTheme();
  return (
    <Box minWidth={CELL_MIN_WIDTH}>
      <Box {...SPLIT_ROW} alignItems="center" mb={0.5}>
        <RequestChip pct={reqPct} />
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ fontVariantNumeric: 'tabular-nums' }}
          noWrap
        >
          {usage === null ? (
            usageMissing
          ) : (
            <>
              <Box component="b" color={RESOURCE_HUE[resource]}>
                {fmt(usage)}
              </Box>{' '}
              {formatPercent(usagePct)}
            </>
          )}
        </Typography>
      </Box>
      <AllocationBar
        resource={resource}
        track={alloc}
        request={req}
        usage={usage}
        limit={lim}
        format={fmt}
        height={BAR_HEIGHT}
      />
      <Box {...SPLIT_ROW} mt={0.25}>
        <Tooltip title="Requested / allocatable on this node">
          <Typography variant="caption" color="text.secondary" noWrap sx={NUMERIC}>
            {fmt(req)} / {alloc === null ? 'N/A' : fmt(alloc)}
          </Typography>
        </Tooltip>
        <Tooltip
          title={lim > 0 ? `Limits ${fmt(lim)} of allocatable` : 'No container sets a limit'}
        >
          <Typography variant="caption" color="text.secondary" noWrap sx={NUMERIC}>
            {lim > 0 ? (
              <>
                lim{' '}
                <Box component="b" color={pctTone(limPct, theme)}>
                  {formatPercent(limPct)}
                </Box>
              </>
            ) : (
              'no limits'
            )}
          </Typography>
        </Tooltip>
      </Box>
    </Box>
  );
}

const MILLI_PER_CORE = 1000;
const GIB = 1024 ** 3;

/** "16 vCPU · 64 GiB · 336 GiB disk" from CAPACITY; disk from the kubelet when known. */
function capacityLine(n: NodeAllocation): string {
  const cores = n.cpuCapacity === null ? null : n.cpuCapacity / MILLI_PER_CORE;
  return [
    cores === null ? '' : `${Number.isInteger(cores) ? cores : cores.toFixed(1)} vCPU`,
    n.memoryCapacity === null ? '' : `${Math.round(n.memoryCapacity / GIB)} GiB`,
    n.disk ? `${Math.round(n.disk.capacityBytes / GIB)} GiB disk` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

function BottleneckCell({ n }: { n: NodeAllocation }) {
  const theme = useTheme();
  const b = bottleneckOf(n);
  if (!b) {
    return (
      <Typography variant="body2" color="text.secondary">
        —
      </Typography>
    );
  }
  const color = BOTTLENECK_COLOR(b.kind, theme.palette.text.primary);
  const s = strandedOn(n);
  const stranded = [
    s.cpu ? `${formatCpu(s.cpu)} CPU` : '',
    s.memory ? `${formatMemory(s.memory)} memory` : '',
  ].filter(Boolean);
  return (
    <Tooltip
      title={`${BOTTLENECK_LABEL[b.kind]} has the highest request share here (${formatPercent(
        b.pct
      )}).${b.full ? ' The node counts as full on it' : ''}${
        stranded.length ? `; ${stranded.join(' and ')} stranded behind it.` : '.'
      }`}
    >
      <Box>
        <Chip
          size="small"
          variant="outlined"
          label={BOTTLENECK_LABEL[b.kind]}
          sx={{ color, borderColor: color, fontWeight: b.full ? 700 : 400 }}
        />
        <Typography variant="caption" color="text.secondary" component="div" sx={NUMERIC} mt={0.25}>
          {formatPercent(b.pct)}
          {b.full ? ' · full' : ''}
        </Typography>
      </Box>
    </Tooltip>
  );
}

function PodIpCell({ n }: { n: NodeAllocation }) {
  const theme = useTheme();
  if (n.ipCapacity === null) {
    return (
      <Tooltip title="The node has no podCIDR: the network plugin assigns Pod IPs another way, so the pool is not visible here.">
        <Typography variant="caption" color="text.secondary">
          not visible
        </Typography>
      </Tooltip>
    );
  }
  const free = Math.max(0, n.ipCapacity - n.ipUsed);
  return (
    <Tooltip
      title={`${n.ipUsed} Pods on the Pod network of ${n.ipCapacity} usable IPs in ${(
        n.podCIDRs ?? []
      ).join(', ')}`}
    >
      <Box>
        <Typography
          variant="body2"
          sx={NUMERIC}
          color={(n.ipPct ?? 0) >= IP_WARN ? theme.palette.warning.main : undefined}
        >
          {n.ipUsed} / {n.ipCapacity}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {free} free
        </Typography>
      </Box>
    </Tooltip>
  );
}

const fsLine = (fs: FsStats): string =>
  `${formatBytes(fs.usedBytes)} / ${formatBytes(fs.capacityBytes)} (${formatPercent(fs.usedPct)})`;

/** Node filesystem: used / capacity / available as statfs reports them. No requests or limits. */
function DiskCell({ n, missing }: { n: NodeAllocation; missing: string }) {
  const theme = useTheme();
  const d = n.disk;
  if (!d) {
    return (
      <Box minWidth={CELL_MIN_WIDTH}>
        <Typography variant="caption" color="text.secondary" component="div" mb={0.5}>
          <i>Disk stats unavailable</i>
        </Typography>
        <FsBar usedPct={null} height={BAR_HEIGHT} label={missing} />
        <Typography variant="caption" color="text.secondary" component="div" mt={0.25} noWrap>
          {missing}
        </Typography>
      </Box>
    );
  }
  const high = (d.usedPct ?? 0) >= DISK_HIGH_PCT;
  const tip = [
    `Root filesystem: ${fsLine(d)}, ${formatBytes(d.availableBytes)} available`,
    d.inodes === null
      ? 'Inodes: not reported'
      : `Inodes: ${d.inodesUsed?.toLocaleString('en-US') ?? 'N/A'} / ${d.inodes.toLocaleString(
          'en-US'
        )} (${formatPercent(d.inodesUsedPct)})`,
    n.imageFs ? `Image filesystem: ${fsLine(n.imageFs)}` : 'Images share the root filesystem',
    'Pod ephemeral storage lives on this disk: it is part of "used", not extra.',
  ].join(' · ');
  return (
    <Box minWidth={CELL_MIN_WIDTH}>
      <Box {...SPLIT_ROW} alignItems="center" mb={0.5}>
        <Typography variant="caption" noWrap sx={{ fontVariantNumeric: 'tabular-nums' }}>
          <Box
            component="b"
            fontSize={12}
            color={high ? theme.palette.error.main : RESOURCE_HUE.disk}
          >
            {formatPercent(d.usedPct)}
          </Box>{' '}
          <Box component="span" color="text.secondary">
            used
          </Box>
        </Typography>
        <Typography variant="caption" color="text.secondary" noWrap>
          {formatBytes(d.availableBytes)} free
        </Typography>
      </Box>
      <FsBar usedPct={d.usedPct} height={BAR_HEIGHT} label={tip} />
      <Box {...SPLIT_ROW} mt={0.25}>
        <Typography
          variant="caption"
          color="text.secondary"
          noWrap
          sx={{ fontVariantNumeric: 'tabular-nums' }}
        >
          {formatBytes(d.usedBytes)} / {formatBytes(d.capacityBytes)}
        </Typography>
        <Typography variant="caption" color="text.secondary" noWrap>
          inodes {formatPercent(d.inodesUsedPct)}
        </Typography>
      </Box>
      {n.imageFs && (
        <Typography variant="caption" color="text.secondary" component="div" noWrap>
          image fs {fsLine(n.imageFs)}
        </Typography>
      )}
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
  const eph = ephemeralLimitPct(n);
  return (
    <Tooltip
      title={`Sum of container limits ÷ allocatable. CPU ${formatCpu(
        n.cpuLimits
      )}, memory ${formatMemory(n.memoryLimits)}, ephemeral storage ${formatBytes(
        n.ephemeralLimits
      )}. Above 100% is overcommit: allowed, but a busy node throttles CPU, OOM-kills memory and evicts Pods over their ephemeral-storage limit.`}
    >
      <Box>
        {(
          [
            ['cpu', 'CPU', cpu],
            ['memory', 'Mem', mem],
            ['ephemeral', 'Eph', eph],
          ] as const
        ).map(([r, label, pct]) => (
          <Box key={r} display="flex" alignItems="center" gap={0.5} sx={NUMERIC}>
            <Box width={DOT} height={DOT} borderRadius={0.5} bgcolor={RESOURCE_HUE[r]} />
            <Typography variant="caption" color="text.secondary" minWidth={LIMIT_LABEL_WIDTH}>
              {label}
            </Typography>
            <Typography variant="caption" fontWeight={600} color={pctTone(pct, theme)} noWrap>
              {formatPercent(pct)}
            </Typography>
          </Box>
        ))}
      </Box>
    </Tooltip>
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
    'ephemeralAllocatableBytes',
    'ephemeralRequestsBytes',
    'ephemeralLimitsBytes',
    'ephemeralUsageBytes',
    'diskCapacityBytes',
    'diskUsedBytes',
    'diskAvailableBytes',
    'diskInodesUsedPct',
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
    n.ephemeralAllocatable,
    n.ephemeralRequests,
    n.ephemeralLimits,
    n.ephemeralUsage,
    n.disk?.capacityBytes ?? null,
    n.disk?.usedBytes ?? null,
    n.disk?.availableBytes ?? null,
    n.disk?.inodesUsedPct ?? null,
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
      <TextField
        select
        size="small"
        label="Disk used ≥"
        value={f.minDiskPct}
        onChange={e => set({ ...f, minDiskPct: Number(e.target.value) })}
        sx={{ minWidth: 130 }}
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
      {f.names.length > 0 && (
        <Chip
          size="small"
          color="primary"
          label={`Showing ${f.names.length} selected node${f.names.length === 1 ? '' : 's'}`}
          onDelete={() => set({ ...f, names: [] })}
        />
      )}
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
  storageNote = null,
  fitCounts,
  filter: controlled,
  onFilterChange,
}: {
  rows: NodeAllocation[];
  usageAvailable: boolean;
  /** Why storage usage is missing (shown in cells instead of numbers); null when known. */
  storageNote?: string | null;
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
        gridTemplate: 'minmax(128px, 1.1fr)',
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
              <Typography variant="caption" color="text.secondary" component="div">
                {[...(n.info?.roles ?? []), n.info?.zone, n.info?.pool, n.info?.instanceType]
                  .filter(Boolean)
                  .join(' · ')}
              </Typography>
              <Tooltip title="Node capacity (hardware); bars use allocatable">
                <Typography variant="caption" component="div" sx={NUMERIC}>
                  {capacityLine(n)}
                </Typography>
              </Tooltip>
            </Box>
          );
        },
      },
      {
        id: 'ready',
        gridTemplate: 'minmax(80px, 0.5fr)',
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
            {(row.original.info?.pressures ?? []).map(p => (
              <Chip key={p} size="small" label={p} color="warning" variant="outlined" />
            ))}
          </Box>
        ),
      },
      {
        id: 'cpuRequestPct',
        gridTemplate: 'minmax(180px, 2fr)',
        header: 'CPU',
        accessorFn: (r: NodeAllocation) => r.cpuRequestPct ?? -1,
        Cell: ({ row }: Cell) => {
          const n = row.original;
          return (
            <ResourceCell
              resource="cpu"
              req={n.cpuRequests}
              lim={n.cpuLimits}
              alloc={n.cpuAllocatable}
              usage={n.cpuUsage}
              reqPct={n.cpuRequestPct}
              limPct={cpuLimitPct(n)}
              usagePct={n.cpuUsagePct}
              fmt={formatCpu}
            />
          );
        },
      },
      {
        id: 'memoryRequestPct',
        gridTemplate: 'minmax(180px, 2fr)',
        header: 'Memory',
        accessorFn: (r: NodeAllocation) => r.memoryRequestPct ?? -1,
        Cell: ({ row }: Cell) => {
          const n = row.original;
          return (
            <ResourceCell
              resource="memory"
              req={n.memoryRequests}
              lim={n.memoryLimits}
              alloc={n.memoryAllocatable}
              usage={n.memoryUsage}
              reqPct={n.memoryRequestPct}
              limPct={memoryLimitPct(n)}
              usagePct={n.memoryUsagePct}
              fmt={formatMemory}
            />
          );
        },
      },
      {
        id: 'ephemeralRequestPct',
        gridTemplate: 'minmax(180px, 2fr)',
        header: 'Ephemeral storage',
        accessorFn: (r: NodeAllocation) => r.ephemeralRequestPct ?? -1,
        Cell: ({ row }: Cell) => {
          const n = row.original;
          return (
            <ResourceCell
              resource="ephemeral"
              req={n.ephemeralRequests}
              lim={n.ephemeralLimits}
              alloc={n.ephemeralAllocatable}
              usage={n.ephemeralUsage}
              reqPct={n.ephemeralRequestPct}
              limPct={n.ephemeralLimitPct}
              usagePct={n.ephemeralUsagePct}
              fmt={formatBytes}
              usageMissing="usage N/A"
            />
          );
        },
      },
      {
        id: 'diskUsedPct',
        gridTemplate: 'minmax(176px, 1.8fr)',
        header: 'Node disk space',
        accessorFn: (r: NodeAllocation) => r.disk?.usedPct ?? -1,
        Cell: ({ row }: Cell) => (
          <DiskCell n={row.original} missing={storageNote ?? 'not reported by the kubelet'} />
        ),
      },
      {
        id: 'bottleneck',
        gridTemplate: 'minmax(96px, 0.7fr)',
        header: 'Fills first',
        accessorFn: (r: NodeAllocation) => bottleneckOf(r)?.pct ?? -1,
        Cell: ({ row }: Cell) => <BottleneckCell n={row.original} />,
      },
      {
        id: 'limits',
        gridTemplate: 'minmax(96px, 0.6fr)',
        header: 'Limits (CPU / Mem / Eph)',
        accessorFn: (r: NodeAllocation) => memoryLimitPct(r) ?? -1,
        Cell: ({ row }: Cell) => <LimitsCell n={row.original} />,
      },
      {
        id: 'podIps',
        gridTemplate: 'minmax(64px, 0.45fr)',
        header: 'Pod IPs',
        accessorFn: (r: NodeAllocation) => r.ipPct ?? -1,
        Cell: ({ row }: Cell) => <PodIpCell n={row.original} />,
      },
      {
        id: 'podCount',
        gridTemplate: 'minmax(52px, 0.4fr)',
        header: 'Pods',
        accessorFn: (r: NodeAllocation) => r.podCount,
        Cell: ({ row }: Cell) => {
          const n = row.original;
          return (
            <Tooltip title="Scheduled pods / allocatable pod slots (kubelet max-pods)">
              <Box>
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
        gridTemplate: 'minmax(52px, 0.4fr)',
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
      {
        id: 'ephemeralAllocatable',
        header: 'Ephemeral allocatable',
        accessorFn: (r: NodeAllocation) => r.ephemeralAllocatable ?? -1,
        Cell: ({ row }: Cell) => formatBytes(row.original.ephemeralAllocatable),
      },
      {
        id: 'ephemeralUsage',
        header: 'Actual ephemeral',
        accessorFn: (r: NodeAllocation) => r.ephemeralUsage ?? -1,
        Cell: ({ row }: Cell) =>
          row.original.ephemeralUsage === null
            ? 'unavailable'
            : formatBytes(row.original.ephemeralUsage),
      },
      {
        id: 'diskInodes',
        header: 'Inodes used',
        accessorFn: (r: NodeAllocation) => r.disk?.inodesUsedPct ?? -1,
        Cell: ({ row }: Cell) => formatPercent(row.original.disk?.inodesUsedPct ?? null),
      },
    ],
    [fitCounts, theme, storageNote]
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
        rowsPerPage={LONG_LIST_ROWS}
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
            limits: false,
            ephemeralAllocatable: false,
            ephemeralUsage: false,
            diskInodes: false,
          },
        }}
        emptyMessage="No nodes match the filters"
      />
    </>
  );
}

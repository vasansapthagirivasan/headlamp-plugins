/**
 * Building blocks of the Overview page: resource summary cards, status pills, the "Needs
 * attention" list, the cluster capacity table and the group-by panel. Figures come from the
 * model; nothing here computes a number the model did not.
 */
import { Icon } from '@iconify/react';
import {
  alpha,
  Box,
  Button,
  Chip,
  Divider,
  ListSubheader,
  MenuItem,
  Paper,
  TextField,
  Typography,
  useTheme,
} from '@mui/material';
import React, { useMemo } from 'react';
import { ClusterSummary, NodeAllocation } from '../model/aggregate';
import { AttentionItem } from '../model/attention';
import { BottleneckKind } from '../model/bottleneck';
import {
  DimensionInfo,
  GROUP_LABEL,
  GROUP_SOURCE,
  GroupBy,
  groupLabel,
  GroupRow,
  labelGroup,
  UNLABELLED,
} from '../model/capacity';
import { formatBytes, formatCpu, formatMemory, formatPercent, percent } from '../model/quantity';
import { AllocationBar, FsBar } from './AllocationBar';
import { RESOURCE_HUE, ResourceKind } from './palette';

const SEMIBOLD = 600;
const BOLD = 700;
const KPI_SIZE = 26;
const ICON_BOX = 32;
const ICON = 18;
const CARD_RADIUS = 2;
const BAR_HEIGHT = 12;
const MINI_BAR = 8;
const TINT = 0.16;
const NUMERIC = { fontVariantNumeric: 'tabular-nums' } as const;
const LABEL_SPACING = 0.5;
const CARD_PAD = 2;
const KPI_LINE = 1.1;
const FULL_PCT = 100;
const CELL_PY = 0.9;
const TABLE_MIN = 640;
const HEAD_FONT = 12;
const CELL_FONT = 13;
const PICKER_MIN = 220;
const MENU_MAX = 480;
const GROUP_PAD = 1.5;
const GROUP_RADIUS = 1.5;
const GROUP_BG = 0.02;
const BANNER_BG = 0.08;
const BANNER_BORDER = 0.3;

/** Rounded icon chip in a resource hue (or a status colour). */
export function HueIcon({ icon, color }: { icon: string; color: string }) {
  return (
    <Box
      width={ICON_BOX}
      height={ICON_BOX}
      flex="none"
      borderRadius={1.5}
      display="flex"
      alignItems="center"
      justifyContent="center"
      bgcolor={alpha(color, TINT)}
      color={color}
    >
      <Icon icon={icon} width={ICON} />
    </Box>
  );
}

export const RESOURCE_ICON: Record<ResourceKind | 'net', string> = {
  cpu: 'mdi:cpu-64-bit',
  memory: 'mdi:memory',
  ephemeral: 'mdi:folder-clock-outline',
  disk: 'mdi:harddisk',
  net: 'mdi:lan',
};

function CardLabel({ children }: { children: React.ReactNode }) {
  return (
    <Typography
      variant="caption"
      color="text.secondary"
      sx={{ textTransform: 'uppercase', letterSpacing: LABEL_SPACING, fontWeight: SEMIBOLD }}
    >
      {children}
    </Typography>
  );
}

function FootRow({ items }: { items: Array<React.ReactNode> }) {
  return (
    <Box display="flex" justifyContent="space-between" flexWrap="wrap" columnGap={1.5} mt={1}>
      {items.map((x, i) => (
        <Typography key={i} variant="caption" color="text.secondary" sx={NUMERIC}>
          {x}
        </Typography>
      ))}
    </Box>
  );
}

export interface ResourceFigures {
  capacity: number;
  allocatable: number;
  requests: number;
  limits: number;
  /** null = not measured (no metrics / kubelet stats). */
  usage: number | null;
  usagePct: number | null;
  /** Note for partial coverage, e.g. "2 of 3 nodes". */
  coverage?: string;
}

/** CPU / memory / ephemeral card: request share as the headline, then used, limits and free. */
export function ResourceCard(props: {
  resource: Exclude<ResourceKind, 'disk'>;
  label: string;
  f: ResourceFigures;
  format: (n: number) => string;
  usageSource: string;
}) {
  const { f, format } = props;
  const hue = RESOURCE_HUE[props.resource];
  const reqPct = percent(f.requests, f.allocatable);
  const limPct = percent(f.limits, f.allocatable);
  const theme = useTheme();
  return (
    <Paper variant="outlined" sx={{ p: CARD_PAD, borderRadius: CARD_RADIUS, height: '100%' }}>
      <Box display="flex" alignItems="center" gap={1.25}>
        <HueIcon icon={RESOURCE_ICON[props.resource]} color={hue} />
        <Box>
          <CardLabel>{props.label}</CardLabel>
          <Typography
            sx={{ fontSize: KPI_SIZE, fontWeight: BOLD, lineHeight: KPI_LINE, ...NUMERIC }}
          >
            {formatPercent(reqPct)}
          </Typography>
        </Box>
      </Box>
      <Typography variant="caption" color="text.secondary" component="div" mt={0.75} mb={1}>
        requested · {format(f.requests)} of <b>{format(f.allocatable)}</b> allocatable · capacity{' '}
        {format(f.capacity)}
      </Typography>
      <AllocationBar
        resource={props.resource}
        track={f.allocatable || null}
        request={f.requests}
        usage={f.usage}
        limit={f.limits}
        format={format}
        height={BAR_HEIGHT}
      />
      <FootRow
        items={[
          f.usagePct === null ? (
            `used: not measured (${props.usageSource})`
          ) : (
            <>
              used{' '}
              <Box component="b" color={hue}>
                {f.usage === null ? '' : format(f.usage)}
              </Box>{' '}
              · {formatPercent(f.usagePct)}
              {f.coverage ? ` · ${f.coverage}` : ''}
            </>
          ),
          <Box
            key="lim"
            component="span"
            color={(limPct ?? 0) > FULL_PCT ? theme.palette.warning.main : undefined}
          >
            limits {formatPercent(limPct)}
          </Box>,
          `free ${format(Math.max(0, f.allocatable - f.requests))}`,
        ]}
      />
    </Paper>
  );
}

/** Node disk card: filesystems as the kubelet reports them, no requests or limits. */
export function DiskCard({ s, note }: { s: ClusterSummary; note: string | null }) {
  return (
    <Paper variant="outlined" sx={{ p: CARD_PAD, borderRadius: CARD_RADIUS, height: '100%' }}>
      <Box display="flex" alignItems="center" gap={1.25}>
        <HueIcon icon={RESOURCE_ICON.disk} color={RESOURCE_HUE.disk} />
        <Box>
          <CardLabel>Node disk</CardLabel>
          <Typography
            sx={{ fontSize: KPI_SIZE, fontWeight: BOLD, lineHeight: KPI_LINE, ...NUMERIC }}
          >
            {formatPercent(s.diskUsedPct)}
          </Typography>
        </Box>
      </Box>
      <Typography variant="caption" color="text.secondary" component="div" mt={0.75} mb={1}>
        {s.diskCapacity === null ? (
          <>
            not measured
            {note && (
              <Box component="span" display="block">
                {note}
              </Box>
            )}
          </>
        ) : (
          <>
            used · {formatBytes(s.diskUsed)} of <b>{formatBytes(s.diskCapacity)}</b> filesystems ·{' '}
            {formatBytes(s.diskAvailable)} free
          </>
        )}
      </Typography>
      <FsBar
        usedPct={s.diskUsedPct}
        height={BAR_HEIGHT}
        label="Root filesystems of the nodes that report kubelet stats"
      />
      <FootRow
        items={[
          s.diskMaxNode ? (
            <>
              fullest <b>{s.diskMaxNode}</b> {formatPercent(s.diskMaxPct)}
            </>
          ) : (
            'no node reports disk stats'
          ),
          `${s.diskNodes} of ${s.totalNodes} nodes report`,
        ]}
      />
    </Paper>
  );
}

/** Ready / NotReady / cordoned / Pending chips for the page header. */
export function StatusPills({ s }: { s: ClusterSummary }) {
  const notReady = s.totalNodes - s.readyNodes;
  const pills: Array<[string, 'success' | 'error' | 'warning', boolean]> = [
    [`${s.readyNodes} Ready`, 'success', true],
    [`${notReady} NotReady`, 'error', notReady > 0],
    [`${s.cordonedNodes} cordoned`, 'warning', s.cordonedNodes > 0],
    [`${s.pendingPods} Pending`, 'warning', s.pendingPods > 0],
  ];
  return (
    <>
      {pills
        .filter(([, , show]) => show)
        .map(([label, color]) => (
          <Chip
            key={label}
            size="small"
            variant="outlined"
            color={color}
            label={label}
            icon={<Icon icon="mdi:circle" width={8} />}
          />
        ))}
    </>
  );
}

const ATTENTION_ICON: Record<AttentionItem['kind'], string> = {
  cpu: RESOURCE_ICON.cpu,
  memory: RESOURCE_ICON.memory,
  ephemeral: RESOURCE_ICON.ephemeral,
  pods: 'mdi:cube-outline',
  ips: RESOURCE_ICON.net,
  disk: RESOURCE_ICON.disk,
  node: 'mdi:server-off',
  pending: 'mdi:clock-alert-outline',
  network: RESOURCE_ICON.net,
};

const ACTION_LABEL: Record<AttentionItem['action']['type'], string> = {
  nodes: 'Show nodes',
  node: 'Open node',
  route: 'Open',
};

/** Ranked list; each item restates figures shown elsewhere and links to them. */
export function AttentionList(props: {
  items: AttentionItem[];
  onAction: (a: AttentionItem['action']) => void;
}) {
  const theme = useTheme();
  const toneColor: Record<AttentionItem['tone'], string> = {
    critical: theme.palette.error.main,
    warning: theme.palette.warning.main,
    info: theme.palette.info.main,
  };
  const count = (t: AttentionItem['tone']) => props.items.filter(i => i.tone === t).length;
  return (
    <Paper variant="outlined" sx={{ p: CARD_PAD, borderRadius: CARD_RADIUS, height: '100%' }}>
      <Box display="flex" alignItems="center" gap={1} flexWrap="wrap" mb={0.5}>
        <Icon icon="mdi:alert-outline" width={ICON} />
        <Typography variant="subtitle1" sx={{ fontWeight: SEMIBOLD }}>
          Needs attention
        </Typography>
        {count('critical') > 0 && (
          <Chip
            size="small"
            color="error"
            variant="outlined"
            label={`${count('critical')} critical`}
          />
        )}
        {count('warning') > 0 && (
          <Chip
            size="small"
            color="warning"
            variant="outlined"
            label={`${count('warning')} warning`}
          />
        )}
      </Box>
      {props.items.length === 0 ? (
        <Box display="flex" alignItems="center" gap={1} py={2} color="success.main">
          <Icon icon="mdi:check-circle-outline" width={20} />
          <Typography variant="body2">
            Nothing needs attention: no pressure, full nodes, Pending Pods or risky overcommit.
          </Typography>
        </Box>
      ) : (
        props.items.map(item => (
          <Box
            key={`${item.kind}-${item.title}`}
            display="flex"
            gap={1.25}
            py={1.1}
            borderBottom={`1px solid ${theme.palette.divider}`}
            alignItems="flex-start"
          >
            <HueIcon icon={ATTENTION_ICON[item.kind]} color={toneColor[item.tone]} />
            <Box flex={1} minWidth={0}>
              <Typography variant="body2" sx={{ fontWeight: SEMIBOLD }}>
                {item.title}
              </Typography>
              <Typography variant="caption" color="text.secondary" component="div">
                {item.detail}
              </Typography>
            </Box>
            <Button
              size="small"
              sx={{ whiteSpace: 'nowrap', minWidth: 0, textTransform: 'none' }}
              onClick={() => props.onAction(item.action)}
              endIcon={<Icon icon="mdi:arrow-right" width={14} />}
            >
              {ACTION_LABEL[item.action.type]}
            </Button>
          </Box>
        ))
      )}
      <Typography variant="caption" color="text.secondary" component="div" mt={1}>
        Ranked by impact on scheduling. Each item opens the matching view.
      </Typography>
    </Paper>
  );
}

const RES_ROWS: Array<{
  key: ResourceKind | 'net';
  label: string;
  cap: (s: ClusterSummary) => string;
  alloc: (s: ClusterSummary) => string;
  reserved: (s: ClusterSummary) => string;
  req: (s: ClusterSummary) => string;
  used: (s: ClusterSummary) => string;
  lim: (s: ClusterSummary) => string;
}> = [
  {
    key: 'cpu',
    label: 'CPU',
    cap: s => formatCpu(s.cpuCapacity),
    alloc: s => formatCpu(s.cpuAllocatable),
    reserved: s => formatCpu(Math.max(0, s.cpuCapacity - s.cpuAllocatable)),
    req: s => `${formatCpu(s.cpuRequests)} · ${formatPercent(s.cpuRequestPct)}`,
    used: s =>
      s.cpuUsage === null
        ? 'not measured'
        : `${formatCpu(s.cpuUsage)} · ${formatPercent(s.cpuUsagePct)}`,
    lim: s =>
      `${formatCpu(s.cpuLimits)} · ${formatPercent(percent(s.cpuLimits, s.cpuAllocatable))}`,
  },
  {
    key: 'memory',
    label: 'Memory',
    cap: s => formatMemory(s.memoryCapacity),
    alloc: s => formatMemory(s.memoryAllocatable),
    reserved: s => formatMemory(Math.max(0, s.memoryCapacity - s.memoryAllocatable)),
    req: s => `${formatMemory(s.memoryRequests)} · ${formatPercent(s.memoryRequestPct)}`,
    used: s =>
      s.memoryUsage === null
        ? 'not measured'
        : `${formatMemory(s.memoryUsage)} · ${formatPercent(s.memoryUsagePct)}`,
    lim: s =>
      `${formatMemory(s.memoryLimits)} · ${formatPercent(
        percent(s.memoryLimits, s.memoryAllocatable)
      )}`,
  },
  {
    key: 'ephemeral',
    label: 'Ephemeral storage',
    cap: s => formatBytes(s.ephemeralCapacity),
    alloc: s => formatBytes(s.ephemeralAllocatable),
    reserved: s => formatBytes(Math.max(0, s.ephemeralCapacity - s.ephemeralAllocatable)),
    req: s => `${formatBytes(s.ephemeralRequests)} · ${formatPercent(s.ephemeralRequestPct)}`,
    used: s =>
      s.ephemeralUsage === null
        ? 'not measured'
        : `${formatBytes(s.ephemeralUsage)} · ${formatPercent(s.ephemeralUsagePct)}`,
    lim: s => `${formatBytes(s.ephemeralLimits)} · ${formatPercent(s.ephemeralLimitPct)}`,
  },
  {
    key: 'disk',
    label: 'Node disk',
    cap: s => (s.diskCapacity === null ? 'not measured' : formatBytes(s.diskCapacity)),
    alloc: () => '—',
    reserved: () => '—',
    req: () => '—',
    used: s =>
      s.diskUsed === null
        ? 'not measured'
        : `${formatBytes(s.diskUsed)} · ${formatPercent(s.diskUsedPct)}`,
    lim: () => '—',
  },
  {
    key: 'net',
    label: 'Pods / Pod IPs',
    cap: s => `${s.podCapacity.toLocaleString('en-US')} slots`,
    alloc: s =>
      s.ipCapacity === null ? 'IP pool not visible' : `${s.ipCapacity.toLocaleString('en-US')} IPs`,
    reserved: () => '—',
    req: s => `${s.podCount.toLocaleString('en-US')} Pods · ${formatPercent(s.podSlotsPct)}`,
    used: s =>
      s.ipCapacity === null
        ? '—'
        : `${s.ipUsed.toLocaleString('en-US')} IPs · ${formatPercent(
            percent(s.ipUsed, s.ipCapacity)
          )}`,
    lim: () => '—',
  },
];

const HEAD = ['Resource', 'Capacity', 'Allocatable', 'Reserved', 'Requested', 'Used', 'Limits'];

/** Capacity / allocatable / reserved / requested / used / limits per resource, in units. */
export function ClusterCapacityTable({ s }: { s: ClusterSummary }) {
  const theme = useTheme();
  const cell = { px: 1, py: CELL_PY, borderBottom: `1px solid ${theme.palette.divider}` } as const;
  return (
    <Box sx={{ overflowX: 'auto' }}>
      <Box
        component="table"
        sx={{ width: '100%', borderCollapse: 'collapse', minWidth: TABLE_MIN, ...NUMERIC }}
      >
        <thead>
          <tr>
            {HEAD.map(h => (
              <Box
                component="th"
                key={h}
                sx={{
                  ...cell,
                  textAlign: 'left',
                  color: 'text.secondary',
                  fontWeight: SEMIBOLD,
                  fontSize: HEAD_FONT,
                }}
              >
                {h}
              </Box>
            ))}
          </tr>
        </thead>
        <tbody>
          {RES_ROWS.map(r => (
            <tr key={r.key}>
              <Box component="td" sx={{ ...cell, whiteSpace: 'nowrap' }}>
                <Box
                  component="span"
                  display="inline-block"
                  width={9}
                  height={9}
                  borderRadius={0.5}
                  mr={1}
                  bgcolor={r.key === 'net' ? theme.palette.text.secondary : RESOURCE_HUE[r.key]}
                />
                <b>{r.label}</b>
              </Box>
              {[r.cap, r.alloc, r.reserved, r.req, r.used, r.lim].map((f, i) => (
                <Box component="td" key={i} sx={{ ...cell, fontSize: CELL_FONT }}>
                  {f(s)}
                </Box>
              ))}
            </tr>
          ))}
        </tbody>
      </Box>
      <Typography variant="caption" color="text.secondary" component="div" mt={1}>
        Reserved = capacity − allocatable (system and kubelet reservations, eviction threshold).
        Disk and Pod IPs have no requests or limits.
      </Typography>
    </Box>
  );
}

const STATE_TEXT: Record<DimensionInfo['state'], string> = {
  useful: 'useful',
  'single-value': 'skipped',
  'low-coverage': 'skipped',
  absent: 'not present',
};

function dimensionNote(d: DimensionInfo): string {
  if (d.state === 'absent') return 'no node carries it';
  if (d.state === 'single-value') return 'one value on every node';
  if (d.state === 'low-coverage') return `${Math.round(d.coverage * FULL_PCT)}% of nodes carry it`;
  return `${d.values} groups`;
}

const AUTO = 'auto';

/** Group-by picker: auto (with its reason), every fixed dimension with its state, then labels. */
export function GroupPicker(props: {
  value: GroupBy | null;
  autoBy: GroupBy;
  dimensions: DimensionInfo[];
  labelKeys: string[];
  onChange: (by: GroupBy | null) => void;
}) {
  return (
    <TextField
      select
      size="small"
      label="Group by"
      value={props.value ?? AUTO}
      onChange={e => props.onChange(e.target.value === AUTO ? null : (e.target.value as GroupBy))}
      sx={{ minWidth: PICKER_MIN }}
      SelectProps={{ MenuProps: { PaperProps: { sx: { maxHeight: MENU_MAX } } } }}
    >
      <MenuItem value={AUTO}>Auto · {groupLabel(props.autoBy).toLowerCase()}</MenuItem>
      <ListSubheader>Dimensions</ListSubheader>
      {props.dimensions.map(d => (
        <MenuItem key={d.by} value={d.by} disabled={d.state === 'absent'}>
          <Box display="flex" width="100%" gap={2} justifyContent="space-between">
            <Box>
              <Typography variant="body2">{GROUP_LABEL[d.by]}</Typography>
              <Typography variant="caption" color="text.secondary">
                {GROUP_SOURCE[d.by]}
              </Typography>
            </Box>
            <Box textAlign="right">
              <Typography variant="caption" component="div">
                {STATE_TEXT[d.state]}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {dimensionNote(d)}
              </Typography>
            </Box>
          </Box>
        </MenuItem>
      ))}
      {props.labelKeys.length > 0 && <ListSubheader>Node labels</ListSubheader>}
      {props.labelKeys.map(k => (
        <MenuItem key={k} value={labelGroup(k)}>
          <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>
            {k}
          </Typography>
        </MenuItem>
      ))}
    </TextField>
  );
}

const GROUP_RESOURCES: Array<{
  key: Exclude<ResourceKind, 'disk'>;
  label: string;
  alloc: (g: GroupRow) => number;
  req: (g: GroupRow) => number;
  used: (g: GroupRow) => number | null;
  pct: (g: GroupRow) => number | null;
  format: (n: number) => string;
}> = [
  {
    key: 'cpu',
    label: 'CPU',
    alloc: g => g.cpuAllocatable,
    req: g => g.cpuRequests,
    used: g => g.cpuUsage,
    pct: g => g.cpuRequestPct,
    format: formatCpu,
  },
  {
    key: 'memory',
    label: 'Memory',
    alloc: g => g.memoryAllocatable,
    req: g => g.memoryRequests,
    used: g => g.memoryUsage,
    pct: g => g.memoryRequestPct,
    format: formatMemory,
  },
  {
    key: 'ephemeral',
    label: 'Ephemeral',
    alloc: g => g.ephemeralAllocatable,
    req: g => g.ephemeralRequests,
    used: g => g.ephemeralUsage,
    pct: g => g.ephemeralRequestPct,
    format: formatBytes,
  },
];

const FILLS_FIRST_PCT = 85;
const maxShare = (g: GroupRow) =>
  Math.max(g.cpuRequestPct ?? 0, g.memoryRequestPct ?? 0, g.ephemeralRequestPct ?? 0);

/** One card per group with requested / allocatable for CPU, memory and ephemeral storage. */
export function GroupCards({ groups }: { groups: GroupRow[] }) {
  const theme = useTheme();
  const hottest = useMemo(
    () =>
      groups.length > 1
        ? groups.reduce((best, g) => (maxShare(g) > maxShare(best) ? g : best))
        : null,
    [groups]
  );
  return (
    <Box display="grid" gap={1.5} gridTemplateColumns="repeat(auto-fill, minmax(260px, 1fr))">
      {groups.map(g => {
        const unlabelled = g.key === UNLABELLED;
        return (
          <Paper
            key={g.key}
            variant="outlined"
            sx={{
              p: GROUP_PAD,
              borderRadius: GROUP_RADIUS,
              borderStyle: unlabelled ? 'dashed' : 'solid',
              bgcolor: alpha(theme.palette.text.primary, GROUP_BG),
            }}
          >
            <Box display="flex" justifyContent="space-between" gap={1} alignItems="center">
              <Box display="flex" alignItems="center" gap={0.75} minWidth={0}>
                <Typography variant="body2" sx={{ fontWeight: BOLD }} noWrap title={g.key}>
                  {g.key}
                </Typography>
                {hottest === g && maxShare(g) >= FILLS_FIRST_PCT && (
                  <Chip size="small" color="warning" variant="outlined" label="fills first" />
                )}
              </Box>
              <Typography variant="caption" color="text.secondary" noWrap>
                {g.nodes} node{g.nodes === 1 ? '' : 's'} · {g.pods} Pods
              </Typography>
            </Box>
            {unlabelled && (
              <Typography variant="caption" color="text.secondary" component="div" noWrap>
                {g.sample.join(', ')}
                {g.nodes > g.sample.length ? ` +${g.nodes - g.sample.length}` : ''}
              </Typography>
            )}
            {GROUP_RESOURCES.map(r => {
              const pct = r.pct(g);
              return (
                <Box key={r.key} mt={0.9}>
                  <Box display="flex" justifyContent="space-between" gap={1}>
                    <Typography variant="caption" color={RESOURCE_HUE[r.key]}>
                      {r.label}
                    </Typography>
                    <Typography variant="caption" color="text.secondary" sx={NUMERIC} noWrap>
                      {r.format(r.req(g))} / {r.format(r.alloc(g))} ·{' '}
                      <Box
                        component="b"
                        color={(pct ?? 0) >= FILLS_FIRST_PCT ? 'warning.main' : 'text.primary'}
                      >
                        {formatPercent(pct)}
                      </Box>
                    </Typography>
                  </Box>
                  <AllocationBar
                    resource={r.key}
                    track={r.alloc(g) || null}
                    request={r.req(g)}
                    usage={r.used(g)}
                    format={r.format}
                    height={MINI_BAR}
                  />
                </Box>
              );
            })}
          </Paper>
        );
      })}
    </Box>
  );
}

/** Explains the current grouping in one line (auto reason, or the user's choice). */
export function GroupBanner(props: { text: React.ReactNode; onReset?: () => void }) {
  const theme = useTheme();
  return (
    <Box
      display="flex"
      alignItems="center"
      gap={1}
      px={1.5}
      py={0.9}
      my={1.5}
      borderRadius={1}
      bgcolor={alpha(theme.palette.success.main, BANNER_BG)}
      border={`1px solid ${alpha(theme.palette.success.main, BANNER_BORDER)}`}
    >
      <Icon icon="mdi:auto-fix" width={16} />
      <Typography variant="body2" flex={1}>
        {props.text}
      </Typography>
      {props.onReset && (
        <Button size="small" onClick={props.onReset} sx={{ textTransform: 'none' }}>
          Back to auto
        </Button>
      )}
    </Box>
  );
}

export const groupBySummary = (nodes: NodeAllocation[], groups: GroupRow[]): string =>
  `${groups.length} group${groups.length === 1 ? '' : 's'} · ${nodes.length} nodes`;

export const BOTTLENECK_COLOR = (kind: BottleneckKind, fallback: string): string =>
  kind === 'pods' || kind === 'ips' ? fallback : RESOURCE_HUE[kind];

export { Divider };

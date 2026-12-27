/**
 * Node page building blocks: the verdict banner, one card per resource (with capacity,
 * allocatable and reserved), "what is using this node", and the side panels (conditions,
 * ephemeral consumers, scheduling, network). Values come from the model; N/A is never 0.
 */
import { alpha, Box, Chip, Paper, Theme, Tooltip, Typography, useTheme } from '@mui/material';
import React, { useMemo, useState } from 'react';
import { PodRow } from '../model/adapters';
import { NodeAllocation } from '../model/aggregate';
import { Verdict } from '../model/attention';
import { CompositionResource, nodeComposition } from '../model/composition';
import { EphemeralRow, IMMINENT_PCT, LimitsVsDisk, NEAR_LIMIT_PCT } from '../model/ephemeralRisk';
import { AgentState, HostPort } from '../model/network';
import { formatBytes, formatCpu, formatMemory, formatPercent, percent } from '../model/quantity';
import { NetRate } from '../model/storage';
import { AllocationBar, FsBar } from './AllocationBar';
import { HueIcon, RESOURCE_ICON } from './overview';
import { RESOURCE_HUE } from './palette';
import { Panel } from './ui';

const SEMIBOLD = 600;
const BOLD = 700;
const KPI = 24;
const KPI_LINE = 1.1;
const BAR = 12;
const SMALL_BAR = 8;
const BANNER_TINT = 0.1;
const BORDER_TINT = 0.45;
const PCT = 100;
const COMPOSITION_TOP = 6;
const COMPOSITION_HEIGHT = 22;
const SEGMENT_GAP = 2;
const CONSUMERS = 5;
const PORTS_SHOWN = 8;
const MB = 1e6;
/** Pods writing less than this are not listed as consumers (a few KiB of logs is noise). */
const MIN_CONSUMER_BYTES = 1024 ** 2;
const NUMERIC = { fontVariantNumeric: 'tabular-nums' } as const;
const LETTER = 0.5;
const LABEL = { textTransform: 'uppercase', letterSpacing: LETTER, fontWeight: SEMIBOLD } as const;
const CARD_PAD = 2;
const CARD_RADIUS = 2;
const CHIP_TINT = 0.25;
const PCT_COL = 40;
const SINCE_COL = 56;

/** Shades of one hue for the composition bar: same resource, different workloads. */
const SHADE_STEP = 0.15;
const SHADES = Array.from({ length: COMPOSITION_TOP }, (_, i) => 1 - i * SHADE_STEP);
const OTHERS_ALPHA = 0.18;
const TRACK_ALPHA = 0.09;

export function VerdictBanner({ v }: { v: Verdict }) {
  const theme = useTheme();
  const tone: Record<Verdict['tone'], string> = {
    critical: theme.palette.error.main,
    warning: theme.palette.warning.main,
    info: theme.palette.info.main,
    ok: theme.palette.success.main,
  };
  const color =
    v.resource && v.resource !== 'pods' && v.resource !== 'ips'
      ? RESOURCE_HUE[v.resource]
      : tone[v.tone];
  const icon =
    v.resource && v.resource !== 'pods' && v.resource !== 'ips'
      ? RESOURCE_ICON[v.resource]
      : 'mdi:information-outline';
  return (
    <Paper
      variant="outlined"
      sx={{
        p: CARD_PAD,
        mb: CARD_PAD,
        borderRadius: CARD_RADIUS,
        display: 'flex',
        gap: CARD_PAD,
        alignItems: 'center',
        borderColor: alpha(tone[v.tone], BORDER_TINT),
        background: `linear-gradient(90deg, ${alpha(color, BANNER_TINT)}, transparent 70%)`,
      }}
    >
      <HueIcon icon={icon} color={color} />
      <Box flex={1} minWidth={0}>
        <Typography variant="subtitle1" sx={{ fontWeight: BOLD }}>
          {v.title}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {v.detail}
        </Typography>
      </Box>
    </Paper>
  );
}

function Stat({ label, value, color }: { label: string; value: React.ReactNode; color?: string }) {
  return (
    <Box minWidth={0}>
      <Typography variant="caption" color="text.secondary" component="div" noWrap>
        {label}
      </Typography>
      <Typography
        variant="body2"
        sx={{ fontWeight: SEMIBOLD, overflowWrap: 'anywhere', ...NUMERIC }}
        color={color}
      >
        {value}
      </Typography>
    </Box>
  );
}

function StatRow({ items, divider }: { items: React.ReactNode[]; divider?: boolean }) {
  const theme = useTheme();
  return (
    <Box
      display="grid"
      gridTemplateColumns="repeat(3, minmax(0, 1fr))"
      gap={1}
      mt={1.25}
      pt={divider ? 1 : 0}
      borderTop={divider ? `1px solid ${theme.palette.divider}` : undefined}
    >
      {items}
    </Box>
  );
}

function CardHead(props: { icon: string; color: string; label: string; big: string; sub: string }) {
  return (
    <>
      <Box display="flex" alignItems="center" gap={1.25}>
        <HueIcon icon={props.icon} color={props.color} />
        <Box>
          <Typography variant="caption" color="text.secondary" sx={LABEL}>
            {props.label}
          </Typography>
          <Typography sx={{ fontSize: KPI, fontWeight: BOLD, lineHeight: KPI_LINE, ...NUMERIC }}>
            {props.big}
          </Typography>
        </Box>
      </Box>
      <Typography variant="caption" color="text.secondary" component="div" mt={0.75} mb={1}>
        {props.sub}
      </Typography>
    </>
  );
}

interface Figures {
  capacity: number | null;
  allocatable: number | null;
  requests: number;
  limits: number;
  usage: number | null;
}

const KIND_FORMAT: Record<'cpu' | 'memory' | 'ephemeral', (n: number | null) => string> = {
  cpu: formatCpu,
  memory: formatMemory,
  ephemeral: formatBytes,
};

/** CPU / memory / ephemeral: requested, used, limits, free, then capacity / allocatable / reserved. */
export function NodeResourceCard(props: {
  kind: 'cpu' | 'memory' | 'ephemeral';
  label: string;
  f: Figures;
  usageNote: string;
  open: boolean;
}) {
  const { f } = props;
  const fmt = KIND_FORMAT[props.kind];
  const reqPct = percent(f.requests, f.allocatable);
  const limPct = percent(f.limits, f.allocatable);
  const usePct = percent(f.usage, f.allocatable);
  const free = f.allocatable === null ? null : Math.max(0, f.allocatable - f.requests);
  const reserved =
    f.capacity === null || f.allocatable === null ? null : Math.max(0, f.capacity - f.allocatable);
  const theme = useTheme();
  return (
    <Paper variant="outlined" sx={{ p: CARD_PAD, borderRadius: CARD_RADIUS, height: '100%' }}>
      <CardHead
        icon={RESOURCE_ICON[props.kind]}
        color={RESOURCE_HUE[props.kind]}
        label={props.label}
        big={formatPercent(reqPct)}
        sub={`requested · ${fmt(f.requests)} of ${fmt(f.allocatable)} allocatable`}
      />
      <AllocationBar
        resource={props.kind}
        track={f.allocatable}
        request={f.requests}
        usage={f.usage}
        limit={f.limits}
        format={n => fmt(n)}
        height={BAR}
      />
      <StatRow
        items={[
          <Stat
            key="u"
            label="Used"
            value={
              f.usage === null ? props.usageNote : `${fmt(f.usage)} · ${formatPercent(usePct)}`
            }
            color={f.usage === null ? theme.palette.text.secondary : undefined}
          />,
          <Stat
            key="l"
            label="Limits"
            value={f.limits > 0 ? `${fmt(f.limits)} · ${formatPercent(limPct)}` : 'none set'}
            color={(limPct ?? 0) > PCT ? theme.palette.warning.main : undefined}
          />,
          <Stat key="f" label={props.open ? 'Free' : 'Free (closed)'} value={fmt(free)} />,
        ]}
      />
      <StatRow
        divider
        items={[
          <Stat key="c" label="Capacity" value={fmt(f.capacity)} />,
          <Stat key="a" label="Allocatable" value={fmt(f.allocatable)} />,
          <Stat key="r" label="Reserved" value={fmt(reserved)} />,
        ]}
      />
    </Paper>
  );
}

function imagesText(n: NodeAllocation): string {
  if (n.imageFs) return `own disk · ${formatPercent(n.imageFs.usedPct)}`;
  return n.disk ? 'shared' : 'N/A';
}

export function NodeDiskCard({ n, note }: { n: NodeAllocation; note: string | null }) {
  const d = n.disk;
  return (
    <Paper variant="outlined" sx={{ p: CARD_PAD, borderRadius: CARD_RADIUS, height: '100%' }}>
      <CardHead
        icon={RESOURCE_ICON.disk}
        color={RESOURCE_HUE.disk}
        label="Node disk"
        big={formatPercent(d?.usedPct ?? null)}
        sub={
          d
            ? `used · ${formatBytes(d.usedBytes)} of ${formatBytes(d.capacityBytes)}`
            : `not measured${note ? ` (${note})` : ''}`
        }
      />
      <FsBar usedPct={d?.usedPct ?? null} height={BAR} label="Root filesystem used of capacity" />
      <StatRow
        items={[
          <Stat key="a" label="Available" value={formatBytes(d?.availableBytes ?? null)} />,
          <Stat key="i" label="Inodes used" value={formatPercent(d?.inodesUsedPct ?? null)} />,
          <Stat key="img" label="Images" value={imagesText(n)} />,
        ]}
      />
      <StatRow
        divider
        items={[
          <Stat key="c" label="Filesystem" value={formatBytes(d?.capacityBytes ?? null)} />,
          <Stat key="e" label="Holds" value="Pod data, images" />,
          <Stat key="s" label="Source" value="kubelet statfs" />,
        ]}
      />
    </Paper>
  );
}

const rateText = (r: NetRate | null): string =>
  r === null
    ? 'next round'
    : `${(r.rxBytesPerSec / MB).toFixed(1)} / ${(r.txBytesPerSec / MB).toFixed(1)} MB/s`;

const agentText = (a: AgentState | null): string => {
  if (!a) return 'not found';
  return a.ready ? 'Ready' : 'not Ready';
};

const agentColor = (a: AgentState | null, theme: Theme): string => {
  if (!a) return theme.palette.text.secondary;
  return a.ready ? theme.palette.success.main : theme.palette.error.main;
};

export function NodeNetworkCard(props: {
  n: NodeAllocation;
  rate: NetRate | null;
  agent: AgentState | null;
  statsAvailable: boolean;
}) {
  const { n } = props;
  const theme = useTheme();
  const visible = n.ipCapacity !== null;
  return (
    <Paper variant="outlined" sx={{ p: CARD_PAD, borderRadius: CARD_RADIUS, height: '100%' }}>
      <CardHead
        icon={RESOURCE_ICON.net}
        color={theme.palette.text.secondary}
        label="Pod IPs"
        big={visible ? formatPercent(n.ipPct) : 'N/A'}
        sub={
          visible
            ? `${n.ipUsed} of ${n.ipCapacity} in ${n.podCIDRs.join(', ')}`
            : 'IP pool not visible: no podCIDR (the network plugin assigns IPs)'
        }
      />
      <FsBarNeutral pct={visible ? n.ipPct : null} />
      <StatRow
        items={[
          <Stat
            key="f"
            label="Free IPs"
            value={visible ? Math.max(0, (n.ipCapacity ?? 0) - n.ipUsed) : 'N/A'}
          />,
          <Stat
            key="r"
            label="Rx / Tx"
            value={props.statsAvailable ? rateText(props.rate) : 'not measured'}
          />,
          <Tooltip
            key="a"
            title={
              props.agent
                ? `${props.agent.name} Pod ${props.agent.pod} · ${props.agent.restarts} restarts`
                : 'No known network-plugin DaemonSet Pod on this node: the plugin may be built into the distribution (k3s, some managed services) or use a name this view does not know.'
            }
          >
            <Box>
              <Stat
                label="Network agent"
                value={agentText(props.agent)}
                color={agentColor(props.agent, theme)}
              />
            </Box>
          </Tooltip>,
        ]}
      />
      <StatRow
        divider
        items={[
          <Stat key="p" label="Pod slots" value={`${n.podCount} / ${n.podCapacity ?? '?'}`} />,
          <Stat key="m" label="Slots used" value={formatPercent(n.podSlotsPct)} />,
          <Stat key="h" label="IP range" value={n.podCIDRs.join(', ') || 'none'} />,
        ]}
      />
    </Paper>
  );
}

function FsBarNeutral({ pct }: { pct: number | null }) {
  const theme = useTheme();
  const width = pct === null ? 0 : Math.min(PCT, Math.max(0, pct));
  return (
    <Box
      height={BAR}
      borderRadius={1}
      overflow="hidden"
      bgcolor={alpha(theme.palette.text.primary, TRACK_ALPHA)}
    >
      <Box height="100%" width={`${width}%`} bgcolor={theme.palette.text.secondary} />
    </Box>
  );
}

const COMPOSITION_FORMAT: Record<CompositionResource, (n: number) => string> = {
  cpu: formatCpu,
  memory: formatMemory,
  ephemeral: formatBytes,
};
const COMPOSITION_LABEL: Record<CompositionResource, string> = {
  cpu: 'CPU',
  memory: 'Memory',
  ephemeral: 'Ephemeral',
};

/** Requests on this node by workload, as shares of allocatable, with a resource toggle. */
export function CompositionPanel({ n, pods }: { n: NodeAllocation; pods: PodRow[] }) {
  const theme = useTheme();
  const [resource, setResource] = useState<CompositionResource>('memory');
  const slices = useMemo(() => nodeComposition(pods, resource, COMPOSITION_TOP), [pods, resource]);
  const alloc: Record<CompositionResource, number | null> = {
    cpu: n.cpuAllocatable,
    memory: n.memoryAllocatable,
    ephemeral: n.ephemeralAllocatable,
  };
  const total = alloc[resource];
  const hue = RESOURCE_HUE[resource];
  const fmt = COMPOSITION_FORMAT[resource];
  const shade = (i: number, key: string) =>
    key === 'others'
      ? alpha(theme.palette.text.primary, OTHERS_ALPHA)
      : alpha(hue, SHADES[i] ?? OTHERS_ALPHA);
  return (
    <Panel
      title="What is using this node"
      icon="mdi:chart-bar-stacked"
      actions={
        <Box display="flex" gap={0.5}>
          {(['cpu', 'memory', 'ephemeral'] as const).map(r => (
            <Chip
              key={r}
              size="small"
              label={COMPOSITION_LABEL[r]}
              variant={r === resource ? 'filled' : 'outlined'}
              onClick={() => setResource(r)}
              sx={r === resource ? { bgcolor: alpha(RESOURCE_HUE[r], CHIP_TINT) } : undefined}
            />
          ))}
        </Box>
      }
    >
      <Typography variant="caption" color="text.secondary" component="div" mb={1}>
        {COMPOSITION_LABEL[resource]} requests by workload, as a share of{' '}
        {total === null ? 'unknown' : fmt(total)} allocatable
      </Typography>
      {slices.length === 0 || total === null ? (
        <Typography variant="body2" color="text.secondary">
          No {COMPOSITION_LABEL[resource].toLowerCase()} requests on this node.
        </Typography>
      ) : (
        <>
          <Box
            display="flex"
            height={COMPOSITION_HEIGHT}
            borderRadius={1}
            overflow="hidden"
            bgcolor={alpha(theme.palette.text.primary, TRACK_ALPHA)}
          >
            {slices.map((s, i) => (
              <Tooltip
                key={s.key}
                title={`${s.name}: ${fmt(s.value)} · ${formatPercent(percent(s.value, total))}`}
              >
                <Box
                  width={`${Math.min(PCT, (s.value / total) * PCT)}%`}
                  height="100%"
                  bgcolor={shade(i, s.key)}
                  borderRight={`${SEGMENT_GAP}px solid ${theme.palette.background.paper}`}
                />
              </Tooltip>
            ))}
          </Box>
          <Box
            display="grid"
            gridTemplateColumns="repeat(auto-fill, minmax(240px, 1fr))"
            columnGap={3}
            rowGap={0.75}
            mt={1.5}
          >
            {slices.map((s, i) => (
              <Box key={s.key} display="flex" alignItems="center" gap={1} minWidth={0}>
                <Box
                  width={10}
                  height={10}
                  borderRadius={0.5}
                  bgcolor={shade(i, s.key)}
                  flex="none"
                />
                <Typography variant="body2" noWrap title={s.name}>
                  {s.name}
                </Typography>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  noWrap
                  title={s.namespace}
                  sx={{ minWidth: 0 }}
                >
                  {s.namespace}
                </Typography>
                <Typography variant="body2" sx={{ ml: 'auto', fontWeight: SEMIBOLD, ...NUMERIC }}>
                  {fmt(s.value)}
                </Typography>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ width: PCT_COL, textAlign: 'right', ...NUMERIC }}
                >
                  {formatPercent(percent(s.value, total))}
                </Typography>
              </Box>
            ))}
          </Box>
        </>
      )}
    </Panel>
  );
}

const ageText = (iso: string | undefined): string => {
  const ms = iso ? Date.now() - Date.parse(iso) : NaN;
  if (!Number.isFinite(ms) || ms < 0) return '';
  const DAY = 86_400_000;
  const HOUR = 3_600_000;
  const MINUTE = 60_000;
  if (ms >= DAY) return `${Math.floor(ms / DAY)} d`;
  if (ms >= HOUR) return `${Math.floor(ms / HOUR)} h`;
  return `${Math.max(1, Math.floor(ms / MINUTE))} min`;
};

/** Conditions with their state and how long they have held. Healthy = Ready True, others False. */
export function ConditionsPanel({ n }: { n: NodeAllocation }) {
  const theme = useTheme();
  const list = n.info?.conditions ?? [];
  return (
    <Panel title="Conditions" icon="mdi:heart-pulse">
      {list.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          The node reports no conditions.
        </Typography>
      ) : (
        list.map(c => {
          const healthy = c.type === 'Ready' ? c.status === 'True' : c.status === 'False';
          return (
            <Box
              key={c.type}
              display="flex"
              alignItems="center"
              justifyContent="space-between"
              gap={1}
              py={0.75}
              borderBottom={`1px solid ${theme.palette.divider}`}
            >
              <Tooltip title={c.reason ?? ''}>
                <Typography variant="body2">{c.type}</Typography>
              </Tooltip>
              <Box display="flex" alignItems="center" gap={1}>
                <Chip
                  size="small"
                  variant="outlined"
                  color={healthy ? 'success' : 'error'}
                  label={c.status}
                />
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ minWidth: SINCE_COL, textAlign: 'right' }}
                >
                  {c.since ? `since ${ageText(c.since)}` : ''}
                </Typography>
              </Box>
            </Box>
          );
        })
      )}
    </Panel>
  );
}

function limitTone(pct: number | null, theme: Theme): string | undefined {
  if ((pct ?? 0) >= IMMINENT_PCT) return theme.palette.error.main;
  return (pct ?? 0) >= NEAR_LIMIT_PCT ? theme.palette.warning.main : undefined;
}

function Muted({ children }: { children: React.ReactNode }) {
  return (
    <Typography variant="body2" color="text.secondary">
      {children}
    </Typography>
  );
}

export function EphemeralConsumersPanel(props: {
  rows: EphemeralRow[];
  limits: LimitsVsDisk | null;
  statsAvailable: boolean;
}) {
  const theme = useTheme();
  // Pods writing nothing are not consumers; they still count in the limits-vs-disk line below.
  const top = props.rows
    .filter(r => r.usedBytes >= MIN_CONSUMER_BYTES)
    .sort((a, b) => b.usedBytes - a.usedBytes)
    .slice(0, CONSUMERS);
  const l = props.limits;
  return (
    <Panel title="Top ephemeral-storage consumers" icon={RESOURCE_ICON.ephemeral}>
      {!props.statsAvailable && (
        <Muted>Not measured: kubelet stats are unavailable for this node.</Muted>
      )}
      {props.statsAvailable && top.length === 0 && (
        <Muted>No Pod reports ephemeral-storage usage.</Muted>
      )}
      {props.statsAvailable &&
        top.map(r => {
          const pct = r.pct;
          const tone = limitTone(pct, theme);
          return (
            <Box key={`${r.namespace}/${r.name}`} mt={1}>
              <Box display="flex" justifyContent="space-between" gap={1}>
                <Typography
                  variant="body2"
                  noWrap
                  title={`${r.namespace}/${r.name}`}
                  sx={{ minWidth: 0, flex: 1 }}
                >
                  {r.name}
                  <Typography component="span" variant="caption" color="text.secondary">
                    {' '}
                    · {r.namespace}
                  </Typography>
                </Typography>
                <Typography variant="body2" sx={{ flex: 'none', ...NUMERIC }} color={tone}>
                  {formatBytes(r.usedBytes)} /{' '}
                  {r.limitBytes === null ? 'no limit' : formatBytes(r.limitBytes)}
                </Typography>
              </Box>
              {pct === null ? (
                <Typography variant="caption" color="warning.main">
                  No complete limit: can fill the node disk
                </Typography>
              ) : (
                <FsBarHue pct={pct} />
              )}
            </Box>
          );
        })}
      {l && (
        <Box mt={1.5} pt={1} borderTop={`1px solid ${theme.palette.divider}`}>
          <Typography variant="caption" color="text.secondary" component="div">
            Limits not yet used <b>{formatBytes(l.unusedLimits)}</b> · disk available{' '}
            <b>{formatBytes(l.available)}</b> · headroom{' '}
            <Box component="b" color={l.headroom < 0 ? 'error.main' : 'success.main'}>
              {formatBytes(l.headroom)}
            </Box>
          </Typography>
          <Typography variant="caption" color="text.secondary" component="div">
            {l.headroom < 0
              ? 'The disk fills before every Pod reaches its limit: DiskPressure would evict Pods.'
              : 'Every Pod can reach its limit before the disk fills.'}
            {l.podsWithoutLimit ? ` ${l.podsWithoutLimit} Pod(s) have no limit (unbounded).` : ''}
          </Typography>
        </Box>
      )}
      <Typography variant="caption" color="text.secondary" component="div" mt={1}>
        The kubelet evicts a Pod as soon as it passes its ephemeral-storage limit.
      </Typography>
    </Panel>
  );
}

function FsBarHue({ pct }: { pct: number }) {
  const theme = useTheme();
  return (
    <Box
      height={SMALL_BAR}
      borderRadius={1}
      overflow="hidden"
      bgcolor={alpha(theme.palette.text.primary, TRACK_ALPHA)}
      mt={0.5}
    >
      <Box height="100%" width={`${Math.min(PCT, pct)}%`} bgcolor={RESOURCE_HUE.ephemeral} />
    </Box>
  );
}

export function SchedulingPanel(props: {
  n: NodeAllocation;
  hostPorts: HostPort[];
  pids: { running: number; max: number } | null;
}) {
  const { n } = props;
  const theme = useTheme();
  const reserved = (cap: number | null, alloc: number | null) =>
    cap === null || alloc === null ? null : Math.max(0, cap - alloc);
  const row = (label: string, value: React.ReactNode) => (
    <Box display="flex" justifyContent="space-between" gap={2} py={0.6}>
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Box textAlign="right" sx={NUMERIC}>
        {value}
      </Box>
    </Box>
  );
  const ports = props.hostPorts.slice(0, PORTS_SHOWN);
  return (
    <Panel title="Scheduling" icon="mdi:calendar-check-outline">
      {row('Pod slots', `${n.podCount} / ${n.podCapacity ?? '?'}`)}
      {row(
        'Taints',
        n.taints.length ? (
          <Box display="flex" flexWrap="wrap" gap={0.5} justifyContent="flex-end">
            {n.taints.map(t => (
              <Chip
                key={`${t.key}:${t.effect}`}
                size="small"
                variant="outlined"
                label={`${t.key}:${t.effect}`}
              />
            ))}
          </Box>
        ) : (
          <Typography variant="body2">none</Typography>
        )
      )}
      {row(
        'Host ports',
        ports.length ? (
          <Box>
            {ports.map(p => (
              <Typography key={`${p.pod}-${p.port}-${p.protocol}`} variant="body2">
                {p.port}/{p.protocol}{' '}
                <Typography component="span" variant="caption" color="text.secondary">
                  {p.pod} ({p.mode})
                </Typography>
              </Typography>
            ))}
            {props.hostPorts.length > ports.length && (
              <Typography variant="caption" color="text.secondary">
                +{props.hostPorts.length - ports.length} more
              </Typography>
            )}
          </Box>
        ) : (
          <Typography variant="body2">none</Typography>
        )
      )}
      {row(
        'Processes (PIDs)',
        props.pids ? (
          <Typography variant="body2">
            {props.pids.running.toLocaleString('en-US')} / {props.pids.max.toLocaleString('en-US')}{' '}
            · {formatPercent(percent(props.pids.running, props.pids.max))}
          </Typography>
        ) : (
          <Typography variant="body2" color="text.secondary">
            not measured
          </Typography>
        )
      )}
      {row(
        'Reserved for system',
        <Typography variant="body2">
          <Box component="span" color={RESOURCE_HUE.cpu}>
            {formatCpu(reserved(n.cpuCapacity, n.cpuAllocatable))}
          </Box>{' '}
          ·{' '}
          <Box component="span" color={RESOURCE_HUE.memory}>
            {formatMemory(reserved(n.memoryCapacity, n.memoryAllocatable))}
          </Box>{' '}
          ·{' '}
          <Box component="span" color={RESOURCE_HUE.ephemeral}>
            {formatBytes(reserved(n.ephemeralCapacity, n.ephemeralAllocatable))}
          </Box>
        </Typography>
      )}
      <Typography
        variant="caption"
        color="text.secondary"
        component="div"
        mt={0.5}
        borderTop={`1px solid ${theme.palette.divider}`}
        pt={0.75}
      >
        A Pod asking for a host port already in use cannot land here.
      </Typography>
    </Panel>
  );
}

/** Pods on this node sending or receiving the most, between the last two kubelet rounds. */
export function TopTalkersPanel(props: {
  rates: Map<string, NetRate & { node: string }> | null;
  node: string;
  statsAvailable: boolean;
}) {
  const rows = useMemo(
    () =>
      [...(props.rates?.entries() ?? [])]
        .filter(([, r]) => r.node === props.node)
        .sort(
          (a, b) =>
            b[1].rxBytesPerSec + b[1].txBytesPerSec - (a[1].rxBytesPerSec + a[1].txBytesPerSec)
        )
        .slice(0, CONSUMERS),
    [props.rates, props.node]
  );
  return (
    <Panel title="Top talkers" icon="mdi:swap-vertical">
      {!props.statsAvailable && <Muted>Not measured: kubelet stats are unavailable.</Muted>}
      {props.statsAvailable && rows.length === 0 && (
        <Muted>
          Throughput appears after two kubelet rounds (rates are averages between them).
        </Muted>
      )}
      {props.statsAvailable &&
        rows.map(([key, r]) => (
          <Box key={key} display="flex" justifyContent="space-between" gap={1} py={0.5}>
            <Typography variant="body2" noWrap title={key}>
              {key.split('/')[1]}
              <Typography component="span" variant="caption" color="text.secondary">
                {' '}
                · {key.split('/')[0]}
              </Typography>
            </Typography>
            <Typography variant="body2" sx={NUMERIC} noWrap>
              ↓ {(r.rxBytesPerSec / MB).toFixed(2)} · ↑ {(r.txBytesPerSec / MB).toFixed(2)} MB/s
              {r.errors ? (
                <Typography component="span" variant="caption" color="warning.main">
                  {' '}
                  · {r.errors} errors
                </Typography>
              ) : null}
            </Typography>
          </Box>
        ))}
    </Panel>
  );
}

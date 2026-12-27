/**
 * Right-side workload detail panel (stays on the Workloads page). Tabs appear only for data the
 * user can read: HPA and PDB tabs explain a missing permission instead of showing "none".
 */
import { Icon } from '@iconify/react';
import { CommonComponents, K8s } from '@kinvolk/headlamp-plugin/lib';
import {
  Alert,
  Box,
  Chip,
  Drawer,
  IconButton,
  Paper,
  Tab,
  Table as MuiTable,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tabs,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import React, { useEffect, useMemo, useState } from 'react';
import { PATHS } from '../hooks/paths';
import { usePolled } from '../hooks/usePolled';
import { PodRow, toEvent } from '../model/adapters';
import { formatAge } from '../model/age';
import { NodeAllocation, podKey, Usage } from '../model/aggregate';
import { BOTTLENECK_LABEL, bottleneckOf } from '../model/bottleneck';
import { podResources } from '../model/podResources';
import { qosOf } from '../model/qos';
import { formatCpu, formatMemory, formatPercent, percent } from '../model/quantity';
import { RawEvent, RawList } from '../model/raw';
import { PROVISIONING_RULE, WorkloadInsight } from '../model/workloadInsights';
import { HpaInfo, PdbInfo } from '../model/workloadObjects';
import { HEADLAMP_ROUTES, ROUTES } from '../resources';
import { REFRESH } from '../settings';
import { AllocationBar } from './AllocationBar';
import { BOTTLENECK_COLOR } from './overview';
import { ResourceKind } from './palette';
import { Legend } from './ui';
import { HealthChip, ProvisioningChip } from './WorkloadInsightTable';

const { Link } = CommonComponents;
const DRAWER_WIDTH = 620;
const BAR = 18;
const MAX_EVENTS = 50;
const TILE_PAD = 1.25;
const CARD_PAD = 1.5;
const RADIUS = 2;
const BOLD = 700;
const SEMIBOLD = 600;
const TITLE_LINE = 1.3;
const CARD_SX = { p: CARD_PAD, mb: CARD_PAD, borderRadius: RADIUS };

type TabId = 'overview' | 'pods' | 'events' | 'hpa' | 'pdb';

function Tile({ label, value, sub }: { label: string; value: React.ReactNode; sub?: string }) {
  return (
    <Paper variant="outlined" sx={{ p: TILE_PAD, borderRadius: RADIUS }}>
      <Typography variant="caption" color="text.secondary">
        {label}
      </Typography>
      <Typography variant="h6" sx={{ fontWeight: BOLD, lineHeight: TITLE_LINE }}>
        {value}
      </Typography>
      {sub && (
        <Typography variant="caption" color="text.secondary">
          {sub}
        </Typography>
      )}
    </Paper>
  );
}

function ResourceBlock(props: {
  resource: ResourceKind;
  label: string;
  req: number;
  used: number | null;
  limit: number;
  clusterAlloc: number;
  fmt: (n: number) => string;
}) {
  const share = percent(props.req, props.clusterAlloc);
  return (
    <Box mb={1.5}>
      <Box display="flex" justifyContent="space-between" mb={0.5}>
        <Typography variant="subtitle2">{props.label}</Typography>
        <Typography variant="caption" color="text.secondary">
          {props.fmt(props.req)} requested · {formatPercent(share)} of cluster allocatable
        </Typography>
      </Box>
      {props.req > 0 ? (
        <AllocationBar
          resource={props.resource}
          track={props.req}
          request={props.req}
          usage={props.used}
          format={props.fmt}
          height={BAR}
          trackLabel="requested"
        />
      ) : (
        <Alert severity="warning" sx={{ py: 0 }}>
          No {props.label.toLowerCase()} request
        </Alert>
      )}
      <Typography variant="caption" color="text.secondary" component="div" mt={0.5}>
        Used {props.used === null ? 'unavailable' : props.fmt(props.used)} · Limit{' '}
        {props.limit ? props.fmt(props.limit) : 'none'}
      </Typography>
    </Box>
  );
}

/** The provisioning verdict with this workload's own numbers. */
function provisioningText(w: WorkloadInsight): string {
  const eff = `CPU uses ${formatPercent(w.cpuEfficiency)} and memory ${formatPercent(
    w.memoryEfficiency
  )} of what is requested`;
  const byClass: Record<string, string> = {
    'no-requests': PROVISIONING_RULE['no-requests'],
    under: `Under-provisioned: ${eff}. Raise the request toward real usage.`,
    over: `Over-provisioned right now: ${eff}. Check 7–30 days of history before lowering.`,
    well: `Well provisioned: ${eff}.`,
  };
  return `${byClass[w.provisioning] ?? ''} (current snapshot)`;
}

function insightsFor(w: WorkloadInsight): Array<{ tone: 'ok' | 'warn' | 'bad'; text: string }> {
  const list: Array<{ tone: 'ok' | 'warn' | 'bad'; text: string; show: boolean }> = [
    { tone: 'bad', text: w.healthReasons.join(' · '), show: w.healthReasons.length > 0 },
    {
      tone: w.provisioning === 'well' ? 'ok' : 'warn',
      text: provisioningText(w),
      show: w.provisioning !== 'unknown',
    },
    {
      tone: 'warn',
      text: 'No memory limit: a leak can push the node into memory pressure and evict neighbours',
      show: w.pods > 0 && w.memoryLimit === 0,
    },
    {
      tone: 'warn',
      text: `${w.qos.BestEffort} BestEffort pod(s): evicted first under node pressure`,
      show: w.qos.BestEffort > 0,
    },
    ...w.hpas.flatMap(h =>
      h.problems.map(p => ({ tone: 'warn' as const, text: `HPA ${h.name}: ${p}`, show: true }))
    ),
    ...w.pdbs
      .filter(p => p.blocking)
      .map(p => ({
        tone: 'warn' as const,
        text: `PDB ${p.name} allows 0 disruptions: node drains will block`,
        show: true,
      })),
    { tone: 'ok', text: 'No restarts on current pods', show: w.pods > 0 && w.restarts === 0 },
  ];
  return list.filter(i => i.show && i.text);
}

const TONE_ICON = {
  ok: ['mdi:check-circle', 'success.main'],
  warn: ['mdi:alert', 'warning.main'],
  bad: ['mdi:close-circle', 'error.main'],
} as const;

function Overview({
  w,
  clusterCpu,
  clusterMem,
}: {
  w: WorkloadInsight;
  clusterCpu: number;
  clusterMem: number;
}) {
  const avg = (n: number | null, d: number) => (n === null || d === 0 ? null : n / d);
  const scheduled = w.pods - w.pending;
  return (
    <Box>
      <Box display="grid" gridTemplateColumns="repeat(4, 1fr)" gap={1} mb={2}>
        <Tile
          label="Replicas"
          value={w.desired === null ? `${w.ready} / ${w.pods}` : `${w.ready} / ${w.desired}`}
          sub="Ready / desired"
        />
        <Tile label="Nodes" value={w.nodes} sub="Hosting pods" />
        <Tile label="Restarts" value={w.restarts} sub="Current pods" />
        <Tile
          label="Age"
          value={w.object?.createdAt ? formatAge(w.object.createdAt) : '—'}
          sub="Since creation"
        />
      </Box>
      <Box display="flex" justifyContent="space-between" alignItems="center" mb={1}>
        <Typography variant="subtitle1" sx={{ fontWeight: SEMIBOLD }}>
          Resource allocation (total)
        </Typography>
      </Box>
      <Box mb={1}>
        <Legend free={false} />
      </Box>
      <ResourceBlock
        resource="cpu"
        label="CPU"
        req={w.cpuRequest}
        used={w.cpuUsage}
        limit={w.cpuLimit}
        clusterAlloc={clusterCpu}
        fmt={formatCpu}
      />
      <ResourceBlock
        resource="memory"
        label="Memory"
        req={w.memoryRequest}
        used={w.memoryUsage}
        limit={w.memoryLimit}
        clusterAlloc={clusterMem}
        fmt={formatMemory}
      />
      <Typography variant="subtitle1" sx={{ fontWeight: SEMIBOLD }} mb={1}>
        Per replica (average)
      </Typography>
      <Box display="grid" gridTemplateColumns="1fr 1fr" gap={1} mb={2}>
        <Tile
          label="CPU / replica"
          value={`${formatCpu(avg(w.cpuRequest, scheduled))} req`}
          sub={`${formatCpu(avg(w.cpuUsage, w.sampledPods))} used · ${formatPercent(
            w.cpuEfficiency
          )} of request`}
        />
        <Tile
          label="Memory / replica"
          value={`${formatMemory(avg(w.memoryRequest, scheduled))} req`}
          sub={`${formatMemory(avg(w.memoryUsage, w.sampledPods))} used · ${formatPercent(
            w.memoryEfficiency
          )} of request`}
        />
      </Box>
      <Typography variant="subtitle1" sx={{ fontWeight: SEMIBOLD }} mb={1}>
        Insights
      </Typography>
      {insightsFor(w).map(i => (
        <Box key={i.text} display="flex" gap={1} alignItems="flex-start" mb={0.75}>
          <Box color={TONE_ICON[i.tone][1]} display="inline-flex" mt={0.25}>
            <Icon icon={TONE_ICON[i.tone][0]} width={16} />
          </Box>
          <Typography variant="body2">{i.text}</Typography>
        </Box>
      ))}
      <Box mt={1.5}>
        <Link routeName={ROUTES.rightSizing}>View right-sizing evidence →</Link>
      </Box>
    </Box>
  );
}

function Pods({ pods, usage }: { pods: PodRow[]; usage: Map<string, Usage> | null }) {
  if (!pods.length) return <Alert severity="info">No current pods.</Alert>;
  return (
    <MuiTable size="small">
      <TableHead>
        <TableRow>
          <TableCell>Pod</TableCell>
          <TableCell>Node</TableCell>
          <TableCell align="right">CPU req / used / limit</TableCell>
          <TableCell align="right">Mem req / used / limit</TableCell>
          <TableCell align="right">Restarts</TableCell>
          <TableCell>Status</TableCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {pods.map(p => {
          const r = podResources(p.spec, p.status);
          const u = usage?.get(podKey(p.namespace, p.name));
          const restarts = (p.status?.containerStatuses ?? []).reduce(
            (s, c) => s + (c.restartCount ?? 0),
            0
          );
          const waiting = (p.status?.containerStatuses ?? []).find(c => c.state?.waiting?.reason)
            ?.state?.waiting?.reason;
          return (
            <TableRow key={p.uid ?? p.name}>
              <TableCell>
                <Link
                  routeName={HEADLAMP_ROUTES.pod}
                  params={{ namespace: p.namespace, name: p.name }}
                >
                  {p.name}
                </Link>
                <Typography variant="caption" color="text.secondary" component="div">
                  {qosOf(p)}
                </Typography>
              </TableCell>
              <TableCell>
                {p.nodeName ? (
                  <Link routeName={ROUTES.node} params={{ name: p.nodeName }}>
                    {p.nodeName}
                  </Link>
                ) : (
                  '—'
                )}
              </TableCell>
              <TableCell
                align="right"
                sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}
              >
                {formatCpu(r.cpuRequest.value)} / {u ? formatCpu(u.cpuMilli) : 'n/a'} /{' '}
                {r.cpuLimit.defined ? formatCpu(r.cpuLimit.value) : '—'}
              </TableCell>
              <TableCell
                align="right"
                sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}
              >
                {formatMemory(r.memoryRequest.value)} / {u ? formatMemory(u.memoryBytes) : 'n/a'} /{' '}
                {r.memoryLimit.defined ? formatMemory(r.memoryLimit.value) : '—'}
              </TableCell>
              <TableCell align="right">{restarts}</TableCell>
              <TableCell>
                <Chip
                  size="small"
                  variant="outlined"
                  label={waiting ?? p.phase ?? '—'}
                  color={waiting || p.phase === 'Pending' ? 'warning' : 'default'}
                />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </MuiTable>
  );
}

/** Events of the workload, its ReplicaSets / Jobs and its pods (object name starts with the workload's). */
function Events({ w, open }: { w: WorkloadInsight; open: boolean }) {
  const cluster = K8s.useCluster();
  const q = usePolled<RawList<RawEvent>>(
    open ? PATHS.namespaceEvents(w.namespace) : null,
    REFRESH.objectsMs,
    cluster
  );
  const events = useMemo(
    () =>
      (q.data?.items ?? [])
        .map(toEvent)
        .filter(e => {
          const n = e.involvedObject?.name ?? '';
          return n === w.name || n.startsWith(`${w.name}-`);
        })
        .sort((a, b) => {
          const warn = Number(b.type === 'Warning') - Number(a.type === 'Warning');
          const t = (e: typeof a) =>
            Date.parse(e.lastTimestamp ?? e.eventTime ?? e.creationTimestamp ?? '') || 0;
          return warn || t(b) - t(a);
        })
        .slice(0, MAX_EVENTS),
    [q.data, w.name]
  );
  if (q.error)
    return (
      <Alert severity="warning">Cannot read events in {w.namespace} (needs list on events).</Alert>
    );
  if (!q.data) return <Typography variant="body2">Loading events…</Typography>;
  if (!events.length)
    return (
      <Alert severity="success">
        No recent events. Kubernetes keeps events for about one hour by default.
      </Alert>
    );
  return (
    <MuiTable size="small">
      <TableHead>
        <TableRow>
          <TableCell>Type</TableCell>
          <TableCell>Reason</TableCell>
          <TableCell>Object</TableCell>
          <TableCell>Message</TableCell>
          <TableCell>Last</TableCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {events.map((e, i) => (
          <TableRow key={`${e.involvedObject?.name}-${e.reason}-${i}`}>
            <TableCell>
              <Chip
                size="small"
                label={e.type ?? '—'}
                color={e.type === 'Warning' ? 'warning' : 'default'}
              />
            </TableCell>
            <TableCell>
              {e.reason}
              {e.count && e.count > 1 ? ` ×${e.count}` : ''}
            </TableCell>
            <TableCell sx={{ wordBreak: 'break-all' }}>{e.involvedObject?.name}</TableCell>
            <TableCell sx={{ whiteSpace: 'normal' }}>{e.message}</TableCell>
            <TableCell sx={{ whiteSpace: 'nowrap' }}>
              {formatAge(e.lastTimestamp ?? e.eventTime ?? e.creationTimestamp)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </MuiTable>
  );
}

function Hpas({ hpas, available }: { hpas: HpaInfo[]; available: boolean }) {
  if (!available)
    return (
      <Alert severity="info">
        HorizontalPodAutoscalers cannot be read (needs list on autoscaling/v2
        horizontalpodautoscalers).
      </Alert>
    );
  if (!hpas.length)
    return <Alert severity="info">No HorizontalPodAutoscaler targets this workload.</Alert>;
  return (
    <Box>
      {hpas.map(h => (
        <Paper key={h.name} variant="outlined" sx={CARD_SX}>
          <Typography variant="subtitle2" mb={1}>
            {h.name}
          </Typography>
          <Box display="grid" gridTemplateColumns="repeat(4, 1fr)" gap={1} mb={1}>
            <Tile label="Current" value={h.current ?? '—'} />
            <Tile label="Desired" value={h.desired ?? '—'} />
            <Tile label="Min" value={h.min} />
            <Tile label="Max" value={h.max} />
          </Box>
          <MuiTable size="small">
            <TableHead>
              <TableRow>
                <TableCell>Metric</TableCell>
                <TableCell>Type</TableCell>
                <TableCell>Current</TableCell>
                <TableCell>Target</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {h.metrics.map(m => (
                <TableRow key={`${m.type}-${m.name}`}>
                  <TableCell>{m.name}</TableCell>
                  <TableCell>{m.type}</TableCell>
                  <TableCell>{m.current}</TableCell>
                  <TableCell>{m.target}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </MuiTable>
          <Box mt={1} display="flex" gap={0.5} flexWrap="wrap">
            {h.conditions.map(c => (
              <Tooltip key={c.type} title={c.message ?? ''}>
                <Chip
                  size="small"
                  variant="outlined"
                  label={`${c.type}: ${c.status}${c.reason ? ` (${c.reason})` : ''}`}
                  color={c.status === 'True' && c.type !== 'ScalingLimited' ? 'success' : 'warning'}
                />
              </Tooltip>
            ))}
          </Box>
          {h.problems.map(p => (
            <Alert key={p} severity="warning" sx={{ mt: 1 }}>
              {p}
            </Alert>
          ))}
        </Paper>
      ))}
    </Box>
  );
}

function Pdbs({ pdbs, available }: { pdbs: PdbInfo[]; available: boolean }) {
  if (!available)
    return (
      <Alert severity="info">
        PodDisruptionBudgets cannot be read (needs list on policy/v1 poddisruptionbudgets).
      </Alert>
    );
  if (!pdbs.length)
    return (
      <Alert severity="info">
        No PodDisruptionBudget selects these pods: a node drain can evict every replica at once.
      </Alert>
    );
  return (
    <Box>
      {pdbs.map(p => (
        <Paper key={p.name} variant="outlined" sx={CARD_SX}>
          <Typography variant="subtitle2" mb={1}>
            {p.name}
          </Typography>
          <Box display="grid" gridTemplateColumns="repeat(4, 1fr)" gap={1}>
            <Tile label="Min available" value={p.minAvailable ?? '—'} />
            <Tile label="Max unavailable" value={p.maxUnavailable ?? '—'} />
            <Tile
              label="Healthy"
              value={`${p.currentHealthy} / ${p.expectedPods}`}
              sub={`${p.desiredHealthy} required`}
            />
            <Tile label="Disruptions allowed" value={p.disruptionsAllowed} />
          </Box>
          {p.blocking && (
            <Alert severity="warning" sx={{ mt: 1 }}>
              0 disruptions allowed: kubectl drain and cluster-autoscaler scale-down will wait on
              these pods.
            </Alert>
          )}
        </Paper>
      ))}
    </Box>
  );
}

/** The nodes this workload's Pods run on, with what fills first there. */
function WherePodsRun({ pods, nodes }: { pods: PodRow[]; nodes: NodeAllocation[] }) {
  const theme = useTheme();
  const byName = new Map(nodes.map(n => [n.name, n]));
  const counts = pods
    .filter(p => p.nodeName)
    .reduce(
      (m, p) => m.set(p.nodeName as string, (m.get(p.nodeName as string) ?? 0) + 1),
      new Map<string, number>()
    );
  const rows = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (!rows.length) return null;
  const zones = new Set(rows.map(([n]) => byName.get(n)?.info?.zone).filter(Boolean));
  return (
    <Box mt={2}>
      <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
        Where its Pods run
      </Typography>
      {rows.map(([node, count]) => {
        const n = byName.get(node);
        const b = n ? bottleneckOf(n) : null;
        const color = b
          ? BOTTLENECK_COLOR(b.kind, theme.palette.text.secondary)
          : theme.palette.text.secondary;
        return (
          <Box
            key={node}
            display="flex"
            alignItems="center"
            gap={1}
            py={0.6}
            borderBottom={`1px solid ${theme.palette.divider}`}
          >
            <Link routeName={ROUTES.node} params={{ name: node }}>
              {node}
            </Link>
            <Typography variant="caption" color="text.secondary" flex={1}>
              {[n?.info?.zone, `${count} Pod${count === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}
            </Typography>
            {b && (
              <Chip
                size="small"
                variant="outlined"
                label={
                  b.full
                    ? `node full on ${BOTTLENECK_LABEL[b.kind]}`
                    : `${BOTTLENECK_LABEL[b.kind]} ${formatPercent(b.pct)}`
                }
                sx={{ color, borderColor: color }}
              />
            )}
          </Box>
        );
      })}
      <Typography variant="caption" color="text.secondary" component="div" mt={0.5}>
        Spread over {rows.length} node{rows.length === 1 ? '' : 's'}
        {zones.size ? ` in ${zones.size} zone${zones.size === 1 ? '' : 's'}` : ''}.
      </Typography>
    </Box>
  );
}

export function WorkloadDrawer(props: {
  workload: WorkloadInsight | null;
  pods: PodRow[];
  usage: Map<string, Usage> | null;
  hpaAvailable: boolean;
  pdbAvailable: boolean;
  clusterCpu: number;
  clusterMem: number;
  /** Node allocations, for "where its Pods run" (optional so other callers stay valid). */
  nodes?: NodeAllocation[];
  onClose: () => void;
}) {
  const [tab, setTab] = useState<TabId>('overview');
  const w = props.workload;
  // Each workload opens on its overview, not on the tab left open for the previous one.
  useEffect(() => setTab('overview'), [w?.key]);
  return (
    <Drawer
      anchor="right"
      open={!!w}
      onClose={props.onClose}
      PaperProps={{ sx: { width: { xs: '100%', md: DRAWER_WIDTH }, p: RADIUS } }}
    >
      {w && (
        <>
          <Box display="flex" alignItems="flex-start" gap={1} mb={1}>
            <Box flex={1} minWidth={0}>
              <Typography variant="h6" sx={{ fontWeight: BOLD, wordBreak: 'break-all' }}>
                {w.name}
              </Typography>
              <Box display="flex" gap={0.75} mt={0.5} flexWrap="wrap" alignItems="center">
                <Chip size="small" label={w.kind} color="primary" variant="outlined" />
                <Chip size="small" label={`Namespace: ${w.namespace}`} variant="outlined" />
                <HealthChip health={w.health} reasons={w.healthReasons} />
                <ProvisioningChip p={w.provisioning} />
              </Box>
            </Box>
            <IconButton aria-label="Close" onClick={props.onClose}>
              <Icon icon="mdi:close" />
            </IconButton>
          </Box>
          <Tabs value={tab} onChange={(_, v) => setTab(v)} sx={{ mb: RADIUS }} variant="scrollable">
            <Tab value="overview" label="Overview" />
            <Tab value="pods" label={`Pods (${props.pods.length})`} />
            <Tab value="events" label="Events" />
            <Tab value="hpa" label={`HPA${w.hpas.length ? ` (${w.hpas.length})` : ''}`} />
            <Tab value="pdb" label={`PDB${w.pdbs.length ? ` (${w.pdbs.length})` : ''}`} />
          </Tabs>
          {tab === 'overview' && (
            <>
              <Overview w={w} clusterCpu={props.clusterCpu} clusterMem={props.clusterMem} />
              {props.nodes && <WherePodsRun pods={props.pods} nodes={props.nodes} />}
            </>
          )}
          {tab === 'pods' && <Pods pods={props.pods} usage={props.usage} />}
          {tab === 'events' && <Events w={w} open={!!w} />}
          {tab === 'hpa' && <Hpas hpas={w.hpas} available={props.hpaAvailable} />}
          {tab === 'pdb' && <Pdbs pdbs={w.pdbs} available={props.pdbAvailable} />}
        </>
      )}
    </Drawer>
  );
}

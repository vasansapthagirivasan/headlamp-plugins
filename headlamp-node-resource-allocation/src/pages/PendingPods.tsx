import { Icon } from '@iconify/react';
import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import { Alert, Box, Button, Chip, Paper, Tooltip, Typography } from '@mui/material';
import React, { useMemo, useState } from 'react';
import { RESOURCE_HUE } from '../components/palette';
import { PendingPodDialog, shortfallText } from '../components/PendingPodDialog';
import { twoColumns, useElementWidth } from '../components/responsive';
import { PageHeader, Panel } from '../components/ui';
import { usePendingData } from '../hooks/usePendingData';
import { formatAge } from '../model/age';
import { NodeAllocation } from '../model/aggregate';
import { freeBlocks } from '../model/bottleneck';
import { groupByReason, REASON_HINT, REASON_LABEL, ReasonCategory } from '../model/pending';
import { closestNodes, PendingRow, verdictsFor } from '../model/pendingInsight';
import { formatBytes, formatCpu, formatMemory } from '../model/quantity';
import { REFRESH } from '../settings';

const { Loader, Table } = CommonComponents;

// Layout (MUI spacing units) and sizes, named so the page reads as intent.
const PAD_MOBILE = 1.5;
const PAD_DESKTOP = 3;
const PAGE_PAD = { xs: PAD_MOBILE, md: PAD_DESKTOP } as const;
const PAGE_MAX_WIDTH = 1600;
const GROUP_RADIUS = 2;
const GROUP_GAP = 2;
const HINT_PAD_BOTTOM = 0.5;
const MESSAGE_COLUMN_WIDTH = 300;
const MS_PER_SECOND = 1000;
const ICON_SM = 14;
const ICON_MD = 18;
const ICON_LG = 22;
const SIDE = 380;
const MAIN_MIN = 640;
const GAP_PX = 16;
const BAR_H = 8;
const PCT = 100;
const TRACK = 0.12;

type Cell = { row: { original: PendingRow } };

const orNA = (v: number | null, f: (n: number) => string) => (v === null ? 'N/A' : f(v));

/** Parsed per-node clauses read better than the raw scheduler sentence; full text on hover. */
function SchedulerMessage({ row }: Cell) {
  const f = row.original.failure;
  if (!f) {
    return (
      <Typography variant="body2" color="text.secondary">
        No FailedScheduling event or condition yet
      </Typography>
    );
  }
  return (
    <Tooltip title={f.message}>
      <Box>
        {f.totalNodes !== null && (
          <Typography variant="caption" color="text.secondary" component="div">
            0 of {f.totalNodes} node{f.totalNodes === 1 ? '' : 's'} available
          </Typography>
        )}
        {f.clauses.map(c => (
          <Typography key={c.text} variant="body2" sx={{ whiteSpace: 'normal' }}>
            {c.text}
          </Typography>
        ))}
      </Box>
    </Tooltip>
  );
}

/** The nearest node and what it lacks, e.g. "worker-2: memory short by 3.9 GiB". */
function closestText(row: PendingRow, nodes: NodeAllocation[]): string {
  const near = closestNodes(verdictsFor(row, nodes), 1)[0];
  if (!near) return 'no node to compare';
  if (near.pass) return `${near.node}: passes the checks this page can evaluate`;
  const short = shortfallText(near);
  const failed = near.checks.filter(c => !c.pass).map(c => c.detail ?? c.id);
  return `${near.node}: ${short || failed.join(', ')}`;
}

function BlockRow(props: { label: string; color: string; value: string; node: string }) {
  return (
    <Box display="flex" justifyContent="space-between" gap={1} py={0.6}>
      <Typography variant="body2" color={props.color}>
        {props.label}
      </Typography>
      <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>
        {props.value}
      </Typography>
      <Typography variant="caption" color="text.secondary" noWrap>
        {props.node}
      </Typography>
    </Box>
  );
}

/** Side column: reason counts, the largest free block per resource, and what would help. */
function PendingSide(props: {
  groups: Array<[ReasonCategory, PendingRow[]]>;
  nodes: NodeAllocation[];
  total: number;
}) {
  const f = useMemo(() => freeBlocks(props.nodes), [props.nodes]);
  const totalFree = (pick: (n: NodeAllocation) => number) =>
    props.nodes.filter(n => n.open).reduce((s, n) => s + pick(n), 0);
  const memFree = totalFree(n =>
    n.memoryAllocatable === null ? 0 : Math.max(0, n.memoryAllocatable - n.memoryRequests)
  );
  const ephFree = totalFree(n =>
    n.ephemeralAllocatable === null ? 0 : Math.max(0, n.ephemeralAllocatable - n.ephemeralRequests)
  );
  const reasons = new Set(props.groups.map(([k]) => k));
  const help = [
    reasons.has('insufficient-memory') && f.memory
      ? `No node has more than ${formatMemory(
          f.memory.value
        )} memory left to request (${formatMemory(
          memFree
        )} free in total). Right-size over-provisioned workloads or add a larger node.`
      : '',
    reasons.has('insufficient-cpu') && f.cpu
      ? `The largest free CPU block is ${formatCpu(f.cpu.value)} on ${f.cpu.node}.`
      : '',
    reasons.has('insufficient-ephemeral') && f.ephemeral
      ? `The largest free ephemeral-storage block is ${formatBytes(
          f.ephemeral.value
        )} (${formatBytes(
          ephFree
        )} free in total): lower ephemeral-storage requests or use a volume for scratch data.`
      : '',
    reasons.has('node-affinity')
      ? 'Compare the Pod nodeSelector / affinity with node labels: no Ready node matches.'
      : '',
    reasons.has('taint')
      ? 'Add a toleration, or remove the taint from nodes meant for general use.'
      : '',
    reasons.has('volume') ? 'Check the PersistentVolumeClaim is bound and its zone has nodes.' : '',
  ].filter(Boolean);
  return (
    <Box display="flex" flexDirection="column" gap={2} minWidth={0}>
      <Panel title="Why Pods wait" icon="mdi:alert-outline">
        {props.groups.map(([k, items]) => (
          <Box key={k} mt={1}>
            <Box display="flex" justifyContent="space-between">
              <Typography variant="body2">{REASON_LABEL[k]}</Typography>
              <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
                {items.length}
              </Typography>
            </Box>
            <Box
              height={BAR_H}
              borderRadius={1}
              bgcolor={`rgba(255,255,255,${TRACK})`}
              overflow="hidden"
            >
              <Box
                height="100%"
                width={`${(items.length / Math.max(1, props.total)) * PCT}%`}
                bgcolor="warning.main"
              />
            </Box>
          </Box>
        ))}
        <Typography variant="caption" color="text.secondary" component="div" mt={1}>
          Grouped by the scheduler&apos;s own verdict. Checks this page cannot evaluate exactly (pod
          affinity, topology spread, volumes) are listed as &quot;not evaluated&quot;, never as a
          fit.
        </Typography>
      </Panel>
      <Panel title="Free blocks" icon="mdi:view-grid-outline">
        <Typography variant="caption" color="text.secondary" component="div" mb={0.5}>
          The largest request of each resource that fits on ONE open node
        </Typography>
        <BlockRow
          label="CPU"
          color={RESOURCE_HUE.cpu}
          value={formatCpu(f.cpu?.value ?? null)}
          node={f.cpu?.node ?? '—'}
        />
        <BlockRow
          label="Memory"
          color={RESOURCE_HUE.memory}
          value={formatMemory(f.memory?.value ?? null)}
          node={f.memory?.node ?? '—'}
        />
        <BlockRow
          label="Ephemeral"
          color={RESOURCE_HUE.ephemeral}
          value={formatBytes(f.ephemeral?.value ?? null)}
          node={f.ephemeral?.node ?? '—'}
        />
        <BlockRow
          label="Pod IPs"
          color="text.secondary"
          value={f.ips ? `${f.ips.value} free` : 'not visible'}
          node={f.ips?.node ?? '—'}
        />
        <Typography variant="caption" color="text.secondary" component="div" mt={0.5}>
          Free capacity summed over nodes cannot hold one Pod: each Pod needs it on a single node.
        </Typography>
      </Panel>
      <Panel title="What would help" icon="mdi:lightbulb-on-outline">
        {help.length ? (
          help.map((h, i) => (
            <Typography key={h} variant="body2" sx={{ mt: 0.75 }}>
              {i + 1} · {h}
            </Typography>
          ))
        ) : (
          <Typography variant="body2" color="text.secondary">
            Open a Pod for every scheduling check against the closest nodes.
          </Typography>
        )}
      </Panel>
    </Box>
  );
}

function StatusCell({ r }: { r: PendingRow }) {
  if (r.nominatedNode) {
    return (
      <Tooltip title="The scheduler is evicting lower-priority Pods on this node to make room">
        <Chip
          size="small"
          color="info"
          variant="outlined"
          label={`Preempting on ${r.nominatedNode}`}
        />
      </Tooltip>
    );
  }
  return (
    <Typography variant="caption" color="text.secondary" component="div">
      {r.schedulingStatus}
    </Typography>
  );
}

function RequestsCell({ r }: { r: PendingRow }) {
  const eph = r.need['ephemeral-storage'];
  return (
    <Box sx={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
      <Typography variant="body2" color={RESOURCE_HUE.cpu}>
        {orNA(r.cpuRequest, formatCpu)} CPU
      </Typography>
      <Typography variant="body2" color={RESOURCE_HUE.memory}>
        {orNA(r.memoryRequest, formatMemory)}
      </Typography>
      {eph !== undefined && (
        <Typography variant="body2" color={RESOURCE_HUE.ephemeral}>
          {formatBytes(eph)} ephemeral
        </Typography>
      )}
    </Box>
  );
}

export function PendingPods() {
  const d = usePendingData();
  const [layoutRef, width] = useElementWidth<HTMLDivElement>();
  const [reason, setReason] = useState<ReasonCategory | 'all'>('all');
  const [selected, setSelected] = useState<PendingRow | null>(null);

  const groups = useMemo(() => {
    const g = groupByReason(d.rows);
    return [...g.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [d.rows]);
  const visible = reason === 'all' ? groups : groups.filter(([k]) => k === reason);

  const columns = useMemo(
    () => [
      {
        id: 'name',
        header: 'Pod',
        accessorFn: (r: PendingRow) => r.pod.name,
        Cell: ({ row }: Cell) => (
          <Box>
            <Button
              size="small"
              sx={{ textTransform: 'none', p: 0, minWidth: 0, textAlign: 'left' }}
              onClick={() => setSelected(row.original)}
            >
              {row.original.pod.name}
            </Button>
            <StatusCell r={row.original} />
          </Box>
        ),
      },
      { id: 'namespace', header: 'Namespace', accessorFn: (r: PendingRow) => r.pod.namespace },
      {
        id: 'age',
        header: 'Age',
        accessorFn: (r: PendingRow) => Date.parse(r.pod.createdAt ?? '') || 0,
        sortDescFirst: false,
        Cell: ({ row }: Cell) => formatAge(row.original.pod.createdAt),
      },
      {
        id: 'requests',
        header: 'Requests',
        accessorFn: (r: PendingRow) => r.memoryRequest ?? -1,
        Cell: ({ row }: Cell) => <RequestsCell r={row.original} />,
      },
      {
        id: 'closest',
        header: 'Closest node',
        accessorFn: (r: PendingRow) => closestText(r, d.allocations),
        Cell: ({ row }: Cell) => (
          <Typography variant="body2" sx={{ whiteSpace: 'normal' }}>
            {closestText(row.original, d.allocations)}
          </Typography>
        ),
      },
      {
        id: 'msg',
        header: 'Scheduler verdict',
        size: MESSAGE_COLUMN_WIDTH,
        accessorFn: (r: PendingRow) => r.failure?.message ?? '',
        Cell: SchedulerMessage,
      },
    ],
    [d.allocations]
  );

  const renderBody = () => {
    if (d.loading && d.rows.length === 0) return <Loader title="Loading pods" />;
    if (d.rows.length === 0) {
      return (
        <Alert severity="success" icon={<Icon icon="mdi:check-circle-outline" width={ICON_LG} />}>
          No Pods are waiting for a node.
        </Alert>
      );
    }
    return (
      <>
        <Box display="flex" gap={1} flexWrap="wrap" mb={GROUP_GAP}>
          <Chip
            label={`All ${d.rows.length}`}
            color={reason === 'all' ? 'primary' : 'default'}
            onClick={() => setReason('all')}
          />
          {groups.map(([k, items]) => (
            <Chip
              key={k}
              label={`${REASON_LABEL[k]} ${items.length}`}
              color={reason === k ? 'primary' : 'default'}
              variant={reason === k ? 'filled' : 'outlined'}
              onClick={() => setReason(k)}
            />
          ))}
        </Box>
        {visible.map(([k, items]) => {
          const cpu = items.reduce((s, r) => s + (r.cpuRequest ?? 0), 0);
          const mem = items.reduce((s, r) => s + (r.memoryRequest ?? 0), 0);
          const eph = items.reduce((s, r) => s + (r.need['ephemeral-storage'] ?? 0), 0);
          return (
            <Paper
              key={k}
              variant="outlined"
              sx={{ mb: GROUP_GAP, borderRadius: GROUP_RADIUS, overflow: 'hidden' }}
            >
              <Box
                display="flex"
                justifyContent="space-between"
                alignItems="center"
                px={2}
                pt={1.5}
              >
                <Typography
                  variant="subtitle1"
                  sx={{ fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: 1 }}
                >
                  <Icon icon="mdi:alert-circle-outline" width={ICON_MD} /> {REASON_LABEL[k]}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {items.length} pod{items.length === 1 ? '' : 's'} · wants {formatCpu(cpu)} CPU,{' '}
                  {formatMemory(mem)} memory
                  {eph > 0 ? `, ${formatBytes(eph)} ephemeral storage` : ''}
                </Typography>
              </Box>
              <Box px={2} pb={HINT_PAD_BOTTOM}>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ display: 'flex', gap: HINT_PAD_BOTTOM, alignItems: 'flex-start' }}
                >
                  <Icon icon="mdi:lightbulb-on-outline" width={ICON_SM} /> {REASON_HINT[k]}
                </Typography>
              </Box>
              <Table data={items} columns={columns as never} enableGlobalFilter={false} />
            </Paper>
          );
        })}
      </>
    );
  };

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH} ref={layoutRef}>
      <PageHeader
        icon="mdi:clock-alert-outline"
        title="Pending Pods"
        subtitle="Why Pods are waiting for a node, grouped by the scheduler's verdict"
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
      {!!d.eventsError && (
        <Alert severity="warning" sx={{ mb: 1 }}>
          {d.eventsErrorKind === 'forbidden'
            ? 'No permission to list events, so scheduler messages fall back to the Pod condition (get, list on events needed).'
            : `Could not load events: ${(d.eventsError as Error).message}`}
        </Alert>
      )}
      <Box
        display="grid"
        gap={2}
        gridTemplateColumns={d.rows.length ? twoColumns(width, MAIN_MIN, SIDE, GAP_PX) : '1fr'}
      >
        <Box minWidth={0}>{renderBody()}</Box>
        {d.rows.length > 0 && (
          <PendingSide groups={groups} nodes={d.allocations} total={d.rows.length} />
        )}
      </Box>
      <PendingPodDialog row={selected} nodes={d.allocations} onClose={() => setSelected(null)} />
    </Box>
  );
}

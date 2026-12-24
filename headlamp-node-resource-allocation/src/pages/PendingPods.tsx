import { Icon } from '@iconify/react';
import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import { Alert, Box, Button, Chip, Paper, Tooltip, Typography } from '@mui/material';
import React, { useMemo, useState } from 'react';
import { PendingPodDialog } from '../components/PendingPodDialog';
import { PageHeader } from '../components/ui';
import { usePendingData } from '../hooks/usePendingData';
import { formatAge } from '../model/age';
import { groupByReason, REASON_HINT, REASON_LABEL, ReasonCategory } from '../model/pending';
import { PendingRow } from '../model/pendingInsight';
import { formatCpu, formatMemory } from '../model/quantity';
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
const MESSAGE_COLUMN_WIDTH = 420;
const MS_PER_SECOND = 1000;
const ICON_SM = 14;
const ICON_MD = 18;
const ICON_LG = 22;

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

export function PendingPods() {
  const d = usePendingData();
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
          <Button
            size="small"
            sx={{ textTransform: 'none', p: 0, minWidth: 0 }}
            onClick={() => setSelected(row.original)}
          >
            {row.original.pod.name}
          </Button>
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
        id: 'cpu',
        header: 'CPU request',
        accessorFn: (r: PendingRow) => r.cpuRequest ?? -1,
        Cell: ({ row }: Cell) => orNA(row.original.cpuRequest, formatCpu),
      },
      {
        id: 'mem',
        header: 'Memory request',
        accessorFn: (r: PendingRow) => r.memoryRequest ?? -1,
        Cell: ({ row }: Cell) => orNA(row.original.memoryRequest, formatMemory),
      },
      {
        id: 'status',
        header: 'Scheduling status',
        accessorFn: (r: PendingRow) => r.schedulingStatus,
        Cell: ({ row }: Cell) =>
          row.original.nominatedNode ? (
            <Tooltip title="The scheduler is evicting lower-priority Pods on this node to make room">
              <Chip
                size="small"
                color="info"
                variant="outlined"
                label={`Preempting on ${row.original.nominatedNode}`}
              />
            </Tooltip>
          ) : (
            row.original.schedulingStatus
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
    []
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
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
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
      {renderBody()}
      <PendingPodDialog row={selected} nodes={d.allocations} onClose={() => setSelected(null)} />
    </Box>
  );
}

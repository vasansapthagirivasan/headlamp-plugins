import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import { Box, Typography } from '@mui/material';
import React, { useMemo } from 'react';
import { formatCpu, formatMemory, formatPercent } from '../model/quantity';
import { KIND_ROUTE, WorkloadRow } from '../model/workloads';
import { HEADLAMP_ROUTES } from '../resources';
import { CapacityBar } from './CapacityBar';
import { LONG_LIST_ROWS } from './layout';
import { EfficiencyBadge, KindLabel } from './ui';

const { Table, Link } = CommonComponents;
const CELL_MIN_WIDTH = 150;
const BAR_HEIGHT = 6;
const BAR_GAP = 0.5;
type Cell = { row: { original: WorkloadRow } };

function NameCell({ r }: { r: WorkloadRow }) {
  const route = r.kind === 'Namespace' ? HEADLAMP_ROUTES.namespace : KIND_ROUTE[r.kind];
  const params =
    r.kind === 'Namespace' ? { name: r.name } : { namespace: r.namespace, name: r.name };
  return (
    <Box>
      {route ? (
        <Link routeName={route} params={params}>
          <b>{r.name}</b>
        </Link>
      ) : (
        <b>{r.name}</b>
      )}
      <Box>
        <KindLabel kind={r.kind} />
      </Box>
    </Box>
  );
}

function Amount({
  req,
  used,
  fmt,
  share,
}: {
  req: number;
  used: number | null;
  fmt: (n: number) => string;
  share: number | null;
}) {
  // Same visual language as the node bars: fill = requested share, stripe = used share.
  const usedShare = share !== null && used !== null && req > 0 ? share * (used / req) : null;
  return (
    <Box minWidth={CELL_MIN_WIDTH}>
      <Typography variant="body2" sx={{ fontWeight: 'bold', fontVariantNumeric: 'tabular-nums' }}>
        {fmt(req)}
      </Typography>
      <Typography variant="caption" color="text.secondary" component="div" noWrap>
        requested · {used === null ? 'n/a' : fmt(used)} used
      </Typography>
      <Box mt={BAR_GAP}>
        <CapacityBar
          requestPct={share}
          usagePct={usedShare}
          height={BAR_HEIGHT}
          label={`${formatPercent(share)} of allocatable requested by this row`}
        />
      </Box>
    </Box>
  );
}

/** Shared by the Workloads page (workload or namespace view) and the node page. */
export function WorkloadTable({
  rows,
  namespaceColumn = true,
  emptyMessage,
}: {
  rows: WorkloadRow[];
  namespaceColumn?: boolean;
  emptyMessage?: string;
}) {
  const columns = useMemo(
    () =>
      [
        {
          id: 'name',
          header: 'Name',
          accessorKey: 'name',
          Cell: ({ row }: Cell) => <NameCell r={row.original} />,
        },
        namespaceColumn && { id: 'namespace', header: 'Namespace', accessorKey: 'namespace' },
        {
          id: 'pods',
          header: 'Pods',
          accessorFn: (r: WorkloadRow) => r.pods,
          Cell: ({ row }: Cell) => {
            const r = row.original;
            return (
              <Box>
                <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                  {r.running}
                  <Typography component="span" variant="caption" color="text.secondary">
                    {' '}
                    running / {r.pods}
                  </Typography>
                </Typography>
                {r.pending > 0 && (
                  <Typography variant="caption" color="error.main">
                    {r.pending} pending
                  </Typography>
                )}
                {r.kind !== 'Pod' && (
                  <Typography variant="caption" color="text.secondary" component="div">
                    on {r.nodes} node{r.nodes === 1 ? '' : 's'}
                  </Typography>
                )}
              </Box>
            );
          },
        },
        {
          id: 'cpuRequest',
          header: 'CPU',
          accessorFn: (r: WorkloadRow) => r.cpuRequest,
          Cell: ({ row }: Cell) => (
            <Amount
              req={row.original.cpuRequest}
              used={row.original.cpuUsage}
              fmt={formatCpu}
              share={row.original.cpuShare}
            />
          ),
        },
        {
          id: 'cpuEfficiency',
          header: 'CPU efficiency',
          accessorFn: (r: WorkloadRow) => r.cpuEfficiency ?? -1,
          Cell: ({ row }: Cell) => <EfficiencyBadge pct={row.original.cpuEfficiency} />,
        },
        {
          id: 'memoryRequest',
          header: 'Memory',
          accessorFn: (r: WorkloadRow) => r.memoryRequest,
          Cell: ({ row }: Cell) => (
            <Amount
              req={row.original.memoryRequest}
              used={row.original.memoryUsage}
              fmt={formatMemory}
              share={row.original.memoryShare}
            />
          ),
        },
        {
          id: 'memoryEfficiency',
          header: 'Memory efficiency',
          accessorFn: (r: WorkloadRow) => r.memoryEfficiency ?? -1,
          Cell: ({ row }: Cell) => <EfficiencyBadge pct={row.original.memoryEfficiency} />,
        },
        {
          id: 'limits',
          header: 'Limits',
          accessorFn: (r: WorkloadRow) => r.cpuLimit,
          Cell: ({ row }: Cell) => (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {row.original.cpuLimit ? formatCpu(row.original.cpuLimit) : 'none'} CPU
              <br />
              {row.original.memoryLimit ? formatMemory(row.original.memoryLimit) : 'none'} mem
            </Typography>
          ),
        },
        {
          id: 'qos',
          header: 'QoS',
          accessorFn: (r: WorkloadRow) => r.qos.BestEffort,
          Cell: ({ row }: Cell) => {
            const q = row.original.qos;
            const parts = [
              q.Guaranteed && `${q.Guaranteed} Guaranteed`,
              q.Burstable && `${q.Burstable} Burstable`,
              q.BestEffort && `${q.BestEffort} BestEffort`,
            ].filter(Boolean);
            return (
              <Typography
                variant="caption"
                color={q.BestEffort ? 'warning.main' : 'text.secondary'}
              >
                {parts.join(', ')}
              </Typography>
            );
          },
        },
      ].filter(Boolean),
    [namespaceColumn]
  );
  return (
    <Table
      data={rows}
      columns={columns as never}
      initialState={{ sorting: [{ id: 'cpuRequest', desc: true }] }}
      rowsPerPage={LONG_LIST_ROWS}
      enableGlobalFilter
      emptyMessage={emptyMessage ?? 'Nothing to show'}
    />
  );
}

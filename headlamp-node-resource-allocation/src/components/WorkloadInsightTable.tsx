import { Icon } from '@iconify/react';
import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import { Box, Chip, Link as MuiLink, Tooltip, Typography } from '@mui/material';
import React, { useMemo } from 'react';
import { formatCpu, formatMemory, formatPercent } from '../model/quantity';
import {
  Health,
  HEALTH_LABEL,
  HEALTH_SEVERITY,
  OVER_PROVISIONED_BELOW,
  Provisioning,
  PROVISIONING_LABEL,
  PROVISIONING_RULE,
  Severity,
  UNDER_PROVISIONED_ABOVE,
  WorkloadInsight,
} from '../model/workloadInsights';
import { KIND_ROUTE } from '../model/workloads';
import { AllocationBar } from './AllocationBar';
import { LONG_LIST_ROWS } from './layout';
import { ResourceKind, STATUS_COLOR } from './palette';
import { KindLabel } from './ui';

const { Table, Link } = CommonComponents;
type Cell = { row: { original: WorkloadInsight } };
const CELL_MIN_WIDTH = 190;
const BAR_HEIGHT = 16;

const SEVERITY_CHIP: Record<Severity, 'success' | 'info' | 'warning' | 'error'> = {
  ok: 'success',
  info: 'info',
  warning: 'warning',
  error: 'error',
};

const PROVISIONING_TONE: Record<Provisioning, string> = {
  well: STATUS_COLOR.ok,
  over: STATUS_COLOR.warning,
  under: STATUS_COLOR.error,
  'no-requests': STATUS_COLOR.warning,
  unknown: STATUS_COLOR.neutral,
};

export function HealthChip({ health, reasons }: { health: Health; reasons: string[] }) {
  return (
    <Tooltip
      title={
        reasons.length
          ? reasons.join(' · ')
          : 'Ready replicas match desired; no restarts or OOM kills'
      }
    >
      <Chip
        size="small"
        variant="outlined"
        color={SEVERITY_CHIP[HEALTH_SEVERITY[health]]}
        label={HEALTH_LABEL[health]}
      />
    </Tooltip>
  );
}

export function ProvisioningChip({ p }: { p: Provisioning }) {
  return (
    <Tooltip title={`${PROVISIONING_RULE[p]} Based on the current usage snapshot.`}>
      <Box
        component="span"
        px={0.75}
        py={0.25}
        borderRadius={1}
        fontSize={12}
        fontWeight={600}
        color={PROVISIONING_TONE[p]}
        border={`1px solid ${PROVISIONING_TONE[p]}`}
        sx={{ whiteSpace: 'nowrap' }}
      >
        {PROVISIONING_LABEL[p]}
      </Box>
    </Tooltip>
  );
}

function ResourceCell({
  resource,
  req,
  used,
  fmt,
}: {
  resource: ResourceKind;
  req: number;
  used: number | null;
  fmt: (n: number) => string;
}) {
  return (
    <Box minWidth={CELL_MIN_WIDTH}>
      <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }} noWrap>
        <b>{req ? fmt(req) : 'no request'}</b>
        <Typography component="span" variant="caption" color="text.secondary">
          {req ? ' req' : ''} · {used === null ? 'n/a' : fmt(used)} used
        </Typography>
      </Typography>
      {req > 0 && (
        <Box mt={0.5}>
          <AllocationBar
            resource={resource}
            track={req}
            request={req}
            usage={used}
            format={fmt}
            height={BAR_HEIGHT}
            trackLabel="requested"
          />
        </Box>
      )}
    </Box>
  );
}

function Efficiency({ cpu, mem }: { cpu: number | null; mem: number | null }) {
  const tone = (pct: number | null) => {
    if (pct === null) return STATUS_COLOR.neutral;
    if (pct > UNDER_PROVISIONED_ABOVE) return STATUS_COLOR.error;
    return pct < OVER_PROVISIONED_BELOW ? STATUS_COLOR.warning : STATUS_COLOR.ok;
  };
  return (
    <Tooltip title="Actual usage ÷ requests of pods with a metrics sample">
      <Typography
        variant="caption"
        component="div"
        sx={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}
      >
        <Box component="span" color={tone(cpu)}>
          CPU {formatPercent(cpu)}
        </Box>
        <br />
        <Box component="span" color={tone(mem)}>
          Mem {formatPercent(mem)}
        </Box>
      </Typography>
    </Tooltip>
  );
}

const qosText = (w: WorkloadInsight): string => {
  const entries = Object.entries(w.qos).filter(([, n]) => n > 0);
  if (entries.length === 1) return entries[0][0];
  return entries.map(([q, n]) => `${n} ${q}`).join(', ') || '—';
};

const replicasText = (w: WorkloadInsight): string => {
  if (w.desired !== null) return `${w.ready} / ${w.desired}`;
  if (w.kind === 'CronJob') return `${w.pods} active`;
  return `${w.ready} / ${w.pods}`;
};

/** Under the name: why a search matched, who manages the controller, standalone Pods. */
function NameNotes({ w, reason }: { w: WorkloadInsight; reason?: string }) {
  const managedBy = w.object?.managedBy;
  if (!reason && !managedBy && w.kind !== 'Pod') return null;
  return (
    <Box display="flex" gap={0.75} flexWrap="wrap" alignItems="center" mt={0.25}>
      {w.kind === 'Pod' && (
        <Tooltip title="No controller owns this Pod: if its node is drained or fails, it is deleted and not recreated anywhere.">
          <Chip size="small" variant="outlined" color="warning" label="standalone" />
        </Tooltip>
      )}
      {managedBy && (
        <Typography variant="caption" color="text.secondary">
          managed by {managedBy.kind} {managedBy.name}
        </Typography>
      )}
      {reason && (
        <Typography variant="caption" color="text.secondary">
          matched <b>{reason}</b>
        </Typography>
      )}
    </Box>
  );
}

export function WorkloadInsightTable({
  rows,
  reasons,
  onOpen,
  emptyMessage,
}: {
  rows: WorkloadInsight[];
  /** Workload key -> why the search matched it. */
  reasons?: Map<string, string>;
  onOpen: (w: WorkloadInsight) => void;
  emptyMessage?: string;
}) {
  const columns = useMemo(
    () => [
      {
        id: 'name',
        gridTemplate: 'minmax(170px, 1.4fr)',
        header: 'Workload',
        accessorKey: 'name',
        Cell: ({ row }: Cell) => {
          const w = row.original;
          const route = KIND_ROUTE[w.kind];
          return (
            <Box minWidth={160}>
              <Box display="flex" alignItems="center" gap={0.5}>
                <MuiLink
                  component="button"
                  onClick={() => onOpen(w)}
                  sx={{ fontWeight: 'bold', textAlign: 'left' }}
                  underline="hover"
                >
                  {w.name}
                </MuiLink>
                {route && (
                  <Tooltip title={`Open the ${w.kind} in Headlamp`}>
                    <Box component="span" display="inline-flex" color="text.secondary">
                      <Link routeName={route} params={{ namespace: w.namespace, name: w.name }}>
                        <Icon icon="mdi:open-in-new" width={14} />
                      </Link>
                    </Box>
                  </Tooltip>
                )}
              </Box>
              <NameNotes w={w} reason={reasons?.get(w.key)} />
            </Box>
          );
        },
      },
      {
        id: 'namespace',
        gridTemplate: 'minmax(100px, 0.8fr)',
        header: 'Namespace',
        accessorKey: 'namespace',
      },
      {
        id: 'kind',
        gridTemplate: 'minmax(110px, 0.8fr)',
        header: 'Kind',
        accessorKey: 'kind',
        Cell: ({ row }: Cell) => <KindLabel kind={row.original.kind} />,
      },
      {
        id: 'health',
        gridTemplate: 'minmax(110px, 0.7fr)',
        header: 'Health',
        accessorFn: (w: WorkloadInsight) => HEALTH_SEVERITY[w.health],
        Cell: ({ row }: Cell) => (
          <HealthChip health={row.original.health} reasons={row.original.healthReasons} />
        ),
      },
      {
        id: 'provisioning',
        gridTemplate: 'minmax(140px, 0.8fr)',
        header: 'Provisioning',
        accessorFn: (w: WorkloadInsight) => w.provisioning,
        Cell: ({ row }: Cell) => <ProvisioningChip p={row.original.provisioning} />,
      },
      {
        id: 'replicas',
        gridTemplate: 'minmax(80px, 0.5fr)',
        header: 'Replicas',
        accessorFn: (w: WorkloadInsight) => w.desired ?? w.pods,
        Cell: ({ row }: Cell) => (
          <Tooltip title="Ready / desired from the controller (pods for Jobs and standalone Pods)">
            <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>
              {replicasText(row.original)}
            </Typography>
          </Tooltip>
        ),
      },
      {
        id: 'cpuRequest',
        gridTemplate: 'minmax(210px, 1.6fr)',
        header: 'CPU (request vs used)',
        accessorFn: (w: WorkloadInsight) => w.cpuRequest,
        Cell: ({ row }: Cell) => (
          <ResourceCell
            resource="cpu"
            req={row.original.cpuRequest}
            used={row.original.cpuUsage}
            fmt={formatCpu}
          />
        ),
      },
      {
        id: 'memoryRequest',
        gridTemplate: 'minmax(210px, 1.6fr)',
        header: 'Memory (request vs used)',
        accessorFn: (w: WorkloadInsight) => w.memoryRequest,
        Cell: ({ row }: Cell) => (
          <ResourceCell
            resource="memory"
            req={row.original.memoryRequest}
            used={row.original.memoryUsage}
            fmt={formatMemory}
          />
        ),
      },
      {
        id: 'efficiency',
        gridTemplate: 'minmax(90px, 0.6fr)',
        header: 'Efficiency',
        accessorFn: (w: WorkloadInsight) => w.cpuEfficiency ?? -1,
        Cell: ({ row }: Cell) => (
          <Efficiency cpu={row.original.cpuEfficiency} mem={row.original.memoryEfficiency} />
        ),
      },
      {
        id: 'limits',
        gridTemplate: 'minmax(100px, 0.7fr)',
        header: 'Limits',
        accessorFn: (w: WorkloadInsight) => w.memoryLimit,
        Cell: ({ row }: Cell) => (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}
          >
            {row.original.cpuLimit ? formatCpu(row.original.cpuLimit) : 'none'} CPU
            <br />
            {row.original.memoryLimit ? formatMemory(row.original.memoryLimit) : 'none'} mem
          </Typography>
        ),
      },
      {
        id: 'qos',
        gridTemplate: 'minmax(90px, 0.6fr)',
        header: 'QoS',
        accessorFn: (w: WorkloadInsight) => qosText(w),
        Cell: ({ row }: Cell) => (
          <Typography
            variant="caption"
            color={row.original.qos.BestEffort ? 'warning.main' : 'text.secondary'}
          >
            {qosText(row.original)}
          </Typography>
        ),
      },
    ],
    [onOpen, reasons]
  );
  return (
    <Table
      data={rows}
      columns={columns as never}
      initialState={{ sorting: [{ id: 'cpuRequest', desc: true }] }}
      rowsPerPage={LONG_LIST_ROWS}
      emptyMessage={emptyMessage ?? 'Nothing to show'}
    />
  );
}

import { Icon } from '@iconify/react';
import { Box, Typography, useTheme } from '@mui/material';
import React from 'react';
import { formatPercent } from '../model/quantity';
import { CapacityBar } from './CapacityBar';
import { ResourceKind } from './palette';
import { Metric, Panel, useRequestColor, useUsageColor } from './ui';

export interface CapacityFigures {
  allocatable: number | null;
  capacity?: number | null;
  requests: number;
  limits: number;
  usage: number | null;
  requestPct: number | null;
  usagePct: number | null;
  /** Schedulable headroom, computed by the model (per node, open nodes only). */
  free: number | null;
  freeHint: string;
  /** Per-pod requested-but-unused; null without PodMetrics. */
  idle: number | null;
  idleHint?: string;
}

/** Hero panel: big request %, the capacity bar, and the numbers an operator asks next. */
export function CapacityPanel(props: {
  title: string;
  icon: string;
  f: CapacityFigures;
  format: (n: number) => string;
  usageAvailable: boolean;
  resource: ResourceKind;
  /** Where "Actually used" comes from. */
  usageHint?: string;
}) {
  const { f, format } = props;
  const theme = useTheme();
  const requestColor = useRequestColor()(f.requestPct);
  const usageColor = useUsageColor(props.resource);
  const overcommit = f.allocatable ? f.limits / f.allocatable : null;
  const reserved = f.capacity && f.allocatable ? f.capacity - f.allocatable : null;
  return (
    <Panel
      title={props.title}
      icon={props.icon}
      accent={requestColor}
      actions={
        reserved !== null && reserved > 0 ? (
          <Typography variant="caption" color="text.secondary">
            capacity {format(f.capacity!)} · {format(reserved)} reserved for system
          </Typography>
        ) : undefined
      }
    >
      <Box display="flex" alignItems="baseline" gap={1.5} flexWrap="wrap" mb={1}>
        <Typography
          variant="h3"
          component="div"
          sx={{ fontWeight: 700, color: requestColor, fontVariantNumeric: 'tabular-nums' }}
        >
          {formatPercent(f.requestPct)}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          requested · {format(f.requests)} of{' '}
          {f.allocatable === null ? 'N/A' : format(f.allocatable)} allocatable
        </Typography>
      </Box>
      <CapacityBar
        requestPct={f.requestPct}
        usagePct={props.usageAvailable ? f.usagePct : null}
        height={14}
        resource={props.resource}
      />
      <Box display="grid" gridTemplateColumns="repeat(auto-fit, minmax(120px, 1fr))" gap={2} mt={2}>
        <Metric
          label="Actually used"
          color={usageColor}
          value={
            props.usageAvailable && f.usage !== null
              ? `${format(f.usage)} · ${formatPercent(f.usagePct)}`
              : 'Unavailable'
          }
          hint={props.usageHint ?? 'From metrics.k8s.io. Not a scheduling signal.'}
        />
        <Metric
          label="Free to schedule"
          value={f.free === null ? 'N/A' : format(f.free)}
          hint={f.freeHint}
        />
        <Metric
          label="Limits"
          value={
            <Box component="span" display="inline-flex" alignItems="center" gap={0.5}>
              {format(f.limits)}
              {overcommit !== null && overcommit > 1 && (
                <Typography component="span" variant="caption" color={theme.palette.warning.main}>
                  <Icon icon="mdi:arrow-up-bold" width={12} /> {overcommit.toFixed(1)}× overcommit
                </Typography>
              )}
            </Box>
          }
          hint="Sum of limits. Above allocatable is allowed (overcommit) but risks throttling or OOM."
        />
        <Metric
          label="Requested but idle"
          value={f.idle === null ? 'N/A' : format(f.idle)}
          hint={
            f.idleHint ??
            'Sum over pods of request minus current use (PodMetrics snapshot): the right-sizing opportunity.'
          }
        />
      </Box>
    </Panel>
  );
}

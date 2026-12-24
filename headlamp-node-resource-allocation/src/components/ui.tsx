/** Small shared building blocks so every page shares one visual language. */
import { Icon } from '@iconify/react';
import { alpha, Box, Button, Chip, Paper, Tooltip, Typography, useTheme } from '@mui/material';
import React from 'react';
import { formatPercent } from '../model/quantity';
import { LEVEL_COLOR, levelFor } from '../model/thresholds';
import { EfficiencyBand, efficiencyBand } from '../model/workloads';

/** Request colour: the warning band, or the theme primary while no band applies. */
export function useRequestColor(): (pct: number | null) => string {
  const theme = useTheme();
  return pct => {
    const level = levelFor(pct);
    return level === 'unknown' ? theme.palette.primary.main : LEVEL_COLOR[level];
  };
}

/** Actual-usage colour. Deliberately not a warning colour: usage is not allocation. */
export function useUsageColor(): string {
  return useTheme().palette.info.main;
}

export function PageHeader(props: {
  title: string;
  subtitle?: React.ReactNode;
  icon: string;
  lastUpdated: number | null;
  refreshLabel: string;
  onRefresh: () => void;
  loading?: boolean;
}) {
  const theme = useTheme();
  const time = props.lastUpdated ? new Date(props.lastUpdated).toLocaleTimeString() : '—';
  return (
    <Box display="flex" alignItems="center" gap={2} flexWrap="wrap" mb={2.5}>
      <Box
        width={44}
        height={44}
        borderRadius={2}
        display="flex"
        alignItems="center"
        justifyContent="center"
        bgcolor={alpha(theme.palette.primary.main, 0.12)}
        color={theme.palette.primary.main}
      >
        <Icon icon={props.icon} width={26} />
      </Box>
      <Box flex={1} minWidth={220}>
        <Typography variant="h4" component="h1" sx={{ fontWeight: 600, lineHeight: 1.2 }}>
          {props.title}
        </Typography>
        {props.subtitle && (
          <Typography variant="body2" color="text.secondary">
            {props.subtitle}
          </Typography>
        )}
      </Box>
      <Tooltip title={props.refreshLabel}>
        <Chip
          variant="outlined"
          size="small"
          icon={<Icon icon="mdi:clock-outline" width={16} />}
          label={`Updated ${time}`}
        />
      </Tooltip>
      <Button
        variant="contained"
        size="small"
        disableElevation
        onClick={props.onRefresh}
        startIcon={<Icon icon="mdi:refresh" width={18} />}
        disabled={props.loading}
      >
        Refresh
      </Button>
    </Box>
  );
}

export function Panel(props: {
  title?: React.ReactNode;
  icon?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  pad?: boolean;
  accent?: string;
}) {
  const theme = useTheme();
  return (
    <Paper
      variant="outlined"
      sx={{
        borderRadius: 2,
        overflow: 'hidden',
        borderTop: props.accent ? `3px solid ${props.accent}` : undefined,
        bgcolor: theme.palette.background.paper,
      }}
    >
      {(props.title || props.actions) && (
        <Box
          display="flex"
          alignItems="center"
          gap={1}
          px={2}
          pt={1.5}
          pb={props.pad === false ? 1.5 : 0.5}
        >
          {props.icon && <Icon icon={props.icon} width={18} color={theme.palette.text.secondary} />}
          <Typography variant="subtitle1" sx={{ fontWeight: 600, flex: 1 }}>
            {props.title}
          </Typography>
          {props.actions}
        </Box>
      )}
      <Box px={props.pad === false ? 0 : 2} pb={props.pad === false ? 0 : 2}>
        {props.children}
      </Box>
    </Paper>
  );
}

export function StatTile(props: {
  icon: string;
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  tone?: 'default' | 'danger' | 'warning' | 'success';
  footer?: React.ReactNode;
}) {
  const theme = useTheme();
  const tone =
    props.tone === 'danger'
      ? theme.palette.error.main
      : props.tone === 'warning'
      ? theme.palette.warning.main
      : props.tone === 'success'
      ? theme.palette.success.main
      : theme.palette.text.secondary;
  return (
    <Paper variant="outlined" sx={{ borderRadius: 2, p: 1.75, height: '100%' }}>
      <Box display="flex" alignItems="center" gap={1} mb={0.75}>
        <Box
          width={28}
          height={28}
          borderRadius={1.5}
          display="flex"
          alignItems="center"
          justifyContent="center"
          bgcolor={alpha(tone, 0.12)}
          color={tone}
        >
          <Icon icon={props.icon} width={18} />
        </Box>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ textTransform: 'uppercase', letterSpacing: 0.6, fontWeight: 600 }}
        >
          {props.label}
        </Typography>
      </Box>
      <Typography
        variant="h5"
        sx={{ fontWeight: 600, color: props.tone === 'danger' ? tone : undefined }}
      >
        {props.value}
      </Typography>
      {props.sub && (
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.25 }}>
          {props.sub}
        </Typography>
      )}
      {props.footer && <Box mt={1}>{props.footer}</Box>}
    </Paper>
  );
}

/** Tiny "label: value" pair used inside panels. */
export function Metric(props: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  color?: string;
}) {
  const body = (
    <Box>
      <Typography
        variant="caption"
        color="text.secondary"
        component="div"
        sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}
      >
        {props.color && (
          <Box
            component="span"
            width={8}
            height={8}
            borderRadius="50%"
            bgcolor={props.color}
            display="inline-block"
          />
        )}
        {props.label}
      </Typography>
      <Typography variant="body1" sx={{ fontWeight: 600 }}>
        {props.value}
      </Typography>
    </Box>
  );
  return props.hint ? <Tooltip title={props.hint}>{body}</Tooltip> : body;
}

const BAND: Record<
  EfficiencyBand,
  { label: string; icon: string; color: 'default' | 'success' | 'warning' | 'error' | 'info' }
> = {
  idle: { label: 'Idle', icon: 'mdi:sleep', color: 'warning' },
  low: { label: 'Low', icon: 'mdi:trending-down', color: 'info' },
  healthy: { label: 'Healthy', icon: 'mdi:check-circle-outline', color: 'success' },
  over: { label: 'Over', icon: 'mdi:fire', color: 'error' },
  unknown: { label: 'N/A', icon: 'mdi:help-circle-outline', color: 'default' },
};

/** used ÷ requested, with a band: idle (<10%), low (<40%), healthy (≤100%), over (>100%). */
export function EfficiencyBadge({ pct }: { pct: number | null }) {
  const band = BAND[efficiencyBand(pct)];
  return (
    <Tooltip
      title={
        pct === null
          ? 'No requests or no metrics'
          : pct > 100
          ? 'Using more than requested: risk of CPU throttling or memory eviction'
          : `${formatPercent(pct)} of requested is actually used`
      }
    >
      <Chip
        size="small"
        variant="outlined"
        color={band.color}
        icon={<Icon icon={band.icon} width={14} />}
        label={pct === null ? band.label : formatPercent(pct)}
        sx={{ fontVariantNumeric: 'tabular-nums' }}
      />
    </Tooltip>
  );
}

export const KIND_ICON: Record<string, string> = {
  Deployment: 'mdi:rocket-launch-outline',
  StatefulSet: 'mdi:database-outline',
  DaemonSet: 'mdi:lan',
  Job: 'mdi:play-box-outline',
  CronJob: 'mdi:calendar-clock',
  ReplicaSet: 'mdi:content-copy',
  Pod: 'mdi:cube-outline',
  'Static pod': 'mdi:pin-outline',
  Namespace: 'mdi:folder-outline',
};

export function KindLabel({ kind }: { kind: string }) {
  return (
    <Box display="inline-flex" alignItems="center" gap={0.5} color="text.secondary">
      <Icon icon={KIND_ICON[kind] ?? 'mdi:shape-outline'} width={16} />
      <Typography variant="caption">{kind}</Typography>
    </Box>
  );
}

export function Legend() {
  const request = useRequestColor()(50);
  const usage = useUsageColor();
  const theme = useTheme();
  return (
    <Box display="flex" gap={2} flexWrap="wrap" alignItems="center">
      {[
        ['Requested (scheduling)', request],
        ['Actually used', usage],
      ].map(([label, color]) => (
        <Box key={label} display="flex" alignItems="center" gap={0.75}>
          <Box width={14} height={8} borderRadius={1} bgcolor={color} />
          <Typography variant="caption" color="text.secondary">
            {label}
          </Typography>
        </Box>
      ))}
      <Box display="flex" alignItems="center" gap={0.75}>
        <Box width={2} height={12} bgcolor={theme.palette.text.primary} />
        <Typography variant="caption" color="text.secondary">
          100% of allocatable
        </Typography>
      </Box>
    </Box>
  );
}

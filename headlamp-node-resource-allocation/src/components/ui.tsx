/** Small shared building blocks so every page shares one visual language. */
import { Icon } from '@iconify/react';
import { Router } from '@kinvolk/headlamp-plugin/lib';
import {
  alpha,
  Box,
  Button,
  Chip,
  IconButton,
  Paper,
  Tab,
  Tabs,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import React, { useState } from 'react';
import { useHistory, useLocation } from 'react-router-dom';
import { formatPercent } from '../model/quantity';
import { DEFAULT_THRESHOLDS, LEVEL_COLOR, levelFor } from '../model/thresholds';
import { EfficiencyBand, efficiencyBand } from '../model/workloads';
import { NAV } from '../resources';
import { RESOURCE_HUE, RESOURCE_LABEL, ResourceKind, STRIPES } from './palette';
import { SettingsDialog } from './SettingsDialog';

/** Request colour: the warning band, or the theme primary while no band applies. */
export function useRequestColor(): (pct: number | null) => string {
  const theme = useTheme();
  return pct => {
    const level = levelFor(pct);
    return level === 'unknown' ? theme.palette.primary.main : LEVEL_COLOR[level];
  };
}

/** Neutral usage colour for bars that mix resources (never a resource hue or a warning colour). */
const NEUTRAL_USAGE = '#E5E7EB';

/** Actual-usage colour: the resource's hue, or neutral when the bar is not about one resource. */
export function useUsageColor(resource?: ResourceKind): string {
  return resource ? RESOURCE_HUE[resource] : NEUTRAL_USAGE;
}

/** Tab strip linking every plugin page; the active tab follows the URL. */
export function PluginNav() {
  const history = useHistory();
  const location = useLocation();
  const urls = NAV.map(n => ({ ...n, url: Router.createRouteURL(n.route) }));
  // Longest matching prefix wins, so /workloads beats the Nodes base path.
  const active = [...urls]
    .sort((a, b) => b.url.length - a.url.length)
    .find(n => location.pathname === n.url || location.pathname.startsWith(`${n.url}/`));
  const value = active?.route ?? false;
  return (
    <Tabs
      value={value}
      onChange={(_, route: string) => {
        const target = urls.find(u => u.route === route);
        if (target) history.push(target.url);
      }}
      variant="scrollable"
      scrollButtons="auto"
      sx={{ mb: 2, borderBottom: 1, borderColor: 'divider', minHeight: 40 }}
    >
      {urls.map(n => (
        <Tab
          key={n.route}
          value={n.route}
          label={n.label}
          icon={<Icon icon={n.icon} width={18} />}
          iconPosition="start"
          sx={{ minHeight: 40, textTransform: 'none', fontWeight: 600 }}
        />
      ))}
    </Tabs>
  );
}

export function PageHeader(props: {
  title: string;
  subtitle?: React.ReactNode;
  icon: string;
  lastUpdated: number | null;
  refreshLabel: string;
  onRefresh: () => void;
  loading?: boolean;
  /** Status chips shown under the title (Ready / NotReady / cordoned / Pending). */
  pills?: React.ReactNode;
}) {
  const theme = useTheme();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const time = props.lastUpdated ? new Date(props.lastUpdated).toLocaleTimeString() : '—';
  return (
    <>
      <Box display="flex" alignItems="center" gap={2} flexWrap="wrap" mb={1.5}>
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
          {props.pills && (
            <Box display="flex" gap={0.75} flexWrap="wrap" mt={0.75}>
              {props.pills}
            </Box>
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
        <Tooltip title="Refresh interval and Prometheus settings">
          <IconButton size="small" aria-label="Settings" onClick={() => setSettingsOpen(true)}>
            <Icon icon="mdi:cog-outline" width={20} />
          </IconButton>
        </Tooltip>
      </Box>
      <PluginNav />
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </>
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
        overflowX: 'auto',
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
  /** Resource hue for the icon (CPU, memory, storage tiles); the tone still colours nothing else. */
  accent?: string;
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
  const iconColor = props.accent ?? tone;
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
          bgcolor={alpha(iconColor, 0.12)}
          color={iconColor}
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

const SWATCH_W = 18;
const SWATCH_H = 10;
const SWATCH_TICK = 2;
const LEGEND_IDLE_ALPHA = 0.38;
const LEGEND_GREY = '#9CA3AF';

/** A grey sample of one bar shape: the shape, not the colour, carries the meaning. */
function ShapeSwatch(props: { fill: number; tint?: boolean; stripes?: boolean; tick?: boolean }) {
  const theme = useTheme();
  return (
    <Box
      position="relative"
      width={SWATCH_W}
      height={SWATCH_H}
      borderRadius={0.5}
      overflow="hidden"
      bgcolor={alpha(theme.palette.text.primary, 0.14)}
    >
      {props.fill > 0 && (
        <Box
          position="absolute"
          left={0}
          top={0}
          bottom={0}
          width={`${props.fill}%`}
          bgcolor={props.tint ? alpha(LEGEND_GREY, LEGEND_IDLE_ALPHA) : LEGEND_GREY}
          sx={props.stripes ? { backgroundImage: STRIPES } : undefined}
        />
      )}
      {props.tick && (
        <Box
          position="absolute"
          top={0}
          bottom={0}
          left="60%"
          width={SWATCH_TICK}
          bgcolor={theme.palette.common.white}
        />
      )}
    </Box>
  );
}

function LegendItem(props: { tip: string; swatch: React.ReactNode; label: string }) {
  return (
    <Tooltip title={props.tip}>
      <Box display="flex" alignItems="center" gap={0.75}>
        {props.swatch}
        <Typography variant="caption" color="text.secondary">
          {props.label}
        </Typography>
      </Box>
    </Tooltip>
  );
}

const HALF = 50;
const MOST = 70;
const ALL = 100;

/**
 * Explains every colour and shape of <AllocationBar />. Show it wherever the bar appears.
 * `resources` lists the hues on the page; `free={false}` for bars scaled to a workload's own
 * request, which have no schedulable segment; `limit={false}` where no limit tick is drawn.
 */
export function Legend({
  free = true,
  limit = true,
  resources = ['cpu', 'memory'],
}: { free?: boolean; limit?: boolean; resources?: ResourceKind[] } = {}) {
  return (
    <Box display="flex" gap={2} flexWrap="wrap" alignItems="center">
      {resources.map(r => (
        <Box key={r} display="flex" alignItems="center" gap={0.75}>
          <Box width={SWATCH_H} height={SWATCH_H} borderRadius={0.5} bgcolor={RESOURCE_HUE[r]} />
          <Typography variant="caption" color="text.secondary">
            {RESOURCE_LABEL[r]}
          </Typography>
        </Box>
      ))}
      <LegendItem
        tip="Requested but not used right now. Still reserved: the scheduler will NOT place other Pods here"
        swatch={<ShapeSwatch fill={MOST} tint />}
        label="Requested (reserved)"
      />
      <LegendItem
        tip="Real-time consumption: metrics-server for CPU and memory, kubelet stats for storage"
        swatch={<ShapeSwatch fill={HALF} />}
        label="Actual usage"
      />
      <LegendItem
        tip="Usage above the request. Not reserved: CPU is throttled, memory and ephemeral storage are evicted first under pressure"
        swatch={<ShapeSwatch fill={ALL} stripes />}
        label="Above request"
      />
      {limit && (
        <LegendItem
          tip="Sum of container limits. A › at the end means the limits are beyond what the bar shows"
          swatch={<ShapeSwatch fill={0} tick />}
          label="Limit (› beyond)"
        />
      )}
      {free && (
        <LegendItem
          tip="Allocatable minus requests: what the scheduler can still hand out"
          swatch={<ShapeSwatch fill={0} />}
          label="Free to schedule"
        />
      )}
    </Box>
  );
}

/** Request-percentage colour bands, shown only when levelFor() returns bands. */
export function ThresholdLegend() {
  const t = DEFAULT_THRESHOLDS;
  if (levelFor(0) === 'unknown') {
    return (
      <Tooltip title="Request warning bands come from levelFor() in model/thresholds.ts, which is not implemented yet">
        <Typography variant="caption" color="text.secondary">
          Thresholds: not configured
        </Typography>
      </Tooltip>
    );
  }
  const bands: Array<[string, string]> = [
    [LEVEL_COLOR[levelFor(t.warn - 1)], `< ${t.warn}%`],
    [LEVEL_COLOR[levelFor((t.warn + t.high) / 2)], `${t.warn}–${t.high}%`],
    [LEVEL_COLOR[levelFor((t.high + t.critical) / 2)], `${t.high}–${t.critical}%`],
    [LEVEL_COLOR[levelFor(t.critical + 1)], `> ${t.critical}%`],
  ];
  return (
    <Box display="flex" gap={1.25} alignItems="center" flexWrap="wrap">
      <Typography variant="caption" color="text.secondary">
        Request thresholds:
      </Typography>
      {bands.map(([color, label]) => (
        <Box key={label} display="flex" alignItems="center" gap={0.5}>
          <Box width={8} height={8} borderRadius="50%" bgcolor={color} />
          <Typography variant="caption" color="text.secondary">
            {label}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

/** "80.2% req" chip coloured by the request warning band (neutral while no band applies). */
export function RequestChip({ pct }: { pct: number | null }) {
  const theme = useTheme();
  const level = levelFor(pct);
  const color = level === 'unknown' ? theme.palette.text.secondary : LEVEL_COLOR[level];
  return (
    <Box
      component="span"
      px={0.75}
      py={0.125}
      borderRadius={1}
      border={`1px solid ${alpha(color, 0.6)}`}
      bgcolor={alpha(color, 0.12)}
      color={level === 'unknown' ? theme.palette.text.primary : color}
      sx={{
        fontSize: 12,
        fontWeight: 700,
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
      }}
    >
      {formatPercent(pct)} req
    </Box>
  );
}

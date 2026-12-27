import { Icon } from '@iconify/react';
import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import { Alert, Box, Chip, MenuItem, TextField, Typography, useTheme } from '@mui/material';
import React, { useMemo, useState } from 'react';
import {
  CartesianGrid,
  Legend as ChartLegend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { PAGE_MAX_WIDTH, PAGE_PAD, SECTION_GAP } from '../components/layout';
import {
  RESOURCE_COLOR,
  RESOURCE_HUE,
  RESOURCE_HUE_LIGHT,
  STATUS_COLOR,
} from '../components/palette';
import { PageHeader, Panel } from '../components/ui';
import { usePrometheus, usePromQueries } from '../hooks/usePrometheus';
import { namespaceUsageQuery, PromSeries, TREND_QUERIES, WINDOWS } from '../model/prom';
import { formatCpu, formatMemory } from '../model/quantity';

const { Loader } = CommonComponents;
const MS = 1000;
const DAY_SEC = 86_400;
const MILLI_PER_CORE = 1000;
const PERCENT = 100;
const CHART_HEIGHT = 260;
const TOP_NAMESPACES = 6;
const DEFAULT_WINDOW = 2;
const CHART_MIN = 480;
const SELECT_MIN = 180;
const ALERT_GAP = 1.5;
const STROKE = 2;
const NS_COLORS = ['#3B82F6', '#8B5CF6', '#22C55E', '#F59E0B', '#EF4444', '#06B6D4'];

interface ChartLine {
  key: string;
  name: string;
  color: string;
  dashed?: boolean;
  series: PromSeries | undefined;
}

/** Merges several series on their timestamps into recharts rows. */
function rows(lines: ChartLine[], scale: number): Array<Record<string, number>> {
  const byTime = new Map<number, Record<string, number>>();
  lines.forEach(l =>
    (l.series?.values ?? []).forEach(([t, v]) => {
      const row = byTime.get(t) ?? { t: t * MS };
      row[l.key] = v * scale;
      byTime.set(t, row);
    })
  );
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

function TrendChart(props: {
  title: string;
  icon: string;
  lines: ChartLine[];
  scale?: number;
  format: (v: number) => string;
  missing?: string;
  windowSec: number;
}) {
  const theme = useTheme();
  const data = useMemo(() => rows(props.lines, props.scale ?? 1), [props.lines, props.scale]);
  const present = props.lines.filter(l => l.series?.values.length);
  const absent = props.lines.filter(l => !l.series?.values.length);
  const dayRange = props.windowSec > DAY_SEC;
  const tick = (t: number) =>
    dayRange
      ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
      : new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return (
    <Panel title={props.title} icon={props.icon}>
      {!present.length ? (
        <Alert severity="info">{props.missing ?? 'No data in this window.'}</Alert>
      ) : (
        <>
          <Box height={CHART_HEIGHT}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data}>
                <CartesianGrid strokeDasharray="3 3" stroke={theme.palette.divider} />
                <XAxis
                  dataKey="t"
                  type="number"
                  domain={['dataMin', 'dataMax']}
                  tickFormatter={tick}
                  stroke={theme.palette.text.secondary}
                  fontSize={11}
                />
                <YAxis
                  tickFormatter={props.format}
                  stroke={theme.palette.text.secondary}
                  fontSize={11}
                  width={70}
                />
                <ChartTooltip
                  labelFormatter={(t: number) => new Date(t).toLocaleString()}
                  formatter={(v: number) => props.format(v)}
                  contentStyle={{
                    background: theme.palette.background.paper,
                    border: `1px solid ${theme.palette.divider}`,
                  }}
                />
                <ChartLegend />
                {present.map(l => (
                  <Line
                    key={l.key}
                    dataKey={l.key}
                    name={l.name}
                    stroke={l.color}
                    strokeDasharray={l.dashed ? '6 4' : undefined}
                    dot={false}
                    strokeWidth={STROKE}
                    isAnimationActive={false}
                    connectNulls
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </Box>
          {absent.length > 0 && (
            <Typography variant="caption" color="text.secondary">
              Not available: {absent.map(l => l.name).join(', ')}. {props.missing}
            </Typography>
          )}
        </>
      )}
    </Panel>
  );
}

const KSM = 'Requests, allocatable, pending pods and node counts need kube-state-metrics.';

export function Trends() {
  const prom = usePrometheus();
  const [idx, setIdx] = useState(DEFAULT_WINDOW);
  const [nonce, setNonce] = useState(0);
  const win = WINDOWS[idx];
  const ready = prom.status === 'ready';
  const range = useMemo(() => {
    const end = Math.floor(Date.now() / MS);
    return { start: end - win.seconds, end, step: win.stepSec };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win, nonce]);
  const queries = useMemo(
    () => ({
      ...TREND_QUERIES,
      nsCpu: namespaceUsageQuery('cpu', TOP_NAMESPACES),
      nsMemory: namespaceUsageQuery('memory', TOP_NAMESPACES),
    }),
    []
  );
  const q = usePromQueries(ready ? prom.endpoint : null, ready ? queries : null, range, nonce);
  const one = (k: keyof typeof queries) => q.data[k]?.[0];
  const nsLines = (k: 'nsCpu' | 'nsMemory'): ChartLine[] =>
    (q.data[k] ?? []).map((s, i) => ({
      key: `${k}-${s.labels.namespace}`,
      name: s.labels.namespace ?? '?',
      color: NS_COLORS[i % NS_COLORS.length],
      series: s,
    }));
  const cores = (v: number) => formatCpu(v);
  const pct = (v: number) => `${v.toFixed(1)}%`;
  const count = (v: number) => v.toFixed(0);

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader
        icon="mdi:chart-line"
        title="Trends"
        subtitle="Historical usage, requests, throttling, pending pods and capacity from Prometheus or VictoriaMetrics (optional)"
        lastUpdated={q.updatedAt}
        refreshLabel="Queries run when the window changes or on Refresh"
        onRefresh={() => setNonce(n => n + 1)}
        loading={q.loading}
      />
      {prom.status === 'detecting' && <Loader title="Looking for Prometheus / VictoriaMetrics" />}
      {(prom.status === 'not-found' || prom.status === 'error' || prom.status === 'off') && (
        <Alert severity="info" sx={{ mb: ALERT_GAP }}>
          <b>Trends need a metrics history source.</b>{' '}
          {prom.status === 'off' ? 'It is turned off in settings.' : prom.note} Every other page
          works from the Kubernetes and Metrics APIs alone.
        </Alert>
      )}
      {ready && (
        <>
          <Box display="flex" gap={2} alignItems="center" flexWrap="wrap" mb={SECTION_GAP}>
            <TextField
              select
              size="small"
              label="Time range"
              value={idx}
              onChange={e => setIdx(Number(e.target.value))}
              sx={{ minWidth: SELECT_MIN }}
            >
              {WINDOWS.map((w, i) => (
                <MenuItem key={w.id} value={i}>
                  {w.label}
                </MenuItem>
              ))}
            </TextField>
            <Chip
              icon={<Icon icon="mdi:database-clock-outline" width={16} />}
              label={`Source: ${prom.label}`}
              variant="outlined"
            />
            {q.loading && <Typography variant="caption">Querying…</Typography>}
          </Box>
          <Box
            display="grid"
            gap={SECTION_GAP}
            gridTemplateColumns={`repeat(auto-fit, minmax(${CHART_MIN}px, 1fr))`}
          >
            <TrendChart
              title="CPU: usage vs requests vs allocatable"
              icon="mdi:cpu-64-bit"
              scale={MILLI_PER_CORE}
              format={cores}
              windowSec={win.seconds}
              missing={KSM}
              lines={[
                { key: 'use', name: 'Used', color: RESOURCE_HUE.cpu, series: one('cpuUsage') },
                {
                  key: 'req',
                  name: 'Requested',
                  color: RESOURCE_HUE_LIGHT.cpu,
                  series: one('cpuRequests'),
                },
                {
                  key: 'alloc',
                  name: 'Allocatable',
                  color: RESOURCE_COLOR.limit,
                  dashed: true,
                  series: one('cpuAllocatable'),
                },
              ]}
            />
            <TrendChart
              title="Memory: working set vs requests vs allocatable"
              icon="mdi:memory"
              format={formatMemory}
              windowSec={win.seconds}
              missing={KSM}
              lines={[
                {
                  key: 'use',
                  name: 'Working set',
                  color: RESOURCE_HUE.memory,
                  series: one('memoryUsage'),
                },
                {
                  key: 'req',
                  name: 'Requested',
                  color: RESOURCE_HUE_LIGHT.memory,
                  series: one('memoryRequests'),
                },
                {
                  key: 'alloc',
                  name: 'Allocatable',
                  color: RESOURCE_COLOR.limit,
                  dashed: true,
                  series: one('memoryAllocatable'),
                },
              ]}
            />
            <TrendChart
              title="CPU throttling (share of CFS periods)"
              icon="mdi:speedometer-slow"
              scale={PERCENT}
              format={pct}
              windowSec={win.seconds}
              missing="CFS throttling counters are not exported by this cluster's cAdvisor scrape."
              lines={[
                {
                  key: 'thr',
                  name: 'Throttled periods',
                  color: STATUS_COLOR.warning,
                  series: one('cpuThrottled'),
                },
              ]}
            />
            <TrendChart
              title="Pending pods and nodes"
              icon="mdi:clock-alert-outline"
              format={count}
              windowSec={win.seconds}
              missing={KSM}
              lines={[
                {
                  key: 'pending',
                  name: 'Pending pods',
                  color: STATUS_COLOR.error,
                  series: one('pendingPods'),
                },
                { key: 'nodes', name: 'Nodes', color: STATUS_COLOR.ok, series: one('nodes') },
              ]}
            />
            <TrendChart
              title={`CPU usage, top ${TOP_NAMESPACES} namespaces`}
              icon="mdi:folder-outline"
              scale={MILLI_PER_CORE}
              format={cores}
              windowSec={win.seconds}
              lines={nsLines('nsCpu')}
            />
            <TrendChart
              title={`Memory working set, top ${TOP_NAMESPACES} namespaces`}
              icon="mdi:folder-outline"
              format={formatMemory}
              windowSec={win.seconds}
              lines={nsLines('nsMemory')}
            />
          </Box>
          <Typography variant="caption" color="text.secondary" component="p" mt={1.5}>
            Usage comes from cAdvisor (container_cpu_usage_seconds_total,
            container_memory_working_set_bytes). Requests, allocatable, pending pods and node counts
            come from kube-state-metrics. Top namespaces are chosen at each step, so a line can
            start or stop mid-chart.
          </Typography>
        </>
      )}
    </Box>
  );
}

import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import { Box, Paper, Typography } from '@mui/material';
import React from 'react';
import { ClusterSummary } from '../model/aggregate';
import { formatCpu, formatMemory } from '../model/quantity';
import { ROUTES } from '../resources';
import { UsageBar } from './UsageBar';

const { Link } = CommonComponents;

// MUI spacing units / letter spacing for the card chrome.
const CARD_PADDING = 1.5;
const LABEL_LETTER_SPACING = 0.4;
const VALUE_MARGIN_Y = 0.5;

function Card(props: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  bar?: React.ReactNode;
}) {
  return (
    <Paper variant="outlined" sx={{ p: CARD_PADDING }}>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ textTransform: 'uppercase', letterSpacing: LABEL_LETTER_SPACING }}
      >
        {props.label}
      </Typography>
      <Typography variant="h5" sx={{ my: VALUE_MARGIN_Y }}>
        {props.value}
      </Typography>
      {props.bar}
      {props.sub && (
        <Typography variant="caption" color="text.secondary" component="div">
          {props.sub}
        </Typography>
      )}
    </Paper>
  );
}

export function SummaryCards({
  summary,
  usageAvailable,
}: {
  summary: ClusterSummary;
  usageAvailable: boolean;
}) {
  const s = summary;
  const cpuUsage = usageAvailable && s.cpuUsage !== null ? formatCpu(s.cpuUsage) : 'Unavailable';
  const memUsage =
    usageAvailable && s.memoryUsage !== null ? formatMemory(s.memoryUsage) : 'Unavailable';
  return (
    <Box display="grid" gap={1.5} gridTemplateColumns="repeat(auto-fill, minmax(220px, 1fr))">
      <Card
        label="Nodes"
        value={s.totalNodes}
        sub={`${s.readyNodes} Ready · ${s.totalNodes - s.readyNodes} NotReady`}
      />
      <Card
        label="Pending pods"
        value={
          <span style={{ color: s.pendingPods > 0 ? '#D64545' : undefined }}>{s.pendingPods}</span>
        }
        sub={
          s.pendingPods > 0 ? (
            <Link routeName={ROUTES.pending}>Investigate why →</Link>
          ) : (
            'Nothing waiting for a node'
          )
        }
      />
      <Card
        label="CPU requested"
        value={`${formatCpu(s.cpuRequests)} / ${formatCpu(s.cpuAllocatable)}`}
        bar={<UsageBar pct={s.cpuRequestPct} kind="request" />}
        sub={`of allocatable · limits ${formatCpu(s.cpuLimits)}`}
      />
      <Card
        label="Memory requested"
        value={`${formatMemory(s.memoryRequests)} / ${formatMemory(s.memoryAllocatable)}`}
        bar={<UsageBar pct={s.memoryRequestPct} kind="request" />}
        sub={`of allocatable · limits ${formatMemory(s.memoryLimits)}`}
      />
      <Card
        label="CPU actual usage"
        value={cpuUsage}
        bar={
          <UsageBar pct={s.cpuUsagePct} kind="usage" unavailableText="Metrics API unavailable" />
        }
        sub="of allocatable (not a scheduling signal)"
      />
      <Card
        label="Memory actual usage"
        value={memUsage}
        bar={
          <UsageBar pct={s.memoryUsagePct} kind="usage" unavailableText="Metrics API unavailable" />
        }
        sub="of allocatable (not a scheduling signal)"
      />
      <Card
        label="CPU allocatable"
        value={formatCpu(s.cpuAllocatable)}
        sub="Schedulable CPU across all nodes"
      />
      <Card
        label="Memory allocatable"
        value={formatMemory(s.memoryAllocatable)}
        sub="Schedulable memory across all nodes"
      />
    </Box>
  );
}

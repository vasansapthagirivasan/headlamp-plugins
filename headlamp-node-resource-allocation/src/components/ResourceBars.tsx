import { Box, Paper, Typography, useTheme } from '@mui/material';
import React from 'react';
import { NodeAllocation } from '../model/aggregate';
import { formatCpu, formatMemory, formatPercent, percent } from '../model/quantity';
import { LEVEL_COLOR, levelFor } from '../model/thresholds';

interface Row {
  label: string;
  text: string;
  pct: number | null;
  kind: 'request' | 'limit' | 'usage';
  note?: string;
}

/** A bar scaled so 100% of allocatable is a fixed tick; limits may legitimately run past it. */
function ScaledBar({ row }: { row: Row }) {
  const theme = useTheme();
  const pct = row.pct;
  const scaleMax = Math.max(100, pct ?? 0);
  const color =
    row.kind === 'request'
      ? LEVEL_COLOR[levelFor(pct)]
      : row.kind === 'limit'
      ? theme.palette.warning.light
      : theme.palette.info.main;
  return (
    <Box
      display="grid"
      gridTemplateColumns="110px 1fr 170px"
      alignItems="center"
      gap={1.5}
      my={0.75}
    >
      <Typography variant="body2">{row.label}</Typography>
      {pct === null ? (
        <Typography variant="body2" color="text.secondary">
          {row.note ?? 'N/A'}
        </Typography>
      ) : (
        <Box
          position="relative"
          height={10}
          borderRadius={5}
          bgcolor={theme.palette.action.disabledBackground}
        >
          <Box
            height="100%"
            width={`${(pct / scaleMax) * 100}%`}
            bgcolor={color}
            borderRadius={5}
          />
          {scaleMax > 100 && (
            <Box
              position="absolute"
              top={-3}
              bottom={-3}
              width="2px"
              left={`${(100 / scaleMax) * 100}%`}
              bgcolor={theme.palette.text.primary}
              title="100% of allocatable"
            />
          )}
        </Box>
      )}
      <Typography variant="body2" textAlign="right">
        {pct === null ? row.text : `${row.text} · ${formatPercent(pct)}`}
      </Typography>
    </Box>
  );
}

function Panel({ title, sub, rows }: { title: string; sub: string; rows: Row[] }) {
  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Typography variant="caption" color="text.secondary" sx={{ textTransform: 'uppercase' }}>
        {title}
      </Typography>
      <Typography variant="caption" color="text.secondary" component="div" mb={1}>
        {sub}
      </Typography>
      {rows.map(r => (
        <ScaledBar key={r.label} row={r} />
      ))}
    </Paper>
  );
}

export function ResourceBars({
  a,
  usageAvailable,
}: {
  a: NodeAllocation;
  usageAvailable: boolean;
}) {
  const cpuAlloc = a.cpuAllocatable;
  const memAlloc = a.memoryAllocatable;
  const unavailable = 'Metrics unavailable';
  return (
    <Box display="grid" gap={1.5} gridTemplateColumns="repeat(auto-fit, minmax(420px, 1fr))">
      <Panel
        title="CPU"
        sub={`Allocatable ${formatCpu(cpuAlloc)} of ${formatCpu(a.cpuCapacity)} capacity`}
        rows={[
          {
            label: 'Requests',
            text: formatCpu(a.cpuRequests),
            pct: percent(a.cpuRequests, cpuAlloc),
            kind: 'request',
          },
          {
            label: 'Limits',
            text: formatCpu(a.cpuLimits),
            pct: a.cpuLimits > 0 ? percent(a.cpuLimits, cpuAlloc) : null,
            kind: 'limit',
            note: 'No limits set',
          },
          {
            label: 'Actual usage',
            text: usageAvailable ? formatCpu(a.cpuUsage) : unavailable,
            pct: usageAvailable ? a.cpuUsagePct : null,
            kind: 'usage',
            note: unavailable,
          },
        ]}
      />
      <Panel
        title="Memory"
        sub={`Allocatable ${formatMemory(memAlloc)} of ${formatMemory(a.memoryCapacity)} capacity`}
        rows={[
          {
            label: 'Requests',
            text: formatMemory(a.memoryRequests),
            pct: percent(a.memoryRequests, memAlloc),
            kind: 'request',
          },
          {
            label: 'Limits',
            text: formatMemory(a.memoryLimits),
            pct: a.memoryLimits > 0 ? percent(a.memoryLimits, memAlloc) : null,
            kind: 'limit',
            note: 'No limits set',
          },
          {
            label: 'Actual usage',
            text: usageAvailable ? formatMemory(a.memoryUsage) : unavailable,
            pct: usageAvailable ? a.memoryUsagePct : null,
            kind: 'usage',
            note: unavailable,
          },
        ]}
      />
    </Box>
  );
}

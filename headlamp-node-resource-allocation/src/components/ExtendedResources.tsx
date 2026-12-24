import { Box, Typography } from '@mui/material';
import React from 'react';
import { NodeAllocation } from '../model/aggregate';
import { formatMemory, formatPercent, percent } from '../model/quantity';
import { Panel } from './ui';
import { UsageBar } from './UsageBar';

/** Shown in the CPU and memory panels already; pods has its own panel. */
const CORE = new Set(['cpu', 'memory', 'pods']);
const SEMIBOLD = 600;
const isBytes = (r: string): boolean => r === 'ephemeral-storage' || r.startsWith('hugepages-');
const formatAmount = (r: string, v: number): string =>
  isBytes(r) ? formatMemory(v) : v.toLocaleString('en-US');

/**
 * GPUs, hugepages, ephemeral-storage and device-plugin resources: requested vs. allocatable.
 * These are what "Insufficient nvidia.com/gpu" refers to, and the core panels cannot show them.
 */
export function ExtendedResources({ node }: { node: NodeAllocation }) {
  const names = [...new Set([...Object.keys(node.allocatableAll), ...Object.keys(node.requested)])]
    .filter(r => !CORE.has(r))
    .filter(r => (node.allocatableAll[r] ?? 0) > 0 || (node.requested[r] ?? 0) > 0)
    .sort();
  if (names.length === 0) return null;
  return (
    <Panel title="Other resources" icon="mdi:expansion-card-variant">
      <Box display="grid" gap={1.5} gridTemplateColumns="repeat(auto-fill, minmax(220px, 1fr))">
        {names.map(r => {
          const alloc = node.allocatableAll[r] ?? 0;
          const req = node.requested[r] ?? 0;
          const pct = percent(req, alloc);
          return (
            <Box key={r}>
              <Typography variant="body2" sx={{ fontWeight: SEMIBOLD, wordBreak: 'break-all' }}>
                {r}
              </Typography>
              <UsageBar pct={pct} kind="request" />
              <Typography variant="caption" color="text.secondary">
                {formatAmount(r, req)} of {formatAmount(r, alloc)} requested · {formatPercent(pct)}
              </Typography>
            </Box>
          );
        })}
      </Box>
    </Panel>
  );
}

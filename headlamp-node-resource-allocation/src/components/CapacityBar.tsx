/**
 * One track, three facts: the full width is allocatable; the solid fill is what is REQUESTED
 * (what the scheduler counts); the thin inner stripe is what is actually USED. When requests
 * exceed allocatable the scale grows and a tick marks 100%.
 */
import { alpha, Box, Tooltip, useTheme } from '@mui/material';
import React from 'react';
import { formatPercent } from '../model/quantity';
import { ResourceKind } from './palette';
import { useRequestColor, useUsageColor } from './ui';

interface Props {
  requestPct: number | null;
  usagePct: number | null;
  height?: number;
  /** Text describing the numbers, for the tooltip and screen readers. */
  label?: string;
  /** Colours the usage stripe in the resource's hue; neutral when the bar mixes resources. */
  resource?: ResourceKind;
}

export function CapacityBar({ requestPct, usagePct, height = 10, label, resource }: Props) {
  const theme = useTheme();
  const requestColor = useRequestColor()(requestPct);
  const usageColor = useUsageColor(resource);
  const scale = Math.max(100, requestPct ?? 0, usagePct ?? 0);
  const w = (pct: number | null) => `${Math.max(0, Math.min(100, ((pct ?? 0) / scale) * 100))}%`;
  const text =
    label ??
    `Requested ${formatPercent(requestPct)} · Used ${
      usagePct === null ? 'unavailable' : formatPercent(usagePct)
    } of allocatable`;
  return (
    <Tooltip title={text}>
      <Box
        role="img"
        aria-label={text}
        position="relative"
        height={height}
        borderRadius={height / 2}
        bgcolor={alpha(theme.palette.text.primary, 0.08)}
        overflow="hidden"
      >
        {requestPct !== null && (
          <Box
            position="absolute"
            left={0}
            top={0}
            bottom={0}
            width={w(requestPct)}
            bgcolor={alpha(requestColor, 0.85)}
          />
        )}
        {usagePct !== null && (
          <Box
            position="absolute"
            left={0}
            bottom={0}
            height={Math.max(3, Math.round(height * 0.4))}
            width={w(usagePct)}
            bgcolor={usageColor}
            sx={{ boxShadow: `0 0 0 1px ${alpha(theme.palette.background.paper, 0.6)}` }}
          />
        )}
        {scale > 100 && (
          <Box
            position="absolute"
            top={0}
            bottom={0}
            width="2px"
            left={`${(100 / scale) * 100}%`}
            bgcolor={theme.palette.text.primary}
          />
        )}
      </Box>
    </Tooltip>
  );
}

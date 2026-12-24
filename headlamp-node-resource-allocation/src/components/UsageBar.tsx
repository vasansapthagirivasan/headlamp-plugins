import { Box, Typography, useTheme } from '@mui/material';
import React from 'react';
import { formatPercent } from '../model/quantity';
import { useRequestColor } from './ui';

interface Props {
  pct: number | null;
  /**
   * 'request' bars are coloured by warning level; 'usage' bars stay neutral so actual
   * consumption is never mistaken for allocation pressure.
   */
  kind: 'request' | 'usage';
  /** Optional text shown instead of the percentage (e.g. "unavailable"). */
  unavailableText?: string;
}

export function UsageBar({ pct, kind, unavailableText = 'N/A' }: Props) {
  const theme = useTheme();
  const requestColor = useRequestColor();
  if (pct === null) {
    return (
      <Typography variant="body2" color="text.secondary">
        {unavailableText}
      </Typography>
    );
  }
  const color = kind === 'request' ? requestColor(pct) : theme.palette.info.main;
  const width = Math.max(0, Math.min(100, pct));
  return (
    <Box display="flex" alignItems="center" gap={1} minWidth={120}>
      <Box
        role="progressbar"
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
        flex={1}
        height={8}
        borderRadius={4}
        bgcolor={theme.palette.action.disabledBackground}
        overflow="hidden"
      >
        <Box height="100%" width={`${width}%`} bgcolor={color} />
      </Box>
      <Typography variant="body2" sx={{ minWidth: 48, textAlign: 'right' }}>
        {formatPercent(pct)}
      </Typography>
    </Box>
  );
}

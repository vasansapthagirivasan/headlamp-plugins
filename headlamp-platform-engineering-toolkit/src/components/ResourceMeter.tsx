/**
 * Usage against request and limit for one container: the track is the limit (or the request
 * when there is no limit), blue fill is usage, the purple tick is the request.
 */
import { Box, Tooltip, Typography } from '@mui/material';
import React from 'react';
import { Resource } from '../model/podArch';
import { formatPercent, percent } from '../model/quantity';
import { FONT_XS, GAP_XS, RADIUS } from './layout';
import { NEUTRAL, SEVERITY_COLOR, USAGE_COLOR } from './palette';

const BAR_H = 6;
const FULL = 100;
const TICK_W = 2;
const TRACK_ALPHA = '33';

function denominatorText(r: Resource, format: (n: number | null) => string): string {
  if (r.limit !== null) return `limit ${format(r.limit)}`;
  return r.request !== null ? `request ${format(r.request)}` : 'no request or limit';
}

export function ResourceMeter({
  label,
  r,
  format,
}: {
  label: string;
  r: Resource;
  format: (n: number | null) => string;
}) {
  const track = r.limit ?? r.request;
  const usedPct = percent(r.usage, track);
  const reqPct = r.limit !== null ? percent(r.request, r.limit) : null;
  const over = r.limit !== null && r.usage !== null && r.usage > r.limit;
  const fill = over ? SEVERITY_COLOR.error : USAGE_COLOR.used;
  const ofText = denominatorText(r, format);
  return (
    <Tooltip
      title={`${label}: used ${format(r.usage)} · request ${format(r.request)} · limit ${format(
        r.limit
      )}`}
    >
      <Box>
        <Box display="flex" justifyContent="space-between" gap={GAP_XS}>
          <Typography variant="caption" sx={{ fontSize: FONT_XS }}>
            {label}
          </Typography>
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ fontSize: FONT_XS, fontVariantNumeric: 'tabular-nums' }}
          >
            {format(r.usage)} / {ofText} {usedPct !== null ? `(${formatPercent(usedPct)})` : ''}
          </Typography>
        </Box>
        <Box
          position="relative"
          height={BAR_H}
          borderRadius={RADIUS}
          bgcolor={`${track ? USAGE_COLOR.used : NEUTRAL}${TRACK_ALPHA}`}
          overflow="hidden"
        >
          {usedPct !== null && (
            <Box
              position="absolute"
              left={0}
              top={0}
              bottom={0}
              width={`${Math.min(FULL, usedPct)}%`}
              bgcolor={fill}
            />
          )}
          {reqPct !== null && (
            <Box
              position="absolute"
              top={0}
              bottom={0}
              left={`calc(${Math.min(FULL, reqPct)}% - 1px)`}
              width={TICK_W}
              bgcolor={USAGE_COLOR.requested}
            />
          )}
        </Box>
      </Box>
    </Tooltip>
  );
}

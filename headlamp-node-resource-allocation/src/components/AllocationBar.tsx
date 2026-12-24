/**
 * The segmented allocation bar used on every page (see model/segments.ts for the geometry):
 * blue = used within request, purple = requested but idle (still reserved), grey = free to
 * schedule, amber = usage above request. A tick marks 100% when requests overcommit the track.
 */
import { alpha, Box, Tooltip, Typography, useTheme } from '@mui/material';
import React from 'react';
import { formatPercent } from '../model/quantity';
import { allocationSegments } from '../model/segments';
import { RESOURCE_COLOR } from './palette';

/** Segments narrower than this (percent of the bar) get no inline label. */
const LABEL_MIN_WIDTH = 9;
const LABEL_FONT = 11;
const DEFAULT_HEIGHT = 18;
const TICK_WIDTH = 2;
const LABEL_WEIGHT = 600;
const FREE_ALPHA = 0.14;
const UNMEASURED_ALPHA = 0.85;
const FULL = 100;

interface Props {
  /** Allocatable (node / cluster) or the workload's own request. */
  track: number | null;
  request: number;
  usage: number | null;
  format: (n: number) => string;
  /** Pixel height; labels are drawn from 16px up. */
  height?: number;
  /** What the track is, for the tooltip ("allocatable", "of request"). */
  trackLabel?: string;
}

const LABELLED_FROM = 16;

function Segment(props: {
  width: number;
  color: string;
  text?: string;
  textColor: string;
  labelled: boolean;
}) {
  if (props.width <= 0) return null;
  return (
    <Box
      width={`${props.width}%`}
      height="100%"
      bgcolor={props.color}
      display="flex"
      alignItems="center"
      justifyContent="center"
      overflow="hidden"
      flexShrink={0}
    >
      {props.labelled && props.text && props.width >= LABEL_MIN_WIDTH && (
        <Typography
          component="span"
          sx={{
            fontSize: LABEL_FONT,
            fontWeight: LABEL_WEIGHT,
            color: props.textColor,
            fontVariantNumeric: 'tabular-nums',
            whiteSpace: 'nowrap',
          }}
        >
          {props.text}
        </Typography>
      )}
    </Box>
  );
}

export function AllocationBar({
  track,
  request,
  usage,
  format,
  height = DEFAULT_HEIGHT,
  trackLabel = 'allocatable',
}: Props) {
  const theme = useTheme();
  const s = allocationSegments(track, request, usage);
  const labelled = height >= LABELLED_FROM;
  const freeColor = alpha(theme.palette.text.primary, FREE_ALPHA);
  const usedText =
    s.usedPct === null ? undefined : formatPercent(Math.min(s.usedPct, s.requestPct ?? 0));
  const idleText =
    s.requestPct === null
      ? undefined
      : formatPercent(s.requestPct - Math.min(s.usedPct ?? 0, s.requestPct));
  const tip = (
    <Box>
      <div>
        Used:{' '}
        {usage === null
          ? 'unavailable (no metrics)'
          : `${format(usage)} · ${formatPercent(s.usedPct)}`}
      </div>
      <div>
        Requested (reserved): {format(request)} · {formatPercent(s.requestPct)}
      </div>
      {usage !== null && usage > request && (
        <div>
          Above request: {format(usage - request)} (not reserved, can be throttled / evicted)
        </div>
      )}
      <div>
        Free to schedule: {track === null ? 'N/A' : format(Math.max(0, track - request))} ·{' '}
        {formatPercent(s.freePct)}
      </div>
      <div>
        Of {track === null ? 'unknown' : format(track)} {trackLabel}
      </div>
    </Box>
  );
  const aria = `Used ${
    usage === null ? 'unavailable' : formatPercent(s.usedPct)
  }, requested ${formatPercent(s.requestPct)}, free ${formatPercent(s.freePct)} of ${trackLabel}`;
  return (
    <Tooltip title={tip}>
      <Box
        role="img"
        aria-label={aria}
        position="relative"
        height={height}
        borderRadius={1}
        display="flex"
        overflow="hidden"
        bgcolor={freeColor}
      >
        <Segment
          width={s.used}
          color={RESOURCE_COLOR.used}
          text={usedText}
          textColor="#fff"
          labelled={labelled}
        />
        <Segment
          width={s.idle}
          color={
            s.usageKnown
              ? RESOURCE_COLOR.requested
              : alpha(RESOURCE_COLOR.requested, UNMEASURED_ALPHA)
          }
          text={s.usageKnown ? idleText : formatPercent(s.requestPct)}
          textColor="#fff"
          labelled={labelled}
        />
        <Segment
          width={s.excess}
          color={RESOURCE_COLOR.excess}
          text={
            s.usedPct === null
              ? undefined
              : `+${formatPercent((s.usedPct ?? 0) - (s.requestPct ?? 0))}`
          }
          textColor="#111"
          labelled={labelled}
        />
        <Segment
          width={s.free}
          color="transparent"
          text={formatPercent(s.freePct)}
          textColor={theme.palette.text.secondary}
          labelled={labelled}
        />
        {s.trackEnd < FULL && (
          <Box
            position="absolute"
            top={0}
            bottom={0}
            width={TICK_WIDTH}
            left={`${s.trackEnd}%`}
            bgcolor={theme.palette.text.primary}
            title={`100% of ${trackLabel}`}
          />
        )}
      </Box>
    </Tooltip>
  );
}

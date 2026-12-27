/**
 * The segmented allocation bar used on every page (see model/segments.ts for the geometry), drawn
 * in the resource's own hue: solid = used within request, tinted = requested but idle (still
 * reserved), empty track = free to schedule, striped = usage above request. A white tick marks
 * the summed limits (a chevron at the end when they exceed what the bar shows) and a thin line
 * marks 100% when requests or usage overcommit the track.
 */
import { alpha, Box, Tooltip, Typography, useTheme } from '@mui/material';
import React from 'react';
import { formatPercent } from '../model/quantity';
import { allocationSegments, limitPosition } from '../model/segments';
import { RESOURCE_HUE, ResourceKind, STRIPES } from './palette';

/** Segments narrower than this (percent of the bar) get no inline label. */
const LABEL_MIN_WIDTH = 9;
const LABEL_FONT = 11;
const DEFAULT_HEIGHT = 18;
const TICK_WIDTH = 2;
const LABEL_WEIGHT = 600;
const FREE_ALPHA = 0.14;
const IDLE_ALPHA = 0.38;
const UNMEASURED_ALPHA = 0.55;
const CHEVRON_FONT = 12;
const FULL = 100;
const LABELLED_FROM = 16;

interface Props {
  resource: ResourceKind;
  /** Allocatable (node / cluster) or the workload's own request. */
  track: number | null;
  request: number;
  usage: number | null;
  /** Summed limits in the same unit; omitted where limits are not meaningful. */
  limit?: number | null;
  format: (n: number) => string;
  /** Pixel height; labels are drawn from 16px up. */
  height?: number;
  /** What the track is, for the tooltip ("allocatable", "of request"). */
  trackLabel?: string;
}

function Segment(props: {
  width: number;
  color: string;
  stripes?: boolean;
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
      sx={props.stripes ? { backgroundImage: STRIPES } : undefined}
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
  resource,
  track,
  request,
  usage,
  limit,
  format,
  height = DEFAULT_HEIGHT,
  trackLabel = 'allocatable',
}: Props) {
  const theme = useTheme();
  const hue = RESOURCE_HUE[resource];
  const s = allocationSegments(track, request, usage);
  const labelled = height >= LABELLED_FROM;
  const freeColor = alpha(theme.palette.text.primary, FREE_ALPHA);
  const limitAt = limitPosition(limit, track, s.trackEnd);
  const limitPct = limit === null || limit === undefined || !track ? null : (limit / track) * FULL;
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
      {limit !== undefined && (
        <div>
          Limits: {limit === null ? 'N/A' : `${format(limit)} · ${formatPercent(limitPct)}`}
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
        <Segment width={s.used} color={hue} text={usedText} textColor="#111" labelled={labelled} />
        <Segment
          width={s.idle}
          color={alpha(hue, s.usageKnown ? IDLE_ALPHA : UNMEASURED_ALPHA)}
          text={s.usageKnown ? idleText : formatPercent(s.requestPct)}
          textColor={theme.palette.text.primary}
          labelled={labelled}
        />
        <Segment
          width={s.excess}
          color={hue}
          stripes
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
            bgcolor={alpha(theme.palette.text.primary, IDLE_ALPHA)}
            title={`100% of ${trackLabel}`}
          />
        )}
        {typeof limitAt === 'number' && (
          <Box
            position="absolute"
            top={0}
            bottom={0}
            width={TICK_WIDTH}
            left={`calc(${limitAt}% - ${TICK_WIDTH}px)`}
            bgcolor={theme.palette.common.white}
          />
        )}
        {limitAt === 'beyond' && (
          <Box
            position="absolute"
            right={1}
            top={0}
            bottom={0}
            display="flex"
            alignItems="center"
            color={theme.palette.common.white}
            fontSize={CHEVRON_FONT}
            fontWeight={LABEL_WEIGHT}
            lineHeight={1}
          >
            ›
          </Box>
        )}
      </Box>
    </Tooltip>
  );
}

/**
 * Filesystem bar for node disk: solid hue = used of capacity. No request, idle or limit
 * segments: a filesystem has no scheduler reservation, so drawing one would invent it.
 */
export function FsBar({
  usedPct,
  height = DEFAULT_HEIGHT,
  label,
}: {
  usedPct: number | null;
  height?: number;
  label: string;
}) {
  const theme = useTheme();
  const width = usedPct === null ? 0 : Math.max(0, Math.min(FULL, usedPct));
  return (
    <Tooltip title={label}>
      <Box
        role="img"
        aria-label={label}
        height={height}
        borderRadius={1}
        overflow="hidden"
        bgcolor={alpha(theme.palette.text.primary, FREE_ALPHA)}
      >
        <Box height="100%" width={`${width}%`} bgcolor={RESOURCE_HUE.disk} />
      </Box>
    </Tooltip>
  );
}

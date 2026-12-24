import { Alert, Box, Typography } from '@mui/material';
import React from 'react';
import { EventRow, useObjectEvents } from '../api/useObjectEvents';
import { classifyApiError } from '../model/errors';
import { FONT_XS, GAP_MD, GAP_SM, WEIGHT_BOLD } from './layout';
import { SEVERITY_COLOR } from './palette';

const DOT = 10;
const LINE_W = 2;
const MAX_EVENTS = 50;

export function EventsTimeline({ rows, empty }: { rows: EventRow[]; empty?: string }) {
  if (!rows.length)
    return (
      <Typography variant="body2" color="text.secondary">
        {empty ?? 'No events (events expire after about an hour by default).'}
      </Typography>
    );
  return (
    <Box>
      {rows.slice(0, MAX_EVENTS).map((e, i) => {
        const color = e.type === 'Warning' ? SEVERITY_COLOR.warning : SEVERITY_COLOR.ok;
        return (
          <Box key={`${e.reason}-${e.last}-${i}`} display="flex" gap={GAP_MD}>
            <Box display="flex" flexDirection="column" alignItems="center">
              <Box width={DOT} height={DOT} borderRadius="50%" bgcolor={color} mt={0.75} />
              {i < rows.length - 1 && <Box flex={1} width={LINE_W} bgcolor="divider" />}
            </Box>
            <Box pb={GAP_MD} minWidth={0} flex={1}>
              <Box display="flex" gap={GAP_SM} alignItems="baseline" flexWrap="wrap">
                <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }} color={color}>
                  {e.reason}
                </Typography>
                {e.count > 1 && (
                  <Typography variant="caption" color="text.secondary">
                    ×{e.count}
                  </Typography>
                )}
                <Box flex={1} />
                <Typography variant="caption" color="text.secondary" sx={{ fontSize: FONT_XS }}>
                  {e.last ? new Date(e.last).toLocaleString() : ''} {e.source && `· ${e.source}`}
                </Typography>
              </Box>
              <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {e.message}
              </Typography>
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}

/** Fetches and renders the events of one object. */
export function ObjectEvents(props: { kind: string; namespace?: string; name: string }) {
  const ev = useObjectEvents(props.kind, props.namespace, props.name);
  if (ev.error)
    return (
      <Alert severity="info">
        {classifyApiError(ev.error) === 'forbidden'
          ? 'No permission to list events in this namespace.'
          : 'Events could not be read.'}
      </Alert>
    );
  if (ev.loading)
    return (
      <Typography variant="body2" color="text.secondary">
        Loading events…
      </Typography>
    );
  return <EventsTimeline rows={ev.rows} />;
}

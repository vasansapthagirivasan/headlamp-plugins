import { Box, Chip, Typography } from '@mui/material';
import React from 'react';

/**
 * One chip per workload kind with its count; several can be selected (shown together).
 * Kinds that are selected but no longer counted stay visible so they can be cleared.
 */
export function KindChips({
  tally,
  selected,
  onChange,
}: {
  tally: Array<[string, number]>;
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const counted = new Set(tally.map(([k]) => k));
  const shown: Array<[string, number]> = [
    ...tally,
    ...selected.filter(k => !counted.has(k)).map(k => [k, 0] as [string, number]),
  ];
  if (!shown.length) return null;
  const toggle = (kind: string) =>
    onChange(selected.includes(kind) ? selected.filter(k => k !== kind) : [...selected, kind]);
  return (
    <Box display="flex" gap={1} flexWrap="wrap" alignItems="center">
      <Typography variant="caption" color="text.secondary">
        Kinds
      </Typography>
      {shown.map(([kind, n]) => {
        const on = selected.includes(kind);
        return (
          <Chip
            key={kind}
            size="small"
            label={`${kind} ${n}`}
            color={on ? 'primary' : 'default'}
            variant={on ? 'filled' : 'outlined'}
            onClick={() => toggle(kind)}
            aria-pressed={on}
          />
        );
      })}
      {selected.length > 0 && (
        <Typography
          variant="caption"
          color="text.secondary"
          component="button"
          onClick={() => onChange([])}
          sx={{ background: 'none', border: 0, cursor: 'pointer', textDecoration: 'underline' }}
        >
          clear
        </Typography>
      )}
    </Box>
  );
}

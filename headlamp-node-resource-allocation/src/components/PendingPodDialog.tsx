import { Icon } from '@iconify/react';
import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Table as MuiTable,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import React, { useMemo } from 'react';
import { usePodEvents } from '../hooks/usePendingData';
import { NodeAllocation } from '../model/aggregate';
import { REASON_LABEL } from '../model/pending';
import { closestNodes, PendingRow, verdictsFor } from '../model/pendingInsight';
import { formatCpu, formatMemory } from '../model/quantity';
import {
  CHECK_LABEL,
  CheckId,
  CheckResult,
  failureSummary,
  NodeVerdict,
  NOT_EVALUATED,
} from '../model/scheduling';
import { HEADLAMP_ROUTES } from '../resources';

const { Link } = CommonComponents;

const CLOSEST = 5;
const ICON_SIZE = 18;
/** MUI spacing units between dialog sections. */
const GAP = 1.5;
const SECTION_GAP = 2;
const CHECK_ORDER = Object.keys(CHECK_LABEL) as CheckId[];

const formatShort = (resource: string, amount: number): string => {
  if (resource === 'cpu') return formatCpu(amount);
  if (resource === 'memory' || resource === 'ephemeral-storage') return formatMemory(amount);
  return amount.toLocaleString('en-US');
};

/** "cpu short by 1,900m · memory short by 2 GiB" for the failing resources. */
function shortfallText(v: NodeVerdict): string {
  return Object.entries(v.shortfall)
    .filter(([, d]) => d < 0)
    .map(([r, d]) => `${r} short by ${formatShort(r, -d)}`)
    .join(' · ');
}

function CheckCell({ check, verdict }: { check?: CheckResult; verdict: NodeVerdict }) {
  const theme = useTheme();
  if (!check) return <TableCell>—</TableCell>;
  const detail = check.id === 'resources' && !check.pass ? shortfallText(verdict) : check.detail;
  return (
    <TableCell>
      <Tooltip title={detail ?? 'Passes'}>
        <Box
          component="span"
          display="inline-flex"
          alignItems="center"
          gap={0.5}
          color={check.pass ? theme.palette.success.main : theme.palette.error.main}
        >
          <Icon icon={check.pass ? 'mdi:check-circle' : 'mdi:close-circle'} width={ICON_SIZE} />
          {!check.pass && (
            <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'normal' }}>
              {detail}
            </Typography>
          )}
        </Box>
      </Tooltip>
    </TableCell>
  );
}

function EventsTable({ namespace, name }: { namespace: string; name: string }) {
  const ev = usePodEvents(namespace, name);
  if (ev.error) {
    return (
      <Alert severity="warning">
        Could not read events: {ev.error instanceof Error ? ev.error.message : String(ev.error)}
      </Alert>
    );
  }
  if (ev.events.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary">
        {ev.loading ? 'Loading…' : 'No events found (Kubernetes keeps events for about an hour).'}
      </Typography>
    );
  }
  return (
    <MuiTable size="small">
      <TableHead>
        <TableRow>
          <TableCell>Type</TableCell>
          <TableCell>Reason</TableCell>
          <TableCell>Count</TableCell>
          <TableCell>Message</TableCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {ev.events.map((e, i) => (
          <TableRow key={`${e.reason}-${e.lastTimestamp}-${i}`}>
            <TableCell>{e.type}</TableCell>
            <TableCell>{e.reason}</TableCell>
            <TableCell>{e.count ?? 1}</TableCell>
            <TableCell sx={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>
              {e.message}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </MuiTable>
  );
}

export function PendingPodDialog({
  row,
  nodes,
  onClose,
}: {
  row: PendingRow | null;
  nodes: NodeAllocation[];
  onClose: () => void;
}) {
  const verdicts = useMemo(() => (row ? verdictsFor(row, nodes) : []), [row, nodes]);
  if (!row) return null;
  const near = closestNodes(verdicts, CLOSEST);
  const passing = verdicts.filter(v => v.pass).length;
  const summary = failureSummary(verdicts);
  const gated = row.failure?.primary === 'scheduling-gated';
  const extra = Object.entries(row.need).filter(
    ([r, v]) => !['cpu', 'memory', 'pods'].includes(r) && v > 0
  );

  return (
    <Dialog open onClose={onClose} maxWidth="lg" fullWidth>
      <DialogTitle>
        {row.pod.name}{' '}
        <Typography component="span" color="text.secondary">
          · {row.pod.namespace}
        </Typography>
      </DialogTitle>
      <DialogContent dividers>
        <Box display="flex" gap={1} flexWrap="wrap" mb={GAP} alignItems="center">
          <Chip
            size="small"
            color="warning"
            variant="outlined"
            label={row.failure ? REASON_LABEL[row.failure.primary] : 'No scheduler message yet'}
          />
          <Chip
            size="small"
            variant="outlined"
            label={`CPU ${row.cpuRequest === null ? 'N/A' : formatCpu(row.cpuRequest)}`}
          />
          <Chip
            size="small"
            variant="outlined"
            label={`Memory ${row.memoryRequest === null ? 'N/A' : formatMemory(row.memoryRequest)}`}
          />
          {extra.map(([r, v]) => (
            <Chip key={r} size="small" variant="outlined" label={`${r} ${formatShort(r, v)}`} />
          ))}
          <Link
            routeName={HEADLAMP_ROUTES.pod}
            params={{ namespace: row.pod.namespace, name: row.pod.name }}
          >
            Open Pod details
          </Link>
        </Box>

        {row.nominatedNode && (
          <Alert severity="info" sx={{ mb: GAP }}>
            The scheduler nominated <b>{row.nominatedNode}</b> and is evicting lower-priority Pods
            there to make room. The Pod binds once they terminate.
          </Alert>
        )}

        {row.failure && (
          <>
            <Typography variant="subtitle2">Scheduler verdict</Typography>
            <Typography variant="body2" sx={{ mb: GAP }}>
              {row.failure.totalNodes !== null && `0/${row.failure.totalNodes} nodes available. `}
              {row.failure.clauses.map(c => c.text).join(' · ')}
            </Typography>
          </>
        )}

        {!gated && (
          <>
            <Typography variant="subtitle2">
              Plugin pre-check: {passing} of {verdicts.length} node
              {verdicts.length === 1 ? '' : 's'} pass the filters it can evaluate
            </Typography>
            <Typography variant="caption" color="text.secondary" component="p" mb={1}>
              {summary.length
                ? summary.map(s => `${s.nodes} fail “${CHECK_LABEL[s.id]}”`).join(' · ')
                : 'No node fails an evaluable check.'}
            </Typography>
            <MuiTable size="small" sx={{ mb: GAP }}>
              <TableHead>
                <TableRow>
                  <TableCell>Closest nodes</TableCell>
                  {CHECK_ORDER.map(id => (
                    <TableCell key={id}>{CHECK_LABEL[id]}</TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {near.map(v => (
                  <TableRow key={v.node}>
                    <TableCell sx={{ fontWeight: v.pass ? 'bold' : undefined }}>{v.node}</TableCell>
                    {CHECK_ORDER.map(id => (
                      <CheckCell key={id} check={v.checks.find(c => c.id === id)} verdict={v} />
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </MuiTable>
            <Alert severity={passing ? 'warning' : 'info'} sx={{ mb: SECTION_GAP }}>
              {passing
                ? `${passing} node${
                    passing === 1 ? ' passes' : 's pass'
                  } every check this plugin can evaluate, so the block is most likely one it cannot: `
                : 'No node passes the evaluable checks; fix the failing column above first. Not evaluated here: '}
              {NOT_EVALUATED.join(', ')}.
            </Alert>
          </>
        )}

        <Typography variant="subtitle2">Events for this Pod</Typography>
        <EventsTable namespace={row.pod.namespace} name={row.pod.name} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}

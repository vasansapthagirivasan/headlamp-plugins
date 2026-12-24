import { Icon } from '@iconify/react';
import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import {
  Alert,
  Autocomplete,
  Box,
  Chip,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import React, { useMemo, useState } from 'react';
import { NodeAllocation } from '../model/aggregate';
import { fitPerNode, NodeFit, Shape, summarizePlan, WorkloadShape } from '../model/capacity';
import { formatCpu, formatMemory, parseCpuMilli, parseMemoryBytes } from '../model/quantity';
import { NOT_EVALUATED } from '../model/scheduling';
import { ROUTES } from '../resources';
import { Metric, Panel } from './ui';

const { Table, Link } = CommonComponents;

type Mode = 'workload' | 'custom';
type Cell = { row: { original: NodeFit } };

const FIELD_WIDTH = 160;
const PICKER_MIN_WIDTH = 320;
const BIG_NUMBER_WEIGHT = 700;
const ICON_GAP = 0.5;
const NOTE_ICON = 14;

const formatShape = (s: Shape): string =>
  Object.entries(s)
    .map(([r, v]) => {
      if (r === 'cpu') return `${formatCpu(v)} CPU`;
      if (r === 'memory') return `${formatMemory(v)} memory`;
      return `${v.toLocaleString('en-US')} ${r}`;
    })
    .join(' · ') || 'no requests';

const LIMIT_LABEL: Record<string, string> = { cpu: 'CPU', memory: 'memory', pods: 'max-pods' };
const limitLabel = (r: string): string => LIMIT_LABEL[r] ?? r;

/**
 * "How many more replicas of X fit?" A workload brings its own nodeSelector, affinity and
 * tolerations into the check; a custom shape is placed on open nodes only.
 */
export function ReplicaPlanner({
  nodes,
  workloads,
}: {
  nodes: NodeAllocation[];
  workloads: WorkloadShape[];
}) {
  // Until the user picks, follow the data: pods often arrive after the first render.
  const [chosen, setMode] = useState<Mode | null>(null);
  const mode: Mode = chosen ?? (workloads.length ? 'workload' : 'custom');
  const [picked, setPicked] = useState<WorkloadShape | null>(null);
  const [cpuText, setCpuText] = useState('500m');
  const [memText, setMemText] = useState('512Mi');

  const custom = useMemo<Shape | null>(() => {
    const cpu = parseCpuMilli(cpuText);
    const memory = parseMemoryBytes(memText);
    if (cpu === null || memory === null) return null;
    return { cpu, memory };
  }, [cpuText, memText]);

  // Default to the first workload that requests something: an empty shape plans nothing useful.
  const workload =
    picked ?? workloads.find(w => Object.values(w.shape).some(v => v > 0)) ?? workloads[0] ?? null;
  const shape = mode === 'workload' ? workload?.shape ?? null : custom;
  const spec = mode === 'workload' ? workload?.spec : undefined;

  const fits = useMemo(() => (shape ? fitPerNode(shape, nodes, spec) : []), [shape, nodes, spec]);
  const plan = useMemo(() => summarizePlan(fits), [fits]);
  const noRequests = !!shape && !Object.values(shape).some(v => v > 0);

  const columns = useMemo(
    () => [
      {
        id: 'node',
        header: 'Node',
        accessorFn: (f: NodeFit) => f.node,
        Cell: ({ row }: Cell) => (
          <Link routeName={ROUTES.node} params={{ name: row.original.node }}>
            {row.original.node}
          </Link>
        ),
      },
      { id: 'fits', header: 'More replicas', accessorFn: (f: NodeFit) => f.fits },
      {
        id: 'limit',
        header: 'Limited by',
        accessorFn: (f: NodeFit) => f.excluded ?? (f.limitedBy ? limitLabel(f.limitedBy) : ''),
        Cell: ({ row }: Cell) =>
          row.original.excluded ? (
            <Chip size="small" variant="outlined" label={row.original.excluded} />
          ) : (
            limitLabel(row.original.limitedBy ?? '')
          ),
      },
      {
        id: 'cpuLeft',
        header: 'CPU left after',
        accessorFn: (f: NodeFit) => f.leftover.cpu ?? 0,
        Cell: ({ row }: Cell) => formatCpu(row.original.leftover.cpu ?? null),
      },
      {
        id: 'memLeft',
        header: 'Memory left after',
        accessorFn: (f: NodeFit) => f.leftover.memory ?? 0,
        Cell: ({ row }: Cell) => formatMemory(row.original.leftover.memory ?? null),
      },
    ],
    []
  );

  return (
    <Panel title="Replica planner" icon="mdi:calculator-variant-outline">
      <Box display="flex" gap={2} flexWrap="wrap" alignItems="center" mb={2}>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={mode}
          onChange={(_, v: Mode | null) => v && setMode(v)}
        >
          <ToggleButton value="workload" disabled={!workloads.length}>
            Existing workload
          </ToggleButton>
          <ToggleButton value="custom">Custom size</ToggleButton>
        </ToggleButtonGroup>
        {mode === 'workload' ? (
          <Autocomplete
            size="small"
            sx={{ minWidth: PICKER_MIN_WIDTH, flex: 1 }}
            options={workloads}
            value={workload}
            onChange={(_, v) => setPicked(v)}
            groupBy={w => w.namespace}
            getOptionLabel={w => `${w.kind} ${w.name}`}
            isOptionEqualToValue={(a, b) => a.key === b.key}
            renderInput={params => <TextField {...params} label="Workload" />}
          />
        ) : (
          <>
            <TextField
              size="small"
              label="CPU request"
              value={cpuText}
              onChange={e => setCpuText(e.target.value)}
              error={parseCpuMilli(cpuText) === null}
              helperText="e.g. 250m, 2"
              sx={{ width: FIELD_WIDTH }}
            />
            <TextField
              size="small"
              label="Memory request"
              value={memText}
              onChange={e => setMemText(e.target.value)}
              error={parseMemoryBytes(memText) === null}
              helperText="e.g. 512Mi, 4Gi"
              sx={{ width: FIELD_WIDTH }}
            />
          </>
        )}
      </Box>

      {shape && (
        <>
          <Box display="flex" alignItems="baseline" gap={1.5} flexWrap="wrap" mb={1}>
            <Typography variant="h3" component="div" sx={{ fontWeight: BIG_NUMBER_WEIGHT }}>
              {plan.total.toLocaleString('en-US')}
            </Typography>
            <Typography variant="body1" color="text.secondary">
              more replica{plan.total === 1 ? '' : 's'} of <b>{formatShape(shape)}</b> fit by
              requests, on {plan.nodesWithRoom} of {plan.candidates} eligible node
              {plan.candidates === 1 ? '' : 's'}
            </Typography>
          </Box>
          {mode === 'workload' && workload && (
            <Typography variant="caption" color="text.secondary" component="p" mb={1}>
              {workload.replicas} running now · eligibility uses its nodeSelector, required node
              affinity and tolerations
            </Typography>
          )}
          {noRequests && (
            <Alert severity="warning" sx={{ mb: 1 }}>
              This shape requests nothing, so only max-pods limits it. The scheduler would pack it
              anywhere, which is why Pods without requests overcommit nodes.
            </Alert>
          )}
          <Box display="flex" gap={3} flexWrap="wrap" mb={2}>
            <Metric
              label="Nodes limited by"
              value={
                Object.entries(plan.limitedBy)
                  .map(([r, n]) => `${limitLabel(r)} ${n}`)
                  .join(' · ') || '—'
              }
              hint="Which resource runs out first on each eligible node"
            />
            <Metric
              label="Stranded CPU"
              value={formatCpu(plan.strandedCpu)}
              hint="Free CPU left on nodes where memory or max-pods ran out first: unusable for this shape"
            />
            <Metric
              label="Stranded memory"
              value={formatMemory(plan.strandedMemory)}
              hint="Free memory left on nodes where CPU or max-pods ran out first: unusable for this shape"
            />
          </Box>
          <Table
            data={[...fits].sort((a, b) => b.fits - a.fits)}
            columns={columns as never}
            enableGlobalFilter={false}
          />
          <Typography
            variant="caption"
            color="text.secondary"
            component="p"
            mt={1}
            sx={{ display: 'flex', gap: ICON_GAP, alignItems: 'flex-start' }}
          >
            <Icon icon="mdi:information-outline" width={NOTE_ICON} />
            An upper bound from current requests. Not evaluated: {NOT_EVALUATED.join(', ')}. Anti-
            affinity or topology spread can lower the real number; the cluster autoscaler can raise
            it.
          </Typography>
        </>
      )}
    </Panel>
  );
}

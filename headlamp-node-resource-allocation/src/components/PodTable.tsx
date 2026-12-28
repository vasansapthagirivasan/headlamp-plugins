import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import { Box, Chip, MenuItem, TextField, Typography } from '@mui/material';
import React, { useMemo, useState } from 'react';
import { ALL, distinct, filterPodRows, formatResource, PodRowData } from '../model/podRows';
import { formatCpu, formatMemory } from '../model/quantity';
import { HEADLAMP_ROUTES } from '../resources';
import { LONG_LIST_ROWS } from './layout';

const { Table, Link } = CommonComponents;

const phaseColor = (phase: string): 'success' | 'warning' | 'error' | 'default' =>
  phase === 'Running'
    ? 'success'
    : phase === 'Pending'
    ? 'warning'
    : phase === 'Failed'
    ? 'error'
    : 'default';

function Select({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (v: string) => void;
}) {
  return (
    <TextField
      select
      size="small"
      label={label}
      value={value}
      onChange={e => onChange(e.target.value)}
      sx={{ minWidth: 180 }}
    >
      {[ALL, ...options].map(o => (
        <MenuItem key={o} value={o}>
          {o}
        </MenuItem>
      ))}
    </TextField>
  );
}

export function PodTable({
  rows,
  usageAvailable,
}: {
  rows: PodRowData[];
  usageAvailable: boolean;
}) {
  const [namespace, setNamespace] = useState(ALL);
  const [phase, setPhase] = useState(ALL);
  const filtered = useMemo(
    () => filterPodRows(rows, { namespace, phase }),
    [rows, namespace, phase]
  );
  const namespaces = useMemo(() => distinct(rows.map(r => r.namespace)), [rows]);
  const phases = useMemo(() => distinct(rows.map(r => r.phase)), [rows]);
  const na = (
    <Typography variant="body2" color="text.secondary">
      {usageAvailable ? 'N/A' : 'unavailable'}
    </Typography>
  );

  const columns = useMemo(
    () => [
      { id: 'namespace', header: 'Namespace', accessorKey: 'namespace' },
      {
        id: 'name',
        header: 'Pod',
        accessorKey: 'name',
        Cell: ({ row }: any) => (
          <Link
            routeName={HEADLAMP_ROUTES.pod}
            params={{ namespace: row.original.namespace, name: row.original.name }}
          >
            {row.original.name}
          </Link>
        ),
      },
      {
        id: 'phase',
        header: 'Status',
        accessorKey: 'phase',
        Cell: ({ row }: any) => (
          <Chip
            size="small"
            variant="outlined"
            label={row.original.phase}
            color={phaseColor(row.original.phase)}
          />
        ),
      },
      {
        id: 'cpuRequest',
        header: 'CPU request',
        accessorFn: (r: PodRowData) => (r.cpuRequest.defined ? r.cpuRequest.value : -1),
        Cell: ({ row }: any) => formatResource(row.original.cpuRequest, formatCpu),
      },
      {
        id: 'cpuLimit',
        header: 'CPU limit',
        accessorFn: (r: PodRowData) => (r.cpuLimit.defined ? r.cpuLimit.value : -1),
        Cell: ({ row }: any) => formatResource(row.original.cpuLimit, formatCpu),
      },
      {
        id: 'cpuUsage',
        header: 'Actual CPU',
        accessorFn: (r: PodRowData) => r.cpuUsage ?? -1,
        Cell: ({ row }: any) =>
          row.original.cpuUsage === null ? na : formatCpu(row.original.cpuUsage),
      },
      {
        id: 'memoryRequest',
        header: 'Memory request',
        accessorFn: (r: PodRowData) => (r.memoryRequest.defined ? r.memoryRequest.value : -1),
        Cell: ({ row }: any) => formatResource(row.original.memoryRequest, formatMemory),
      },
      {
        id: 'memoryLimit',
        header: 'Memory limit',
        accessorFn: (r: PodRowData) => (r.memoryLimit.defined ? r.memoryLimit.value : -1),
        Cell: ({ row }: any) => formatResource(row.original.memoryLimit, formatMemory),
      },
      {
        id: 'memoryUsage',
        header: 'Actual memory',
        accessorFn: (r: PodRowData) => r.memoryUsage ?? -1,
        Cell: ({ row }: any) =>
          row.original.memoryUsage === null ? na : formatMemory(row.original.memoryUsage),
      },
    ],
    [usageAvailable] // eslint-disable-line react-hooks/exhaustive-deps
  );

  return (
    <>
      <Box display="flex" gap={1.5} mb={1.5} flexWrap="wrap">
        <Select label="Namespace" value={namespace} options={namespaces} onChange={setNamespace} />
        <Select label="Status" value={phase} options={phases} onChange={setPhase} />
        <Typography variant="body2" color="text.secondary" alignSelf="center">
          {filtered.length} of {rows.length} pods
        </Typography>
      </Box>
      <Table
        data={filtered}
        columns={columns as any}
        initialState={{ sorting: [{ id: 'cpuRequest', desc: true }] }}
        rowsPerPage={LONG_LIST_ROWS}
        enableGlobalFilter
        emptyMessage="No pods match the current filters"
      />
    </>
  );
}

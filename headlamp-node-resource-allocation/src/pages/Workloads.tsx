import { Icon } from '@iconify/react';
import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import { Alert, Box, Chip, MenuItem, Tab, Tabs, TextField } from '@mui/material';
import React, { useMemo, useState } from 'react';
import { KIND_ICON, PageHeader, Panel, StatTile } from '../components/ui';
import { WorkloadTable } from '../components/WorkloadTable';
import { useWorkloadData } from '../hooks/useWorkloadData';
import { formatCpu } from '../model/quantity';
import { efficiencyBand, kindCounts } from '../model/workloads';
import { REFRESH } from '../settings';

const { Loader } = CommonComponents;
const ALL = 'All';
/** Ignore tiny requests when counting over-provisioned workloads: 10m idle is not news. */
const MIN_CPU_FOR_FLAG = 100;

export function Workloads() {
  const d = useWorkloadData();
  const [view, setView] = useState<'workloads' | 'namespaces'>('workloads');
  const [kind, setKind] = useState(ALL);
  const [namespace, setNamespace] = useState(ALL);

  const kinds = useMemo(() => kindCounts(d.workloads), [d.workloads]);
  const namespaces = useMemo(
    () => [...new Set(d.workloads.map(w => w.namespace))].sort(),
    [d.workloads]
  );
  const rows = useMemo(
    () =>
      d.workloads.filter(
        w => (kind === ALL || w.kind === kind) && (namespace === ALL || w.namespace === namespace)
      ),
    [d.workloads, kind, namespace]
  );
  const idle = d.workloads.filter(
    w =>
      w.cpuRequest >= MIN_CPU_FOR_FLAG && ['idle', 'low'].includes(efficiencyBand(w.cpuEfficiency))
  );
  const over = d.workloads.filter(
    w => efficiencyBand(w.cpuEfficiency) === 'over' || efficiencyBand(w.memoryEfficiency) === 'over'
  );
  const wastedCpu = idle.reduce((s, w) => s + Math.max(0, w.cpuRequest - (w.cpuUsage ?? 0)), 0);
  const noRequests = d.workloads.filter(w => w.podsWithoutRequests > 0);
  const updated = [d.lastUpdated, d.podMetricsUpdatedAt].filter((t): t is number => t !== null);

  return (
    <Box p={{ xs: 1.5, md: 3 }} maxWidth={1600}>
      <PageHeader
        icon="mdi:layers-triple-outline"
        title="Workload Allocation"
        subtitle="Which Deployments, StatefulSets, DaemonSets and Jobs hold the cluster's requests, and how much they really use"
        lastUpdated={updated.length ? Math.min(...updated) : null}
        refreshLabel={`Pods every ${REFRESH.listsMs / 1000}s, per-pod usage every ${
          REFRESH.podMetricsMs / 60000
        } min`}
        onRefresh={d.refresh}
        loading={d.loading}
      />
      {d.podMetricsNote && (
        <Alert severity="warning" sx={{ mb: 1.5 }}>
          {d.podMetricsNote} Requests are still shown; usage and efficiency are unavailable.
        </Alert>
      )}
      {d.loading && d.workloads.length === 0 ? (
        <Loader title="Loading workloads" />
      ) : (
        <>
          <Box
            display="grid"
            gap={2}
            gridTemplateColumns="repeat(auto-fill, minmax(210px, 1fr))"
            mb={2}
          >
            <StatTile
              icon="mdi:layers-triple-outline"
              label="Workloads"
              value={d.workloads.length}
              sub={`${namespaces.length} namespaces · ${d.workloads.reduce(
                (s, w) => s + w.pods,
                0
              )} pods`}
            />
            <StatTile
              icon="mdi:sleep"
              label="Over-provisioned"
              value={idle.length}
              tone={idle.length ? 'warning' : 'success'}
              sub={
                idle.length
                  ? `${formatCpu(wastedCpu)} CPU requested but idle (< 40% used)`
                  : 'Requests match usage'
              }
            />
            <StatTile
              icon="mdi:fire"
              label="Using more than requested"
              value={over.length}
              tone={over.length ? 'danger' : 'success'}
              sub="Throttling or eviction risk; raise requests"
            />
            <StatTile
              icon="mdi:help-circle-outline"
              label="Without requests"
              value={noRequests.length}
              tone={noRequests.length ? 'warning' : 'success'}
              sub="Invisible to the scheduler; first to be evicted"
            />
          </Box>

          <Panel pad={false}>
            <Box px={2} pt={1} display="flex" alignItems="center" gap={2} flexWrap="wrap">
              <Tabs value={view} onChange={(_, v) => setView(v)}>
                <Tab value="workloads" label={`By workload (${d.workloads.length})`} />
                <Tab value="namespaces" label={`By namespace (${d.namespaces.length})`} />
              </Tabs>
              {view === 'workloads' && (
                <TextField
                  select
                  size="small"
                  label="Namespace"
                  value={namespace}
                  onChange={e => setNamespace(e.target.value)}
                  sx={{ minWidth: 180, ml: 'auto' }}
                >
                  {[ALL, ...namespaces].map(n => (
                    <MenuItem key={n} value={n}>
                      {n}
                    </MenuItem>
                  ))}
                </TextField>
              )}
            </Box>
            {view === 'workloads' && (
              <Box px={2} py={1.5} display="flex" gap={1} flexWrap="wrap">
                <Chip
                  label={`All ${d.workloads.length}`}
                  color={kind === ALL ? 'primary' : 'default'}
                  onClick={() => setKind(ALL)}
                />
                {kinds.map(([k, n]) => (
                  <Chip
                    key={k}
                    icon={<Icon icon={KIND_ICON[k] ?? 'mdi:shape-outline'} width={16} />}
                    label={`${k} ${n}`}
                    variant={kind === k ? 'filled' : 'outlined'}
                    color={kind === k ? 'primary' : 'default'}
                    onClick={() => setKind(k)}
                  />
                ))}
              </Box>
            )}
            <Box px={2} pb={2}>
              {view === 'workloads' ? (
                <WorkloadTable rows={rows} emptyMessage="No workloads match the filters" />
              ) : (
                <WorkloadTable rows={d.namespaces} namespaceColumn={false} />
              )}
            </Box>
          </Panel>
          <Box mt={1}>
            <Box component="span" fontSize={12} color="text.secondary">
              Efficiency = actual usage ÷ requests. Idle &lt;10% · Low &lt;40% · Healthy ≤100% ·
              Over &gt;100%. Bars show each row&apos;s share of cluster allocatable. Completed Jobs
              and finished Pods are excluded.
            </Box>
          </Box>
        </>
      )}
    </Box>
  );
}

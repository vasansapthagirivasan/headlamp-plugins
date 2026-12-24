import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import { Alert, Box, Typography } from '@mui/material';
import React, { useMemo } from 'react';
import { CapacityPanel } from '../components/CapacityPanel';
import { NodeTable } from '../components/NodeTable';
import { Legend, PageHeader, Panel, StatTile } from '../components/ui';
import { useClusterData } from '../hooks/useClusterData';
import { usePodMetrics } from '../hooks/usePodMetrics';
import { idleRequested } from '../model/aggregate';
import { buildPendingRows, pendingFitCounts } from '../model/pendingInsight';
import { countQoS } from '../model/qos';
import { formatCpu, formatMemory, formatPercent } from '../model/quantity';
import { evictionExposure, oomFindings } from '../model/risks';
import { aggregateWorkloads, kindCounts } from '../model/workloads';
import { ROUTES } from '../resources';
import { REFRESH } from '../settings';

const { Loader, Link } = CommonComponents;

const forbiddenHint: Record<string, string> = {
  nodes: 'You need "get, list" on nodes.',
  pods: 'You need "get, list" on pods in all namespaces.',
};

export function Dashboard() {
  const d = useClusterData();
  const metrics = usePodMetrics();
  const s = d.summary;
  const idle = useMemo(() => idleRequested(d.pods, metrics.podUsage), [d.pods, metrics.podUsage]);
  const oomCount = useMemo(() => oomFindings(d.pods, null).length, [d.pods]);
  const exposed = useMemo(
    () => evictionExposure(d.pods, metrics.podUsage).length,
    [d.pods, metrics.podUsage]
  );
  const freeHint = `Allocatable minus requests on the ${s.openNodes} open node${
    s.openNodes === 1 ? '' : 's'
  } (Ready, uncordoned, no NoSchedule taint), per node`;
  const idleHint = idle
    ? `Sum over ${idle.sampledPods} of ${idle.scheduledPods} pods of request minus current use (PodMetrics snapshot)`
    : undefined;
  const fitCounts = useMemo(
    () => pendingFitCounts(buildPendingRows(d.pending, []), d.allocations),
    [d.pending, d.allocations]
  );
  const scheduled = useMemo(() => d.pods.filter(p => p.spec?.nodeName), [d.pods]);
  const qos = useMemo(() => countQoS(scheduled), [scheduled]);
  const kinds = useMemo(
    () => kindCounts(aggregateWorkloads(d.pods, null, { cpu: 1, memory: 1 })),
    [d.pods]
  );
  const workloadTotal = kinds.reduce((sum, [, n]) => sum + n, 0);

  return (
    <Box p={{ xs: 1.5, md: 3 }} maxWidth={1600}>
      <PageHeader
        icon="mdi:chart-box-outline"
        title="Node Resource Allocation"
        subtitle={`${s.totalNodes} node${s.totalNodes === 1 ? '' : 's'} · ${
          s.podCount
        } scheduled pods · requests vs. real usage`}
        lastUpdated={d.lastUpdated}
        refreshLabel={`Refreshes every ${REFRESH.listsMs / 1000}s`}
        onRefresh={d.refresh}
        loading={d.loading}
      />

      {d.errors.map(e => (
        <Alert key={e.resource} severity="error" sx={{ mb: 1.5 }}>
          {e.kind === 'forbidden'
            ? `Permission denied reading ${e.resource}. ${forbiddenHint[e.resource]}`
            : `Could not load ${e.resource}: ${e.message}`}
        </Alert>
      ))}
      {d.metricsNote && (
        <Alert severity="warning" sx={{ mb: 1.5 }}>
          {d.metricsNote} Requests and limits are still shown; actual usage is marked unavailable.
        </Alert>
      )}

      {d.loading && d.nodes.length === 0 ? (
        <Loader title="Loading nodes and pods" />
      ) : (
        <>
          <Box display="grid" gap={2} gridTemplateColumns={{ xs: '1fr', lg: '1fr 1fr' }} mb={2}>
            <CapacityPanel
              title="CPU"
              icon="mdi:cpu-64-bit"
              format={formatCpu}
              usageAvailable={d.usageAvailable}
              f={{
                allocatable: s.cpuAllocatable,
                requests: s.cpuRequests,
                limits: s.cpuLimits,
                usage: s.cpuUsage,
                requestPct: s.cpuRequestPct,
                usagePct: s.cpuUsagePct,
                free: s.cpuFree,
                freeHint,
                idle: idle?.cpu ?? null,
                idleHint,
              }}
            />
            <CapacityPanel
              title="Memory"
              icon="mdi:memory"
              format={formatMemory}
              usageAvailable={d.usageAvailable}
              f={{
                allocatable: s.memoryAllocatable,
                requests: s.memoryRequests,
                limits: s.memoryLimits,
                usage: s.memoryUsage,
                requestPct: s.memoryRequestPct,
                usagePct: s.memoryUsagePct,
                free: s.memoryFree,
                freeHint,
                idle: idle?.memory ?? null,
                idleHint,
              }}
            />
          </Box>

          <Box
            display="grid"
            gap={2}
            gridTemplateColumns="repeat(auto-fill, minmax(210px, 1fr))"
            mb={2}
          >
            <StatTile
              icon="mdi:server"
              label="Nodes"
              value={`${s.readyNodes} / ${s.totalNodes}`}
              sub={[
                `${s.totalNodes - s.readyNodes} NotReady`,
                s.cordonedNodes ? `${s.cordonedNodes} cordoned` : '',
                s.nodesUnderPressure ? `${s.nodesUnderPressure} under pressure` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
              tone={s.readyNodes < s.totalNodes ? 'warning' : 'success'}
            />
            <StatTile
              icon="mdi:clock-alert-outline"
              label="Pending pods"
              value={s.pendingPods}
              tone={s.pendingPods > 0 ? 'danger' : 'success'}
              sub={
                s.pendingPods > 0 ? (
                  <Link routeName={ROUTES.pending}>Investigate why →</Link>
                ) : (
                  'Nothing waiting for a node'
                )
              }
            />
            <StatTile
              icon="mdi:cube-outline"
              label="Pod slots"
              value={`${s.podCount} / ${s.podCapacity || '?'}`}
              sub={`${formatPercent(s.podSlotsPct)} of max-pods used`}
              tone={(s.podSlotsPct ?? 0) >= 90 ? 'warning' : 'default'}
            />
            <StatTile
              icon="mdi:layers-triple-outline"
              label="Workloads"
              value={workloadTotal}
              sub={
                <Link routeName={ROUTES.workloads}>
                  {kinds
                    .slice(0, 3)
                    .map(([k, n]) => `${n} ${k}`)
                    .join(' · ') || 'none'}{' '}
                  →
                </Link>
              }
            />
            <StatTile
              icon="mdi:shield-half-full"
              label="QoS classes"
              value={`${qos.Guaranteed} · ${qos.Burstable} · ${qos.BestEffort}`}
              sub="Guaranteed · Burstable · BestEffort"
              tone={qos.BestEffort > 0 ? 'warning' : 'default'}
            />
            <StatTile
              icon="mdi:heart-pulse"
              label="Reliability"
              value={`${oomCount} OOMKilled`}
              tone={oomCount > 0 ? 'danger' : 'success'}
              sub={
                <Link routeName={ROUTES.reliability}>
                  {metrics.available
                    ? `${exposed} pod${exposed === 1 ? '' : 's'} above memory request →`
                    : 'Evictions, limits →'}
                </Link>
              }
            />
            <StatTile
              icon="mdi:chart-timeline-variant"
              label="Capacity"
              value={`${s.openNodes} / ${s.totalNodes} open`}
              sub={<Link routeName={ROUTES.capacity}>Plan replicas, pools, fragmentation →</Link>}
              tone={s.openNodes < s.totalNodes ? 'warning' : 'default'}
            />
          </Box>

          <Panel title="Nodes" icon="mdi:server-network" actions={<Legend />}>
            <Typography variant="caption" color="text.secondary" component="p" mb={1.5}>
              Scheduling is decided by <b>requests</b>, not usage: a node can be 98% requested,
              nearly idle, and still reject Pods. Under 100% requested does not guarantee a fit
              either; selectors, affinity, taints, topology spread and volumes are checked too.
            </Typography>
            <NodeTable
              rows={d.allocations}
              usageAvailable={d.usageAvailable}
              fitCounts={fitCounts}
            />
          </Panel>
        </>
      )}
    </Box>
  );
}

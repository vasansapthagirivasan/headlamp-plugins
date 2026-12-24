import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import { Alert, Box, Typography } from '@mui/material';
import React, { useMemo, useState } from 'react';
import { AllocationBar } from '../components/AllocationBar';
import { PAGE_MAX_WIDTH, PAGE_PAD, SECTION_GAP } from '../components/layout';
import { NodeTable } from '../components/NodeTable';
import { Legend, PageHeader, Panel, StatTile, ThresholdLegend } from '../components/ui';
import { useClusterData } from '../hooks/useClusterData';
import { usePodMetrics } from '../hooks/usePodMetrics';
import { ClusterSummary, idleRequested } from '../model/aggregate';
import { DEFAULT_NODE_FILTER, NodeFilter, nodeWarnings } from '../model/nodeFilters';
import { REASON_LABEL, ReasonCategory } from '../model/pending';
import { buildPendingRows, pendingFitCounts } from '../model/pendingInsight';
import { formatCpu, formatMemory, formatPercent, percent } from '../model/quantity';
import { evictionExposure, oomFindings } from '../model/risks';
import { ROUTES } from '../resources';
import { REFRESH } from '../settings';

const { Loader, Link } = CommonComponents;
const CARD_MIN = 230;
const TOP_REASONS = 2;
const TOP_WARNINGS = 3;
const MINI_BAR = 10;
const SECOND = 1000;
const ALERT_GAP = 1.5;
const FULL = 100;
const LINK_FONT = 13;

const forbiddenHint: Record<string, string> = {
  nodes: 'You need "get, list" on nodes.',
  pods: 'You need "get, list" on pods in all namespaces.',
};

/** Cluster usage is only comparable with cluster allocatable when EVERY node reports metrics. */
const clusterUsage = (s: ClusterSummary, usage: number | null): number | null =>
  s.metricsNodes === s.totalNodes ? usage : null;

function ResourceCard(props: {
  label: string;
  icon: string;
  alloc: number;
  req: number;
  usage: number | null;
  usagePct: number | null;
  free: number;
  idle: number | null;
  format: (n: number) => string;
  partialMetrics: boolean;
}) {
  const pct = percent(props.req, props.alloc);
  return (
    <StatTile
      icon={props.icon}
      label={props.label}
      value={
        <>
          {formatPercent(pct)}{' '}
          <Typography component="span" variant="body2" color="text.secondary">
            requested
          </Typography>
        </>
      }
      sub={`${props.format(props.req)} / ${props.format(props.alloc)} allocatable`}
      footer={
        <Box>
          <AllocationBar
            track={props.alloc}
            request={props.req}
            usage={props.usage}
            format={props.format}
            height={MINI_BAR}
          />
          <Typography variant="caption" color="text.secondary" component="div" mt={0.5}>
            Used{' '}
            {props.usagePct === null
              ? 'unavailable'
              : `${props.format(props.usage ?? 0)} (${formatPercent(props.usagePct)})`}
            {props.partialMetrics ? ' of nodes with metrics' : ''} · Free {props.format(props.free)}
          </Typography>
          {props.idle !== null && (
            <Typography variant="caption" color="text.secondary" component="div">
              Requested but idle now: {props.format(props.idle)}
            </Typography>
          )}
        </Box>
      }
    />
  );
}

export function Dashboard() {
  const d = useClusterData();
  const metrics = usePodMetrics();
  const s = d.summary;
  const [filter, setFilter] = useState<NodeFilter>(DEFAULT_NODE_FILTER);
  const idle = useMemo(() => idleRequested(d.pods, metrics.podUsage), [d.pods, metrics.podUsage]);
  const oomCount = useMemo(() => oomFindings(d.pods, null).length, [d.pods]);
  const exposed = useMemo(
    () => evictionExposure(d.pods, metrics.podUsage).length,
    [d.pods, metrics.podUsage]
  );
  const pendingRows = useMemo(() => buildPendingRows(d.pending, []), [d.pending]);
  const fitCounts = useMemo(
    () => pendingFitCounts(pendingRows, d.allocations),
    [pendingRows, d.allocations]
  );
  const reasons = useMemo(() => {
    const counts = new Map<ReasonCategory, number>();
    pendingRows.forEach(r => {
      const c = r.failure?.primary ?? 'unknown';
      counts.set(c, (counts.get(c) ?? 0) + 1);
    });
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, TOP_REASONS);
  }, [pendingRows]);
  const warned = useMemo(
    () => d.allocations.map(n => ({ n, w: nodeWarnings(n) })).filter(x => x.w.length),
    [d.allocations]
  );
  const warningKinds = useMemo(() => {
    const counts = new Map<string, number>();
    warned.forEach(x =>
      x.w.forEach(w => counts.set(w.split(' (')[0], (counts.get(w.split(' (')[0]) ?? 0) + 1))
    );
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, TOP_WARNINGS);
  }, [warned]);
  const partial = s.metricsNodes > 0 && s.metricsNodes < s.totalNodes;
  const cpuLimitPct = percent(s.cpuLimits, s.cpuAllocatable);
  const memLimitPct = percent(s.memoryLimits, s.memoryAllocatable);

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader
        icon="mdi:chart-box-outline"
        title="Node Resource Allocation"
        subtitle="Node capacity, requested resources (scheduler), actual usage and remaining capacity"
        lastUpdated={d.lastUpdated}
        refreshLabel={`Refreshes every ${REFRESH.listsMs / SECOND}s`}
        onRefresh={d.refresh}
        loading={d.loading}
      />

      {d.errors.map(e => (
        <Alert key={e.resource} severity="error" sx={{ mb: ALERT_GAP }}>
          {e.kind === 'forbidden'
            ? `Permission denied reading ${e.resource}. ${forbiddenHint[e.resource]}`
            : `Could not load ${e.resource}: ${e.message}`}
        </Alert>
      ))}
      {d.metricsNote && (
        <Alert severity="warning" sx={{ mb: ALERT_GAP }}>
          {d.metricsNote} Requests and limits are still shown; actual usage is marked unavailable.
        </Alert>
      )}
      {partial && (
        <Alert severity="info" sx={{ mb: ALERT_GAP }}>
          Only {s.metricsNodes} of {s.totalNodes} nodes report metrics. Cluster usage percentages
          cover those nodes only; the cluster bars show requests without usage.
        </Alert>
      )}

      {d.loading && d.nodes.length === 0 ? (
        <Loader title="Loading nodes and pods" />
      ) : (
        <>
          <Box
            display="grid"
            gap={SECTION_GAP}
            gridTemplateColumns={`repeat(auto-fill, minmax(${CARD_MIN}px, 1fr))`}
            mb={SECTION_GAP}
          >
            <StatTile
              icon="mdi:server"
              label="Nodes"
              value={s.totalNodes}
              sub={[
                `${s.readyNodes} Ready`,
                `${s.totalNodes - s.readyNodes} NotReady`,
                s.cordonedNodes ? `${s.cordonedNodes} cordoned` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
              tone={s.readyNodes < s.totalNodes ? 'warning' : 'success'}
              footer={
                <Typography variant="caption" color="text.secondary">
                  {s.podCount} / {s.podCapacity || '?'} pod slots ({formatPercent(s.podSlotsPct)})
                </Typography>
              }
            />
            <ResourceCard
              label="CPU (cluster)"
              icon="mdi:cpu-64-bit"
              alloc={s.cpuAllocatable}
              req={s.cpuRequests}
              usage={clusterUsage(s, s.cpuUsage)}
              usagePct={s.cpuUsagePct}
              free={s.cpuFree}
              idle={idle?.cpu ?? null}
              format={formatCpu}
              partialMetrics={partial}
            />
            <ResourceCard
              label="Memory (cluster)"
              icon="mdi:memory"
              alloc={s.memoryAllocatable}
              req={s.memoryRequests}
              usage={clusterUsage(s, s.memoryUsage)}
              usagePct={s.memoryUsagePct}
              free={s.memoryFree}
              idle={idle?.memory ?? null}
              format={formatMemory}
              partialMetrics={partial}
            />
            <StatTile
              icon="mdi:layers-triple"
              label="Limits (overcommit)"
              value={`${formatPercent(cpuLimitPct)} · ${formatPercent(memLimitPct)}`}
              sub="CPU · memory limits ÷ allocatable"
              tone={(memLimitPct ?? 0) > FULL || (cpuLimitPct ?? 0) > FULL ? 'warning' : 'default'}
              footer={
                <Typography variant="caption" color="text.secondary">
                  {formatCpu(s.cpuLimits)} CPU · {formatMemory(s.memoryLimits)} memory. Above 100%
                  is allowed, but a busy node then throttles CPU and OOM-kills memory.
                </Typography>
              }
            />
            <StatTile
              icon="mdi:clock-alert-outline"
              label="Pending pods"
              value={s.pendingPods}
              tone={s.pendingPods > 0 ? 'danger' : 'success'}
              sub={
                reasons.length
                  ? reasons.map(([c, n]) => `${n} ${REASON_LABEL[c]}`).join(' · ')
                  : 'Nothing waiting for a node'
              }
              footer={
                s.pendingPods > 0 ? (
                  <Link routeName={ROUTES.pending}>Investigate why →</Link>
                ) : undefined
              }
            />
            <StatTile
              icon="mdi:alert-outline"
              label="Nodes with warnings"
              value={warned.length}
              tone={warned.length ? 'warning' : 'success'}
              sub={
                warningKinds.length
                  ? warningKinds.map(([w, n]) => `${n} ${w}`).join(' · ')
                  : 'No pressure, cordons or high requests'
              }
              footer={
                warned.length ? (
                  <Box
                    component="button"
                    onClick={() => setFilter({ ...DEFAULT_NODE_FILTER, onlyWithWarnings: true })}
                    sx={{
                      background: 'none',
                      border: 0,
                      p: 0,
                      color: 'primary.main',
                      cursor: 'pointer',
                      font: 'inherit',
                      fontSize: LINK_FONT,
                    }}
                  >
                    Show only these nodes →
                  </Box>
                ) : undefined
              }
            />
            <StatTile
              icon="mdi:chart-timeline-variant"
              label="Capacity"
              value={`${s.openNodes} / ${s.totalNodes} open`}
              sub="Ready, uncordoned, no NoSchedule taint"
              tone={s.openNodes < s.totalNodes ? 'warning' : 'default'}
              footer={
                <Link routeName={ROUTES.capacity}>Plan replicas, pools, fragmentation →</Link>
              }
            />
            <StatTile
              icon="mdi:heart-pulse"
              label="Reliability"
              value={`${oomCount} OOMKilled`}
              tone={oomCount > 0 ? 'danger' : 'success'}
              sub={
                metrics.available
                  ? `${exposed} pod${exposed === 1 ? '' : 's'} using more memory than requested`
                  : 'Per-pod usage unavailable'
              }
              footer={<Link routeName={ROUTES.reliability}>Evictions, limits, restarts →</Link>}
            />
          </Box>

          <Panel title="Nodes" icon="mdi:server-network" actions={<ThresholdLegend />}>
            <Box mb={ALERT_GAP}>
              <Legend />
            </Box>
            <Typography variant="caption" color="text.secondary" component="p" mb={ALERT_GAP}>
              Scheduling is decided by <b>requests</b>, not usage: a node can be 98% requested,
              nearly idle, and still reject Pods. Under 100% requested does not guarantee a fit
              either; selectors, affinity, taints, topology spread and volumes are checked too.
            </Typography>
            <NodeTable
              rows={d.allocations}
              usageAvailable={d.usageAvailable}
              fitCounts={fitCounts}
              filter={filter}
              onFilterChange={setFilter}
            />
          </Panel>
        </>
      )}
    </Box>
  );
}

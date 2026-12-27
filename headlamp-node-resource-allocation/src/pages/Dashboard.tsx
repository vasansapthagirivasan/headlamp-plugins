import { CommonComponents, K8s, Router } from '@kinvolk/headlamp-plugin/lib';
import { Alert, Box, Divider, Typography } from '@mui/material';
import React, { useMemo, useState } from 'react';
import { useHistory } from 'react-router-dom';
import { PAGE_MAX_WIDTH, PAGE_PAD, SECTION_GAP } from '../components/layout';
import { NodeTable } from '../components/NodeTable';
import {
  AttentionList,
  ClusterCapacityTable,
  DiskCard,
  GroupBanner,
  GroupCards,
  GroupPicker,
  ResourceCard,
  StatusPills,
} from '../components/overview';
import { twoColumns, useElementWidth } from '../components/responsive';
import { Legend, PageHeader, Panel, ThresholdLegend } from '../components/ui';
import { useClusterData } from '../hooks/useClusterData';
import { usePodMetrics } from '../hooks/usePodMetrics';
import { ClusterSummary } from '../model/aggregate';
import { AttentionItem, attentionItems } from '../model/attention';
import {
  describeDimensions,
  groupableLabelKeys,
  GroupBy,
  groupLabel,
  groupNodes,
  pickGroupDimension,
  UNLABELLED,
} from '../model/capacity';
import { nearLimit } from '../model/ephemeralRisk';
import { DEFAULT_NODE_FILTER, NodeFilter } from '../model/nodeFilters';
import { REASON_LABEL, ReasonCategory } from '../model/pending';
import { buildPendingRows, pendingFitCounts } from '../model/pendingInsight';
import { formatBytes, formatCpu, formatMemory } from '../model/quantity';
import { ROUTES } from '../resources';
import { getSettings, REFRESH, saveSettings, useSettings } from '../settings';

const { Loader } = CommonComponents;
const TOP_REASONS = 2;
const SECOND = 1000;
const ALERT_GAP = 1.5;
const CARD_MIN = 270;
const ATTENTION_WIDTH = 400;
const MAIN_MIN = 640;
const GAP_PX = 16;

const forbiddenHint: Record<string, string> = {
  nodes: 'You need "get, list" on nodes.',
  pods: 'You need "get, list" on pods in all namespaces.',
};

/** Cluster usage is only comparable with cluster allocatable when EVERY node reports metrics. */
const clusterUsage = (s: ClusterSummary, usage: number | null): number | null =>
  s.metricsNodes === s.totalNodes ? usage : null;

const coverageNote = (reporting: number, total: number): string | undefined =>
  reporting > 0 && reporting < total ? `${reporting} of ${total} nodes` : undefined;

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export function Dashboard() {
  const d = useClusterData();
  const metrics = usePodMetrics();
  const settings = useSettings();
  const history = useHistory();
  const cluster = K8s.useCluster() ?? '';
  const s = d.summary;
  const [filter, setFilter] = useState<NodeFilter>(DEFAULT_NODE_FILTER);
  const [layoutRef, width] = useElementWidth<HTMLDivElement>();

  const pendingRows = useMemo(() => buildPendingRows(d.pending, []), [d.pending]);
  const fitCounts = useMemo(
    () => pendingFitCounts(pendingRows, d.allocations),
    [pendingRows, d.allocations]
  );
  const pendingSummary = useMemo(() => {
    const counts = new Map<ReasonCategory, number>();
    pendingRows.forEach(r => {
      const c = r.failure?.primary ?? 'unknown';
      counts.set(c, (counts.get(c) ?? 0) + 1);
    });
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, TOP_REASONS)
      .map(([c, n]) => `${n} ${REASON_LABEL[c].toLowerCase()}`)
      .join(' · ');
  }, [pendingRows]);

  const near = useMemo(() => nearLimit(d.ephRows), [d.ephRows]);
  const items = useMemo(
    () =>
      attentionItems({
        nodes: d.allocations,
        bottlenecks: d.bottlenecks,
        pendingPods: s.pendingPods,
        pendingSummary,
        nearLimit: near,
        ipFailures: d.ipFailures,
        agents: d.agents,
        routes: { pending: ROUTES.pending, reliability: ROUTES.reliability },
      }),
    [d.allocations, d.bottlenecks, s.pendingPods, pendingSummary, near, d.ipFailures, d.agents]
  );

  // Group-by: the user's choice for this cluster, else auto.
  const autoPick = useMemo(() => pickGroupDimension(d.allocations), [d.allocations]);
  const dimensions = useMemo(() => describeDimensions(d.allocations), [d.allocations]);
  const labelKeys = useMemo(() => groupableLabelKeys(d.allocations), [d.allocations]);
  const chosen = (settings.groupBy[cluster] as GroupBy | undefined) ?? null;
  const by: GroupBy = chosen ?? autoPick.by;
  const groups = useMemo(() => groupNodes(d.allocations, by), [d.allocations, by]);
  const unlabelled = groups.find(g => g.key === UNLABELLED);
  const setGroupBy = (next: GroupBy | null) => {
    const current = getSettings();
    const groupBy = Object.fromEntries(
      Object.entries(current.groupBy).filter(([k]) => k !== cluster)
    );
    saveSettings({
      ...current,
      groupBy: next === null ? groupBy : { ...groupBy, [cluster]: next },
    });
  };

  const onAction = (a: AttentionItem['action']) => {
    if (a.type === 'nodes') setFilter({ ...DEFAULT_NODE_FILTER, names: a.names });
    if (a.type === 'node') history.push(Router.createRouteURL(ROUTES.node, { name: a.name }));
    if (a.type === 'route') history.push(Router.createRouteURL(a.route));
  };

  const storageNote = d.storage.off ? 'kubelet stats turned off in settings' : d.storage.note;
  const columns = twoColumns(width, MAIN_MIN, ATTENTION_WIDTH, GAP_PX);
  const bannerText = chosen ? (
    <>
      Grouped by <b>{groupLabel(chosen)}</b> (your choice for this cluster).
      {unlabelled
        ? ` ${unlabelled.nodes} ${plural(
            unlabelled.nodes,
            'node does',
            'nodes do'
          )} not carry it and ${plural(unlabelled.nodes, 'is', 'are')} shown as their own group.`
        : ''}
    </>
  ) : (
    <>
      Grouped by <b>{groupLabel(autoPick.by).toLowerCase()}</b> (auto): {autoPick.reason}.
      {groups.length === 1 ? ' All nodes fall into one group.' : ''}
    </>
  );

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH} ref={layoutRef}>
      <PageHeader
        icon="mdi:chart-box-outline"
        title="Node Resource Allocation"
        subtitle={`${s.totalNodes} nodes · requests decide scheduling, usage shows reality`}
        pills={s.totalNodes ? <StatusPills s={s} /> : undefined}
        lastUpdated={d.lastUpdated}
        refreshLabel={`Lists refresh every ${REFRESH.listsMs / SECOND}s, kubelet stats every ${
          REFRESH.storageMs / SECOND
        }s`}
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
          {d.metricsNote} Requests and limits are still shown; CPU and memory usage read "not
          measured".
        </Alert>
      )}
      {d.storage.note && (
        <Alert severity="warning" sx={{ mb: ALERT_GAP }}>
          {d.storage.note}{' '}
          {d.storage.failedNodes.length
            ? `No answer from ${d.storage.failedNodes.join(', ')}. `
            : ''}
          Ephemeral-storage requests and limits are still shown; ephemeral usage, node disk and
          network figures read "not measured" where kubelet stats are missing.
        </Alert>
      )}

      {d.loading && d.nodes.length === 0 ? (
        <Loader title="Loading nodes and pods" />
      ) : (
        <>
          <Box
            display="grid"
            gap={SECTION_GAP}
            gridTemplateColumns={`repeat(auto-fit, minmax(${CARD_MIN}px, 1fr))`}
            mb={SECTION_GAP}
          >
            <ResourceCard
              resource="cpu"
              label="CPU"
              format={formatCpu}
              usageSource="metrics-server"
              f={{
                capacity: s.cpuCapacity,
                allocatable: s.cpuAllocatable,
                requests: s.cpuRequests,
                limits: s.cpuLimits,
                usage: clusterUsage(s, s.cpuUsage),
                usagePct: s.cpuUsagePct,
                coverage: coverageNote(s.metricsNodes, s.totalNodes),
              }}
            />
            <ResourceCard
              resource="memory"
              label="Memory"
              format={formatMemory}
              usageSource="metrics-server"
              f={{
                capacity: s.memoryCapacity,
                allocatable: s.memoryAllocatable,
                requests: s.memoryRequests,
                limits: s.memoryLimits,
                usage: clusterUsage(s, s.memoryUsage),
                usagePct: s.memoryUsagePct,
                coverage: coverageNote(s.metricsNodes, s.totalNodes),
              }}
            />
            <ResourceCard
              resource="ephemeral"
              label="Ephemeral storage"
              format={formatBytes}
              usageSource="kubelet stats"
              f={{
                capacity: s.ephemeralCapacity,
                allocatable: s.ephemeralAllocatable,
                requests: s.ephemeralRequests,
                limits: s.ephemeralLimits,
                usage: s.ephemeralNodes === s.totalNodes ? s.ephemeralUsage : null,
                usagePct: s.ephemeralUsagePct,
                coverage: coverageNote(s.ephemeralNodes, s.totalNodes),
              }}
            />
            <DiskCard s={s} note={storageNote} />
          </Box>

          <Box display="grid" gap={SECTION_GAP} gridTemplateColumns={columns} mb={SECTION_GAP}>
            <Panel
              title="Node groups"
              icon="mdi:group"
              actions={
                <GroupPicker
                  value={chosen}
                  autoBy={autoPick.by}
                  dimensions={dimensions}
                  labelKeys={labelKeys}
                  onChange={setGroupBy}
                />
              }
            >
              <GroupBanner
                text={bannerText}
                onReset={chosen ? () => setGroupBy(null) : undefined}
              />
              <GroupCards groups={groups} />
              <Divider sx={{ my: SECTION_GAP }} />
              <Typography variant="subtitle2" sx={{ mb: 1 }}>
                Cluster capacity
              </Typography>
              <ClusterCapacityTable s={s} />
            </Panel>
            <AttentionList items={items} onAction={onAction} />
          </Box>

          <Panel title="Nodes" icon="mdi:server-network" actions={<ThresholdLegend />}>
            <Box mb={ALERT_GAP}>
              <Legend resources={['cpu', 'memory', 'ephemeral', 'disk']} />
            </Box>
            <Typography variant="caption" color="text.secondary" component="p" mb={ALERT_GAP}>
              Scheduling is decided by <b>requests</b>, not usage: a node can be 98% requested,
              nearly idle, and still reject Pods. Under each bar: requested / allocatable; under
              each name: the node's capacity.
              {metrics.available ? '' : ' Per-Pod usage is unavailable.'}
            </Typography>
            <NodeTable
              rows={d.allocations}
              usageAvailable={d.usageAvailable}
              storageNote={storageNote}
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

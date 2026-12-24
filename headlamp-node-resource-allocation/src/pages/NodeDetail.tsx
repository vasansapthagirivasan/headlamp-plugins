import { Icon } from '@iconify/react';
import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import { Alert, Box, Chip, Tab, Tabs, Tooltip, Typography } from '@mui/material';
import React, { useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { CapacityPanel } from '../components/CapacityPanel';
import { ExtendedResources } from '../components/ExtendedResources';
import { PodTable } from '../components/PodTable';
import { Metric, PageHeader, Panel } from '../components/ui';
import { UsageBar } from '../components/UsageBar';
import { WorkloadTable } from '../components/WorkloadTable';
import { useNodeData } from '../hooks/useNodeData';
import { countQoS } from '../model/qos';
import { formatCpu, formatMemory, formatPercent } from '../model/quantity';
import { aggregateWorkloads } from '../model/workloads';
import { HEADLAMP_ROUTES, ROUTES } from '../resources';
import { REFRESH } from '../settings';

const { Loader, Link } = CommonComponents;

export function NodeDetail() {
  const { name = '' } = useParams<{ name: string }>();
  const d = useNodeData(name);
  const a = d.allocation;
  const [tab, setTab] = useState<'workloads' | 'pods'>('workloads');
  const active = useMemo(
    () => d.pods.filter(p => p.phase !== 'Succeeded' && p.phase !== 'Failed'),
    [d.pods]
  );
  const qos = useMemo(() => countQoS(active), [active]);
  const workloads = useMemo(
    () =>
      aggregateWorkloads(d.pods, d.podUsage, {
        cpu: a?.cpuAllocatable ?? 0,
        memory: a?.memoryAllocatable ?? 0,
      }),
    [d.pods, d.podUsage, a?.cpuAllocatable, a?.memoryAllocatable]
  );
  const info = a?.info;

  return (
    <Box p={{ xs: 1.5, md: 3 }} maxWidth={1600}>
      <Box mb={1}>
        <Link routeName={ROUTES.dashboard}>
          <Box component="span" display="inline-flex" alignItems="center" gap={0.5}>
            <Icon icon="mdi:arrow-left" width={16} /> All nodes
          </Box>
        </Link>
      </Box>
      <PageHeader
        icon="mdi:server"
        title={name}
        subtitle={
          info
            ? [
                info.roles.join(', '),
                info.zone,
                info.instanceType,
                info.kubeletVersion,
                info.osImage && `${info.osImage}${info.arch ? ` (${info.arch})` : ''}`,
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        lastUpdated={d.lastUpdated}
        refreshLabel={`Pods every ${REFRESH.listsMs / 1000}s, per-pod usage every ${
          REFRESH.podMetricsMs / 60000
        } min`}
        onRefresh={d.refresh}
        loading={d.loading}
      />

      {d.nodeError ? (
        <Alert severity="error">
          {d.nodeErrorKind === 'forbidden'
            ? 'Permission denied reading this node. You need "get" on nodes.'
            : d.nodeErrorKind === 'not-found'
            ? `Node "${name}" was not found.`
            : `Could not load node: ${(d.nodeError as Error).message}`}
        </Alert>
      ) : d.loading && !a ? (
        <Loader title="Loading node" />
      ) : (
        a && (
          <>
            <Box display="flex" gap={1} flexWrap="wrap" mb={2} alignItems="center">
              <Chip
                size="small"
                label={a.ready ? 'Ready' : 'NotReady'}
                color={a.ready ? 'success' : 'error'}
              />
              {info?.unschedulable && (
                <Chip
                  size="small"
                  color="warning"
                  icon={<Icon icon="mdi:cancel" width={16} />}
                  label="Cordoned"
                />
              )}
              {info?.pressures.map(p => (
                <Chip
                  key={p}
                  size="small"
                  color="error"
                  variant="outlined"
                  icon={<Icon icon="mdi:alert-outline" width={16} />}
                  label={p}
                />
              ))}
              {d.taints.map(t => (
                <Tooltip
                  key={`${t.key}:${t.effect}`}
                  title="Taint: only Pods with a matching toleration can schedule here"
                >
                  <Chip
                    size="small"
                    variant="outlined"
                    icon={<Icon icon="mdi:tag-outline" width={16} />}
                    label={`${t.key}${t.value ? `=${t.value}` : ''}:${t.effect}`}
                  />
                </Tooltip>
              ))}
              <Link routeName={HEADLAMP_ROUTES.node} params={{ name }}>
                Open in Headlamp node view
              </Link>
            </Box>
            {d.metricsNote && (
              <Alert severity="warning" sx={{ mb: 1.5 }}>
                {d.metricsNote} Requests and limits are still shown; actual usage is marked
                unavailable.
              </Alert>
            )}
            {d.podsError && (
              <Alert severity="error" sx={{ mb: 1.5 }}>
                {`Could not load pods on this node: ${(d.podsError as Error).message}`}
              </Alert>
            )}

            <Box display="grid" gap={2} gridTemplateColumns={{ xs: '1fr', lg: '1fr 1fr' }} mb={2}>
              <CapacityPanel
                title="CPU"
                icon="mdi:cpu-64-bit"
                format={formatCpu}
                usageAvailable={d.usageAvailable}
                f={{
                  allocatable: a.cpuAllocatable,
                  capacity: a.cpuCapacity,
                  requests: a.cpuRequests,
                  limits: a.cpuLimits,
                  usage: a.cpuUsage,
                  requestPct: a.cpuRequestPct,
                  usagePct: a.cpuUsagePct,
                  free: a.open ? a.cpuFree : 0,
                  freeHint: a.open
                    ? 'Allocatable minus requests'
                    : 'Node is NotReady, cordoned or tainted: only tolerating Pods can use it',
                  idle: d.idle?.cpu ?? null,
                }}
              />
              <CapacityPanel
                title="Memory"
                icon="mdi:memory"
                format={formatMemory}
                usageAvailable={d.usageAvailable}
                f={{
                  allocatable: a.memoryAllocatable,
                  capacity: a.memoryCapacity,
                  requests: a.memoryRequests,
                  limits: a.memoryLimits,
                  usage: a.memoryUsage,
                  requestPct: a.memoryRequestPct,
                  usagePct: a.memoryUsagePct,
                  free: a.open ? a.memoryFree : 0,
                  freeHint: a.open
                    ? 'Allocatable minus requests'
                    : 'Node is NotReady, cordoned or tainted: only tolerating Pods can use it',
                  idle: d.idle?.memory ?? null,
                }}
              />
            </Box>

            <Box
              display="grid"
              gap={2}
              gridTemplateColumns={{ xs: '1fr', md: '1fr 1fr 1fr' }}
              mb={2}
            >
              <Panel title="Pod slots" icon="mdi:cube-outline">
                <Typography variant="h5" sx={{ fontWeight: 600 }}>
                  {a.podCount} / {a.podCapacity ?? '?'}
                </Typography>
                <UsageBar pct={a.podSlotsPct} kind="request" />
                <Typography variant="caption" color="text.secondary">
                  kubelet max-pods; when full, new Pods fail with &quot;Too many pods&quot; even
                  with free CPU.
                </Typography>
              </Panel>
              <Panel title="Pods by phase" icon="mdi:list-status">
                <Box display="flex" gap={3}>
                  <Metric label="Running" value={d.running} />
                  <Metric
                    label="Pending here"
                    value={d.pendingOnNode}
                    hint="Bound to this node but not started yet (e.g. pulling images)"
                  />
                  <Metric
                    label="No requests"
                    value={a.podsWithoutRequests}
                    hint="Request totals are a lower bound while this is above 0"
                  />
                </Box>
              </Panel>
              <Panel title="QoS classes" icon="mdi:shield-half-full">
                <Box display="flex" gap={3}>
                  <Metric
                    label="Guaranteed"
                    value={qos.Guaranteed}
                    hint="Requests = limits; evicted last"
                  />
                  <Metric label="Burstable" value={qos.Burstable} />
                  <Metric
                    label="BestEffort"
                    value={qos.BestEffort}
                    hint="No requests or limits; evicted first under pressure"
                  />
                </Box>
              </Panel>
            </Box>

            <Box mb={2}>
              <ExtendedResources node={a} />
            </Box>

            <Panel pad={false}>
              <Box px={2} pt={0.5}>
                <Tabs value={tab} onChange={(_, v) => setTab(v)}>
                  <Tab value="workloads" label={`Workloads (${workloads.length})`} />
                  <Tab value="pods" label={`Pods (${d.rows.length})`} />
                </Tabs>
              </Box>
              <Box p={2}>
                {tab === 'workloads' ? (
                  <WorkloadTable rows={workloads} emptyMessage="No workloads on this node" />
                ) : (
                  <PodTable rows={d.rows} usageAvailable={d.usageAvailable} />
                )}
              </Box>
            </Panel>
            <Typography variant="caption" color="text.secondary" component="p" mt={1}>
              Percentages are of allocatable (capacity minus kube-reserved, system-reserved and
              eviction thresholds). Bars on the Workloads tab show each workload&apos;s share of
              this node. {formatPercent(a.cpuRequestPct)} CPU requested here.
            </Typography>
          </>
        )
      )}
    </Box>
  );
}

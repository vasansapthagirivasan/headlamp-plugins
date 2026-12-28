import { Icon } from '@iconify/react';
import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import { Alert, Box, Chip, Tab, Tabs, Tooltip, Typography } from '@mui/material';
import React, { useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ExtendedResources } from '../components/ExtendedResources';
import { KindChips } from '../components/KindChips';
import { PAGE_MAX_WIDTH, PAGE_PAD, SECTION_GAP } from '../components/layout';
import {
  CompositionPanel,
  ConditionsPanel,
  EphemeralConsumersPanel,
  NodeDiskCard,
  NodeNetworkCard,
  NodeResourceCard,
  SchedulingPanel,
  TopTalkersPanel,
  VerdictBanner,
} from '../components/nodeDetail';
import { PodTable } from '../components/PodTable';
import { cardColumns, twoColumns, useElementWidth } from '../components/responsive';
import { Metric, PageHeader, Panel } from '../components/ui';
import { WorkloadTable } from '../components/WorkloadTable';
import { useNodeData } from '../hooks/useNodeData';
import { useReplicaSetOwners } from '../hooks/useReplicaSetOwners';
import { formatAge } from '../model/age';
import { nodeVerdict } from '../model/attention';
import { limitsVsDisk } from '../model/ephemeralRisk';
import { countQoS } from '../model/qos';
import { GIB } from '../model/quantity';
import { aggregateWorkloads, kindCounts } from '../model/workloads';
import { HEADLAMP_ROUTES, ROUTES } from '../resources';
import { REFRESH } from '../settings';

const { Loader, Link } = CommonComponents;
const MAIN_MIN = 620;
const SIDE = 380;
const GAP_PX = 16;
const SECOND = 1000;
const MINUTE = 60_000;
const MILLI_PER_CORE = 1000;

function nodeErrorText(kind: string | null, name: string, err: unknown): string {
  if (kind === 'forbidden') return 'Permission denied reading this node. You need "get" on nodes.';
  if (kind === 'not-found') return `Node "${name}" was not found.`;
  return `Could not load node: ${(err as Error)?.message ?? String(err)}`;
}

export function NodeDetail() {
  const { name = '' } = useParams<{ name: string }>();
  const d = useNodeData(name);
  const a = d.allocation;
  const [tab, setTab] = useState<'workloads' | 'pods'>('workloads');
  const [layoutRef, width] = useElementWidth<HTMLDivElement>();
  const active = useMemo(
    () => d.pods.filter(p => p.phase !== 'Succeeded' && p.phase !== 'Failed'),
    [d.pods]
  );
  const qos = useMemo(() => countQoS(active), [active]);
  const rsOwners = useReplicaSetOwners(d.pods);
  const [kinds, setKinds] = useState<string[]>([]);
  const workloads = useMemo(
    () =>
      aggregateWorkloads(
        d.pods,
        d.podUsage,
        { cpu: a?.cpuAllocatable ?? 0, memory: a?.memoryAllocatable ?? 0 },
        undefined,
        rsOwners
      ),
    [d.pods, d.podUsage, a?.cpuAllocatable, a?.memoryAllocatable, rsOwners]
  );
  const kindTally = useMemo(() => kindCounts(workloads), [workloads]);
  const shownWorkloads = useMemo(
    () => (kinds.length ? workloads.filter(w => kinds.includes(w.kind)) : workloads),
    [workloads, kinds]
  );
  const verdict = useMemo(() => (a ? nodeVerdict(a) : null), [a]);
  const limits = useMemo(() => (a ? limitsVsDisk(a, d.ephRows) : null), [a, d.ephRows]);
  const info = a?.info;
  const statsAvailable = !!a?.disk;
  const statsNote = d.storageOff ? 'kubelet stats turned off in settings' : d.storageNote;
  const columns = twoColumns(width, MAIN_MIN, SIDE, GAP_PX);
  const capacity = a
    ? [
        a.cpuCapacity === null ? '' : `${a.cpuCapacity / MILLI_PER_CORE} vCPU`,
        a.memoryCapacity === null ? '' : `${(a.memoryCapacity / GIB).toFixed(1)} GiB`,
        a.disk ? `${Math.round(a.disk.capacityBytes / GIB)} GiB disk` : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : '';

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH} ref={layoutRef}>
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
                info.kubeletVersion,
                info.containerRuntime,
                info.osImage && `${info.osImage}${info.arch ? ` (${info.arch})` : ''}`,
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        pills={
          a ? (
            <>
              <Chip
                size="small"
                variant="outlined"
                label={a.ready ? 'Ready' : 'NotReady'}
                color={a.ready ? 'success' : 'error'}
              />
              {info?.unschedulable && (
                <Chip size="small" variant="outlined" color="warning" label="Cordoned" />
              )}
              {info?.pressures.map(p => (
                <Chip key={p} size="small" color="error" variant="outlined" label={p} />
              ))}
              {[info?.zone, info?.pool, info?.instanceType, info?.capacityType]
                .filter((x): x is string => !!x)
                .map(x => (
                  <Chip key={x} size="small" variant="outlined" label={x} />
                ))}
              {capacity && (
                <Tooltip title="Node capacity (hardware)">
                  <Chip size="small" variant="outlined" label={`capacity ${capacity}`} />
                </Tooltip>
              )}
              {info?.createdAt && (
                <Chip size="small" variant="outlined" label={`age ${formatAge(info.createdAt)}`} />
              )}
              <Link routeName={HEADLAMP_ROUTES.node} params={{ name }}>
                <Box component="span" display="inline-flex" alignItems="center" gap={0.5} ml={1}>
                  Open in Headlamp node view <Icon icon="mdi:arrow-right" width={14} />
                </Box>
              </Link>
            </>
          ) : undefined
        }
        lastUpdated={d.lastUpdated}
        refreshLabel={`Pods every ${REFRESH.listsMs / SECOND}s, per-pod usage every ${
          REFRESH.podMetricsMs / MINUTE
        } min, kubelet stats every ${REFRESH.storageMs / MINUTE} min`}
        onRefresh={d.refresh}
        loading={d.loading}
      />

      {!!d.nodeError && (
        <Alert severity="error">{nodeErrorText(d.nodeErrorKind, name, d.nodeError)}</Alert>
      )}
      {!d.nodeError && d.loading && !a && <Loader title="Loading node" />}
      {!d.nodeError && a && verdict && (
        <>
          {d.metricsNote && (
            <Alert severity="warning" sx={{ mb: SECTION_GAP }}>
              {d.metricsNote} Requests and limits are still shown; CPU and memory usage read "not
              measured".
            </Alert>
          )}
          {!!d.podsError && (
            <Alert severity="error" sx={{ mb: SECTION_GAP }}>
              {`Could not load pods on this node: ${(d.podsError as Error).message}`}
            </Alert>
          )}
          <VerdictBanner v={verdict} />

          <Box
            display="grid"
            gap={SECTION_GAP}
            gridTemplateColumns={`repeat(${cardColumns(width)}, minmax(0, 1fr))`}
            mb={SECTION_GAP}
          >
            <NodeResourceCard
              kind="cpu"
              label="CPU"
              open={a.open}
              usageNote="not measured"
              f={{
                capacity: a.cpuCapacity,
                allocatable: a.cpuAllocatable,
                requests: a.cpuRequests,
                limits: a.cpuLimits,
                usage: a.cpuUsage,
              }}
            />
            <NodeResourceCard
              kind="memory"
              label="Memory"
              open={a.open}
              usageNote="not measured"
              f={{
                capacity: a.memoryCapacity,
                allocatable: a.memoryAllocatable,
                requests: a.memoryRequests,
                limits: a.memoryLimits,
                usage: a.memoryUsage,
              }}
            />
            <NodeResourceCard
              kind="ephemeral"
              label="Ephemeral"
              open={a.open}
              usageNote="not measured"
              f={{
                capacity: a.ephemeralCapacity,
                allocatable: a.ephemeralAllocatable,
                requests: a.ephemeralRequests,
                limits: a.ephemeralLimits,
                usage: a.ephemeralUsage,
              }}
            />
            <NodeDiskCard n={a} note={statsNote} />
            <NodeNetworkCard
              n={a}
              rate={d.netRate}
              agent={d.agent}
              statsAvailable={statsAvailable}
            />
          </Box>

          <Box display="grid" gap={SECTION_GAP} gridTemplateColumns={columns}>
            <Box display="flex" flexDirection="column" gap={SECTION_GAP} minWidth={0}>
              <CompositionPanel n={a} pods={active} />
              <Panel pad={false}>
                <Box px={2} pt={0.5}>
                  <Tabs value={tab} onChange={(_, v) => setTab(v)}>
                    <Tab value="workloads" label={`Workloads (${workloads.length})`} />
                    <Tab value="pods" label={`Pods (${d.rows.length})`} />
                  </Tabs>
                </Box>
                <Box p={2}>
                  {tab === 'workloads' ? (
                    <>
                      <Box mb={1.5}>
                        <KindChips tally={kindTally} selected={kinds} onChange={setKinds} />
                      </Box>
                      <WorkloadTable
                        rows={shownWorkloads}
                        emptyMessage="No workloads on this node"
                      />
                    </>
                  ) : (
                    <PodTable rows={d.rows} usageAvailable={d.usageAvailable} />
                  )}
                </Box>
              </Panel>
              <ExtendedResources node={a} />
            </Box>
            <Box display="flex" flexDirection="column" gap={SECTION_GAP} minWidth={0}>
              <ConditionsPanel n={a} />
              <EphemeralConsumersPanel
                rows={d.ephRows}
                limits={limits}
                statsAvailable={statsAvailable}
              />
              <SchedulingPanel n={a} hostPorts={d.hostPorts} pids={d.pids} />
              <TopTalkersPanel rates={d.podRates} node={name} statsAvailable={statsAvailable} />
              <Panel title="Pods" icon="mdi:list-status">
                <Box display="grid" gridTemplateColumns="repeat(3, 1fr)" gap={2}>
                  <Metric label="Running" value={d.running} />
                  <Metric
                    label="Starting here"
                    value={d.pendingOnNode}
                    hint="Bound to this node but not started yet (for example pulling images)"
                  />
                  <Metric
                    label="No requests"
                    value={a.podsWithoutRequests}
                    hint="Request totals are a lower bound while this is above 0"
                  />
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
          </Box>
          <Typography variant="caption" color="text.secondary" component="p" mt={1}>
            Percentages are of allocatable (capacity minus system and kubelet reservations and the
            eviction threshold). Node disk is used of filesystem capacity; Pod IPs are used of the
            node&apos;s podCIDR.
          </Typography>
        </>
      )}
    </Box>
  );
}

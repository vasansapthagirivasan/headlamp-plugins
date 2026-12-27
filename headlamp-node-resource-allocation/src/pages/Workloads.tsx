import { Icon } from '@iconify/react';
import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import {
  Alert,
  Box,
  Button,
  FormControlLabel,
  InputAdornment,
  MenuItem,
  Switch,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import React, { useCallback, useMemo, useState } from 'react';
import { PAGE_MAX_WIDTH, PAGE_PAD, SECTION_GAP } from '../components/layout';
import { Legend, PageHeader, Panel, StatTile } from '../components/ui';
import { WorkloadDrawer } from '../components/WorkloadDrawer';
import { WorkloadInsightTable } from '../components/WorkloadInsightTable';
import { WorkloadTable } from '../components/WorkloadTable';
import { useWorkloadData } from '../hooks/useWorkloadData';
import { QoS } from '../model/qos';
import { formatCpu, formatMemory } from '../model/quantity';
import {
  Health,
  HEALTH_LABEL,
  HEALTH_SEVERITY,
  idleInOverProvisioned,
  Provisioning,
  PROVISIONING_LABEL,
  PROVISIONING_RULE,
  WorkloadInsight,
} from '../model/workloadInsights';
import { workloadKey } from '../model/workloadObjects';
import { ownerOf } from '../model/workloads';
import { REFRESH } from '../settings';

const { Loader } = CommonComponents;
const ALL = 'All';
const CARD_MIN = 190;
const FILTER_MIN = 140;
const SEARCH_MIN = 240;
const MINUTE = 60_000;
const SECOND = 1000;
const ALERT_GAP = 1.5;

interface Filter {
  search: string;
  namespace: string;
  kind: string;
  qos: string;
  provisioning: string;
  health: string;
  problematic: boolean;
}

const DEFAULT_FILTER: Filter = {
  search: '',
  namespace: ALL,
  kind: ALL,
  qos: ALL,
  provisioning: ALL,
  health: ALL,
  problematic: false,
};

const isProblematic = (w: WorkloadInsight): boolean =>
  HEALTH_SEVERITY[w.health] === 'warning' ||
  HEALTH_SEVERITY[w.health] === 'error' ||
  w.provisioning === 'under' ||
  w.provisioning === 'no-requests';

function matches(w: WorkloadInsight, f: Filter): boolean {
  const q = f.search.trim().toLowerCase();
  const labelHit = Object.entries(w.podLabels ?? {}).some(([k, v]) =>
    `${k}=${v}`.toLowerCase().includes(q)
  );
  return (
    (!q || w.name.toLowerCase().includes(q) || labelHit) &&
    (f.namespace === ALL || w.namespace === f.namespace) &&
    (f.kind === ALL || w.kind === f.kind) &&
    (f.qos === ALL || w.qos[f.qos as QoS] > 0) &&
    (f.provisioning === ALL || w.provisioning === f.provisioning) &&
    (f.health === ALL || w.health === f.health) &&
    (!f.problematic || isProblematic(w))
  );
}

function Select(props: {
  label: string;
  value: string;
  options: Array<[string, string]>;
  onChange: (v: string) => void;
}) {
  return (
    <TextField
      select
      size="small"
      label={props.label}
      value={props.value}
      onChange={e => props.onChange(e.target.value)}
      sx={{ minWidth: FILTER_MIN }}
    >
      {[[ALL, ALL] as [string, string], ...props.options].map(([v, l]) => (
        <MenuItem key={v} value={v}>
          {l}
        </MenuItem>
      ))}
    </TextField>
  );
}

const PROVISIONING_CARDS: Array<{
  p: Provisioning;
  icon: string;
  tone: 'success' | 'warning' | 'danger' | 'default';
}> = [
  { p: 'well', icon: 'mdi:check-decagram-outline', tone: 'success' },
  { p: 'over', icon: 'mdi:database-arrow-down-outline', tone: 'warning' },
  { p: 'under', icon: 'mdi:alert-outline', tone: 'danger' },
  { p: 'no-requests', icon: 'mdi:help-box-outline', tone: 'warning' },
];

export function Workloads() {
  const d = useWorkloadData();
  const [view, setView] = useState<'workloads' | 'namespaces'>('workloads');
  const [f, setF] = useState<Filter>(DEFAULT_FILTER);
  const [openKey, setOpenKey] = useState<string | null>(null);

  const all = d.insights;
  const rows = useMemo(() => all.filter(w => matches(w, f)), [all, f]);
  const namespaces = useMemo(() => [...new Set(all.map(w => w.namespace))].sort(), [all]);
  const kinds = useMemo(() => [...new Set(all.map(w => w.kind))].sort(), [all]);
  const count = (p: Provisioning) => all.filter(w => w.provisioning === p).length;
  const idle = useMemo(() => idleInOverProvisioned(all), [all]);
  const unhealthy = all.filter(w => ['warning', 'error'].includes(HEALTH_SEVERITY[w.health]));
  const healthOptions = useMemo(
    () =>
      [...new Set(all.map(w => w.health))].map(
        h => [h, HEALTH_LABEL[h as Health]] as [string, string]
      ),
    [all]
  );

  const open = all.find(w => w.key === openKey) ?? null;
  const openPods = useMemo(
    () =>
      open
        ? d.pods.filter(p => {
            const o = ownerOf(p, d.objects.cronOwners);
            return workloadKey(p.namespace, o.kind, o.name) === open.key;
          })
        : [],
    [open, d.pods, d.objects.cronOwners]
  );
  const onOpen = useCallback((w: WorkloadInsight) => setOpenKey(w.key), []);
  const updated = [d.lastUpdated, d.podMetricsUpdatedAt].filter((t): t is number => t !== null);
  const totalPods = all.reduce((s, w) => s + w.pods, 0);

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader
        icon="mdi:layers-triple-outline"
        title="Workload Allocation"
        subtitle="Resource requests, actual usage, efficiency and health of Deployments, StatefulSets, DaemonSets, Jobs, CronJobs and standalone Pods"
        lastUpdated={updated.length ? Math.min(...updated) : null}
        refreshLabel={`Pods every ${REFRESH.listsMs / SECOND}s, per-pod usage every ${
          REFRESH.podMetricsMs / MINUTE
        } min`}
        onRefresh={d.refresh}
        loading={d.loading}
      />
      {d.podMetricsNote && (
        <Alert severity="warning" sx={{ mb: ALERT_GAP }}>
          {d.podMetricsNote} Requests are still shown; usage, efficiency and provisioning are
          unavailable.
        </Alert>
      )}
      {d.objects.gaps.length > 0 && (
        <Alert severity="info" sx={{ mb: ALERT_GAP }}>
          Cannot read {d.objects.gaps.map(g => g.resource).join(', ')}. Workloads are still rolled
          up from pods, but desired replicas, HPA or PDB details for those kinds are not shown.
        </Alert>
      )}
      {d.loading && all.length === 0 ? (
        <Loader title="Loading workloads" />
      ) : (
        <>
          <Box
            display="grid"
            gap={SECTION_GAP}
            gridTemplateColumns={`repeat(auto-fill, minmax(${CARD_MIN}px, 1fr))`}
            mb={SECTION_GAP}
          >
            <StatTile
              icon="mdi:layers-triple-outline"
              label="Total workloads"
              value={all.length}
              sub={`${namespaces.length} namespaces · ${totalPods} pods`}
            />
            {PROVISIONING_CARDS.map(c => (
              <Box
                key={c.p}
                onClick={() => setF({ ...DEFAULT_FILTER, provisioning: c.p })}
                sx={{ cursor: 'pointer' }}
                title={PROVISIONING_RULE[c.p]}
              >
                <StatTile
                  icon={c.icon}
                  label={PROVISIONING_LABEL[c.p]}
                  value={count(c.p)}
                  tone={count(c.p) ? c.tone : 'default'}
                  sub={PROVISIONING_RULE[c.p].split(':')[0].split(' (')[0]}
                />
              </Box>
            ))}
            <StatTile
              icon="mdi:sleep"
              label="Idle in over-provisioned"
              value={`${formatCpu(idle.cpu)} · ${formatMemory(idle.memory)}`}
              sub="Requested but unused right now. A snapshot, not a saving: see Right-Sizing"
            />
            <Box
              onClick={() => setF({ ...DEFAULT_FILTER, problematic: true })}
              sx={{ cursor: 'pointer' }}
            >
              <StatTile
                icon="mdi:heart-broken-outline"
                label="Unhealthy"
                value={unhealthy.length}
                tone={unhealthy.length ? 'danger' : 'success'}
                sub="Degraded, unavailable, failed, crash-looping, pending or restarting"
              />
            </Box>
          </Box>

          <Panel pad={false}>
            <Box px={2} pt={1} display="flex" alignItems="center" gap={2} flexWrap="wrap">
              <Tabs value={view} onChange={(_, v) => setView(v)}>
                <Tab value="workloads" label={`By workload (${all.length})`} />
                <Tab value="namespaces" label={`By namespace (${d.namespaces.length})`} />
              </Tabs>
              <Box ml="auto">
                <Legend free={false} />
              </Box>
            </Box>
            {view === 'workloads' && (
              <Box px={2} py={1.5} display="flex" gap={1.5} flexWrap="wrap" alignItems="center">
                <TextField
                  size="small"
                  placeholder="Search workload (name or label)"
                  value={f.search}
                  onChange={e => setF({ ...f, search: e.target.value })}
                  sx={{ minWidth: SEARCH_MIN }}
                  InputProps={{
                    startAdornment: (
                      <InputAdornment position="start">
                        <Icon icon="mdi:magnify" width={18} />
                      </InputAdornment>
                    ),
                  }}
                />
                <Select
                  label="Namespace"
                  value={f.namespace}
                  options={namespaces.map(n => [n, n])}
                  onChange={v => setF({ ...f, namespace: v })}
                />
                <Select
                  label="Kind"
                  value={f.kind}
                  options={kinds.map(k => [k, k])}
                  onChange={v => setF({ ...f, kind: v })}
                />
                <Select
                  label="QoS class"
                  value={f.qos}
                  options={(['Guaranteed', 'Burstable', 'BestEffort'] as QoS[]).map(q => [q, q])}
                  onChange={v => setF({ ...f, qos: v })}
                />
                <Select
                  label="Provisioning"
                  value={f.provisioning}
                  options={(Object.keys(PROVISIONING_LABEL) as Provisioning[]).map(p => [
                    p,
                    PROVISIONING_LABEL[p],
                  ])}
                  onChange={v => setF({ ...f, provisioning: v })}
                />
                <Select
                  label="Health"
                  value={f.health}
                  options={healthOptions}
                  onChange={v => setF({ ...f, health: v })}
                />
                <FormControlLabel
                  control={
                    <Switch
                      size="small"
                      checked={f.problematic}
                      onChange={e => setF({ ...f, problematic: e.target.checked })}
                    />
                  }
                  label={
                    <Typography variant="body2">
                      Only problematic ({all.filter(isProblematic).length})
                    </Typography>
                  }
                />
                <Button
                  size="small"
                  onClick={() => setF(DEFAULT_FILTER)}
                  disabled={JSON.stringify(f) === JSON.stringify(DEFAULT_FILTER)}
                  startIcon={<Icon icon="mdi:filter-remove-outline" width={18} />}
                >
                  Reset
                </Button>
              </Box>
            )}
            <Box px={2} pb={2}>
              {view === 'workloads' ? (
                <WorkloadInsightTable
                  rows={rows}
                  onOpen={onOpen}
                  emptyMessage="No workloads match the filters"
                />
              ) : (
                <WorkloadTable rows={d.namespaces} namespaceColumn={false} />
              )}
            </Box>
          </Panel>
          <Box mt={1}>
            <Typography variant="caption" color="text.secondary">
              Efficiency = actual usage ÷ requests (pods with a metrics sample). Provisioning uses
              the current PodMetrics snapshot only; it points at where to look and is not a
              recommendation. Workload bars are scaled to the workload&apos;s own request: blue is
              used, purple is reserved but idle, amber is usage above the request.
            </Typography>
          </Box>
        </>
      )}
      <WorkloadDrawer
        workload={open}
        pods={openPods}
        usage={d.podUsage}
        hpaAvailable={d.objects.hpaAvailable}
        pdbAvailable={d.objects.pdbAvailable}
        clusterCpu={d.summary.cpuAllocatable}
        clusterMem={d.summary.memoryAllocatable}
        nodes={d.allocations}
        onClose={() => setOpenKey(null)}
      />
    </Box>
  );
}

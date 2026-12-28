import { Icon } from '@iconify/react';
import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  FormControlLabel,
  InputAdornment,
  MenuItem,
  Snackbar,
  Switch,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useHistory, useLocation } from 'react-router-dom';
import { KindChips } from '../components/KindChips';
import { PAGE_MAX_WIDTH, PAGE_PAD, SECTION_GAP } from '../components/layout';
import { Legend, PageHeader, Panel, StatTile } from '../components/ui';
import { WorkloadDrawer } from '../components/WorkloadDrawer';
import { WorkloadInsightTable } from '../components/WorkloadInsightTable';
import { WorkloadTable } from '../components/WorkloadTable';
import { useWorkloadData } from '../hooks/useWorkloadData';
import { downloadText, toCsv } from '../model/csv';
import { QoS } from '../model/qos';
import { formatCpu, formatMemory } from '../model/quantity';
import { parseTerms, searchMatch, SearchQuery, SearchResult } from '../model/search';
import {
  ALL,
  DEFAULT_WORKLOAD_FILTER,
  filterFromSearch,
  isDefaultFilter,
  searchWithFilter,
  WorkloadFilter,
} from '../model/workloadFilter';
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
import { kindCounts, ownerOf } from '../model/workloads';
import { REFRESH } from '../settings';

const { Loader } = CommonComponents;
const CARD_MIN = 190;
const FILTER_MIN = 140;
const MULTI_MIN = 180;
const SEARCH_MIN = 320;
const MINUTE = 60_000;
const SECOND = 1000;
const ALERT_GAP = 1.5;
const TOAST_MS = 2500;
const SEARCH_HELP =
  'Enter adds a term. Words match name, namespace, kind or label (any of them). ns:, kind:, label: narrow to one field; -word excludes.';

const isProblematic = (w: WorkloadInsight): boolean =>
  HEALTH_SEVERITY[w.health] === 'warning' ||
  HEALTH_SEVERITY[w.health] === 'error' ||
  w.provisioning === 'under' ||
  w.provisioning === 'no-requests';

/** Every filter applies; the search result carries why the row matched. */
function matches(w: WorkloadInsight, f: WorkloadFilter, q: SearchQuery): SearchResult {
  const other =
    (!f.namespaces.length || f.namespaces.includes(w.namespace)) &&
    (!f.kinds.length || f.kinds.includes(w.kind)) &&
    (f.qos === ALL || w.qos[f.qos as QoS] > 0) &&
    (f.provisioning === ALL || w.provisioning === f.provisioning) &&
    (f.health === ALL || w.health === f.health) &&
    (!f.problematic || isProblematic(w));
  return other ? searchMatch(w, q) : { ok: false };
}

/** Clipboard API needs a secure context; plain-http Headlamp falls back to a hidden textarea. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const el = document.createElement('textarea');
    el.value = text;
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    el.remove();
    return ok;
  }
}

function exportWorkloads(rows: WorkloadInsight[]) {
  const header = [
    'namespace',
    'kind',
    'name',
    'managedBy',
    'health',
    'provisioning',
    'pods',
    'ready',
    'desired',
    'cpuRequestMilli',
    'cpuLimitMilli',
    'cpuUsageMilli',
    'memoryRequestBytes',
    'memoryLimitBytes',
    'memoryUsageBytes',
    'cpuEfficiencyPct',
    'memoryEfficiencyPct',
  ];
  const data = rows.map(w => [
    w.namespace,
    w.kind,
    w.name,
    w.object?.managedBy ? `${w.object.managedBy.kind}/${w.object.managedBy.name}` : '',
    w.health,
    w.provisioning,
    w.pods,
    w.ready,
    w.desired,
    w.cpuRequest,
    w.cpuLimit,
    w.cpuUsage,
    w.memoryRequest,
    w.memoryLimit,
    w.memoryUsage,
    w.cpuEfficiency,
    w.memoryEfficiency,
  ]);
  downloadText('workloads.csv', toCsv(header, data));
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

/** Several values; none selected means all. */
function MultiSelect(props: {
  label: string;
  value: string[];
  options: string[];
  onChange: (v: string[]) => void;
}) {
  return (
    <TextField
      select
      size="small"
      label={props.label}
      value={props.value}
      onChange={e => props.onChange(e.target.value as unknown as string[])}
      sx={{ minWidth: MULTI_MIN, maxWidth: SEARCH_MIN }}
      SelectProps={{
        multiple: true,
        displayEmpty: true,
        renderValue: v => ((v as string[]).length ? (v as string[]).join(', ') : ALL),
      }}
      InputLabelProps={{ shrink: true }}
    >
      {props.options.map(o => (
        <MenuItem key={o} value={o}>
          {o}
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
  const history = useHistory();
  const location = useLocation();
  // The filter lives in the URL, so a filtered view can be bookmarked or shared.
  const [f, setF] = useState<WorkloadFilter>(() => filterFromSearch(location.search));
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    const search = searchWithFilter(window.location.search, f);
    if (search !== window.location.search) history.replace({ search });
  }, [f, history]);

  const all = d.insights;
  const q = useMemo(() => parseTerms(f.terms), [f.terms]);
  const { rows, reasons } = useMemo(() => {
    const hits = all.map(w => ({ w, r: matches(w, f, q) })).filter(x => x.r.ok);
    return {
      rows: hits.map(x => x.w),
      reasons: new Map(hits.flatMap(x => (x.r.reason ? [[x.w.key, x.r.reason]] : []))),
    };
  }, [all, f, q]);
  const namespaces = useMemo(() => [...new Set(all.map(w => w.namespace))].sort(), [all]);
  const kinds = useMemo(() => [...new Set(all.map(w => w.kind))].sort(), [all]);
  // Counts follow every filter except Kind, so each chip says what clicking it would show.
  const kindTally = useMemo(
    () => kindCounts(all.filter(w => matches(w, { ...f, kinds: [] }, q).ok)),
    [all, f, q]
  );
  const copyLink = async () =>
    setToast(
      (await copyText(window.location.href))
        ? 'Link copied: it opens with these filters'
        : 'Could not copy: copy the address from the browser bar instead'
    );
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
            const o = ownerOf(p, d.objects.cronOwners, d.rsOwners);
            return workloadKey(p.namespace, o.kind, o.name) === open.key;
          })
        : [],
    [open, d.pods, d.objects.cronOwners, d.rsOwners]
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
                onClick={() => setF({ ...DEFAULT_WORKLOAD_FILTER, provisioning: c.p })}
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
              onClick={() => setF({ ...DEFAULT_WORKLOAD_FILTER, problematic: true })}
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
                <Autocomplete
                  multiple
                  freeSolo
                  autoSelect
                  size="small"
                  options={[] as string[]}
                  value={f.terms}
                  onChange={(_, v) =>
                    setF({ ...f, terms: (v as string[]).map(t => t.trim()).filter(Boolean) })
                  }
                  sx={{ minWidth: SEARCH_MIN, flex: '1 1 320px', maxWidth: 560 }}
                  renderTags={(value, getTagProps) =>
                    value.map((t, i) => {
                      const { key, ...tag } = getTagProps({ index: i });
                      return (
                        <Chip
                          key={key}
                          size="small"
                          label={t}
                          color={t.startsWith('-') ? 'error' : 'default'}
                          variant="outlined"
                          {...tag}
                        />
                      );
                    })
                  }
                  renderInput={params => (
                    <TextField
                      {...params}
                      placeholder={
                        f.terms.length
                          ? 'add a term…'
                          : 'Search: db, ns:shop, kind:StatefulSet, -test'
                      }
                      title={SEARCH_HELP}
                      InputProps={{
                        ...params.InputProps,
                        startAdornment: (
                          <>
                            <InputAdornment position="start">
                              <Icon icon="mdi:magnify" width={18} />
                            </InputAdornment>
                            {params.InputProps.startAdornment}
                          </>
                        ),
                      }}
                    />
                  )}
                />
                <MultiSelect
                  label="Namespace"
                  value={f.namespaces}
                  options={namespaces}
                  onChange={v => setF({ ...f, namespaces: v })}
                />
                <MultiSelect
                  label="Kind"
                  value={f.kinds}
                  options={kinds}
                  onChange={v => setF({ ...f, kinds: v })}
                />
                <Select
                  label="QoS class"
                  value={f.qos}
                  options={(['Guaranteed', 'Burstable', 'BestEffort'] as QoS[]).map(x => [x, x])}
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
                  onClick={() => setF(DEFAULT_WORKLOAD_FILTER)}
                  disabled={isDefaultFilter(f)}
                  startIcon={<Icon icon="mdi:filter-remove-outline" width={18} />}
                >
                  Reset
                </Button>
                <Box ml="auto" display="flex" gap={1}>
                  <Button
                    size="small"
                    variant="outlined"
                    onClick={copyLink}
                    startIcon={<Icon icon="mdi:link-variant" width={18} />}
                  >
                    Copy link
                  </Button>
                  <Button
                    size="small"
                    variant="outlined"
                    onClick={() => exportWorkloads(rows)}
                    disabled={!rows.length}
                    startIcon={<Icon icon="mdi:download" width={18} />}
                  >
                    Export CSV
                  </Button>
                </Box>
              </Box>
            )}
            {view === 'workloads' && (
              <Box px={2} pb={1.5} display="flex" alignItems="center" gap={2} flexWrap="wrap">
                <KindChips
                  tally={kindTally}
                  selected={f.kinds}
                  onChange={v => setF({ ...f, kinds: v })}
                />
                {!isDefaultFilter(f) && (
                  <Typography variant="caption" color="text.secondary" ml="auto">
                    {rows.length} of {all.length} match
                  </Typography>
                )}
              </Box>
            )}
            <Box px={2} pb={2}>
              {view === 'workloads' ? (
                <WorkloadInsightTable
                  rows={rows}
                  reasons={reasons}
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
      <Snackbar
        open={toast !== null}
        autoHideDuration={TOAST_MS}
        onClose={() => setToast(null)}
        message={toast}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      />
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

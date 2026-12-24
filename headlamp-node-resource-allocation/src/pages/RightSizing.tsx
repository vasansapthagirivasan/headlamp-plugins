import { Icon } from '@iconify/react';
import { CommonComponents } from '@kinvolk/headlamp-plugin/lib';
import {
  Alert,
  Box,
  Chip,
  IconButton,
  MenuItem,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import React, { useMemo, useState } from 'react';
import { PAGE_MAX_WIDTH, PAGE_PAD, SECTION_GAP } from '../components/layout';
import { PageHeader, Panel, StatTile } from '../components/ui';
import { ProvisioningChip } from '../components/WorkloadInsightTable';
import { usePrometheus, usePromQueries } from '../hooks/usePrometheus';
import { useWorkloadData } from '../hooks/useWorkloadData';
import { downloadText, toCsv } from '../model/csv';
import { RIGHT_SIZING_WINDOWS, rightSizingQueries, subqueryStep, Window } from '../model/prom';
import { formatCpu, formatMemory, formatPercent } from '../model/quantity';
import {
  Action,
  ACTION_LABEL,
  Confidence,
  CPU_HEADROOM,
  joinHistory,
  MEMORY_HEADROOM,
  recommend,
  Recommendation,
  THROTTLE_WARN,
  totals,
} from '../model/rightSizing';
import { nearLimits } from '../model/risks';
import { WorkloadInsight } from '../model/workloadInsights';
import { ROUTES } from '../resources';

const { Loader, Table, Link } = CommonComponents;
type Cell<T> = { row: { original: T } };
const HOUR = 3600;
const DAY = 86_400;
const PERCENT = 100;
const CARD_MIN = 220;
const ALERT_GAP = 1.5;
const DEFAULT_WINDOW = 1;
const MILLI_PER_CORE = 1000;
const ISO_DATE = 10;
const SELECT_MIN = 180;
const LIST_INDENT = 18;
const CHANGE_MIN = 150;
const EVIDENCE_MAX = 320;

const ACTION_COLOR: Record<Action, 'default' | 'success' | 'warning' | 'error' | 'info'> = {
  increase: 'error',
  decrease: 'success',
  keep: 'default',
  set: 'warning',
  'need-history': 'info',
};

const CONFIDENCE_COLOR: Record<Confidence, 'success' | 'warning' | 'default'> = {
  high: 'success',
  medium: 'warning',
  low: 'default',
};

const coverageText = (sec: number): string =>
  sec >= DAY ? `${(sec / DAY).toFixed(1)} d` : `${(sec / HOUR).toFixed(1)} h`;

function Change(props: {
  current: number | null;
  recommended: number | null;
  action: Action;
  fmt: (n: number) => string;
}) {
  return (
    <Box minWidth={CHANGE_MIN}>
      <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }} noWrap>
        {props.current === null ? 'none' : props.fmt(props.current)} →{' '}
        <b>{props.recommended === null ? 'n/a' : props.fmt(props.recommended)}</b>
      </Typography>
      <Chip
        size="small"
        variant="outlined"
        color={ACTION_COLOR[props.action]}
        label={ACTION_LABEL[props.action]}
      />
    </Box>
  );
}

function RecommendationTable({ rows }: { rows: Recommendation[] }) {
  const columns = useMemo(
    () => [
      {
        id: 'workload',
        header: 'Workload / container',
        accessorFn: (r: Recommendation) => `${r.workload}/${r.container}`,
        Cell: ({ row }: Cell<Recommendation>) => (
          <Box>
            <b>{row.original.workload}</b>
            <Typography variant="caption" color="text.secondary" component="div">
              {row.original.kind} · {row.original.namespace} · container {row.original.container} ·{' '}
              {row.original.replicas} replica(s)
            </Typography>
          </Box>
        ),
      },
      {
        id: 'cpuObserved',
        header: 'CPU observed (P95 / max)',
        accessorFn: (r: Recommendation) => r.observed.cpuP95 ?? -1,
        Cell: ({ row }: Cell<Recommendation>) => {
          const o = row.original.observed;
          const m = (v: number | null) => (v === null ? 'n/a' : formatCpu(v * MILLI_PER_CORE));
          return `${m(o.cpuP95)} / ${m(o.cpuMax)}`;
        },
      },
      {
        id: 'cpu',
        header: 'CPU request',
        accessorFn: (r: Recommendation) => r.cpuDelta ?? 0,
        Cell: ({ row }: Cell<Recommendation>) => (
          <Change
            current={row.original.current.cpuRequest}
            recommended={row.original.cpuRecommended}
            action={row.original.cpuAction}
            fmt={formatCpu}
          />
        ),
      },
      {
        id: 'memObserved',
        header: 'Memory observed (P95 / peak)',
        accessorFn: (r: Recommendation) => r.observed.memMax ?? -1,
        Cell: ({ row }: Cell<Recommendation>) =>
          `${formatMemory(row.original.observed.memP95)} / ${formatMemory(
            row.original.observed.memMax
          )}`,
      },
      {
        id: 'memory',
        header: 'Memory request',
        accessorFn: (r: Recommendation) => r.memoryDelta ?? 0,
        Cell: ({ row }: Cell<Recommendation>) => (
          <Change
            current={row.original.current.memoryRequest}
            recommended={row.original.memoryRecommended}
            action={row.original.memoryAction}
            fmt={formatMemory}
          />
        ),
      },
      {
        id: 'limits',
        header: 'Limits now',
        accessorFn: (r: Recommendation) => r.current.memoryLimit ?? -1,
        Cell: ({ row }: Cell<Recommendation>) => (
          <Typography variant="caption" color="text.secondary" noWrap>
            {row.original.current.cpuLimit === null
              ? 'none'
              : formatCpu(row.original.current.cpuLimit)}{' '}
            CPU
            <br />
            {row.original.current.memoryLimit === null
              ? 'none'
              : formatMemory(row.original.current.memoryLimit)}{' '}
            mem
          </Typography>
        ),
      },
      {
        id: 'throttled',
        header: 'Throttled',
        accessorFn: (r: Recommendation) => r.observed.throttled ?? -1,
        Cell: ({ row }: Cell<Recommendation>) => {
          const t = row.original.observed.throttled;
          if (t === null) return <Typography variant="caption">n/a</Typography>;
          return (
            <Typography variant="body2" color={t >= THROTTLE_WARN ? 'error.main' : 'text.primary'}>
              {formatPercent(t * PERCENT)}
            </Typography>
          );
        },
      },
      {
        id: 'confidence',
        header: 'Confidence',
        accessorFn: (r: Recommendation) => r.coverageSec,
        Cell: ({ row }: Cell<Recommendation>) => (
          <Tooltip
            title={`Observed history: ≥ ${coverageText(
              row.original.coverageSec
            )} (pods replaced in the window may lower this)`}
          >
            <Chip
              size="small"
              color={CONFIDENCE_COLOR[row.original.confidence]}
              variant="outlined"
              label={`${row.original.confidence} · ${coverageText(row.original.coverageSec)}`}
            />
          </Tooltip>
        ),
      },
      {
        id: 'evidence',
        header: 'Evidence',
        accessorFn: (r: Recommendation) => r.evidence.length,
        Cell: ({ row }: Cell<Recommendation>) => (
          <Box maxWidth={EVIDENCE_MAX}>
            {row.original.evidence.map(e => (
              <Typography key={e} variant="caption" component="div" color="text.secondary">
                • {e}
              </Typography>
            ))}
          </Box>
        ),
      },
    ],
    []
  );
  return (
    <Table
      data={rows}
      columns={columns as never}
      initialState={{ sorting: [{ id: 'cpu', desc: false }] }}
      emptyMessage="No container history found for current workloads in this window"
    />
  );
}

/** Without history: what the current snapshot can say, with no numbers to apply. */
function SnapshotSignals({
  insights,
  limitsAtCpu,
}: {
  insights: WorkloadInsight[];
  limitsAtCpu: Set<string>;
}) {
  const rows = insights
    .filter(w => w.provisioning !== 'well' && w.provisioning !== 'unknown')
    .map(w => ({ ...w, cpuAtLimit: limitsAtCpu.has(`${w.namespace}/${w.name}`) }));
  const columns = [
    { id: 'name', header: 'Workload', accessorFn: (r: (typeof rows)[number]) => r.name },
    { id: 'namespace', header: 'Namespace', accessorFn: (r: (typeof rows)[number]) => r.namespace },
    { id: 'kind', header: 'Kind', accessorFn: (r: (typeof rows)[number]) => r.kind },
    {
      id: 'signal',
      header: 'Signal (current snapshot)',
      accessorFn: (r: (typeof rows)[number]) => r.provisioning,
      Cell: ({ row }: Cell<(typeof rows)[number]>) => (
        <ProvisioningChip p={row.original.provisioning} />
      ),
    },
    {
      id: 'eff',
      header: 'CPU / memory efficiency now',
      accessorFn: (r: (typeof rows)[number]) => r.cpuEfficiency ?? -1,
      Cell: ({ row }: Cell<(typeof rows)[number]>) =>
        `${formatPercent(row.original.cpuEfficiency)} / ${formatPercent(
          row.original.memoryEfficiency
        )}`,
    },
    {
      id: 'next',
      header: 'What to do',
      accessorFn: (r: (typeof rows)[number]) => r.provisioning,
      Cell: ({ row }: Cell<(typeof rows)[number]>) => {
        const p = row.original.provisioning;
        const text: Record<string, string> = {
          'no-requests': 'Set CPU and memory requests (Burstable or Guaranteed QoS).',
          under: 'Raise the request toward real usage: it is using more than it reserved.',
          over: 'Review with 7–30 days of history before lowering: one snapshot can miss peaks.',
        };
        return <Typography variant="caption">{text[p] ?? '—'}</Typography>;
      },
    },
  ];
  return (
    <Table
      data={rows}
      columns={columns as never}
      emptyMessage="No signals: every workload looks well provisioned now"
    />
  );
}

export function RightSizing() {
  const d = useWorkloadData();
  const prom = usePrometheus();
  const [windowIdx, setWindowIdx] = useState(DEFAULT_WINDOW);
  const [nonce, setNonce] = useState(0);
  const [actionFilter, setActionFilter] = useState<'actionable' | 'all'>('actionable');
  const win: Window = RIGHT_SIZING_WINDOWS[windowIdx];
  const ready = prom.status === 'ready';
  const queries = useMemo(() => (ready ? rightSizingQueries(win) : null), [ready, win]);
  const q = usePromQueries(ready ? prom.endpoint : null, queries, null, nonce);
  const history = useMemo(() => joinHistory(q.data), [q.data]);
  const step = subqueryStep(win);
  const recs = useMemo(
    () => recommend(history, d.workloads, d.pods, win.seconds, step, d.objects.cronOwners),
    [history, d.workloads, d.pods, win.seconds, step, d.objects.cronOwners]
  );
  const shown = useMemo(
    () =>
      recs.filter(
        r => actionFilter === 'all' || r.cpuAction !== 'keep' || r.memoryAction !== 'keep'
      ),
    [recs, actionFilter]
  );
  const t = useMemo(() => totals(recs), [recs]);
  const cpuLimited = useMemo(
    () =>
      new Set(
        nearLimits(d.pods, d.containerUsage)
          .filter(l => l.resource === 'cpu')
          .map(l => `${l.namespace}/${l.pod}`)
      ),
    [d.pods, d.containerUsage]
  );
  const errorList = Object.entries(q.errors);

  const exportCsv = () =>
    downloadText(
      `right-sizing-${win.id}-${new Date().toISOString().slice(0, ISO_DATE)}.csv`,
      toCsv(
        [
          'namespace',
          'kind',
          'workload',
          'container',
          'replicas',
          'cpuRequestMilli',
          'cpuRecommendedMilli',
          'cpuAction',
          'memoryRequestBytes',
          'memoryRecommendedBytes',
          'memoryAction',
          'cpuP95Cores',
          'memoryPeakBytes',
          'throttledRatio',
          'coverageSeconds',
          'confidence',
          'evidence',
        ],
        recs.map(r => [
          r.namespace,
          r.kind,
          r.workload,
          r.container,
          r.replicas,
          r.current.cpuRequest,
          r.cpuRecommended,
          r.cpuAction,
          r.current.memoryRequest,
          r.memoryRecommended,
          r.memoryAction,
          r.observed.cpuP95,
          r.observed.memMax,
          r.observed.throttled,
          r.coverageSec,
          r.confidence,
          r.evidence.join('; '),
        ])
      )
    );

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader
        icon="mdi:tune-variant"
        title="Right-Sizing"
        subtitle="Evidence-based request recommendations from usage history. Read-only: nothing is changed in the cluster."
        lastUpdated={q.updatedAt ?? d.lastUpdated}
        refreshLabel="History queries run on demand"
        onRefresh={() => {
          d.refresh();
          setNonce(n => n + 1);
        }}
        loading={q.loading}
      />

      {prom.status === 'detecting' && <Loader title="Looking for Prometheus / VictoriaMetrics" />}
      {(prom.status === 'not-found' || prom.status === 'error' || prom.status === 'off') && (
        <Alert severity="info" sx={{ mb: ALERT_GAP }}>
          <b>No usage history available.</b>{' '}
          {prom.status === 'off' ? 'Metrics history is turned off in settings.' : prom.note} Without
          history the plugin shows only what the current snapshot can say and makes no numeric
          recommendation: lowering requests from a single reading can cut into the next peak.
        </Alert>
      )}

      {ready && (
        <>
          <Box display="flex" gap={2} alignItems="center" flexWrap="wrap" mb={SECTION_GAP}>
            <TextField
              select
              size="small"
              label="Observation window"
              value={windowIdx}
              onChange={e => setWindowIdx(Number(e.target.value))}
              sx={{ minWidth: SELECT_MIN }}
            >
              {RIGHT_SIZING_WINDOWS.map((w, i) => (
                <MenuItem key={w.id} value={i}>
                  {w.label}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              select
              size="small"
              label="Show"
              value={actionFilter}
              onChange={e => setActionFilter(e.target.value as 'actionable' | 'all')}
              sx={{ minWidth: SELECT_MIN }}
            >
              <MenuItem value="actionable">Containers with a change</MenuItem>
              <MenuItem value="all">All containers</MenuItem>
            </TextField>
            <Chip
              icon={<Icon icon="mdi:database-clock-outline" width={16} />}
              label={`Source: ${prom.label}`}
              variant="outlined"
            />
            <Tooltip title="Download every recommendation as CSV">
              <IconButton onClick={exportCsv} aria-label="Export CSV">
                <Icon icon="mdi:download" />
              </IconButton>
            </Tooltip>
          </Box>
          {errorList.length > 0 && (
            <Alert severity="warning" sx={{ mb: ALERT_GAP }}>
              Some history queries failed ({errorList.map(([k, e]) => `${k}: ${e}`).join(' · ')}).
              Rows may lack those figures.
            </Alert>
          )}
          <Box
            display="grid"
            gap={SECTION_GAP}
            gridTemplateColumns={`repeat(auto-fill, minmax(${CARD_MIN}px, 1fr))`}
            mb={SECTION_GAP}
          >
            <StatTile
              icon="mdi:counter"
              label="Containers analysed"
              value={recs.length}
              sub={`${shown.length} with a recommended change`}
            />
            <StatTile
              icon="mdi:arrow-down-bold-circle-outline"
              label="Requests that could be released"
              value={`${formatCpu(t.cpuFreed)} · ${formatMemory(t.memoryFreed)}`}
              tone="success"
              sub="CPU · memory, × replicas, medium/high confidence only"
            />
            <StatTile
              icon="mdi:arrow-up-bold-circle-outline"
              label="Requests that should be added"
              value={`${formatCpu(t.cpuAdded)} · ${formatMemory(t.memoryAdded)}`}
              tone={t.cpuAdded || t.memoryAdded ? 'danger' : 'success'}
              sub="Under-requested containers: incidents come from these"
            />
            <StatTile
              icon="mdi:shield-check-outline"
              label="Confidence"
              value={`${recs.filter(r => r.confidence === 'high').length} high · ${
                recs.filter(r => r.confidence === 'medium').length
              } medium`}
              sub={`${
                recs.filter(r => r.confidence === 'low').length
              } low (< 24 h history: no reductions)`}
            />
          </Box>
          <Panel title="Recommendations" icon="mdi:tune-variant">
            {q.loading && !recs.length ? (
              <Loader title={`Querying ${win.label.toLowerCase()} of history`} />
            ) : (
              <RecommendationTable rows={shown} />
            )}
          </Panel>
        </>
      )}

      {!ready && prom.status !== 'detecting' && (
        <Panel title="Snapshot signals" icon="mdi:camera-outline">
          <Typography variant="caption" color="text.secondary" component="p" mb={1.5}>
            From the current PodMetrics snapshot. Use these to decide where to look; connect
            Prometheus (settings ⚙) for 7- and 30-day recommendations.
          </Typography>
          <SnapshotSignals insights={d.insights} limitsAtCpu={cpuLimited} />
        </Panel>
      )}

      <Box mt={SECTION_GAP}>
        <Panel title="How recommendations are made" icon="mdi:information-outline">
          <Typography variant="body2" component="div">
            <ul style={{ margin: 0, paddingLeft: LIST_INDENT }}>
              <li>
                CPU request = P95 of the 5-minute CPU rate over the window +{' '}
                {CPU_HEADROOM * PERCENT}% headroom, rounded up to 5m (minimum 10m).
              </li>
              <li>
                Memory request = <b>peak</b> working set over the window +{' '}
                {MEMORY_HEADROOM * PERCENT}% headroom, rounded up to 16 MiB. Memory is not
                compressible, so percentiles are not used.
              </li>
              <li>
                Reductions need ≥ 24 h of observed history (confidence medium; high = a full 7- or
                30-day window). Increases are shown at any confidence.
              </li>
              <li>
                Changes under 10% (increase) or 25% (decrease) are marked Keep: not worth a rollout.
              </li>
              <li>
                Throttling is measured from CFS counters ({formatPercent(THROTTLE_WARN * PERCENT)}{' '}
                of periods or more is flagged); it points at the CPU <i>limit</i>, not the request.
              </li>
              <li>
                Pods from earlier rollouts are matched to their workload by name prefix. Batch Jobs
                and spiky workloads deserve a longer window. Nothing is applied automatically.
              </li>
            </ul>
          </Typography>
          <Box mt={1}>
            <Link routeName={ROUTES.workloads}>Back to Workloads →</Link>
          </Box>
        </Panel>
      </Box>
    </Box>
  );
}

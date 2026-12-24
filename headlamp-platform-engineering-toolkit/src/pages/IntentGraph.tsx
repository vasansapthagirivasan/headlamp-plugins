import { Icon } from '@iconify/react';
import {
  Box,
  Chip,
  InputAdornment,
  LinearProgress,
  MenuItem,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import React, { useMemo, useState } from 'react';
import { useSnapshot } from '../api/useSnapshot';
import { GraphBox, GraphLink, LayeredGraph } from '../components/LayeredGraph';
import {
  GAP_MD,
  GAP_SM,
  ICON_SM,
  PAGE_MAX_WIDTH,
  PAGE_PAD,
  SECTION_GAP,
  WEIGHT_BOLD,
} from '../components/layout';
import { EVIDENCE_COLOR, SEVERITY_COLOR } from '../components/palette';
import {
  EmptyState,
  FindingList,
  KindIcon,
  Legend,
  ModuleLink,
  Mono,
  ObjLink,
  PageHeader,
  Panel,
  SeverityChip,
  StatTile,
  TileGrid,
  useQueryParams,
} from '../components/ui';
import { bySeverity, Severity, SEVERITY_RANK } from '../model/findings';
import { IntentRow, intentRows, STATUS_LABEL } from '../model/intent';
import { SnapshotKey } from '../model/snapshot';
import { ROUTES } from '../resources';

const KEYS: SnapshotKey[] = [
  'deployments',
  'replicaSets',
  'statefulSets',
  'daemonSets',
  'jobs',
  'cronJobs',
  'pods',
  'hpas',
];
const PODS_DRAWN = 12;
const FULL = 100;
const BAR_W = 120;
const BAR_H = 6;
const NS_MIN = 180;
const STATUS_MIN = 160;
const FINDING_MAX = 420;
const TABLE_LIMIT = 300;

const STATUS_SEVERITY: Record<IntentRow['status'], Severity> = {
  'in-sync': 'ok',
  progressing: 'info',
  degraded: 'error',
  drifted: 'warning',
  suspended: 'info',
  completed: 'ok',
};

const STATUSES = Object.keys(STATUS_LABEL) as Array<IntentRow['status']>;

function readySeverity(ready: number, desired: number): Severity {
  if (ready >= desired) return 'ok';
  return ready === 0 ? 'error' : 'warning';
}

function ReplicaBar({ r }: { r: IntentRow }) {
  if (r.desired === null)
    return (
      <Typography variant="body2" color="text.secondary">
        {r.pods.length} pod(s)
      </Typography>
    );
  const pct = r.desired ? Math.min(FULL, (r.ready / r.desired) * FULL) : FULL;
  const color = SEVERITY_COLOR[readySeverity(r.ready, r.desired)];
  return (
    <Box width={BAR_W}>
      <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>
        {r.ready} / {r.desired} ready
      </Typography>
      <LinearProgress
        variant="determinate"
        value={pct}
        sx={{ height: BAR_H, borderRadius: 1, '& .MuiLinearProgress-bar': { bgcolor: color } }}
      />
    </Box>
  );
}

/** Desired spec → controller → revisions → pods, as a graph. */
function intentGraph(r: IntentRow): { columns: GraphBox[][]; links: GraphLink[] } {
  const specId = `spec:${r.kind}/${r.name}`;
  const spec: GraphBox = {
    id: specId,
    kind: r.kind,
    title: r.name,
    subtitle:
      r.desired === null
        ? 'desired: run on schedule'
        : `desired ${r.desired}${r.hpa ? ' (HPA)' : ''}`,
    severity: r.severity === 'ok' ? undefined : r.severity,
  };
  const hpa: GraphBox[] = r.hpa
    ? [
        {
          id: 'hpa',
          kind: 'HorizontalPodAutoscaler',
          title: r.hpa.metadata.name,
          subtitle: `${r.hpa.spec?.minReplicas ?? 1}–${r.hpa.spec?.maxReplicas} · now ${
            r.hpa.status?.currentReplicas ?? '?'
          }`,
        },
      ]
    : [];
  const revs: GraphBox[] = r.revisions.map(v => ({
    id: `rev:${v.revision}`,
    kind: r.kind === 'Deployment' ? 'ReplicaSet' : 'ControllerRevision',
    title: v.revision,
    subtitle: `${v.current ? 'current' : 'old'} · ${v.ready}/${v.pods} ready`,
    severity: v.current ? undefined : 'warning',
  }));
  const pods: GraphBox[] = r.pods.slice(0, PODS_DRAWN).map(p => {
    const ready = p.status?.conditions?.some(c => c.type === 'Ready' && c.status === 'True');
    return {
      id: `pod:${p.metadata.name}`,
      kind: 'Pod',
      title: p.metadata.name,
      subtitle: `${p.status?.phase ?? ''}${ready ? '' : ' · not ready'}`,
      severity: ready ? undefined : 'warning',
    };
  });
  const links: GraphLink[] = [
    ...hpa.map(h => ({
      from: h.id,
      to: specId,
      label: 'scales',
      color: EVIDENCE_COLOR.configured,
    })),
    ...revs.map(v => ({ from: specId, to: v.id, dashed: v.severity === 'warning' })),
    ...r.pods.slice(0, PODS_DRAWN).map(p => {
      const rev =
        p.metadata.labels?.['pod-template-hash'] ?? p.metadata.labels?.['controller-revision-hash'];
      return {
        from: revs.length && rev ? `rev:${rev}` : specId,
        to: `pod:${p.metadata.name}`,
        color: EVIDENCE_COLOR.observed,
      };
    }),
  ];
  return { columns: [hpa, [spec], revs, pods].filter(c => c.length), links };
}

function Detail({ r }: { r: IntentRow }) {
  const g = useMemo(() => intentGraph(r), [r]);
  const titles = [
    r.hpa ? 'Autoscaler' : '',
    'Desired (spec)',
    r.revisions.length ? 'Revisions' : '',
    r.pods.length ? 'Actual (pods)' : '',
  ].filter(Boolean);
  return (
    <Box display="flex" flexDirection="column" gap={SECTION_GAP}>
      <Panel
        title={`${r.kind} ${r.namespace}/${r.name}`}
        icon="mdi:target-variant"
        actions={
          <>
            <SeverityChip severity={STATUS_SEVERITY[r.status]} label={STATUS_LABEL[r.status]} />
            <ModuleLink
              route={ROUTES.dependencies}
              query={{ id: `${r.kind}/${r.namespace}/${r.name}` }}
            >
              Dependencies
            </ModuleLink>
            <ObjLink kind={r.kind} namespace={r.namespace} name={r.name}>
              Open
            </ObjLink>
          </>
        }
      >
        {g.columns.length > 1 ? (
          <LayeredGraph
            columns={g.columns}
            links={g.links}
            columnTitles={titles}
            ariaLabel={`Intent graph of ${r.name}`}
          />
        ) : (
          <Typography variant="body2" color="text.secondary">
            No pods currently run for this workload.
          </Typography>
        )}
        <Box mt={GAP_SM}>
          <Legend
            items={[
              { color: EVIDENCE_COLOR.configured, label: 'declared (spec / HPA)' },
              { color: EVIDENCE_COLOR.observed, label: 'observed (pods)' },
              { color: SEVERITY_COLOR.warning, label: 'older revision', dashed: true },
            ]}
          />
        </Box>
      </Panel>
      <Box
        display="grid"
        gap={SECTION_GAP}
        gridTemplateColumns={{ xs: '1fr', lg: '1fr 1fr' }}
        alignItems="start"
      >
        <Panel title="Findings" icon="mdi:stethoscope">
          <FindingList findings={r.findings} empty="Desired and actual state agree." />
        </Panel>
        <Panel
          title={`Drift (${r.drift.length})`}
          icon="mdi:source-branch"
          subtitle="last-applied = differs from the last kubectl apply · hpa = replicas owned by the autoscaler · revision = pods on an older template"
        >
          {!r.drift.length ? (
            <Typography variant="body2" color="text.secondary">
              {r.obj.metadata.annotations?.['kubectl.kubernetes.io/last-applied-configuration']
                ? 'Live spec matches the last kubectl apply.'
                : 'No last-applied annotation (applied by server-side apply, Helm or a controller): only revision and autoscaler drift can be shown.'}
            </Typography>
          ) : (
            <Table size="small">
              <TableHead>
                <TableRow>
                  {['Field', 'Declared', 'Live', 'Source'].map(h => (
                    <TableCell key={h}>{h}</TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {r.drift.map((d, i) => (
                  <TableRow key={`${d.field}-${i}`}>
                    <TableCell sx={{ fontWeight: WEIGHT_BOLD }}>{d.field}</TableCell>
                    <TableCell>
                      <Mono>{d.declared}</Mono>
                    </TableCell>
                    <TableCell>
                      <Mono>{d.live}</Mono>
                    </TableCell>
                    <TableCell>
                      <Chip size="small" variant="outlined" label={d.source} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Panel>
      </Box>
    </Box>
  );
}

export function IntentGraph() {
  const state = useSnapshot(KEYS);
  const rows = useMemo(() => intentRows(state.snapshot), [state.snapshot]);
  const [params, setParams] = useQueryParams();
  const [q, setQ] = useState('');
  const [ns, setNs] = useState('all');
  const status = params.get('status') ?? 'all';
  const namespaces = [...new Set(rows.map(r => r.namespace))].sort();
  const count = (st: IntentRow['status']) => rows.filter(r => r.status === st).length;
  const filtered = rows
    .filter(r => status === 'all' || r.status === status)
    .filter(r => ns === 'all' || r.namespace === ns)
    .filter(r => !q || `${r.kind} ${r.namespace}/${r.name}`.toLowerCase().includes(q.toLowerCase()))
    .sort(
      (a, b) =>
        SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.name.localeCompare(b.name)
    );
  const selected = rows.find(r => `${r.kind}/${r.namespace}/${r.name}` === params.get('id'));

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader route={ROUTES.intent} state={state} />
      <TileGrid>
        <StatTile
          icon="mdi:check-decagram-outline"
          label="In sync"
          value={count('in-sync') + count('completed')}
          sub={`of ${rows.length} workloads`}
          severity="ok"
          onClick={() => setParams({ status: 'in-sync' })}
        />
        <StatTile
          icon="mdi:progress-clock"
          label="Progressing"
          value={count('progressing')}
          sub="rollout or scale in progress"
          severity={count('progressing') ? 'info' : 'ok'}
          onClick={() => setParams({ status: 'progressing' })}
        />
        <StatTile
          icon="mdi:alert-octagon-outline"
          label="Degraded"
          value={count('degraded')}
          sub="desired state not reached"
          severity={count('degraded') ? 'error' : 'ok'}
          onClick={() => setParams({ status: 'degraded' })}
        />
        <StatTile
          icon="mdi:source-branch"
          label="Drifted"
          value={count('drifted')}
          sub="live spec ≠ last kubectl apply"
          severity={count('drifted') ? 'warning' : 'ok'}
          onClick={() => setParams({ status: 'drifted' })}
        />
        <StatTile
          icon="mdi:pause-circle-outline"
          label="Suspended"
          value={count('suspended')}
          sub="CronJobs / Jobs suspended"
          severity="info"
          onClick={() => setParams({ status: 'suspended' })}
        />
      </TileGrid>
      {selected && (
        <Box mb={SECTION_GAP}>
          <Detail r={selected} />
        </Box>
      )}
      <Panel title={`Workloads (${filtered.length})`} icon="mdi:format-list-checks" pad={false}>
        <Box px={GAP_MD} pb={GAP_SM} display="flex" gap={GAP_SM} flexWrap="wrap">
          <TextField
            size="small"
            placeholder="Search"
            value={q}
            onChange={e => setQ(e.target.value)}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <Icon icon="mdi:magnify" width={ICON_SM} />
                </InputAdornment>
              ),
            }}
          />
          <TextField
            select
            size="small"
            label="Namespace"
            value={ns}
            onChange={e => setNs(e.target.value)}
            sx={{ minWidth: NS_MIN }}
          >
            <MenuItem value="all">All namespaces</MenuItem>
            {namespaces.map(n => (
              <MenuItem key={n} value={n}>
                {n}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            size="small"
            label="Status"
            value={status}
            onChange={e =>
              setParams({ status: e.target.value === 'all' ? undefined : e.target.value })
            }
            sx={{ minWidth: STATUS_MIN }}
          >
            <MenuItem value="all">All</MenuItem>
            {STATUSES.map(st => (
              <MenuItem key={st} value={st}>
                {STATUS_LABEL[st]}
              </MenuItem>
            ))}
          </TextField>
        </Box>
        {!filtered.length ? (
          <EmptyState icon="mdi:check-all" title="Nothing matches" />
        ) : (
          <Box sx={{ overflowX: 'auto' }}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  {[
                    'Workload',
                    'Namespace',
                    'Status',
                    'Desired vs ready',
                    'Updated',
                    'Revisions',
                    'Top finding',
                  ].map(h => (
                    <TableCell key={h}>{h}</TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {filtered.slice(0, TABLE_LIMIT).map(r => {
                  const id = `${r.kind}/${r.namespace}/${r.name}`;
                  return (
                    <TableRow
                      key={id}
                      hover
                      selected={selected === r}
                      onClick={() => setParams({ id })}
                      sx={{ cursor: 'pointer' }}
                    >
                      <TableCell>
                        <Box display="flex" gap={GAP_SM} alignItems="center">
                          <KindIcon kind={r.kind} />
                          <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
                            {r.name}
                          </Typography>
                        </Box>
                      </TableCell>
                      <TableCell>{r.namespace}</TableCell>
                      <TableCell>
                        <SeverityChip
                          severity={STATUS_SEVERITY[r.status]}
                          label={STATUS_LABEL[r.status]}
                        />
                      </TableCell>
                      <TableCell>
                        <ReplicaBar r={r} />
                      </TableCell>
                      <TableCell>{r.updated ?? '—'}</TableCell>
                      <TableCell>
                        {r.revisions.length
                          ? `${r.revisions.length}${
                              r.revisions.some(v => !v.current) ? ' (mixed)' : ''
                            }`
                          : '—'}
                      </TableCell>
                      <TableCell>
                        <Typography
                          variant="body2"
                          color="text.secondary"
                          sx={{ maxWidth: FINDING_MAX }}
                          noWrap
                        >
                          {[...r.findings].sort(bySeverity)[0]?.text ?? '—'}
                        </Typography>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Box>
        )}
      </Panel>
    </Box>
  );
}

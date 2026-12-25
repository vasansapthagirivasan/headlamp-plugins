/**
 * Release Management: every release the cluster records, from Argo CD Applications, Flux
 * HelmReleases and Kustomizations, Helm storage records and native workload rollouts. A dashboard
 * and a chronological timeline across sources, then per release a summary of what is deployed
 * (versions, chart, Git commit, images), its history, a comparison of any two revisions
 * (versions, images, Pod template, rendered manifests), its resources and Pods, and its events.
 * Read-only; a source that is not installed or not readable is shown as such, never as "none".
 */
import { Icon } from '@iconify/react';
import {
  Alert,
  Box,
  Chip,
  FormControlLabel,
  InputAdornment,
  MenuItem,
  Switch,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tabs,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import React, { useMemo } from 'react';
import { RecordRef, useHelmRecords } from '../api/useHelmRecords';
import { toEventRows } from '../api/useObjectEvents';
import { useSnapshot } from '../api/useSnapshot';
import { EventsTimeline, ObjectEvents } from '../components/EventsTimeline';
import {
  GAP_LG,
  GAP_MD,
  GAP_SM,
  GAP_XS,
  ICON_SM,
  PAGE_MAX_WIDTH,
  PAGE_PAD,
  SECTION_GAP,
  WEIGHT_BOLD,
} from '../components/layout';
import {
  ClusterTimeline,
  ComparisonView,
  ResourcesTable,
  RevisionHistory,
  SourceBadge,
  STATUS_SEVERITY,
  StatusChip,
  VersionChips,
} from '../components/ReleaseParts';
import {
  EmptyState,
  KeyValues,
  Mono,
  ObjLink,
  PageHeader,
  Panel,
  StatTile,
  TileGrid,
  useQueryParams,
} from '../components/ui';
import { formatAge } from '../model/age';
import { ownerChain, ownerIndex } from '../model/owners';
import { repoShort } from '../model/release/git';
import {
  buildReleases,
  compare,
  enrichHelm,
  SOURCE_LABEL,
  stats,
  timeline,
} from '../model/release/releases';
import { Release, ReleaseSource, ReleaseStatus } from '../model/release/types';
import { SnapshotKey } from '../model/snapshot';
import { ROUTES } from '../resources';

const KEYS: SnapshotKey[] = [
  'argoApplications',
  'fluxHelmReleases',
  'fluxKustomizations',
  'gitRepositories',
  'controllerRevisions',
  'secrets',
  'configMaps',
  'deployments',
  'replicaSets',
  'statefulSets',
  'daemonSets',
  'pods',
  'events',
];

const SOURCE_KEYS: Array<{ source: ReleaseSource; key: SnapshotKey; label: string }> = [
  { source: 'argocd', key: 'argoApplications', label: 'Argo CD' },
  { source: 'flux-helm', key: 'fluxHelmReleases', label: 'Flux Helm' },
  { source: 'flux-kustomize', key: 'fluxKustomizations', label: 'Flux Kustomize' },
  { source: 'helm', key: 'secrets', label: 'Helm records' },
  { source: 'workload', key: 'replicaSets', label: 'Rollouts' },
];

const DAY = 86_400_000;
const WEEK = 7;
const MONTH = 30;
const WINDOWS: Record<string, number> = { '24h': DAY, '7d': WEEK * DAY, '30d': MONTH * DAY };
const VERSION_COL = 320;
const PREV_COL = 260;
const COMMIT_CHARS = 12;
const SEARCH_MIN = 240;
const SOURCE_MIN = 170;
const STATUS_MIN = 140;
const TAB_H = 40;
const TIMELINE_LIMIT = 40;
const LIST_LIMIT = 300;
const HELM_RECORDS_MAX = 10;
const LIST_HEIGHT = 520;
const STATUSES: ReleaseStatus[] = [
  'failed',
  'degraded',
  'progressing',
  'healthy',
  'suspended',
  'unknown',
];

type TabId = 'compare' | 'history' | 'resources' | 'events';
const TABS: Array<{ id: TabId; label: string; icon: string }> = [
  { id: 'compare', label: 'What changed', icon: 'mdi:compare-horizontal' },
  { id: 'history', label: 'History', icon: 'mdi:history' },
  { id: 'resources', label: 'Resources & Pods', icon: 'mdi:cube-outline' },
  { id: 'events', label: 'Events', icon: 'mdi:timeline-clock-outline' },
];

const STATUS_RANK = (s: ReleaseStatus) => STATUSES.indexOf(s);

function SourceStrip(props: {
  lists: ReturnType<typeof useSnapshot>['lists'];
  counts: Record<ReleaseSource, number>;
}) {
  return (
    <Box display="flex" gap={GAP_SM} flexWrap="wrap" mb={GAP_MD} alignItems="center">
      <Typography variant="caption" color="text.secondary">
        Release sources:
      </Typography>
      {SOURCE_KEYS.map(({ source, key, label }) => {
        const l = props.lists[key];
        const text: Record<string, string> = {
          ok: `${props.counts[source]}`,
          'not-installed': 'not installed',
          forbidden: 'no permission',
          error: 'error',
          loading: '…',
        };
        return (
          <Chip
            key={source}
            size="small"
            variant="outlined"
            title={l?.message}
            label={`${label}: ${text[l?.status ?? 'loading']}`}
            color={l?.status === 'forbidden' || l?.status === 'error' ? 'warning' : 'default'}
          />
        );
      })}
    </Box>
  );
}

function ReleaseTable(props: {
  releases: Release[];
  selected?: string;
  onSelect: (r: Release) => void;
}) {
  return (
    <Box sx={{ overflow: 'auto', maxHeight: LIST_HEIGHT }}>
      <Table size="small" stickyHeader>
        <TableHead>
          <TableRow>
            {['Release', 'Source', 'Deployed now', 'Previous', 'Status', 'Last change'].map(h => (
              <TableCell key={h} sx={{ whiteSpace: 'nowrap' }}>
                {h}
              </TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {props.releases.slice(0, LIST_LIMIT).map(r => (
            <TableRow
              key={r.id}
              hover
              selected={props.selected === r.id}
              onClick={() => props.onSelect(r)}
              sx={{ cursor: 'pointer' }}
            >
              <TableCell>
                <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
                  {r.name}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {r.namespace}
                  {r.targetNamespace && r.targetNamespace !== r.namespace
                    ? ` → ${r.targetNamespace}`
                    : ''}
                  {r.parent ? ' · managed' : ''}
                </Typography>
              </TableCell>
              <TableCell>
                <SourceBadge source={r.source} />
              </TableCell>
              <TableCell sx={{ maxWidth: VERSION_COL }}>
                <DeployedNow r={r} />
              </TableCell>
              <TableCell sx={{ maxWidth: PREV_COL }}>
                <Typography variant="caption" color="text.secondary">
                  {r.previous
                    ? r.previous.versions.map(v => v.label).join(', ') || r.previous.label
                    : '—'}
                </Typography>
              </TableCell>
              <TableCell>
                <StatusChip status={r.status} />
                {r.sync && r.source === 'argocd' && (
                  <Typography variant="caption" color="text.secondary" component="div">
                    {r.sync}
                  </Typography>
                )}
              </TableCell>
              <TableCell sx={{ whiteSpace: 'nowrap' }}>
                {r.lastDeployed ? `${formatAge(r.lastDeployed)} ago` : '—'}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {props.releases.length > LIST_LIMIT && (
        <Typography variant="caption" color="text.secondary">
          Showing {LIST_LIMIT} of {props.releases.length}: refine the filters.
        </Typography>
      )}
    </Box>
  );
}

/** What runs now; when nothing succeeded, the latest attempt is labelled as such. */
function DeployedNow({ r }: { r: Release }) {
  if (r.current) return <VersionChips r={r.current} />;
  if (!r.latest)
    return (
      <Typography variant="caption" color="text.secondary">
        no revision recorded
      </Typography>
    );
  return (
    <Box>
      <Typography variant="caption" color="error" component="div">
        nothing deployed successfully · latest {r.latest.label} {r.latest.status ?? r.latest.state}:
      </Typography>
      <VersionChips r={r.latest} />
    </Box>
  );
}

/** Images the source records, else those of the release's live workloads (labelled). */
function ImageList({ recorded, live }: { recorded: string[] | null; live: string[] }) {
  const list = recorded ?? live;
  if (!list.length)
    return (
      <span>{recorded ? 'none' : 'not recorded by this source, and no live workload found'}</span>
    );
  return (
    <Box display="flex" flexDirection="column">
      {list.map(i => (
        <Mono key={i}>{i}</Mono>
      ))}
      {!recorded && (
        <Typography variant="caption" color="text.secondary">
          from the live workloads of this release
        </Typography>
      )}
    </Box>
  );
}

function RepoLink({ repo, web }: { repo: string; web?: string }) {
  if (!web) return <span>{repoShort(repo)}</span>;
  return (
    <a href={web} target="_blank" rel="noopener noreferrer">
      {repoShort(repo)}
    </a>
  );
}

function CommitLink({ commit, url }: { commit: string; url?: string }) {
  const text = <Mono>{commit.slice(0, COMMIT_CHARS)}</Mono>;
  if (!url) return text;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {text}
    </a>
  );
}

function Summary({ r, liveImages }: { r: Release; liveImages: string[] }) {
  const cur = r.current;
  return (
    <Box display="grid" gap={GAP_LG} gridTemplateColumns={{ xs: '1fr', lg: '1fr 1fr 1fr' }}>
      <Box>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ fontWeight: WEIGHT_BOLD, textTransform: 'uppercase' }}
        >
          Deployed now
        </Typography>
        <Box mt={GAP_XS}>
          <DeployedNow r={r} />
        </Box>
        <KeyValues
          rows={[
            [
              'Revision',
              cur
                ? `${cur.label}${cur.status ? ` (${cur.status})` : ''}`
                : 'no successful revision',
            ],
            ...(r.latest && r.latest !== cur
              ? [
                  [
                    'Newer attempt',
                    `${r.latest.label} ${r.latest.status ?? r.latest.state}${
                      r.latest.at ? ` · ${formatAge(r.latest.at)} ago` : ''
                    }`,
                  ] as [string, React.ReactNode],
                ]
              : []),
            [
              'Deployed',
              cur?.at
                ? `${new Date(cur.at).toLocaleString()} · ${formatAge(cur.at)} ago`
                : 'time not recorded',
            ],
            ['By', cur?.initiator ?? r.managedBy],
            ...(cur?.changeCause
              ? [['Change cause', cur.changeCause] as [string, React.ReactNode]]
              : []),
            ...(r.chart
              ? [
                  [
                    'Chart',
                    `${r.chart.name} ${r.chart.version ?? ''}${
                      r.chart.appVersion ? ` · app ${r.chart.appVersion}` : ''
                    }`,
                  ] as [string, React.ReactNode],
                ]
              : []),
          ]}
        />
      </Box>
      <Box>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ fontWeight: WEIGHT_BOLD, textTransform: 'uppercase' }}
        >
          Source & Git
        </Typography>
        <KeyValues
          rows={[
            ['Managed by', r.managedBy],
            ...(r.origin ? [['Chart source', r.origin] as [string, React.ReactNode]] : []),
            [
              'Repository',
              r.git ? (
                <RepoLink key="w" repo={r.git.repo} web={r.git.web} />
              ) : (
                'not recorded by this source'
              ),
            ],
            ['Path', r.git?.path ?? '—'],
            ['Ref', r.git?.ref ?? '—'],
            [
              'Commit',
              r.git?.commit ? (
                <CommitLink key="c" commit={r.git.commit} url={r.git.commitUrl} />
              ) : (
                '—'
              ),
            ],
            ...(r.notes ?? []).map(
              n =>
                [
                  n.title,
                  <a key={n.url} href={n.url} target="_blank" rel="noopener noreferrer">
                    {n.url}
                  </a>,
                ] as [string, React.ReactNode]
            ),
          ]}
        />
      </Box>
      <Box>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ fontWeight: WEIGHT_BOLD, textTransform: 'uppercase' }}
        >
          Previous & images
        </Typography>
        <Box mt={GAP_XS}>
          <VersionChips r={r.previous} />
        </Box>
        <KeyValues
          rows={[
            [
              'Previous revision',
              r.previous
                ? `${r.previous.label} · ${
                    r.previous.at ? `${formatAge(r.previous.at)} ago` : 'time not recorded'
                  }`
                : 'none recorded',
            ],
            ['Images now', <ImageList key="i" recorded={r.images} live={liveImages} />],
          ]}
        />
      </Box>
    </Box>
  );
}

export function Releases() {
  const state = useSnapshot(KEYS);
  const s = state.snapshot;
  const [params, setParams] = useQueryParams();
  const q = params.get('q') ?? '';
  const srcFilter = params.get('src') ?? 'all';
  const stFilter = params.get('st') ?? 'all';
  const win = params.get('win') ?? '7d';
  const showManaged = params.get('managed') === '1';
  const tab = (TABS.find(t => t.id === params.get('tab'))?.id ?? 'compare') as TabId;

  const set = useMemo(() => buildReleases(s), [s]);
  const owners = useMemo(() => ownerIndex(s), [s]);
  const all = set.releases;
  const selectedBase = all.find(r => r.id === params.get('r'));
  const helmRefs: RecordRef[] = useMemo(
    () =>
      (selectedBase?.revisions ?? [])
        .map(r => r.helmRecord)
        .filter((h): h is RecordRef => !!h)
        .slice(0, HELM_RECORDS_MAX),
    [selectedBase]
  );
  const helm = useHelmRecords(helmRefs);
  const selected = selectedBase ? enrichHelm(selectedBase, helm as Map<string, never>) : undefined;

  const st = useMemo(() => stats(all), [all]);
  const tl = useMemo(() => timeline(all, WINDOWS[win] ?? WINDOWS['7d']), [all, win]);
  const terms = q.toLowerCase().split(' ').filter(Boolean);
  const filtered = all
    .filter(r => showManaged || !r.parent || r.id === selectedBase?.id)
    .filter(r => srcFilter === 'all' || r.source === srcFilter)
    .filter(r => stFilter === 'all' || r.status === stFilter)
    .filter(r => {
      const hay = [
        r.name,
        r.namespace,
        r.targetNamespace,
        r.managedBy,
        ...(r.current?.versions.map(v => v.label) ?? []),
        ...(r.images ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return terms.every(t => hay.includes(t));
    })
    .sort(
      (a, b) =>
        STATUS_RANK(a.status) - STATUS_RANK(b.status) ||
        (b.lastDeployed ?? '').localeCompare(a.lastDeployed ?? '')
    );

  const from = selected?.revisions.find(r => r.id === params.get('from')) ?? selected?.previous;
  const to =
    selected?.revisions.find(r => r.id === params.get('to')) ??
    selected?.current ??
    selected?.latest;
  const comparison = selected && from && to ? compare(selected, from, to, helm) : null;
  const children = selected ? all.filter(r => r.parent === selected.id) : [];
  const childDiffs = children.map(c => ({
    release: c,
    comparison: c.previous && c.current ? compare(c, c.previous, c.current, new Map()) : null,
  }));
  const workloadRefs = selected
    ? [
        ...(selected.source === 'workload' ? [selected.object] : []),
        ...(selected.resources ?? []).filter(r =>
          ['Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob'].includes(r.kind)
        ),
      ]
    : [];
  const pods = (s.pods ?? []).filter(p =>
    workloadRefs.some(w => {
      const ns = w.namespace ?? selected?.targetNamespace;
      return (
        p.metadata.namespace === ns &&
        ownerChain(p, owners).some(o => o.kind === w.kind && o.name === w.name)
      );
    })
  );
  const relatedEvents = toEventRows(
    (s.events ?? []).filter(
      e =>
        [...workloadRefs, ...(selected ? [selected.object] : [])].some(
          w =>
            e.involvedObject?.kind === w.kind &&
            e.involvedObject?.name === w.name &&
            (!w.namespace || e.involvedObject?.namespace === w.namespace)
        ) ||
        pods.some(
          p => e.involvedObject?.kind === 'Pod' && e.involvedObject?.name === p.metadata.name
        )
    )
  );
  const select = (r: Release) => setParams({ r: r.id, from: undefined, to: undefined });
  const failing = st.byStatus.failed + st.byStatus.degraded;

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader route={ROUTES.releases} state={state} />
      <SourceStrip lists={state.lists} counts={st.bySource} />
      {set.unknownSources.length > 0 && (
        <Alert severity="info" sx={{ mb: GAP_MD }}>
          Not readable, so releases from these sources may exist but are not shown:{' '}
          {set.unknownSources.join(', ')}.
        </Alert>
      )}
      <TileGrid>
        <StatTile
          icon="mdi:rocket-launch-outline"
          label="Releases"
          value={st.total}
          sub={`${st.bySource.argocd} Argo CD · ${
            st.bySource['flux-helm'] + st.bySource['flux-kustomize']
          } Flux · ${st.bySource.helm} Helm · ${st.bySource.workload} rollouts`}
        />
        <StatTile
          icon="mdi:check-circle-outline"
          label="Healthy"
          value={st.byStatus.healthy}
          severity="ok"
          onClick={() => setParams({ st: 'healthy' })}
        />
        <StatTile
          icon="mdi:progress-clock"
          label="Progressing"
          value={st.byStatus.progressing}
          sub={`${st.rolling} rollouts in flight`}
          severity={st.byStatus.progressing ? 'info' : undefined}
          onClick={() => setParams({ st: 'progressing' })}
        />
        <StatTile
          icon="mdi:alert-octagon-outline"
          label="Failed / degraded"
          value={failing}
          severity={failing ? 'error' : 'ok'}
          onClick={() => setParams({ st: st.byStatus.failed ? 'failed' : 'degraded' })}
        />
        <StatTile
          icon="mdi:clock-fast"
          label="Changed"
          value={st.changed24h}
          sub={`in 24h · ${st.changed7d} in 7 days`}
        />
        <StatTile
          icon="mdi:source-branch-sync"
          label="Out of sync"
          value={st.outOfSync}
          sub="Argo CD Applications"
          severity={st.outOfSync ? 'warning' : undefined}
        />
      </TileGrid>

      <Box
        display="grid"
        gap={SECTION_GAP}
        gridTemplateColumns={{ xs: '1fr', lg: 'minmax(0, 2fr) minmax(320px, 1fr)' }}
        alignItems="start"
        mb={SECTION_GAP}
      >
        <Panel
          title={`Releases (${filtered.length})`}
          icon="mdi:format-list-bulleted"
          actions={
            <FormControlLabel
              control={
                <Switch
                  size="small"
                  checked={showManaged}
                  onChange={e => setParams({ managed: e.target.checked ? '1' : undefined })}
                />
              }
              label={<Typography variant="body2">Include rollouts of managed workloads</Typography>}
            />
          }
        >
          <Box display="flex" gap={GAP_SM} flexWrap="wrap" mb={GAP_SM}>
            <TextField
              size="small"
              placeholder="Search name, namespace, version, image"
              value={q}
              onChange={e => setParams({ q: e.target.value || undefined })}
              sx={{ flex: 1, minWidth: SEARCH_MIN }}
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
              label="Source"
              value={srcFilter}
              onChange={e =>
                setParams({ src: e.target.value === 'all' ? undefined : e.target.value })
              }
              sx={{ minWidth: SOURCE_MIN }}
            >
              <MenuItem value="all">All sources</MenuItem>
              {(Object.keys(SOURCE_LABEL) as ReleaseSource[]).map(k => (
                <MenuItem key={k} value={k}>
                  {SOURCE_LABEL[k]}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              select
              size="small"
              label="Status"
              value={stFilter}
              onChange={e =>
                setParams({ st: e.target.value === 'all' ? undefined : e.target.value })
              }
              sx={{ minWidth: STATUS_MIN }}
            >
              <MenuItem value="all">All</MenuItem>
              {STATUSES.map(x => (
                <MenuItem key={x} value={x}>
                  {x}
                </MenuItem>
              ))}
            </TextField>
          </Box>
          {!filtered.length && !state.initialLoading ? (
            <EmptyState icon="mdi:rocket-launch-outline" title="No release matches">
              {all.length
                ? 'Change the filters.'
                : 'No release source recorded anything readable in this cluster.'}
            </EmptyState>
          ) : (
            <ReleaseTable releases={filtered} selected={selected?.id} onSelect={select} />
          )}
        </Panel>
        <Panel
          title="Release timeline"
          icon="mdi:timeline-text-outline"
          subtitle="Every recorded revision, newest first"
          actions={
            <ToggleButtonGroup
              size="small"
              exclusive
              value={win}
              onChange={(_, w) => w && setParams({ win: w })}
            >
              {Object.keys(WINDOWS).map(w => (
                <ToggleButton key={w} value={w} sx={{ textTransform: 'none', py: 0 }}>
                  {w}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
          }
        >
          <Box sx={{ maxHeight: LIST_HEIGHT, overflowY: 'auto' }}>
            <ClusterTimeline
              entries={tl}
              limit={TIMELINE_LIMIT}
              onOpen={e =>
                setParams({ r: e.release.id, tab: 'history', from: undefined, to: undefined })
              }
            />
          </Box>
        </Panel>
      </Box>

      {selected && (
        <Panel
          accent={undefined}
          title={
            <Box display="flex" gap={GAP_SM} alignItems="center" flexWrap="wrap">
              <span>{selected.name}</span>
              <SourceBadge source={selected.source} />
              <StatusChip status={selected.status} />
              {selected.sync && <Chip size="small" variant="outlined" label={selected.sync} />}
            </Box>
          }
          icon="mdi:clipboard-text-outline"
          subtitle={`${selected.object.kind} ${selected.namespace}/${selected.object.name}${
            selected.targetNamespace ? ` · deploys to ${selected.targetNamespace}` : ''
          }`}
          actions={
            <ObjLink
              kind={selected.object.kind}
              namespace={selected.namespace}
              name={selected.object.name}
            >
              Open in Headlamp
            </ObjLink>
          }
        >
          {selected.statusMessage && (
            <Alert
              severity={STATUS_SEVERITY[selected.status] === 'error' ? 'error' : 'info'}
              sx={{ mb: GAP_MD }}
            >
              {selected.statusReason ? `${selected.statusReason}: ` : ''}
              {selected.statusMessage}
            </Alert>
          )}
          {selected.parent && (
            <Alert severity="info" sx={{ mb: GAP_MD }}>
              This workload is managed by {selected.managedBy}.{' '}
              <Typography
                component="span"
                variant="body2"
                color="primary"
                role="button"
                sx={{ cursor: 'pointer' }}
                onClick={() => setParams({ r: selected.parent, from: undefined, to: undefined })}
              >
                Open the parent release
              </Typography>
            </Alert>
          )}
          <Summary r={selected} liveImages={[...new Set(children.flatMap(c => c.images ?? []))]} />
          <Tabs
            value={tab}
            onChange={(_, t: TabId) => setParams({ tab: t === 'compare' ? undefined : t })}
            sx={{ mt: GAP_MD, mb: GAP_MD }}
            variant="scrollable"
          >
            {TABS.map(t => (
              <Tab
                key={t.id}
                value={t.id}
                label={t.label}
                icon={<Icon icon={t.icon} width={ICON_SM} />}
                iconPosition="start"
                sx={{ textTransform: 'none', minHeight: TAB_H }}
              />
            ))}
          </Tabs>
          {tab === 'compare' &&
            (comparison && from && to ? (
              <ComparisonView
                release={selected}
                comparison={comparison}
                from={from.id}
                to={to.id}
                onFrom={id => setParams({ from: id })}
                onTo={id => setParams({ to: id })}
                childDiffs={childDiffs}
                helm={helm}
              />
            ) : (
              <Box display="flex" flexDirection="column" gap={GAP_MD}>
                <Typography variant="body2" color="text.secondary">
                  Only one revision is recorded, so there is nothing to compare yet.{' '}
                  {selected.historyNote}
                </Typography>
                {childDiffs.length > 0 && to && (
                  <ComparisonView
                    release={selected}
                    comparison={compare(selected, to, to, helm)}
                    from={to.id}
                    to={to.id}
                    onFrom={id => setParams({ from: id })}
                    onTo={id => setParams({ to: id })}
                    childDiffs={childDiffs}
                    helm={helm}
                  />
                )}
              </Box>
            ))}
          {tab === 'history' && (
            <RevisionHistory
              release={selected}
              onCompare={(a, b) => setParams({ tab: undefined, from: a.id, to: b.id })}
            />
          )}
          {tab === 'resources' && <ResourcesTable release={selected} pods={pods} />}
          {tab === 'events' && (
            <Box display="grid" gap={GAP_LG} gridTemplateColumns={{ xs: '1fr', md: '1fr 1fr' }}>
              <Box>
                <Typography variant="subtitle2" sx={{ fontWeight: WEIGHT_BOLD }} mb={GAP_SM}>
                  {selected.object.kind} events (all types)
                </Typography>
                <ObjectEvents
                  kind={selected.object.kind}
                  namespace={selected.namespace}
                  name={selected.object.name}
                />
              </Box>
              <Box>
                <Typography variant="subtitle2" sx={{ fontWeight: WEIGHT_BOLD }} mb={GAP_SM}>
                  Warnings on its workloads and Pods ({relatedEvents.length})
                </Typography>
                <EventsTimeline
                  rows={relatedEvents}
                  empty="No warning events on the workloads or Pods of this release."
                />
              </Box>
            </Box>
          )}
        </Panel>
      )}
      {!selected && all.length > 0 && (
        <Typography variant="body2" color="text.secondary">
          Select a release or a timeline entry to see what it deploys and what changed.
        </Typography>
      )}
    </Box>
  );
}

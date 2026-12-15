/**
 * Releases page: one row per Argo CD application of the cluster being viewed, with what it
 * deploys (chart, tag or commit), the container versions its pods run, what it replaced, when and
 * how it went out, whether its pods are ready, and its release-notes and compare links. A row
 * opens the application's release history, container versions and pods in a side panel.
 * Everything is read live: the Application list and, per destination cluster and namespace, the
 * same live lists the Applications page uses.
 */
import { Icon } from '@iconify/react';
import { K8s, Utils } from '@kinvolk/headlamp-plugin/lib';
import { DateLabel, Loader } from '@kinvolk/headlamp-plugin/lib/CommonComponents';
import {
  Alert,
  Box,
  Button,
  Chip,
  Drawer,
  IconButton,
  InputAdornment,
  Link as MuiLink,
  Paper,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  TableSortLabel,
  Tabs,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import React from 'react';
import { Link as RouterLink, useHistory, useLocation } from 'react-router-dom';
import { appKey, facet, healthOf } from '../model/app';
import { destinationCluster, KnownCluster } from '../model/destination';
import { imageShort, podSummary } from '../model/display';
import {
  changeCompareURL,
  changedWithin,
  changeLabel,
  clientOf,
  containerCount,
  ContainerRole,
  ContainerVersion,
  DEFAULT_CLIENT_FROM,
  DEFAULT_SOFTWARE_FROM,
  imageName,
  MainContainer,
  mainContainer,
  mixedVersions,
  NoteLink,
  notesForVersion,
  parsePlaces,
  primaryIndex,
  ReleaseInfo,
  releaseInfo,
  releaseNoteLinks,
  softwareOf,
  versionURL,
  WorkloadVersions,
  workloadVersions,
} from '../model/releases';
import { ApplicationJson } from '../model/types';
import { Application, ROUTES } from '../resources';
import { useSettings } from '../settings';
import { DestinationCell, PodReadiness } from './AppCells';
import { FacetSelect, Tile } from './AppList';
import {
  appURL,
  errorText,
  HEALTH,
  HealthBadge,
  isNotFound,
  NotInstalled,
  TargetClusterContext,
  warningText,
} from './common';
import { LiveState, useLiveApps } from './LiveApps';
import { PodsTab } from './Pods';

const DAY = 24 * 3600 * 1000;
const WINDOWS = { '24h': DAY, '7d': 7 * DAY, '30d': 30 * DAY } as const;
type Window = keyof typeof WINDOWS;
const PAGE_SIZES = [25, 50, 100];

interface ReleaseRow {
  item: Application;
  app: ApplicationJson;
  key: string;
  software: string;
  client?: string;
  namespace: string;
  release: ReleaseInfo;
  notes: NoteLink[];
  live: LiveState;
  /** Null until the app's live objects are read (or when they cannot be). */
  workloads: WorkloadVersions[] | null;
  main?: MainContainer;
  mixed: MainContainer[];
  containers: number;
  notReady: boolean;
  haystack: string;
}

function buildRow(
  item: Application,
  live: LiveState,
  places: { software: string[]; client: string[] }
): ReleaseRow {
  const app = item.jsonData as ApplicationJson;
  const software = softwareOf(app, places.software);
  const client = clientOf(app, places.client);
  const release = releaseInfo(app);
  const notes = releaseNoteLinks(app);
  const workloads = live.state === 'ready' ? workloadVersions(live.tree) : null;
  const main = workloads ? mainContainer(app.metadata.name, software, workloads) : undefined;
  const mixed = workloads ? mixedVersions(workloads) : [];
  const pods = live.state === 'ready' ? podSummary(live.tree) : undefined;
  const health = healthOf(app);
  const notReady =
    health === 'Degraded' ||
    health === 'Missing' ||
    !!(pods && (pods.ready < pods.total || pods.looping));
  const images = workloads
    ? workloads.flatMap(w =>
        w.containers.flatMap(c => [c.name, c.image, ...c.running.map(t => t.tag)])
      )
    : app.status?.summary?.images || [];
  const haystack = [
    app.metadata.name,
    software,
    client,
    app.spec?.destination?.namespace,
    ...release.current.map(v => `${v.label} ${v.value}`),
    ...images,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return {
    item,
    app,
    key: appKey(app),
    software,
    client,
    namespace: app.spec?.destination?.namespace || '',
    release,
    notes,
    live,
    workloads,
    main,
    mixed,
    containers: workloads ? containerCount(workloads) : images.length,
    notReady,
    haystack,
  };
}

// ----- Filters in the URL -----

interface Filters {
  q: string;
  ns: string;
  sw: string;
  cl: string;
  changed?: Window;
  only?: 'notready' | 'nonotes';
  /** The application whose panel is open, "namespace/name". */
  open?: string;
}

function readFilters(search: string): Filters {
  const p = new URLSearchParams(search);
  const changed = p.get('changed') as Window | null;
  const only = p.get('only');
  return {
    q: p.get('q') || '',
    ns: p.get('ns') || '',
    sw: p.get('sw') || '',
    cl: p.get('cl') || '',
    changed: changed && changed in WINDOWS ? changed : undefined,
    only: only === 'notready' || only === 'nonotes' ? only : undefined,
    open: p.get('open') || undefined,
  };
}

function writeFilters(f: Filters): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

const matches = (r: ReleaseRow, f: Filters, now: number) =>
  (!f.ns || r.namespace === f.ns) &&
  (!f.sw || r.software === f.sw) &&
  (!f.cl || (r.client || '') === f.cl) &&
  (!f.changed || changedWithin(r.release.since, WINDOWS[f.changed], now)) &&
  (f.only !== 'notready' || r.notReady) &&
  (f.only !== 'nonotes' || r.notes.length === 0) &&
  (!f.q.trim() ||
    f.q
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .every(t => r.haystack.includes(t)));

// ----- Cells -----

const caption = { fontSize: '0.75rem', lineHeight: 1.35 };
const stop = (e: React.SyntheticEvent) => e.stopPropagation();

function ExtLink({
  href,
  children,
  title,
}: {
  href: string;
  children: React.ReactNode;
  title?: string;
}) {
  return (
    <MuiLink
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={title || href}
      onClick={stop}
      sx={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 0.25 }}
    >
      {children}
      <Icon icon="mdi:open-in-new" width={13} />
    </MuiLink>
  );
}

const ROLE_STYLE: Record<ContainerRole, { label: string; color: string }> = {
  main: { label: 'main', color: '#4f9be8' },
  sidecar: { label: 'sidecar', color: '#9a9a9a' },
  init: { label: 'init', color: '#e3a23b' },
  job: { label: 'job', color: '#8b83e6' },
};

function RoleChip({ role }: { role: ContainerRole }) {
  const s = ROLE_STYLE[role];
  return (
    <Box
      component="span"
      sx={{
        px: 0.75,
        borderRadius: 8,
        fontSize: '0.68rem',
        fontWeight: 600,
        lineHeight: '18px',
        display: 'inline-block',
        color: s.color,
        bgcolor: alpha(s.color, 0.16),
      }}
    >
      {s.label}
    </Box>
  );
}

/** Every container of every workload with its tag, for a hover. */
function ContainersTip({ workloads }: { workloads: WorkloadVersions[] }) {
  return (
    <Box sx={{ minWidth: 220 }}>
      {workloads.map(w => (
        <Box key={w.id} sx={{ mb: 0.75 }}>
          <Typography sx={{ ...caption, opacity: 0.75 }}>
            {w.kind} {w.name}
          </Typography>
          {w.containers.map(c => (
            <Box key={c.name} sx={{ display: 'flex', gap: 1, alignItems: 'center', ...caption }}>
              <Box sx={{ flex: 1 }}>{c.name}</Box>
              <Box sx={{ fontFamily: 'monospace' }}>{c.tag}</Box>
              <RoleChip role={c.role} />
            </Box>
          ))}
        </Box>
      ))}
    </Box>
  );
}

function VersionCell({ r }: { r: ReleaseRow }) {
  const v = r.release.primary;
  if (!v) return <>-</>;
  const url = versionURL(v);
  const others = r.release.current.length - 1;
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="body2" noWrap sx={{ fontWeight: 600 }} title={v.value}>
        {url ? (
          <MuiLink href={url} target="_blank" rel="noopener noreferrer" onClick={stop}>
            {v.label}
          </MuiLink>
        ) : (
          v.label
        )}
      </Typography>
      {(v.from || others > 0) && (
        <Typography sx={{ ...caption, color: 'text.secondary' }} noWrap title={v.from}>
          {v.from ? `on ${v.from}` : ''}
          {others > 0 ? `${v.from ? ' · ' : ''}+${others} source${others > 1 ? 's' : ''}` : ''}
        </Typography>
      )}
    </Box>
  );
}

function RunningCell({ r }: { r: ReleaseRow }) {
  if (r.live.state === 'loading')
    return <Typography sx={{ ...caption, color: 'text.secondary' }}>…</Typography>;
  if (!r.workloads) {
    // The destination is not in Headlamp: the images Argo CD reports.
    const images = r.app.status?.summary?.images || [];
    if (!images.length)
      return <Typography sx={{ ...caption, color: 'text.secondary' }}>-</Typography>;
    return (
      <Tooltip title={<Box sx={{ whiteSpace: 'pre-line' }}>{images.join('\n')}</Box>}>
        <Typography variant="body2" noWrap>
          {imageShort(images[0])}
          {images.length > 1 && <MoreChip n={images.length - 1} />}
        </Typography>
      </Tooltip>
    );
  }
  if (!r.main)
    return <Typography sx={{ ...caption, color: 'text.secondary' }}>no workloads</Typography>;
  const { container } = r.main;
  return (
    <Tooltip title={<ContainersTip workloads={r.workloads} />}>
      <Box sx={{ minWidth: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
          <Typography variant="body2" noWrap title={container.image} sx={{ minWidth: 0 }}>
            {container.name}{' '}
            <Box component="span" sx={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>
              {container.tag}
            </Box>
          </Typography>
          {r.containers > 1 && <MoreChip n={r.containers - 1} />}
        </Box>
        {r.mixed.length > 0 && (
          <Typography sx={{ ...caption, color: warningText, fontWeight: 600 }} noWrap>
            ⚠ {Math.max(...r.mixed.map(m => m.container.running.length))} versions running
          </Typography>
        )}
      </Box>
    </Tooltip>
  );
}

function MoreChip({ n }: { n: number }) {
  return (
    <Box
      component="span"
      sx={{
        ml: 0.75,
        px: 0.75,
        borderRadius: 8,
        fontSize: '0.68rem',
        fontWeight: 600,
        lineHeight: '18px',
        bgcolor: 'action.selected',
        flexShrink: 0,
      }}
    >
      +{n}
    </Box>
  );
}

function PreviousCell({ r }: { r: ReleaseRow }) {
  const prev = r.release.previous;
  const p = primaryIndex(r.app.spec?.sources || (r.app.spec?.source ? [r.app.spec.source] : []));
  if (!prev)
    return (
      <Typography sx={{ ...caption, color: 'text.secondary' }}>
        {r.release.history.length ? 'no earlier version' : '—'}
      </Typography>
    );
  const [first, ...more] = prev.changes;
  const label = changeLabel(first?.from, p);
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
      <Typography variant="body2" noWrap title={first?.from?.value}>
        {label}
      </Typography>
      {more.length > 0 && <MoreChip n={more.length} />}
    </Box>
  );
}

function DeployedCell({ r, now }: { r: ReleaseRow; now: number }) {
  const { since, initiator, username } = r.release;
  if (!since)
    return (
      <Tooltip title="Argo CD recorded no deployment for this application">
        <Typography sx={{ ...caption, color: 'text.secondary' }}>not recorded</Typography>
      </Tooltip>
    );
  const recent = changedWithin(since, DAY, now);
  return (
    <Tooltip
      title={`${new Date(since).toLocaleString()} · ${
        initiator === 'auto'
          ? 'auto-sync'
          : initiator === 'manual'
          ? `manual sync${username ? ` by ${username}` : ''}`
          : 'sync'
      }`}
    >
      <Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
          <DateLabel date={since} format="mini" />
          {recent && (
            <Chip
              size="small"
              label="new"
              color="info"
              variant="outlined"
              sx={{ height: 18, fontSize: '0.65rem' }}
            />
          )}
        </Box>
        <Typography sx={{ ...caption, color: 'text.secondary' }}>
          {initiator === 'auto' ? 'auto-sync' : initiator === 'manual' ? 'manual sync' : 'sync'}
        </Typography>
      </Box>
    </Tooltip>
  );
}

const NOTES_HOW =
  'No release-notes link on this application. Add one in Git, on the Application: an Info entry ' +
  '(spec.info: name "Release notes", value the URL) or the annotation ' +
  'link.argocd.argoproj.io/release-notes: <URL>. Argo CD shows it too.';

function NotesCell({ r }: { r: ReleaseRow }) {
  const compare = r.release.previous?.changes.map(changeCompareURL).find(Boolean);
  if (!r.notes.length && !compare)
    return (
      <Tooltip title={NOTES_HOW}>
        <Typography sx={{ ...caption, color: 'text.secondary', cursor: 'help' }}>—</Typography>
      </Tooltip>
    );
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 1.25, ...caption }}>
      {r.notes[0] && (
        <ExtLink href={r.notes[0].url} title={`${r.notes[0].title}: ${r.notes[0].url}`}>
          Notes
        </ExtLink>
      )}
      {compare && (
        <ExtLink href={compare} title="Commits between the previous and the current version">
          Diff
        </ExtLink>
      )}
    </Box>
  );
}

function StatusCell({ r }: { r: ReleaseRow }) {
  if (r.live.state === 'ready' && podSummary(r.live.tree).total > 0)
    return <PodReadiness live={r.live} barWidth={40} />;
  return <HealthBadge status={healthOf(r.app)} message={r.app.status?.health?.message} />;
}

// ----- Side panel -----

type PanelTab = 'history' | 'versions' | 'pods';

function HistoryTab({ r }: { r: ReleaseRow }) {
  const theme = useTheme();
  const sources = r.app.spec?.sources || (r.app.spec?.source ? [r.app.spec.source] : []);
  const p = primaryIndex(sources);
  const op = r.app.status?.operationState;
  const current = r.release.primary;
  return (
    <Box>
      <Paper variant="outlined" sx={{ p: 1.5, mb: 2 }}>
        <Typography variant="subtitle2" sx={{ mb: 1 }}>
          Running now
        </Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: '96px 1fr', gap: '6px 12px', ...caption }}>
          <Box sx={{ color: 'text.secondary' }}>Version</Box>
          <Box>
            {r.release.current.map(v => {
              const url = versionURL(v);
              const label = v.index === p ? v.label : changeLabel(v, p);
              return (
                <Box key={v.index}>
                  {url ? <ExtLink href={url}>{label}</ExtLink> : label}
                  {v.from && (
                    <Box component="span" sx={{ color: 'text.secondary' }}>
                      {' '}
                      on {v.from}
                    </Box>
                  )}
                </Box>
              );
            })}
          </Box>
          {r.main && (
            <>
              <Box sx={{ color: 'text.secondary' }}>Main container</Box>
              <Box>
                {r.main.container.name}{' '}
                <Box component="span" sx={{ fontFamily: 'monospace' }}>
                  {r.main.container.tag}
                </Box>
                <Box component="span" sx={{ color: 'text.secondary' }}>
                  {' '}
                  in {r.main.workload.kind} {r.main.workload.name}
                </Box>
              </Box>
            </>
          )}
          {r.live.state === 'ready' && (
            <>
              <Box sx={{ color: 'text.secondary' }}>Pods</Box>
              <Box>
                <PodReadiness live={r.live} barWidth={56} />
              </Box>
            </>
          )}
          {op && (
            <>
              <Box sx={{ color: 'text.secondary' }}>Last sync</Box>
              <Box sx={{ display: 'flex', gap: 0.75, alignItems: 'center' }}>
                <Box
                  component="span"
                  sx={{
                    color:
                      op.phase === 'Succeeded'
                        ? HEALTH.Healthy.color
                        : op.phase === 'Failed' || op.phase === 'Error'
                        ? errorText(theme)
                        : 'text.primary',
                    fontWeight: 600,
                  }}
                >
                  {op.phase}
                </Box>
                {(op.finishedAt || op.startedAt) && (
                  <DateLabel date={(op.finishedAt || op.startedAt)!} format="mini" />
                )}
              </Box>
            </>
          )}
        </Box>
      </Paper>
      <Box sx={{ display: 'flex', alignItems: 'baseline', mb: 1 }}>
        <Typography variant="subtitle2">Deployments ({r.release.history.length})</Typography>
        {r.release.history.length > 0 && (
          <Typography sx={{ ...caption, color: 'text.secondary', ml: 'auto' }}>
            from the Application's history; Argo CD keeps the last 10 by default
          </Typography>
        )}
      </Box>
      {r.release.history.length === 0 && (
        <Typography variant="body2" color="text.secondary">
          Argo CD recorded no deployment for this application yet.
        </Typography>
      )}
      <Box sx={{ ml: 1, pl: 2.25, borderLeft: 2, borderColor: 'divider' }}>
        {r.release.history.map((d, i) => {
          const live = i === 0;
          const shown = d.changes.length ? d.changes : [];
          const notes = r.notes[0]
            ? live || d.key === r.release.history[0].key
              ? r.notes[0].url
              : notesForVersion(r.notes[0], current, d.versions[p])
            : undefined;
          return (
            <Box key={d.id} sx={{ position: 'relative', pb: 1.75 }}>
              <Box
                sx={{
                  position: 'absolute',
                  left: -25,
                  top: 4,
                  width: 12,
                  height: 12,
                  borderRadius: '50%',
                  bgcolor: live ? HEALTH.Healthy.color : 'action.disabled',
                  boxShadow: theme => `0 0 0 3px ${theme.palette.background.paper}`,
                }}
              />
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                #{d.id} ·{' '}
                {d.deployedAt ? <DateLabel date={d.deployedAt} format="mini" /> : 'time unknown'}
                {' · '}
                {shown.length
                  ? shown
                      .map(c =>
                        c.from ? `${changeLabel(c.from, p)} → ${c.to.label}` : changeLabel(c.to, p)
                      )
                      .join(', ')
                  : 'same versions, applied again'}
              </Typography>
              <Typography sx={{ ...caption, color: 'text.secondary' }}>
                {d.initiator === 'auto'
                  ? 'auto-sync'
                  : d.initiator === 'manual'
                  ? `manual sync${d.username ? ` by ${d.username}` : ''}`
                  : 'sync'}
                {live ? ' · running now' : ''}
              </Typography>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 1.5, ...caption }}>
                {d.versions
                  .map(v => ({ v, url: versionURL(v) }))
                  .filter(x => x.url)
                  .map(x => (
                    <ExtLink key={x.v.index} href={x.url!}>
                      {changeLabel(x.v, p)}
                    </ExtLink>
                  ))}
                {d.changes
                  .map(c => changeCompareURL(c))
                  .filter(Boolean)
                  .map((u, k) => (
                    <ExtLink
                      key={`c${k}`}
                      href={u!}
                      title="Commits between this and the deployment before"
                    >
                      Compare
                    </ExtLink>
                  ))}
                {notes && <ExtLink href={notes}>Release notes</ExtLink>}
              </Box>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}

function TagCounts({ c }: { c: ContainerVersion }) {
  if (!c.running.length)
    return <Typography sx={{ ...caption, color: 'text.secondary' }}>no pods</Typography>;
  return (
    <Box>
      {c.running.map(t => (
        <Typography key={t.tag} sx={caption}>
          <Box component="span" sx={{ fontFamily: 'monospace' }}>
            {t.tag}
          </Box>
          <Box component="span" sx={{ color: 'text.secondary' }}>
            {' '}
            · {t.pods} pod{t.pods === 1 ? '' : 's'}
          </Box>
          {c.role !== 'job' && c.role !== 'init' && (
            <Box
              component="span"
              sx={{ color: t.ready === t.pods ? HEALTH.Healthy.color : warningText }}
            >
              {' '}
              ({t.ready} ready)
            </Box>
          )}
        </Typography>
      ))}
    </Box>
  );
}

function VersionsTab({ r }: { r: ReleaseRow }) {
  if (!r.workloads)
    return (
      <Alert severity="info">
        {r.live.state === 'loading'
          ? 'Reading the live objects…'
          : 'The cluster this application deploys to is not in Headlamp, so its pods cannot be read.'}
      </Alert>
    );
  if (!r.workloads.length)
    return (
      <Typography variant="body2" color="text.secondary">
        This application deploys no workloads (Deployments, StatefulSets, DaemonSets, Jobs …).
      </Typography>
    );
  return (
    <Box>
      {r.mixed.map(m => (
        <Alert key={`${m.workload.id}/${m.container.name}`} severity="warning" sx={{ mb: 1.5 }}>
          <strong>
            {m.container.running.length} versions of {m.container.name} are running
          </strong>{' '}
          in {m.workload.kind} {m.workload.name}:{' '}
          {m.container.running
            .map(t => `${t.tag} (${t.pods} pod${t.pods === 1 ? '' : 's'})`)
            .join(', ')}
          . The rollout to {m.container.tag} has not finished.
        </Alert>
      ))}
      <TableContainer component={Paper} variant="outlined">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Container</TableCell>
              <TableCell>Role</TableCell>
              <TableCell>Image</TableCell>
              <TableCell>Pods running it</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {r.workloads.map(w => (
              <React.Fragment key={w.id}>
                <TableRow>
                  <TableCell
                    colSpan={4}
                    sx={{ bgcolor: 'action.hover', fontWeight: 600, py: 0.75 }}
                  >
                    {w.kind} {w.name}
                    <Box component="span" sx={{ color: 'text.secondary', fontWeight: 400 }}>
                      {' '}
                      · {w.pods} pod{w.pods === 1 ? '' : 's'}
                    </Box>
                  </TableCell>
                </TableRow>
                {w.containers.map(c => {
                  const isMain = r.main?.workload.id === w.id && r.main.container.name === c.name;
                  return (
                    <TableRow
                      key={c.name}
                      sx={{
                        bgcolor:
                          c.running.length > 1 && c.role !== 'job'
                            ? theme => alpha(theme.palette.warning.main, 0.08)
                            : undefined,
                      }}
                    >
                      <TableCell sx={{ fontWeight: isMain ? 700 : 500 }}>
                        {c.name}
                        {isMain && (
                          <Tooltip title="Shown as the application's version in the list">
                            <Box component="span" sx={{ ml: 0.5, color: 'text.secondary' }}>
                              <Icon icon="mdi:star-four-points-outline" width={13} />
                            </Box>
                          </Tooltip>
                        )}
                      </TableCell>
                      <TableCell>
                        <RoleChip role={c.role} />
                      </TableCell>
                      <TableCell>
                        <Tooltip title={c.image}>
                          <Box sx={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>
                            {imageName(c.image)}:{c.tag}
                          </Box>
                        </Tooltip>
                      </TableCell>
                      <TableCell>
                        <TagCounts c={c} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </React.Fragment>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      <Typography sx={{ ...caption, color: 'text.secondary', mt: 1 }}>
        Versions are read from the running pods, so a rollout in progress shows both versions. The
        main container is the one named after the workload (or set as the pod's default container),
        in the workload that best matches the application's name.
      </Typography>
    </Box>
  );
}

function ReleasePanel({
  r,
  cluster,
  onClose,
}: {
  r: ReleaseRow;
  /** The Headlamp cluster the application deploys to; null when not in Headlamp. */
  cluster: string | null;
  onClose: () => void;
}) {
  const [tab, setTab] = React.useState<PanelTab>('history');
  React.useEffect(() => setTab('history'), [r.key]);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const compare = r.release.previous?.changes.map(changeCompareURL).find(Boolean);
  const pods = r.live.state === 'ready' ? podSummary(r.live.tree).total : 0;
  const namespaces =
    r.live.state === 'ready'
      ? [
          ...new Set(
            (r.app.status?.resources || []).map(x => x.namespace).filter((n): n is string => !!n)
          ),
        ]
      : [];
  return (
    <Drawer
      anchor="right"
      open
      variant="persistent"
      PaperProps={{
        sx: {
          width: { xs: '100%', md: 640 },
          p: 2,
          display: 'flex',
          flexDirection: 'column',
          zIndex: theme => theme.zIndex.drawer + 2,
        },
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
        <Box sx={{ color: '#ef7b4d', pt: 0.5 }}>
          <Icon icon="simple-icons:argo" width={24} />
        </Box>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="h6" sx={{ wordBreak: 'break-all', lineHeight: 1.3 }}>
            {r.app.metadata.name}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {[r.software, r.client && `client ${r.client}`, `namespace ${r.namespace || '-'}`]
              .filter(Boolean)
              .join(' · ')}
          </Typography>
        </Box>
        <IconButton aria-label="Close" onClick={onClose}>
          <Icon icon="mdi:close" />
        </IconButton>
      </Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1.5 }}>
        <Button
          variant="contained"
          size="small"
          component={RouterLink}
          to={appURL(r.app.metadata.name, r.app.metadata.namespace, r.item.cluster)}
          startIcon={<Icon icon="mdi:open-in-app" />}
        >
          Open application
        </Button>
        {r.notes[0] && (
          <Button
            size="small"
            variant="outlined"
            href={r.notes[0].url}
            target="_blank"
            rel="noopener noreferrer"
            endIcon={<Icon icon="mdi:open-in-new" />}
          >
            {r.notes[0].title}
          </Button>
        )}
        {compare && (
          <Button
            size="small"
            variant="outlined"
            href={compare}
            target="_blank"
            rel="noopener noreferrer"
            endIcon={<Icon icon="mdi:open-in-new" />}
          >
            Compare with previous
          </Button>
        )}
      </Box>
      <Tabs
        value={tab}
        onChange={(_, v) => setTab(v)}
        variant="scrollable"
        sx={{ mt: 1.5, mb: 2, borderBottom: 1, borderColor: 'divider', minHeight: 40 }}
      >
        <Tab value="history" label="Release history" sx={{ minHeight: 40 }} />
        <Tab
          value="versions"
          label={r.workloads && r.containers ? `Versions (${r.containers} containers)` : 'Versions'}
          sx={{ minHeight: 40 }}
        />
        <Tab value="pods" label={`Pods (${pods})`} sx={{ minHeight: 40 }} disabled={!cluster} />
      </Tabs>
      <Box sx={{ overflowY: 'auto', flex: 1 }}>
        {tab === 'history' && <HistoryTab r={r} />}
        {tab === 'versions' && <VersionsTab r={r} />}
        {tab === 'pods' && cluster && r.live.state === 'ready' && (
          <TargetClusterContext.Provider value={cluster}>
            <PodsTab tree={r.live.tree} namespaces={namespaces} />
          </TargetClusterContext.Provider>
        )}
      </Box>
    </Drawer>
  );
}

// ----- Page -----

type SortKey = 'software' | 'client' | 'name' | 'deployed' | 'status';

const SORT_VALUE: Record<SortKey, (r: ReleaseRow) => string | number> = {
  software: r => r.software.toLowerCase(),
  client: r => (r.client || '￿').toLowerCase(),
  name: r => r.app.metadata.name,
  deployed: r => (r.release.since ? Date.parse(r.release.since) : 0),
  status: r => (r.notReady ? 0 : 1),
};

export function ReleaseList() {
  const theme = useTheme();
  const location = useLocation();
  const history = useHistory();
  const filters = React.useMemo(() => readFilters(location.search), [location.search]);
  const setFilters = (next: Partial<Filters>) =>
    history.replace({ ...location, search: writeFilters({ ...filters, ...next }) });
  const s = useSettings();
  const places = React.useMemo(
    () => ({
      software: parsePlaces(s.softwareFrom, DEFAULT_SOFTWARE_FROM),
      client: parsePlaces(s.clientFrom, DEFAULT_CLIENT_FROM),
    }),
    [s.softwareFrom, s.clientFrom]
  );

  const [items, error] = Application.useList({ refetchInterval: 15000 });
  const viewed = Utils.getCluster() || '';
  const all = React.useMemo(() => items || [], [items]);
  const liveItems = React.useMemo(
    () => all.map(i => ({ app: i.jsonData as ApplicationJson, home: i.cluster || viewed })),
    [all, viewed]
  );
  const { loaders, liveOf } = useLiveApps(liveItems, true, false);
  const clustersConf = K8s.useClustersConf();
  const known = React.useMemo<KnownCluster[]>(
    () =>
      Object.values(clustersConf || {}).map(c => ({
        name: c.name,
        server: typeof c.server === 'string' ? c.server : undefined,
      })),
    [clustersConf]
  );

  const rows = React.useMemo(
    () => all.map(i => buildRow(i, liveOf(i.jsonData as ApplicationJson), places)),
    [all, liveOf, places]
  );
  // "Now" moves on once a minute, so "changed in the last 24 h" stays right on an open page.
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);
  const [sort, setSort] = React.useState<{ key: SortKey; desc: boolean }>({
    key: 'deployed',
    desc: true,
  });
  const [page, setPage] = React.useState(0);
  const [pageSize, setPageSize] = React.useState(PAGE_SIZES[0]);

  const shown = React.useMemo(() => {
    const v = SORT_VALUE[sort.key];
    const dir = sort.desc ? -1 : 1;
    return rows
      .filter(r => matches(r, filters, now))
      .sort((a, b) => {
        const x = v(a);
        const y = v(b);
        return (
          (x < y ? -1 : x > y ? 1 : 0) * dir ||
          a.app.metadata.name.localeCompare(b.app.metadata.name)
        );
      });
  }, [rows, filters, now, sort]);
  React.useEffect(() => setPage(0), [location.search]);

  const counts = React.useMemo(
    () => ({
      changed: rows.filter(r => changedWithin(r.release.since, DAY, now)).length,
      notReady: rows.filter(r => r.notReady).length,
      noNotes: rows.filter(r => !r.notes.length).length,
    }),
    [rows, now]
  );
  const namespaces = React.useMemo(() => facet(rows, r => r.namespace), [rows]);
  const softwares = React.useMemo(() => facet(rows, r => r.software), [rows]);
  const clients = React.useMemo(() => facet(rows, r => r.client || ''), [rows]);
  const anyClient = rows.some(r => r.client);
  const open = filters.open ? rows.find(r => r.key === filters.open) : undefined;
  const openCluster = open
    ? destinationCluster(open.app.spec?.destination, open.item.cluster || viewed, known).cluster
    : null;
  const closePanel = React.useCallback(
    () => history.replace({ ...location, search: writeFilters({ ...filters, open: undefined }) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [location.search]
  );

  if (error && !items?.length) {
    return (
      <Box sx={{ p: 2 }}>
        <Typography variant="h4" component="h1" sx={{ mb: 2 }}>
          Releases
        </Typography>
        {isNotFound(error) ? (
          <NotInstalled route={ROUTES.releases} />
        ) : (
          <Alert severity="error">
            Could not list applications: {(error as { message?: string }).message || String(error)}
          </Alert>
        )}
      </Box>
    );
  }
  if (!items) return <Loader title="Loading applications" />;

  const filtered = !!(
    filters.q ||
    filters.ns ||
    filters.sw ||
    filters.cl ||
    filters.changed ||
    filters.only
  );
  // While the panel is open the table keeps what tells the apps apart; the rest is in the panel.
  const compact = !!open;
  const nameCell = (r: ReleaseRow, openIt: () => void, selected: boolean) => (
    <>
      <MuiLink
        component="button"
        onClick={(e: React.MouseEvent) => {
          e.stopPropagation();
          openIt();
        }}
        aria-expanded={selected}
        sx={{ fontWeight: 600, textAlign: 'left', overflowWrap: 'anywhere' }}
      >
        {r.app.metadata.name}
      </MuiLink>
      {compact ? (
        <Typography sx={{ ...caption, color: 'text.secondary' }} noWrap>
          {r.software}
          {r.client ? ` · ${r.client}` : ''}
        </Typography>
      ) : (
        <DestinationCell app={r.app} inline />
      )}
    </>
  );
  const text = (v?: string) => (
    <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
      {v || '—'}
    </Typography>
  );
  const allColumns: Array<{
    key: string;
    label: string;
    width: number | string;
    sort?: SortKey;
    inCompact?: boolean;
    render: (r: ReleaseRow, openIt: () => void, selected: boolean) => React.ReactNode;
  }> = [
    {
      key: 'software',
      label: 'Software',
      width: '12%',
      sort: 'software',
      render: r => text(r.software),
    },
    ...(anyClient
      ? [
          {
            key: 'client',
            label: 'Client',
            width: '9%',
            sort: 'client' as SortKey,
            render: (r: ReleaseRow) => text(r.client),
          },
        ]
      : []),
    {
      key: 'name',
      label: 'Application',
      width: compact ? '34%' : anyClient ? '17%' : '21%',
      sort: 'name',
      inCompact: true,
      render: nameCell,
    },
    { key: 'version', label: 'Version', width: 140, render: r => <VersionCell r={r} /> },
    {
      key: 'running',
      label: 'Running',
      width: compact ? '28%' : '15%',
      inCompact: true,
      render: r => <RunningCell r={r} />,
    },
    { key: 'previous', label: 'Previous', width: 130, render: r => <PreviousCell r={r} /> },
    {
      key: 'deployed',
      label: 'Deployed',
      width: 120,
      sort: 'deployed',
      inCompact: true,
      render: r => <DeployedCell r={r} now={now} />,
    },
    {
      key: 'status',
      label: 'Status',
      width: 150,
      sort: 'status',
      inCompact: true,
      render: r => <StatusCell r={r} />,
    },
    { key: 'notes', label: 'Release notes', width: 110, render: r => <NotesCell r={r} /> },
  ];
  const columns = compact ? allColumns.filter(c => c.inCompact) : allColumns;
  const pageRows = shown.slice(page * pageSize, (page + 1) * pageSize);

  return (
    <Box
      sx={{
        p: { xs: 1, sm: 2 },
        pr: { md: open ? '664px' : undefined },
        transition: 'padding 150ms',
      }}
    >
      {loaders}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 2, mb: 1.5 }}>
        <Box sx={{ flex: 1, minWidth: 260 }}>
          <Typography variant="h4" component="h1">
            Releases
          </Typography>
          <Typography variant="body2" color="text.secondary">
            What each Argo CD application of {viewed || 'this cluster'} deploys, what it ran before
            and its release notes, read live from the cluster.
          </Typography>
        </Box>
      </Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 1.5 }}>
        <Tile
          label="applications"
          count={rows.length}
          color={theme.palette.text.secondary}
          icon="simple-icons:argo"
          active={false}
          onClick={() =>
            setFilters({ q: '', ns: '', sw: '', cl: '', changed: undefined, only: undefined })
          }
        />
        <Tile
          label="changed in last 24 h"
          count={counts.changed}
          color="#0dadea"
          icon="mdi:new-box"
          active={filters.changed === '24h'}
          onClick={() => setFilters({ changed: filters.changed === '24h' ? undefined : '24h' })}
        />
        <Tile
          label="not ready"
          count={counts.notReady}
          color={HEALTH.Degraded.color}
          icon="mdi:alert-circle-outline"
          active={filters.only === 'notready'}
          onClick={() => setFilters({ only: filters.only === 'notready' ? undefined : 'notready' })}
        />
        <Tile
          label="without release-notes link"
          count={counts.noNotes}
          color="#8a8f98"
          icon="mdi:note-off-outline"
          active={filters.only === 'nonotes'}
          onClick={() => setFilters({ only: filters.only === 'nonotes' ? undefined : 'nonotes' })}
        />
      </Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, mb: 2 }}>
        <TextField
          size="small"
          placeholder="Search app, software, client, version, image…"
          value={filters.q}
          onChange={e => setFilters({ q: e.target.value })}
          sx={{ flex: 1, minWidth: 240, maxWidth: 420 }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <Icon icon="mdi:magnify" />
              </InputAdornment>
            ),
          }}
        />
        <FacetSelect
          label="Namespace"
          all="All namespaces"
          options={namespaces}
          value={filters.ns ? [filters.ns] : []}
          onChange={v => setFilters({ ns: v[0] || '' })}
        />
        <FacetSelect
          label="Software"
          all="All software"
          options={softwares}
          value={filters.sw ? [filters.sw] : []}
          onChange={v => setFilters({ sw: v[0] || '' })}
        />
        {anyClient && (
          <FacetSelect
            label="Client"
            all="All clients"
            options={clients}
            value={filters.cl ? [filters.cl] : []}
            onChange={v => setFilters({ cl: v[0] || '' })}
          />
        )}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Typography variant="body2" color="text.secondary">
            Changed in
          </Typography>
          <ToggleButtonGroup
            size="small"
            exclusive
            value={filters.changed || 'any'}
            onChange={(_, v) => v && setFilters({ changed: v === 'any' ? undefined : v })}
            aria-label="Changed in"
          >
            <ToggleButton value="any" sx={{ px: 1.25 }}>
              Any
            </ToggleButton>
            <ToggleButton value="24h" sx={{ px: 1.25 }}>
              24 h
            </ToggleButton>
            <ToggleButton value="7d" sx={{ px: 1.25 }}>
              7 d
            </ToggleButton>
            <ToggleButton value="30d" sx={{ px: 1.25 }}>
              30 d
            </ToggleButton>
          </ToggleButtonGroup>
        </Box>
        <Typography variant="body2" color="text.secondary">
          {shown.length} of {rows.length}
        </Typography>
        {filtered && (
          <Button
            size="small"
            onClick={() =>
              setFilters({ q: '', ns: '', sw: '', cl: '', changed: undefined, only: undefined })
            }
          >
            Clear filters
          </Button>
        )}
      </Box>

      {rows.length === 0 ? (
        <Box sx={{ textAlign: 'center', py: 8, color: 'text.secondary' }}>
          <Icon icon="simple-icons:argo" width={48} />
          <Typography variant="h6" sx={{ mt: 2 }}>
            No Argo CD applications in this cluster
          </Typography>
        </Box>
      ) : (
        <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
          <TableContainer>
            <Table size="small" sx={{ tableLayout: 'fixed', minWidth: compact ? 640 : 1050 }}>
              <TableHead>
                <TableRow>
                  {columns.map(c => (
                    <TableCell
                      key={c.key}
                      sx={{
                        width: c.width,
                        fontWeight: 600,
                        fontSize: '0.8rem',
                        color: 'text.secondary',
                        whiteSpace: 'nowrap',
                        py: 1,
                      }}
                      sortDirection={sort.key === c.sort ? (sort.desc ? 'desc' : 'asc') : false}
                    >
                      {c.sort ? (
                        <TableSortLabel
                          active={sort.key === c.sort}
                          direction={sort.key === c.sort && sort.desc ? 'desc' : 'asc'}
                          onClick={() =>
                            setSort(prev =>
                              prev.key === c.sort
                                ? { key: c.sort!, desc: !prev.desc }
                                : { key: c.sort!, desc: c.sort === 'deployed' }
                            )
                          }
                        >
                          {c.label}
                        </TableSortLabel>
                      ) : (
                        c.label
                      )}
                    </TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {pageRows.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={columns.length} sx={{ py: 4, textAlign: 'center' }}>
                      <Typography variant="body2" color="text.secondary">
                        No application matches the filters.
                      </Typography>
                    </TableCell>
                  </TableRow>
                )}
                {pageRows.map(r => {
                  const selected = r.key === filters.open;
                  const edge = r.notReady
                    ? HEALTH.Degraded.color
                    : r.mixed.length
                    ? '#f4c030'
                    : HEALTH.Healthy.color;
                  const openIt = () => setFilters({ open: selected ? undefined : r.key });
                  const cell = { verticalAlign: 'middle', py: 0.75 };
                  return (
                    <TableRow
                      key={r.app.metadata.uid || r.key}
                      hover
                      selected={selected}
                      onClick={openIt}
                      sx={{ cursor: 'pointer', height: 56 }}
                    >
                      {columns.map((c, i) => (
                        <TableCell
                          key={c.key}
                          sx={i === 0 ? { ...cell, boxShadow: `inset 3px 0 0 ${edge}` } : cell}
                        >
                          {c.render(r, openIt, selected)}
                        </TableCell>
                      ))}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
          {shown.length > PAGE_SIZES[0] && (
            <TablePagination
              component="div"
              count={shown.length}
              page={Math.min(page, Math.max(0, Math.ceil(shown.length / pageSize) - 1))}
              rowsPerPage={pageSize}
              rowsPerPageOptions={PAGE_SIZES}
              onPageChange={(_, p) => setPage(p)}
              onRowsPerPageChange={e => {
                setPageSize(parseInt(e.target.value, 10));
                setPage(0);
              }}
            />
          )}
        </Paper>
      )}
      {open && <ReleasePanel r={open} cluster={openCluster} onClose={closePanel} />}
    </Box>
  );
}

/**
 * The Release inventory page: one row per release object in the scope (one namespace by
 * default), with its software, client, instance, version, images, and whether its workloads
 * really run. Filters live in the URL, so a filtered view can be shared as a link.
 */
import { Icon } from '@iconify/react';
import { Utils } from '@kinvolk/headlamp-plugin/lib';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  CircularProgress,
  FormControl,
  FormControlLabel,
  InputLabel,
  LinearProgress,
  MenuItem,
  Paper,
  Select,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  TableSortLabel,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import React from 'react';
import { useHistory, useLocation } from 'react-router-dom';
import { FRESH_MS, MAX_NAMESPACES, MAX_RELEASES, namespaceNames } from '../api';
import {
  buildRows,
  facet,
  filterRows,
  Filters,
  isNotReady,
  Row,
  RunningFilter,
  SortKey,
  sortRows,
  Within,
  WITHIN_MS,
} from '../model/inventory';
import { isWorkload, renderedObjects, StatusKind } from '../model/release';
import { imageTag } from '../model/running';
import { ReleaseJson } from '../model/types';
import { fieldsOf, useSettings } from '../settings';
import { ReleaseDrawer } from './Drawer';
import {
  ago,
  PageLink,
  releaseURL,
  resourceURL,
  RunningChip,
  STATUS,
  StatusChip,
  Tag,
  useNow,
} from './parts';
import { ALL, useInventory } from './useInventory';

const LAST_NS = 'headlamp-argocd-plugin.inventory.namespace.';

function lastNamespace(cluster: string): string | undefined {
  try {
    return localStorage.getItem(LAST_NS + cluster) ?? undefined;
  } catch {
    return undefined;
  }
}

function rememberNamespace(cluster: string, ns: string) {
  try {
    localStorage.setItem(LAST_NS + cluster, ns);
  } catch {
    // Not remembered; the page still works.
  }
}

/** The namespace with the most releases that run something. */
function busiest(releases: ReleaseJson[]): string | undefined {
  const n = new Map<string, number>();
  for (const r of releases) {
    const objs = renderedObjects(r);
    const runs = !objs || objs.some(isWorkload);
    const ns = r.metadata.namespace || '';
    n.set(ns, (n.get(ns) || 0) + (runs ? 1 : 0.01));
  }
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
}

/** URL query state. */
function useQuery() {
  const location = useLocation();
  const history = useHistory();
  const params = React.useMemo(() => new URLSearchParams(location.search), [location.search]);
  const set = React.useCallback(
    (patch: Record<string, string | undefined>, replace = false) => {
      const next = new URLSearchParams(location.search);
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined || v === '') next.delete(k);
        else next.set(k, v);
      }
      const search = next.toString();
      const to = { pathname: location.pathname, search: search ? `?${search}` : '' };
      if (replace) history.replace(to);
      else history.push(to);
    },
    [history, location.pathname, location.search]
  );
  return { params, set };
}

const RUNNING_OPTIONS: Array<[RunningFilter, string]> = [
  ['ready', 'All ready'],
  ['notready', 'Not fully ready'],
  ['progressing', 'Progressing'],
  ['none', 'No workload'],
  ['forbidden', 'No permission'],
  ['unknown', 'Unknown'],
];

function Tile({
  value,
  label,
  tone,
  active,
  onClick,
}: {
  value: number;
  label: string;
  tone?: 'info' | 'warning' | 'error';
  active?: boolean;
  onClick?: () => void;
}) {
  const theme = useTheme();
  const color = tone ? theme.palette[tone].main : theme.palette.text.primary;
  return (
    <Paper
      variant="outlined"
      component={onClick ? 'button' : 'div'}
      onClick={onClick}
      aria-pressed={onClick ? !!active : undefined}
      sx={{
        px: 1.75,
        py: 1,
        minWidth: 150,
        textAlign: 'left',
        font: 'inherit',
        color: 'inherit',
        cursor: onClick ? 'pointer' : 'default',
        borderColor: active ? color : undefined,
        bgcolor: 'background.paper',
      }}
    >
      <Typography sx={{ fontSize: '1.35rem', fontWeight: 700, lineHeight: 1.15, color }}>
        {value}
      </Typography>
      <Typography variant="caption" sx={{ color: 'text.secondary' }}>
        {label}
      </Typography>
    </Paper>
  );
}

function FacetSelect({
  label,
  value,
  options,
  onChange,
  all = 'All',
  minWidth = 140,
}: {
  label: string;
  value: string;
  options: Array<[string, string, number?]>;
  onChange: (v: string) => void;
  all?: string;
  minWidth?: number;
}) {
  const id = `ri-${label.toLowerCase().replace(/\W+/g, '-')}`;
  return (
    <FormControl variant="standard" size="small" sx={{ minWidth }}>
      <InputLabel id={id}>{label}</InputLabel>
      <Select labelId={id} value={value} onChange={e => onChange(String(e.target.value))}>
        <MenuItem value="">
          {all} ({options.length})
        </MenuItem>
        {options.map(([v, text, n]) => (
          <MenuItem key={v} value={v}>
            {text}
            {n !== undefined ? ` (${n})` : ''}
          </MenuItem>
        ))}
      </Select>
    </FormControl>
  );
}

const COLUMNS: Array<{
  key: string;
  label: string;
  sort?: SortKey;
  help?: string;
  width?: number;
}> = [
  { key: 'software', label: 'Software', sort: 'software', width: 140 },
  {
    key: 'name',
    label: 'Application',
    sort: 'name',
    help: 'The release object GitOps manages. Its name opens the object in Headlamp.',
  },
  { key: 'client', label: 'Client', sort: 'client' },
  {
    key: 'instance',
    label: 'Instance',
    sort: 'instance',
    help: 'The service or instance id the release serves. Same as Application unless a rule in the plugin settings says where to read it.',
  },
  { key: 'namespace', label: 'Namespace', sort: 'namespace', help: 'Where the workloads run.' },
  {
    key: 'version',
    label: 'Version',
    sort: 'version',
    help: 'The chart version, unless a software rule shows the app version or the main image tag.',
  },
  {
    key: 'images',
    label: 'Images',
    help: "The main container's tag; +N for the other containers. These are what the workloads ask for; the drawer shows what the pods run.",
  },
  {
    key: 'running',
    label: 'Running',
    sort: 'running',
    help: "Is it up? From the workloads' ready counts.",
  },
  { key: 'previous', label: 'Previous', help: 'The version the current one replaced.' },
  {
    key: 'status',
    label: 'Status',
    sort: 'status',
    help: "Was it applied? The release controller's own view.",
  },
  {
    key: 'deployed',
    label: 'Deployed',
    sort: 'deployed',
    help: 'When the release was last installed or upgraded.',
  },
];

function Images({ row }: { row: Row }) {
  const m = row.images.main;
  if (!m) return <Box sx={{ color: 'text.secondary' }}>—</Box>;
  const title = (
    <Box sx={{ fontFamily: 'monospace', fontSize: '0.75rem' }}>
      {row.images.all.map(i => (
        <div key={`${i.workload}/${i.container}`}>
          {i.workload} / {i.container}
          {i.workload === m.workload && i.container === m.container ? ' (main)' : ''}: {i.image}
        </div>
      ))}
    </Box>
  );
  return (
    <Tooltip title={title}>
      <Box
        component="span"
        sx={{ fontFamily: 'monospace', fontSize: '0.8rem', whiteSpace: 'nowrap' }}
      >
        {m.container}:{imageTag(m.image)}
        {row.images.others ? (
          <Chip
            size="small"
            label={`+${row.images.others}`}
            sx={{ height: 18, ml: 0.75, fontSize: '0.68rem' }}
          />
        ) : null}
      </Box>
    </Tooltip>
  );
}

function Cell({ row, col, now }: { row: Row; col: string; now: number }) {
  const muted = { color: 'text.secondary', fontSize: '0.75rem' } as const;
  switch (col) {
    case 'software':
      return <>{row.software}</>;
    case 'name':
      return (
        <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap' }}>
          <PageLink to={releaseURL(row.namespace, row.name)} onClick={e => e.stopPropagation()}>
            {row.name}
          </PageLink>
          {row.configOnly ? (
            <Tag
              label="config-only"
              title="Creates no workload; shown because Runtime only is off."
            />
          ) : null}
          {row.duplicate ? (
            <Tag
              label="duplicate"
              title={`Another release here also serves instance ${row.instance}.`}
            />
          ) : null}
        </Box>
      );
    case 'client':
      return <>{row.client || '—'}</>;
    case 'instance':
      return <Box sx={{ color: 'text.secondary' }}>{row.instance}</Box>;
    case 'namespace': {
      const link = (
        <PageLink to={resourceURL('Namespace', row.target)} onClick={e => e.stopPropagation()}>
          {row.target}
        </PageLink>
      );
      return row.target === row.namespace ? (
        link
      ) : (
        <Tooltip title={`The release object is in ${row.namespace}`}>
          <span>{link}</span>
        </Tooltip>
      );
    }
    case 'version':
      return (
        <>
          <Box sx={{ fontWeight: 600 }}>{row.shown || '—'}</Box>
          <Box sx={muted}>
            {row.shownFrom === 'chart'
              ? row.appVersion && `app ${row.appVersion}`
              : row.version && `chart ${row.version}`}
          </Box>
        </>
      );
    case 'images':
      return <Images row={row} />;
    case 'running':
      return <RunningChip running={row.running} />;
    case 'previous': {
      const recent = row.deployedAt && now - Date.parse(row.deployedAt) <= WITHIN_MS['24h'];
      return row.previous ? (
        <Box sx={{ whiteSpace: 'nowrap' }}>
          {row.previous}
          {recent ? (
            <Chip
              size="small"
              color="info"
              variant="outlined"
              label="changed"
              sx={{ height: 18, ml: 0.75, fontSize: '0.68rem' }}
            />
          ) : null}
        </Box>
      ) : (
        <Box sx={{ color: 'text.secondary' }}>—</Box>
      );
    }
    case 'status':
      return <StatusChip {...row.status} />;
    case 'deployed':
      return (
        <>
          <Box sx={{ whiteSpace: 'nowrap' }}>{ago(row.deployedAt, now)}</Box>
          <Box sx={muted}>{row.action}</Box>
        </>
      );
  }
  return null;
}

export function InventoryPage() {
  const cluster = Utils.getCluster() || '';
  const { params, set } = useQuery();
  const settings = useSettings();
  const { fields, errors: settingErrors } = React.useMemo(() => fieldsOf(settings), [settings]);
  const now = useNow();

  const nsParam = params.get('ns') ?? undefined;
  const scope = nsParam ?? lastNamespace(cluster);
  const auto = scope === undefined;
  const [nonce, setNonce] = React.useState(0);
  const [everyNamespace, setEveryNamespace] = React.useState(false);
  const [picked, setPicked] = React.useState<string>();
  const inv = useInventory(cluster, auto ? ALL : scope, nonce, !auto, everyNamespace);
  const data = inv.data && inv.data.scope === (auto ? ALL : scope) ? inv.data : undefined;

  // First visit: open the namespace with the most releases, read from one cluster-wide list.
  React.useEffect(() => {
    if (!auto || inv.loading) return;
    if (data) {
      const ns = busiest(data.releases) || ALL;
      setPicked(ns);
      set({ ns }, true);
    }
  }, [auto, inv.loading, data, set]);

  React.useEffect(() => {
    if (scope !== undefined && !auto) rememberNamespace(cluster, scope);
  }, [cluster, scope, auto]);

  React.useEffect(() => setEveryNamespace(false), [scope]);

  const [namespaces, setNamespaces] = React.useState<string[]>([]);
  React.useEffect(() => {
    let live = true;
    namespaceNames(cluster).then(n => live && setNamespaces(n.sort()));
    return () => {
      live = false;
    };
  }, [cluster]);

  const filters: Filters = {
    software: params.get('sw') || '',
    client: params.get('cl') || '',
    status: (params.get('st') || '') as StatusKind | '',
    running: (params.get('run') || '') as RunningFilter,
    within: (params.get('within') || '') as Within,
    q: params.get('q') || '',
    configOnly: params.get('cfg') === '1',
  };
  const sort = (params.get('sort') || 'deployed') as SortKey;
  const desc = (params.get('dir') || (sort === 'deployed' ? 'desc' : 'asc')) === 'desc';
  const page = Number(params.get('page') || 0);
  const size = Number(params.get('size') || 25);

  const [q, setQ] = React.useState(filters.q || '');
  React.useEffect(() => setQ(params.get('q') || ''), [params]);
  React.useEffect(() => {
    if (q === (params.get('q') || '')) return;
    const id = setTimeout(() => set({ q, page: undefined }, true), 200);
    return () => clearTimeout(id);
  }, [q, params, set]);

  const rows = React.useMemo(
    () => (data && !auto ? buildRows(data.releases, data.index, fields) : []),
    [data, auto, fields]
  );
  const base = React.useMemo(
    () => filterRows(rows, { configOnly: filters.configOnly }, now),
    [rows, filters.configOnly, now]
  );
  const visible = React.useMemo(
    () => sortRows(filterRows(rows, filters, now), sort, desc),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, JSON.stringify(filters), sort, desc, now]
  );
  const hidden = rows.filter(r => r.configOnly);
  const hiddenFailing = hidden.filter(r => r.status.kind === 'failed').length;
  const pageRows = visible.slice(page * size, page * size + size);
  const showClient = rows.some(r => r.client);
  const columns = COLUMNS.filter(c => c.key !== 'client' || showClient);
  const open = params.get('open') || undefined;
  const openRow = open ? rows.find(r => r.key === open) : undefined;

  const workloadForbidden = [
    ...new Set(
      [...(data?.index.loads.entries() || [])]
        .filter(([, s]) => s === 'forbidden')
        .map(([k]) => k.split('|')[1])
    ),
  ];
  const stale = data ? now - data.fetchedAt > 60_000 : false;
  const scopeLabel = scope === ALL ? 'all namespaces' : `namespace ${scope}`;
  const filterSet = (patch: Record<string, string | undefined>) =>
    set({ ...patch, page: undefined });

  return (
    <Box sx={{ p: { xs: 1.5, sm: 3 }, maxWidth: '100%' }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 2 }}>
        <Box sx={{ flex: '1 1 420px', minWidth: 0 }}>
          <Typography variant="h1" sx={{ fontSize: '1.75rem', fontWeight: 600 }}>
            Release inventory
          </Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
            Every deployed instance in this cluster: its version, and whether its workloads are
            really running. Read live from the cluster.
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
          {data ? (
            <Tooltip
              title={`Answers are reused for ${FRESH_MS / 1000} s; Refresh always reads again.`}
            >
              <Typography variant="body2" sx={{ color: stale ? 'warning.main' : 'text.secondary' }}>
                Last refreshed {new Date(data.fetchedAt).toLocaleTimeString()} ·{' '}
                {ago(data.fetchedAt, now)}
              </Typography>
            </Tooltip>
          ) : null}
          <Button
            variant="outlined"
            size="small"
            onClick={() => setNonce(n => n + 1)}
            disabled={inv.loading}
            startIcon={
              inv.loading ? <CircularProgress size={14} /> : <Icon icon="mdi:refresh" width={18} />
            }
          >
            Refresh
          </Button>
        </Box>
      </Box>

      {rows.length ? (
        <Box sx={{ display: 'flex', gap: 1.25, flexWrap: 'wrap', mt: 2 }}>
          <Tile
            value={base.length}
            label={filters.configOnly ? 'releases' : 'instances running here'}
          />
          <Tile
            value={base.filter(r => r.running.kind === 'progressing').length}
            label="rolling out"
            tone="info"
            active={filters.running === 'progressing'}
            onClick={() =>
              filterSet({ run: filters.running === 'progressing' ? undefined : 'progressing' })
            }
          />
          <Tile
            value={base.filter(isNotReady).length}
            label="not fully ready"
            tone="warning"
            active={filters.running === 'notready'}
            onClick={() =>
              filterSet({ run: filters.running === 'notready' ? undefined : 'notready' })
            }
          />
          <Tile
            value={base.filter(r => r.status.kind === 'failed').length}
            label="release failed"
            tone="error"
            active={filters.status === 'failed'}
            onClick={() => filterSet({ st: filters.status === 'failed' ? undefined : 'failed' })}
          />
        </Box>
      ) : null}

      <Box
        sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 2, mt: 2, mb: 1.5 }}
      >
        <Autocomplete
          size="small"
          freeSolo
          disableClearable
          options={[ALL, ...namespaces]}
          value={scope === undefined ? '' : scope}
          getOptionLabel={o => (o === ALL ? 'All namespaces' : o)}
          onChange={(_, v) => v && set({ ns: v, open: undefined, page: undefined })}
          sx={{ width: 220 }}
          renderInput={p => (
            <TextField
              {...p}
              variant="standard"
              label="Namespace"
              onKeyDown={e => {
                const v = (e.target as HTMLInputElement).value.trim();
                if (e.key === 'Enter' && v && v !== 'All namespaces')
                  set({ ns: v, open: undefined, page: undefined });
              }}
            />
          )}
        />
        <FacetSelect
          label="Software"
          value={filters.software || ''}
          options={facet(base, r => r.software).map(([v, n]) => [v, v, n])}
          onChange={v => filterSet({ sw: v })}
        />
        {showClient ? (
          <FacetSelect
            label="Client"
            value={filters.client || ''}
            options={facet(base, r => r.client).map(([v, n]) => [v, v, n])}
            onChange={v => filterSet({ cl: v })}
            minWidth={120}
          />
        ) : null}
        <FacetSelect
          label="Status"
          value={filters.status || ''}
          options={facet(base, r => r.status.kind).map(([v, n]) => [
            v,
            STATUS[v as StatusKind].label,
            n,
          ])}
          onChange={v => filterSet({ st: v })}
          minWidth={120}
        />
        <FacetSelect
          label="Running"
          value={filters.running || ''}
          options={RUNNING_OPTIONS.map(([v, text]) => [
            v,
            text,
            filterRows(base, { configOnly: true, running: v }, now).length,
          ])}
          onChange={v => filterSet({ run: v })}
          minWidth={130}
        />
        <Box>
          <Typography
            component="span"
            id="ri-within"
            variant="caption"
            sx={{ color: 'text.secondary', display: 'block', mb: 0.25 }}
          >
            Release deployed within
          </Typography>
          <Tooltip title="When the release was last installed or upgraded. Pod restarts do not count.">
            <ToggleButtonGroup
              size="small"
              exclusive
              aria-labelledby="ri-within"
              value={filters.within || ''}
              onChange={(_, v) => v !== null && filterSet({ within: v || undefined })}
            >
              {[
                ['', 'Any'],
                ['24h', '24 h'],
                ['7d', '7 d'],
                ['30d', '30 d'],
              ].map(([v, l]) => (
                <ToggleButton key={l} value={v} sx={{ py: 0.25, px: 1.25, textTransform: 'none' }}>
                  {l}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
          </Tooltip>
        </Box>
        <TextField
          variant="standard"
          size="small"
          label="Search"
          placeholder="name, client, version, image"
          value={q}
          onChange={e => setQ(e.target.value)}
          sx={{ minWidth: 220, flex: '0 1 280px' }}
        />
        <Tooltip title="Hide releases that only create configuration (ConfigMaps, Secrets, RBAC and the like).">
          <FormControlLabel
            sx={{ ml: 'auto' }}
            control={
              <Switch
                checked={!filters.configOnly}
                onChange={e => filterSet({ cfg: e.target.checked ? undefined : '1' })}
              />
            }
            label="Runtime only"
          />
        </Tooltip>
      </Box>

      {settingErrors.length ? (
        <Alert severity="warning" sx={{ mb: 1.5 }}>
          Some lines of the plugin settings are ignored: {settingErrors.join('; ')}
        </Alert>
      ) : null}
      {picked && scope === picked ? (
        <Alert severity="info" sx={{ mb: 1.5 }} onClose={() => setPicked(undefined)}>
          Showing {picked === ALL ? 'all namespaces' : `namespace ${picked}`}, the one with the most
          releases. Pick another one, or All namespaces, above.
        </Alert>
      ) : null}
      {scope === ALL && data ? (
        <Alert severity="info" sx={{ mb: 1.5 }}>
          All namespaces reads every release object in the cluster: {data.releases.length} at the
          last refresh ({data.calls} API {data.calls === 1 ? 'call' : 'calls'}). For a faster page,
          pick one namespace.
        </Alert>
      ) : null}
      {data?.truncated ? (
        <Alert severity="warning" sx={{ mb: 1.5 }}>
          Stopped after {MAX_RELEASES} release objects. Pick a namespace to see the rest.
        </Alert>
      ) : null}
      {data && (data.forbidden.length || workloadForbidden.length) ? (
        <Alert severity="warning" sx={{ mb: 1.5 }}>
          <b>Partial view.</b>{' '}
          {data.forbidden.length
            ? `You may not list releases in ${data.forbidden.length} namespace${
                data.forbidden.length === 1 ? '' : 's'
              }: ${data.forbidden.join(', ')}. `
            : ''}
          {workloadForbidden.length
            ? `You may not list workloads in ${workloadForbidden.join(
                ', '
              )}, so those rows say "No permission". `
            : ''}
          Counts are of the namespaces you can see.
        </Alert>
      ) : null}
      {data?.skipped.length ? (
        <Alert
          severity="info"
          sx={{ mb: 1.5 }}
          action={
            <Button color="inherit" size="small" onClick={() => setEveryNamespace(true)}>
              Read them
            </Button>
          }
        >
          Workloads were read in the {MAX_NAMESPACES} busiest namespaces only; {data.skipped.length}{' '}
          more were not read, so their rows say "Unknown".
        </Alert>
      ) : null}
      {data?.failed.length ? (
        <Alert severity="warning" sx={{ mb: 1.5 }}>
          Workloads could not be read in {data.failed.join(', ')}.
        </Alert>
      ) : null}
      {inv.error && data ? (
        <Alert
          severity="error"
          sx={{ mb: 1.5 }}
          action={
            <Button color="inherit" size="small" onClick={() => setNonce(n => n + 1)}>
              Retry
            </Button>
          }
        >
          Showing data from {new Date(data.fetchedAt).toLocaleTimeString()}. Refresh failed:{' '}
          {inv.error}
        </Alert>
      ) : null}

      {inv.noKind ? (
        <Paper variant="outlined" sx={{ p: 4, textAlign: 'center' }}>
          <Typography variant="h6" component="p">
            No HelmRelease kind found in this cluster
          </Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
            Looked for helm.toolkit.fluxcd.io v2, v2beta2 and v2beta1.
          </Typography>
        </Paper>
      ) : !data && inv.error ? (
        <Paper variant="outlined" sx={{ p: 4, textAlign: 'center' }}>
          <Typography variant="h6" component="p">
            {inv.denied
              ? `You may not list releases in ${
                  scope === ALL || auto ? 'all namespaces' : `namespace ${scope}`
                }`
              : 'The releases could not be read'}
          </Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
            {inv.denied ? 'Pick a namespace you have access to above.' : inv.error}
          </Typography>
        </Paper>
      ) : !data || auto ? (
        <Box sx={{ py: 4 }}>
          <LinearProgress />
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
            Reading release objects…
          </Typography>
        </Box>
      ) : !visible.length ? (
        <Paper variant="outlined" sx={{ p: 4, textAlign: 'center' }}>
          <Typography variant="h6" component="p">
            {rows.length ? 'No release matches' : `No release in ${scopeLabel}`}
          </Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, mb: 1.5 }}>
            {rows.length
              ? !base.length
                ? `All ${rows.length} releases here are config-only, and Runtime only hides them.`
                : 'The filters above hide every release.'
              : 'Pick another namespace above.'}
          </Typography>
          {rows.length ? (
            <Button
              variant="outlined"
              size="small"
              onClick={() =>
                set({
                  sw: undefined,
                  cl: undefined,
                  st: undefined,
                  run: undefined,
                  within: undefined,
                  q: undefined,
                  page: undefined,
                  cfg: !base.length ? '1' : filters.configOnly ? '1' : undefined,
                })
              }
            >
              {!base.length ? 'Show config-only releases' : 'Clear filters'}
            </Button>
          ) : null}
        </Paper>
      ) : (
        <Paper
          variant="outlined"
          sx={{ opacity: inv.loading ? 0.6 : 1, transition: 'opacity .2s' }}
        >
          <TableContainer>
            <Table size="small" sx={{ '& td, & th': { px: 1.25 } }}>
              <TableHead>
                <TableRow>
                  {columns.map(c => {
                    const label = c.help ? (
                      <Tooltip title={c.help}>
                        <span>{c.label}</span>
                      </Tooltip>
                    ) : (
                      c.label
                    );
                    return (
                      <TableCell
                        key={c.key}
                        sx={{ whiteSpace: 'nowrap', fontWeight: 600 }}
                        sortDirection={c.sort === sort ? (desc ? 'desc' : 'asc') : false}
                      >
                        {c.sort ? (
                          <TableSortLabel
                            active={c.sort === sort}
                            direction={c.sort === sort && desc ? 'desc' : 'asc'}
                            onClick={() =>
                              set({
                                sort: c.sort,
                                dir:
                                  c.sort === sort
                                    ? desc
                                      ? 'asc'
                                      : 'desc'
                                    : c.sort === 'deployed'
                                    ? 'desc'
                                    : 'asc',
                              })
                            }
                          >
                            {label}
                          </TableSortLabel>
                        ) : (
                          label
                        )}
                      </TableCell>
                    );
                  })}
                </TableRow>
              </TableHead>
              <TableBody>
                {pageRows.map(r => (
                  <TableRow
                    key={r.key}
                    hover
                    tabIndex={0}
                    selected={r.key === open}
                    onClick={() => set({ open: r.key })}
                    onKeyDown={e => {
                      if (e.key === 'Enter') set({ open: r.key });
                    }}
                    sx={{ cursor: 'pointer', '& td': { verticalAlign: 'middle' } }}
                  >
                    {columns.map(c => (
                      <TableCell key={c.key}>
                        <Cell row={r} col={c.key} now={now} />
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          <TablePagination
            component="div"
            count={visible.length}
            page={Math.min(page, Math.max(0, Math.ceil(visible.length / size) - 1))}
            rowsPerPage={size}
            rowsPerPageOptions={[25, 50, 100]}
            onPageChange={(_, p) => set({ page: p ? String(p) : undefined })}
            onRowsPerPageChange={e => set({ size: e.target.value, page: undefined })}
          />
        </Paper>
      )}

      {data && !auto ? (
        <Box
          sx={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: { xs: 0.5, sm: 2 },
            mt: 1.25,
            color: 'text.secondary',
            fontSize: '0.8rem',
          }}
        >
          <span>
            Scope: cluster <b>{cluster}</b> · {scopeLabel}
          </span>
          <span>
            {rows.length} release{rows.length === 1 ? '' : 's'} · {visible.length} shown
          </span>
          {!filters.configOnly && hidden.length ? (
            <span>
              {hidden.length} config-only hidden
              {hiddenFailing ? (
                <Box component="span" sx={{ color: 'error.main' }}>
                  , {hiddenFailing} failing
                </Box>
              ) : null}{' '}
              ·{' '}
              <Button
                size="small"
                sx={{ p: 0, minWidth: 0, textTransform: 'none', verticalAlign: 'baseline' }}
                onClick={() => filterSet({ cfg: '1' })}
              >
                Show
              </Button>
            </span>
          ) : null}
          <span>
            Last load: {data.calls} API {data.calls === 1 ? 'call' : 'calls'}
            {data.perNamespace ? ', per namespace' : ''}
          </span>
        </Box>
      ) : null}

      <ReleaseDrawer row={openRow} onClose={() => set({ open: undefined })} />
    </Box>
  );
}

/**
 * Applications page: status tiles that double as filters, search, cluster / namespace / project /
 * auto-sync filters, favourites, a choice of sort order, bulk refresh and sync of the shown
 * applications, and a card or table view.
 */
import { Icon } from '@iconify/react';
import { DateLabel, Loader, SimpleTable } from '@kinvolk/headlamp-plugin/lib/CommonComponents';
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Card,
  CardActionArea,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  InputAdornment,
  LinearProgress,
  Link as MuiLink,
  MenuItem,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import { useSnackbar } from 'notistack';
import React from 'react';
import { Link as RouterLink, useHistory, useLocation } from 'react-router-dom';
import {
  AppFilter,
  appKey,
  AppSort,
  clusterOf,
  compareBy,
  countApps,
  destinationLabel,
  facet,
  filterToQuery,
  HEALTH_ORDER,
  healthOf,
  isAutoSync,
  isOperationRunning,
  matchesFilter,
  queryToFilter,
  refreshPatch,
  SORT_LABEL,
  sourceLabel,
  sourcesOf,
  syncFailed,
  syncOf,
  syncPatch,
} from '../model/app';
import { ApplicationJson, HealthStatus, SyncStatus } from '../model/types';
import { Application, ROUTES } from '../resources';
import { AppActions } from './Actions';
import {
  appURL,
  HEALTH,
  HealthBadge,
  isNotFound,
  NotInstalled,
  SYNC,
  SyncBadge,
  useAppPermission,
  useArgoClusters,
} from './common';
import { NewAppDialog } from './NewApp';

const VIEW_KEY = 'headlamp-argocd-plugin.view';
const FAVORITES_KEY = 'headlamp-argocd-plugin.favorites';
const SORT_KEY = 'headlamp-argocd-plugin.sort';
const FLEET_KEY = 'headlamp-argocd-plugin.fleet';

function readStored<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage may be unavailable; the choice then lasts for this visit only.
  }
}

/** Favourite applications, kept in this browser. */
function useFavorites(): [Set<string>, (key: string) => void] {
  const [list, setList] = React.useState<string[]>(() => readStored(FAVORITES_KEY, []));
  const toggleFav = (key: string) =>
    setList(prev => {
      const next = prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key];
      store(FAVORITES_KEY, next);
      return next;
    });
  return [React.useMemo(() => new Set(list), [list]), toggleFav];
}

function readView(): 'cards' | 'table' {
  try {
    return localStorage.getItem(VIEW_KEY) === 'table' ? 'table' : 'cards';
  } catch {
    return 'cards';
  }
}

function Tile({
  label,
  count,
  color,
  icon,
  active,
  onClick,
}: {
  label: string;
  count: number;
  color: string;
  icon: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <ButtonBase
      onClick={onClick}
      aria-pressed={active}
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        px: 1.5,
        py: 1,
        borderRadius: 1.5,
        border: 1,
        borderColor: active ? color : 'divider',
        bgcolor: active ? `${color}22` : 'background.paper',
        opacity: count === 0 && !active ? 0.55 : 1,
        minWidth: 120,
        justifyContent: 'flex-start',
      }}
    >
      <Box sx={{ color, display: 'flex' }}>
        <Icon icon={icon} width={22} />
      </Box>
      <Box sx={{ textAlign: 'left' }}>
        <Typography variant="h6" sx={{ lineHeight: 1.1 }}>
          {count}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {label}
        </Typography>
      </Box>
    </ButtonBase>
  );
}

function toggle<T>(list: T[] | undefined, v: T): T[] {
  const l = list || [];
  return l.includes(v) ? l.filter(x => x !== v) : [...l, v];
}

function FavoriteButton({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <Tooltip title={on ? 'Remove from favourites' : 'Add to favourites'}>
      <IconButton
        size="small"
        aria-label={on ? 'Remove from favourites' : 'Add to favourites'}
        aria-pressed={on}
        onClick={e => {
          e.stopPropagation();
          onToggle();
        }}
        onMouseDown={e => e.stopPropagation()}
        sx={{ color: on ? '#f4c030' : 'text.disabled' }}
      >
        <Icon icon={on ? 'mdi:star' : 'mdi:star-outline'} width={20} />
      </IconButton>
    </Tooltip>
  );
}

function AppCard({
  item,
  home,
  favorite,
  onFavorite,
}: {
  item: Application;
  /** The Headlamp cluster running this app's Argo CD, shown in the fleet view. */
  home?: string;
  favorite: boolean;
  onFavorite: () => void;
}) {
  const app = item.jsonData as ApplicationJson;
  const labels = Object.entries(app.metadata.labels || {});
  const history = useHistory();
  const health = healthOf(app);
  const op = app.status?.operationState;
  return (
    <Card
      variant="outlined"
      sx={{
        borderLeft: 4,
        borderLeftColor: HEALTH[health].color,
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <CardActionArea
        onClick={() =>
          history.push(appURL(app.metadata.name, app.metadata.namespace, item.cluster))
        }
        sx={{ p: 2, flex: 1, display: 'block' }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
          <Box sx={{ color: '#ef7b4d', display: 'flex' }}>
            <Icon icon="simple-icons:argo" width={20} />
          </Box>
          <Typography
            variant="subtitle1"
            sx={{ fontWeight: 600, flex: 1 }}
            noWrap
            title={app.metadata.name}
          >
            {app.metadata.name}
          </Typography>
          {app.spec?.project && app.spec.project !== 'default' && (
            <Chip size="small" label={app.spec.project} variant="outlined" />
          )}
          <FavoriteButton on={favorite} onToggle={onFavorite} />
        </Box>
        {home && (
          <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 0.5 }}>
            Argo CD in {home}
          </Typography>
        )}
        {labels.length > 0 && (
          <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', mb: 1 }}>
            {labels.slice(0, 3).map(([k, v]) => (
              <Chip
                key={k}
                size="small"
                variant="outlined"
                label={`${k}=${v}`}
                sx={{ height: 20, fontSize: '0.7rem', maxWidth: 200 }}
              />
            ))}
            {labels.length > 3 && (
              <Tooltip
                title={labels
                  .slice(3)
                  .map(([k, v]) => `${k}=${v}`)
                  .join(', ')}
              >
                <Chip size="small" label={`+${labels.length - 3}`} sx={{ height: 20 }} />
              </Tooltip>
            )}
          </Box>
        )}
        <Box sx={{ display: 'flex', gap: 2, mb: 1.5 }}>
          <HealthBadge status={health} message={app.status?.health?.message} />
          <SyncBadge status={syncOf(app)} />
          {op?.phase === 'Running' && <Chip size="small" color="info" label="Syncing" />}
          {app.metadata.deletionTimestamp && (
            <Chip
              size="small"
              color="error"
              icon={<Icon icon="mdi:delete-outline" />}
              label="Deleting"
            />
          )}
          {(op?.phase === 'Failed' || op?.phase === 'Error') && (
            <Chip size="small" color="error" variant="outlined" label="Sync failed" />
          )}
        </Box>
        {sourcesOf(app.spec).map((s, i) => (
          <Box
            key={i}
            sx={{ display: 'flex', alignItems: 'center', gap: 1, color: 'text.secondary' }}
          >
            <Icon icon="mdi:source-branch" width={16} />
            <Typography variant="body2" noWrap title={sourceLabel(s)}>
              {sourceLabel(s)}
            </Typography>
          </Box>
        ))}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, color: 'text.secondary' }}>
          <Icon icon="mdi:target" width={16} />
          <Typography variant="body2" noWrap>
            {destinationLabel(app.spec?.destination)}
          </Typography>
        </Box>
        {(op?.finishedAt || op?.startedAt) && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, color: 'text.secondary' }}>
            <Icon icon="mdi:history" width={16} />
            <Typography variant="body2" component="span">
              last sync <DateLabel date={op.finishedAt || op.startedAt!} format="mini" />
            </Typography>
          </Box>
        )}
      </CardActionArea>
      <Box sx={{ px: 2, pb: 1.5 }}>
        <AppActions item={item} compact />
      </Box>
    </Card>
  );
}

/** Single choice among the values in use, with counts; hidden when there is only one value. */
function FacetSelect({
  label,
  all,
  options,
  value,
  onChange,
}: {
  label: string;
  all: string;
  options: Array<{ value: string; count: number }>;
  value?: string[];
  onChange: (v: string[]) => void;
}) {
  if (options.length < 2 && !value?.length) return null;
  return (
    <TextField
      select
      size="small"
      label={label}
      value={value?.[0] ?? '__all'}
      onChange={e => onChange(e.target.value === '__all' ? [] : [e.target.value])}
      sx={{ minWidth: 170 }}
    >
      <MenuItem value="__all">{all}</MenuItem>
      {options.map(o => (
        <MenuItem key={o.value} value={o.value}>
          {o.value || '(none)'}{' '}
          <Typography component="span" color="text.secondary" sx={{ ml: 1 }}>
            {o.count}
          </Typography>
        </MenuItem>
      ))}
    </TextField>
  );
}

type BulkAction = 'refresh' | 'sync';

/**
 * Refresh or sync many applications at once, after a confirmation that lists them. Each
 * application is patched on its own, so one failure (for example no permission in a namespace)
 * does not stop the others; the result of each is shown.
 */
function BulkDialog({
  action,
  items,
  onClose,
}: {
  action: BulkAction;
  items: Application[];
  onClose: () => void;
}) {
  const { enqueueSnackbar } = useSnackbar();
  const [results, setResults] = React.useState<Record<string, string | null>>({});
  const [running, setRunning] = React.useState(false);
  const done = Object.keys(results).length;
  const failed = Object.values(results).filter(Boolean).length;
  const run = async () => {
    setRunning(true);
    for (const item of items) {
      const app = item.jsonData as ApplicationJson;
      const key = appKey(app);
      // The controller drops an operation written while another one runs, so skip those.
      if (action === 'sync' && isOperationRunning(app)) {
        setResults(r => ({ ...r, [key]: 'Skipped: an operation is running' }));
        continue;
      }
      try {
        await item.patch(
          (action === 'refresh'
            ? refreshPatch('normal')
            : syncPatch({ syncOptions: app.spec?.syncPolicy?.syncOptions })) as never
        );
        setResults(r => ({ ...r, [key]: null }));
      } catch (err) {
        setResults(r => ({ ...r, [key]: (err as Error).message || String(err) }));
      }
    }
    setRunning(false);
    enqueueSnackbar(
      `${action === 'refresh' ? 'Refresh' : 'Sync'} requested for ${
        action === 'sync' ? items.length - running_ : items.length
      } applications`,
      {
        variant: 'success',
      }
    );
  };
  const running_ = items.filter(i => isOperationRunning(i.jsonData as ApplicationJson)).length;
  return (
    <Dialog open onClose={running ? undefined : onClose} fullWidth maxWidth="sm">
      <DialogTitle>
        {action === 'refresh' ? 'Refresh' : 'Sync'} {items.length} applications
      </DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ mb: 1.5 }}>
          {action === 'refresh'
            ? 'Argo CD compares each application with Git again. Nothing is changed in the cluster.'
            : 'Each application is synced to its target revision with its own sync options. Resources are not pruned unless the application prunes automatically.'}
        </Typography>
        {action === 'sync' && running_ > 0 && (
          <Alert severity="warning" sx={{ mb: 1.5 }}>
            {running_} of them have an operation running and are skipped; sync them again once it
            finishes.
          </Alert>
        )}
        {running && <LinearProgress variant="determinate" value={(done / items.length) * 100} />}
        <Box sx={{ maxHeight: 320, overflow: 'auto', mt: 1 }}>
          {items.map(i => {
            const key = appKey(i.jsonData as ApplicationJson);
            const r = results[key];
            return (
              <Box key={key} sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 0.25 }}>
                <Box sx={{ width: 20, display: 'flex' }}>
                  {key in results ? (
                    <Icon
                      icon={r ? 'mdi:close-circle' : 'mdi:check-circle'}
                      color={r ? '#e96d76' : '#18be94'}
                    />
                  ) : null}
                </Box>
                <Typography variant="body2" sx={{ flex: 1 }}>
                  {i.metadata.name}
                </Typography>
                {r && (
                  <Typography variant="caption" color="error.main" noWrap title={r}>
                    {r}
                  </Typography>
                )}
              </Box>
            );
          })}
        </Box>
        {done === items.length && failed > 0 && (
          <Alert severity="error" sx={{ mt: 1.5 }}>
            {failed} of {items.length} failed. Your permissions may not allow it in every namespace.
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={running}>
          {done === items.length ? 'Close' : 'Cancel'}
        </Button>
        {done < items.length && (
          <Button
            variant="contained"
            color={action === 'sync' ? 'primary' : 'inherit'}
            onClick={run}
            disabled={running}
          >
            {action === 'refresh' ? 'Refresh' : 'Sync'} {items.length}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

/** One chip per destination cluster with its app count and health mix; click to filter. */
function ClusterOverview({
  apps,
  active,
  onSelect,
}: {
  apps: ApplicationJson[];
  active: string[];
  onSelect: (cluster: string) => void;
}) {
  const groups = React.useMemo(() => {
    const m = new Map<string, ApplicationJson[]>();
    for (const a of apps) m.set(clusterOf(a), [...(m.get(clusterOf(a)) || []), a]);
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [apps]);
  if (groups.length === 0) return null;
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mt: 1.5 }}>
      <Typography variant="caption" color="text.secondary" sx={{ mr: 0.5 }}>
        CLUSTERS
      </Typography>
      {groups.map(([cluster, list]) => {
        const c = countApps(list);
        return (
          <ButtonBase
            key={cluster}
            onClick={() => onSelect(cluster)}
            aria-pressed={active.includes(cluster)}
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 1,
              px: 1.25,
              py: 0.5,
              borderRadius: 4,
              border: 1,
              borderColor: active.includes(cluster) ? 'primary.main' : 'divider',
            }}
          >
            <Icon icon="mdi:server-outline" width={16} />
            <Typography variant="body2" sx={{ fontWeight: 500 }}>
              {cluster}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {list.length}
            </Typography>
            {/* Health mix as a small stacked bar. */}
            <Box
              sx={{ display: 'flex', width: 48, height: 6, borderRadius: 3, overflow: 'hidden' }}
            >
              {HEALTH_ORDER.filter(h => c.health[h] > 0).map(h => (
                <Box
                  key={h}
                  title={`${h}: ${c.health[h]}`}
                  sx={{ flex: c.health[h], bgcolor: HEALTH[h].color }}
                />
              ))}
            </Box>
          </ButtonBase>
        );
      })}
    </Box>
  );
}

export function AppList() {
  // Fleet view: the applications of every Headlamp cluster that runs Argo CD, in one list.
  const argoClusters = useArgoClusters();
  const [fleet, setFleetState] = React.useState(() => readStored(FLEET_KEY, false));
  const setFleet = (on: boolean) => {
    setFleetState(on);
    store(FLEET_KEY, on);
  };
  const fleetOn = fleet && (argoClusters?.length || 0) > 1;
  const [items, error] = Application.useList({
    ...(fleetOn ? { clusters: argoClusters! } : {}),
    refetchInterval: 15000,
  });
  const location = useLocation();
  const history = useHistory();
  // Filters live in the URL, so a filtered view can be bookmarked or shared.
  const filter = React.useMemo(() => queryToFilter(location.search), [location.search]);
  const setFilter = (next: AppFilter | ((f: AppFilter) => AppFilter)) =>
    history.replace({
      ...location,
      search: filterToQuery(typeof next === 'function' ? next(filter) : next),
    });
  const [view, setView] = React.useState<'cards' | 'table'>(readView);
  const [creating, setCreating] = React.useState(false);
  const [favorites, toggleFav] = useFavorites();
  const [sort, setSortState] = React.useState<AppSort>(() => readStored(SORT_KEY, 'urgency'));
  const setSort = (s: AppSort) => {
    setSortState(s);
    store(SORT_KEY, s);
  };
  const [bulk, setBulk] = React.useState<BulkAction | null>(null);

  const all = React.useMemo(() => items || [], [items]);
  const json = React.useMemo(() => all.map(i => i.jsonData as ApplicationJson), [all]);
  const counts = React.useMemo(() => countApps(json), [json]);
  const projects = React.useMemo(() => facet(json, a => a.spec?.project || 'default'), [json]);
  const clusters = React.useMemo(() => facet(json, clusterOf), [json]);
  const namespaces = React.useMemo(
    () => facet(json, a => a.spec?.destination?.namespace || ''),
    [json]
  );
  const failedCount = React.useMemo(() => json.filter(syncFailed).length, [json]);
  const autoSyncFacet = React.useMemo(
    () => facet(json, a => (isAutoSync(a) ? 'on' : 'off')),
    [json]
  );
  const favCount = React.useMemo(
    () => json.filter(a => favorites.has(appKey(a))).length,
    [json, favorites]
  );
  const syncingCount = React.useMemo(() => json.filter(isOperationRunning).length, [json]);
  const shown = React.useMemo(
    () =>
      all
        .filter(i => matchesFilter(i.jsonData as ApplicationJson, filter, favorites))
        .sort((a, b) =>
          compareBy(sort)(a.jsonData as ApplicationJson, b.jsonData as ApplicationJson)
        ),
    [all, filter, favorites, sort]
  );
  // Bulk actions need patch on applications; checked once, for the first shown application.
  const canBulk = useAppPermission(shown[0] || null, 'patch');

  const changeView = (v: 'cards' | 'table' | null) => {
    if (!v) return;
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      // Storage may be unavailable; the choice then lasts for this visit only.
    }
  };

  if (error && !items?.length) {
    return (
      <Box sx={{ p: 2 }}>
        <Typography variant="h4" component="h1" sx={{ mb: 2 }}>
          Applications
        </Typography>
        {isNotFound(error) ? (
          <NotInstalled route={ROUTES.apps} />
        ) : (
          <Alert severity="error">
            Could not list applications: {(error as { message?: string }).message || String(error)}
          </Alert>
        )}
      </Box>
    );
  }
  if (!items) return <Loader title="Loading applications" />;

  const filtered = filterToQuery(filter) !== '';

  return (
    <Box sx={{ p: { xs: 1, sm: 2 } }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, mb: 2 }}>
        <Typography variant="h4" component="h1" sx={{ flex: 1 }}>
          Applications
        </Typography>
        <Button
          variant="contained"
          startIcon={<Icon icon="mdi:plus" />}
          onClick={() => setCreating(true)}
        >
          New application
        </Button>
      </Box>

      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 1 }}>
        {HEALTH_ORDER.filter(
          h =>
            counts.health[h] > 0 ||
            filter.health?.includes(h) ||
            h === 'Healthy' ||
            h === 'Degraded' ||
            h === 'Progressing'
        ).map((h: HealthStatus) => (
          <Tile
            key={h}
            label={h}
            count={counts.health[h]}
            color={HEALTH[h].color}
            icon={HEALTH[h].icon}
            active={!!filter.health?.includes(h)}
            onClick={() => setFilter(f => ({ ...f, health: toggle(f.health, h) }))}
          />
        ))}
        <Box sx={{ width: 8 }} />
        {(['Synced', 'OutOfSync'] as SyncStatus[]).map(s => (
          <Tile
            key={s}
            label={SYNC[s].label}
            count={counts.sync[s]}
            color={SYNC[s].color}
            icon={SYNC[s].icon}
            active={!!filter.sync?.includes(s)}
            onClick={() => setFilter(f => ({ ...f, sync: toggle(f.sync, s) }))}
          />
        ))}
        <Box sx={{ width: 8 }} />
        <Tile
          label="Sync failed"
          count={failedCount}
          color="#e96d76"
          icon="mdi:alert-circle-outline"
          active={!!filter.state?.includes('syncFailed')}
          onClick={() => setFilter(f => ({ ...f, state: toggle(f.state, 'syncFailed') }))}
        />
        <Tile
          label="Syncing"
          count={syncingCount}
          color="#0dadea"
          icon="mdi:sync"
          active={!!filter.state?.includes('syncing')}
          onClick={() => setFilter(f => ({ ...f, state: toggle(f.state, 'syncing') }))}
        />
      </Box>
      <ClusterOverview
        apps={json}
        active={filter.cluster || []}
        onSelect={c => setFilter(f => ({ ...f, cluster: toggle(f.cluster, c) }))}
      />

      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, my: 2 }}>
        <TextField
          size="small"
          placeholder="Search name, repo, path, namespace, label…"
          value={filter.search || ''}
          onChange={e => setFilter(f => ({ ...f, search: e.target.value }))}
          sx={{ flex: 1, minWidth: 240, maxWidth: 520 }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <Icon icon="mdi:magnify" />
              </InputAdornment>
            ),
          }}
        />
        {(argoClusters?.length || 0) > 1 && (
          <FormControlLabel
            control={<Switch checked={fleet} onChange={e => setFleet(e.target.checked)} />}
            label={`All Argo CD instances (${argoClusters!.length})`}
            title="Applications of every Headlamp cluster that runs Argo CD"
          />
        )}
        <FacetSelect
          label="Cluster"
          all="All clusters"
          options={clusters}
          value={filter.cluster}
          onChange={v => setFilter(f => ({ ...f, cluster: v }))}
        />
        <FacetSelect
          label="Namespace"
          all="All namespaces"
          options={namespaces}
          value={filter.namespace}
          onChange={v => setFilter(f => ({ ...f, namespace: v }))}
        />
        <FacetSelect
          label="Project"
          all="All projects"
          options={projects}
          value={filter.project}
          onChange={v => setFilter(f => ({ ...f, project: v }))}
        />
        <FacetSelect
          label="Auto-sync"
          all="Any sync policy"
          options={autoSyncFacet}
          value={filter.autoSync}
          onChange={v => setFilter(f => ({ ...f, autoSync: v }))}
        />
        <Chip
          icon={<Icon icon={filter.favorite?.length ? 'mdi:star' : 'mdi:star-outline'} />}
          label={`Favourites (${favCount})`}
          color={filter.favorite?.length ? 'warning' : 'default'}
          variant={filter.favorite?.length ? 'filled' : 'outlined'}
          onClick={() => setFilter(f => ({ ...f, favorite: f.favorite?.length ? [] : ['yes'] }))}
          aria-pressed={!!filter.favorite?.length}
        />
        <TextField
          select
          size="small"
          label="Sort"
          value={sort}
          onChange={e => setSort(e.target.value as AppSort)}
          sx={{ minWidth: 170 }}
        >
          {(Object.keys(SORT_LABEL) as AppSort[]).map(s => (
            <MenuItem key={s} value={s}>
              {SORT_LABEL[s]}
            </MenuItem>
          ))}
        </TextField>
        {filtered && (
          <Button size="small" onClick={() => setFilter({})}>
            Clear filters
          </Button>
        )}
        <Typography variant="body2" color="text.secondary">
          {shown.length} of {counts.total}
        </Typography>
        <Box sx={{ flex: 1 }} />
        {canBulk && shown.length > 1 && (
          <>
            <Button
              size="small"
              variant="outlined"
              startIcon={<Icon icon="mdi:refresh" />}
              onClick={() => setBulk('refresh')}
            >
              Refresh {shown.length}
            </Button>
            <Button
              size="small"
              variant="outlined"
              startIcon={<Icon icon="mdi:sync" />}
              onClick={() => setBulk('sync')}
            >
              Sync {shown.length}
            </Button>
          </>
        )}
        <ToggleButtonGroup size="small" exclusive value={view} onChange={(_, v) => changeView(v)}>
          <ToggleButton value="cards" aria-label="Cards">
            <Icon icon="mdi:view-grid-outline" width={20} />
          </ToggleButton>
          <ToggleButton value="table" aria-label="Table">
            <Icon icon="mdi:view-list-outline" width={20} />
          </ToggleButton>
        </ToggleButtonGroup>
      </Box>

      {counts.total === 0 ? (
        <Box sx={{ textAlign: 'center', py: 8, color: 'text.secondary' }}>
          <Icon icon="simple-icons:argo" width={56} />
          <Typography variant="h6" sx={{ mt: 2 }}>
            No applications yet
          </Typography>
          <Typography variant="body2" sx={{ mb: 2 }}>
            Create one to deploy manifests, Helm charts or Kustomize from Git.
          </Typography>
          <Button variant="contained" onClick={() => setCreating(true)}>
            New application
          </Button>
        </Box>
      ) : view === 'cards' ? (
        <Box
          sx={{
            display: 'grid',
            gap: 2,
            gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
          }}
        >
          {shown.map(i => (
            <AppCard
              key={i.metadata.uid || i.metadata.name}
              item={i}
              home={fleetOn ? i.cluster : undefined}
              favorite={favorites.has(appKey(i.jsonData as ApplicationJson))}
              onFavorite={() => toggleFav(appKey(i.jsonData as ApplicationJson))}
            />
          ))}
        </Box>
      ) : (
        <SimpleTable
          data={shown}
          emptyMessage="No application matches the filters."
          columns={[
            {
              label: '',
              getter: (i: Application) => (
                <FavoriteButton
                  on={favorites.has(appKey(i.jsonData as ApplicationJson))}
                  onToggle={() => toggleFav(appKey(i.jsonData as ApplicationJson))}
                />
              ),
            },
            {
              label: 'Name',
              getter: (i: Application) => (
                <Box>
                  <MuiLink
                    component={RouterLink}
                    to={appURL(i.metadata.name, i.metadata.namespace, i.cluster)}
                  >
                    {i.metadata.name}
                  </MuiLink>
                  {fleetOn && (
                    <Typography variant="caption" color="text.secondary" display="block">
                      Argo CD in {i.cluster}
                    </Typography>
                  )}
                </Box>
              ),
              sort: (i: Application) => i.metadata.name,
            },
            {
              label: 'Health',
              getter: (i: Application) => (
                <HealthBadge
                  status={healthOf(i.jsonData as ApplicationJson)}
                  message={(i.jsonData as ApplicationJson).status?.health?.message}
                />
              ),
              sort: (i: Application) =>
                HEALTH_ORDER.indexOf(healthOf(i.jsonData as ApplicationJson)),
            },
            {
              label: 'Sync',
              getter: (i: Application) => (
                <SyncBadge status={syncOf(i.jsonData as ApplicationJson)} />
              ),
              sort: (i: Application) => syncOf(i.jsonData as ApplicationJson),
            },
            {
              label: 'Project',
              getter: (i: Application) =>
                (i.jsonData as ApplicationJson).spec?.project || 'default',
            },
            {
              label: 'Source',
              getter: (i: Application) =>
                sourcesOf((i.jsonData as ApplicationJson).spec)
                  .map(sourceLabel)
                  .join(', '),
            },
            {
              label: 'Destination',
              getter: (i: Application) =>
                destinationLabel((i.jsonData as ApplicationJson).spec?.destination),
            },
            {
              label: 'Last sync',
              getter: (i: Application) => {
                const op = (i.jsonData as ApplicationJson).status?.operationState;
                return op?.finishedAt || op?.startedAt ? (
                  <DateLabel date={op.finishedAt || op.startedAt!} format="mini" />
                ) : (
                  '-'
                );
              },
            },
            { label: '', getter: (i: Application) => <AppActions item={i} compact /> },
          ]}
        />
      )}
      {creating && <NewAppDialog onClose={() => setCreating(false)} />}
      {bulk && <BulkDialog action={bulk} items={shown} onClose={() => setBulk(null)} />}
    </Box>
  );
}

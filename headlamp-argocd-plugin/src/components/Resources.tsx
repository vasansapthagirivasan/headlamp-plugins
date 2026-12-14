/**
 * Resources page: every resource that every application tracks, in one searchable table with
 * kind, namespace, cluster and sync filters, like Argo CD's resource list. Built from the
 * Application objects only; links open each object in the Headlamp cluster it lives in.
 * Pods are children of the tracked workloads, not tracked themselves, so "Show pods" loads them
 * from each application's destination cluster.
 */
import { Icon } from '@iconify/react';
import { K8s, Utils } from '@kinvolk/headlamp-plugin/lib';
import { Loader, SimpleTable } from '@kinvolk/headlamp-plugin/lib/CommonComponents';
import {
  Alert,
  Box,
  Button,
  FormControlLabel,
  InputAdornment,
  Link as MuiLink,
  MenuItem,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { destinationCluster, KnownCluster } from '../model/destination';
import {
  matchesResource,
  podResourceRows,
  ResourceFilter,
  ResourceRow,
  resourceRows,
} from '../model/resources';
import { buildTree } from '../model/tree';
import { ApplicationJson } from '../model/types';
import { ROUTES } from '../resources';
import {
  appLink,
  HealthBadge,
  isNotFound,
  KindChip,
  NotInstalled,
  resourceURL,
  SyncBadge,
  useApplications,
  useLiveObjects,
} from './common';

const PODS_KEY = 'headlamp-argocd-plugin.resources.pods';

/** Kinds whose pods the live tree can find. */
const POD_PARENTS = new Set([
  'Deployment',
  'StatefulSet',
  'DaemonSet',
  'ReplicaSet',
  'Job',
  'CronJob',
  'Pod',
  'Rollout',
]);

const podNamespaces = (app: ApplicationJson) =>
  (app.status?.resources || [])
    .filter(r => r.namespace && POD_PARENTS.has(r.kind || ''))
    .map(r => r.namespace!);

/**
 * Loads the live objects of one cluster once, for every application deploying there (one list
 * per kind and namespace, however many applications share it), and reports their pods.
 */
function ClusterPods({
  cluster,
  apps,
  onRows,
}: {
  cluster: string;
  apps: ApplicationJson[];
  onRows: (cluster: string, rows: ResourceRow[] | null) => void;
}) {
  const nsKey = [...new Set(apps.flatMap(podNamespaces))].sort().join(',');
  const namespaces = React.useMemo(() => (nsKey ? nsKey.split(',') : []), [nsKey]);
  const { loaders, live } = useLiveObjects(namespaces, cluster);
  React.useEffect(() => {
    if (!namespaces.length) onRows(cluster, []);
    else
      onRows(
        cluster,
        live ? apps.flatMap(app => podResourceRows(app, buildTree(app, live))) : null
      );
  }, [cluster, apps, live, namespaces.length, onRows]);
  return <>{loaders}</>;
}

function Select({
  label,
  value,
  values,
  onChange,
}: {
  label: string;
  value?: string;
  values: string[];
  onChange: (v: string) => void;
}) {
  if (values.length < 2 && !value) return null;
  return (
    <TextField
      select
      size="small"
      label={label}
      value={value || ''}
      onChange={e => onChange(e.target.value)}
      sx={{ minWidth: 160 }}
    >
      <MenuItem value="">All</MenuItem>
      {values.map(v => (
        <MenuItem key={v} value={v}>
          {v || '(cluster-scoped)'}
        </MenuItem>
      ))}
    </TextField>
  );
}

const distinct = (rows: ResourceRow[], key: (r: ResourceRow) => string) =>
  [...new Set(rows.map(key))].sort();

export function ResourceList() {
  const { items, apps, error } = useApplications();
  const clustersConf = K8s.useClustersConf();
  const [filter, setFilter] = React.useState<ResourceFilter>({});
  const [showPods, setShowPods] = React.useState(() => {
    try {
      return localStorage.getItem(PODS_KEY) === '1';
    } catch {
      return false;
    }
  });
  const togglePods = (on: boolean) => {
    setShowPods(on);
    try {
      localStorage.setItem(PODS_KEY, on ? '1' : '0');
    } catch {
      // Not remembered; still works for this page.
    }
  };
  const [podsByCluster, setPodsByCluster] = React.useState<Record<string, ResourceRow[] | null>>(
    {}
  );
  const onPods = React.useCallback((cluster: string, list: ResourceRow[] | null) => {
    setPodsByCluster(prev => (prev[cluster] === list ? prev : { ...prev, [cluster]: list }));
  }, []);
  const tracked = React.useMemo(() => resourceRows((apps || []) as ApplicationJson[]), [apps]);
  const known = React.useMemo<KnownCluster[]>(
    () =>
      Object.values(clustersConf || {}).map(c => ({
        name: c.name,
        server: typeof c.server === 'string' ? c.server : undefined,
      })),
    [clustersConf]
  );
  const viewed = Utils.getCluster() || '';
  const set = (p: ResourceFilter) => setFilter(f => ({ ...f, ...p }));
  // Applications by the Headlamp cluster they deploy to; others' pods cannot be read.
  const podSources = React.useMemo(() => {
    const by = new Map<string, ApplicationJson[]>();
    if (showPods)
      for (const app of (apps || []) as ApplicationJson[]) {
        const cluster = destinationCluster(app.spec?.destination, viewed, known).cluster;
        if (cluster) by.set(cluster, [...(by.get(cluster) || []), app]);
      }
    return [...by.entries()].map(([cluster, list]) => ({ cluster, apps: list }));
  }, [showPods, apps, viewed, known]);
  const pods = React.useMemo(
    () => podSources.flatMap(({ cluster }) => podsByCluster[cluster] || []),
    [podSources, podsByCluster]
  );
  const podsLoading = podSources.some(({ cluster }) => !podsByCluster[cluster]);
  const rows = React.useMemo(() => [...tracked, ...pods], [tracked, pods]);
  const shown = React.useMemo(() => rows.filter(r => matchesResource(r, filter)), [rows, filter]);

  if (error && !items?.length)
    return (
      <Box sx={{ p: 2 }}>
        {isNotFound(error) ? (
          <NotInstalled route={ROUTES.resources} />
        ) : (
          <Alert severity="error">
            Could not list applications: {(error as { message?: string }).message || String(error)}
          </Alert>
        )}
      </Box>
    );
  if (!items) return <Loader title="Loading resources" />;

  const outOfSync = rows.filter(r => r.sync === 'OutOfSync').length;
  const prune = rows.filter(r => r.requiresPruning).length;
  const unhealthy = rows.filter(r => r.health && r.health !== 'Healthy').length;
  const askedForPods = !showPods && /\bpods?\b/i.test(filter.search || '');

  return (
    <Box sx={{ p: { xs: 1, sm: 2 } }}>
      {podSources.map(({ cluster, apps: list }) => (
        <ClusterPods key={cluster} cluster={cluster} apps={list} onRows={onPods} />
      ))}
      <Typography variant="h4" component="h1" sx={{ mb: 1 }}>
        Resources
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        {tracked.length} resources managed by {items.length} applications
        {showPods && ` · ${podsLoading ? 'loading pods…' : `${pods.length} pods`}`} · {outOfSync}{' '}
        out of sync · {prune} to prune
      </Typography>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, mb: 2 }}>
        <TextField
          size="small"
          placeholder="Search name, kind, namespace, application…"
          value={filter.search || ''}
          onChange={e => set({ search: e.target.value })}
          sx={{ flex: 1, minWidth: 240, maxWidth: 480 }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <Icon icon="mdi:magnify" />
              </InputAdornment>
            ),
          }}
        />
        <Select
          label="Kind"
          value={filter.kind}
          values={distinct(rows, r => r.kind)}
          onChange={v => set({ kind: v })}
        />
        <Select
          label="Namespace"
          value={filter.namespace}
          values={distinct(rows, r => r.namespace)}
          onChange={v => set({ namespace: v })}
        />
        <Select
          label="Cluster"
          value={filter.cluster}
          values={distinct(rows, r => r.cluster)}
          onChange={v => set({ cluster: v })}
        />
        <TextField
          select
          size="small"
          label="State"
          value={filter.sync || ''}
          onChange={e => set({ sync: e.target.value })}
          sx={{ minWidth: 160 }}
        >
          <MenuItem value="">All</MenuItem>
          <MenuItem value="OutOfSync">Out of sync ({outOfSync})</MenuItem>
          <MenuItem value="Prune">To prune ({prune})</MenuItem>
          {showPods && <MenuItem value="Unhealthy">Unhealthy pods ({unhealthy})</MenuItem>}
        </TextField>
        <FormControlLabel
          control={<Switch checked={showPods} onChange={e => togglePods(e.target.checked)} />}
          label="Show pods"
          title="Pods are not tracked by Argo CD; this reads them live from each destination cluster"
        />
        {Object.values(filter).some(Boolean) && (
          <Button size="small" onClick={() => setFilter({})}>
            Clear filters
          </Button>
        )}
        <Typography variant="body2" color="text.secondary">
          {shown.length} shown
        </Typography>
      </Box>
      {askedForPods && (
        <Alert
          severity="info"
          sx={{ mb: 2 }}
          action={
            <Button color="inherit" size="small" onClick={() => togglePods(true)}>
              Show pods
            </Button>
          }
        >
          Argo CD tracks workloads (Deployments, StatefulSets, …), not their pods, so pods are not
          listed by default. Show pods to read them live from each application's cluster.
        </Alert>
      )}
      <SimpleTable
        data={shown}
        emptyMessage="No resource matches the filters."
        columns={[
          {
            label: 'Kind',
            getter: (r: ResourceRow) => <KindChip kind={r.kind} />,
            sort: (r: ResourceRow) => r.kind,
          },
          {
            label: 'Name',
            getter: (r: ResourceRow) => {
              // Open the object in the Headlamp cluster the application deploys to, when known.
              const target = destinationCluster(r.app.spec?.destination, viewed, known).cluster;
              const url = target
                ? resourceURL(r.kind, r.name, r.namespace || undefined, target)
                : undefined;
              return (
                <Box>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                    {url ? (
                      <MuiLink component={RouterLink} to={url}>
                        {r.name}
                      </MuiLink>
                    ) : (
                      r.name
                    )}
                    {r.requiresPruning && (
                      <Box
                        component="span"
                        title="Requires pruning"
                        sx={{ color: '#e96d76', display: 'inline-flex' }}
                      >
                        <Icon icon="mdi:delete-outline" />
                      </Box>
                    )}
                  </Box>
                  {r.owner && (
                    <Typography variant="caption" color="text.secondary" display="block">
                      of {r.owner}
                    </Typography>
                  )}
                </Box>
              );
            },
            sort: (r: ResourceRow) => r.name,
          },
          {
            label: 'Namespace',
            getter: (r: ResourceRow) => r.namespace || '-',
            sort: (r: ResourceRow) => r.namespace,
          },
          {
            label: 'Cluster',
            getter: (r: ResourceRow) => r.cluster,
            sort: (r: ResourceRow) => r.cluster,
          },
          {
            label: 'Application',
            getter: (r: ResourceRow) => (
              <MuiLink component={RouterLink} to={appLink(r.app)}>
                {r.app.metadata.name}
              </MuiLink>
            ),
            sort: (r: ResourceRow) => r.app.metadata.name,
          },
          {
            label: 'Sync',
            getter: (r: ResourceRow) => (r.sync ? <SyncBadge status={r.sync} /> : '-'),
            sort: (r: ResourceRow) => r.sync || '',
          },
          // Argo CD 3.x keeps no per-resource health in the Application; without pods the
          // column would be empty.
          ...(!rows.some(r => r.health)
            ? []
            : [
                {
                  label: 'Health',
                  getter: (r: ResourceRow) =>
                    r.health ? (
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                        <HealthBadge status={r.health} />
                        {r.detail && r.detail !== 'Running' && (
                          <Typography variant="caption" color="text.secondary">
                            {r.detail}
                          </Typography>
                        )}
                      </Box>
                    ) : (
                      '-'
                    ),
                  sort: (r: ResourceRow) => r.health || '',
                },
              ]),
        ]}
      />
    </Box>
  );
}

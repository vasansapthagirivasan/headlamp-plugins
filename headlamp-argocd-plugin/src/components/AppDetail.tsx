/**
 * Application page: status header with actions, a summary of source / destination / last sync,
 * the running or failed operation, and tabs for the resource tree, the resource list, the sync
 * history, events and the manifest.
 */
import { Icon } from '@iconify/react';
import { K8s, Router, Utils } from '@kinvolk/headlamp-plugin/lib';
import {
  DateLabel,
  EditButton,
  Loader,
  ObjectEventList,
  SectionBox,
  SimpleTable,
} from '@kinvolk/headlamp-plugin/lib/CommonComponents';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Chip,
  LinearProgress,
  Link as MuiLink,
  Paper,
  Tab,
  Tabs,
  Tooltip,
  Typography,
} from '@mui/material';
import yaml from 'js-yaml';
import { useSnackbar } from 'notistack';
import React from 'react';
import { Link as RouterLink, useHistory, useLocation, useParams } from 'react-router-dom';
import {
  commitURL,
  destinationLabel,
  historyRevision,
  isAutoSync,
  isOperationRunning,
  owningAppSet,
  retryPatch,
  shortRepo,
  shortRevision,
  sourceLabel,
  sourcesOf,
} from '../model/app';
import { destinationCluster, KnownCluster } from '../model/destination';
import { trackingApp } from '../model/tracking';
import { buildTree, Tree, TreeNode } from '../model/tree';
import { ApplicationJson, HistoryEntry, SyncResultResource } from '../model/types';
import { age } from '../model/units';
import { Application, ROUTES } from '../resources';
import { AppActions, RollbackDialog } from './Actions';
import {
  appURL,
  HealthBadge,
  isNotFound,
  KindChip,
  Mono,
  NotInstalled,
  ResourceLink,
  SyncBadge,
  SyncWindowNote,
  TargetClusterContext,
  useApplications,
  useAppPermission,
  useLiveObjects,
  useSyncWindows,
} from './common';
import { PodsTab } from './Pods';
import { ResourceTree } from './ResourceTree';

const TABS = ['tree', 'pods', 'resources', 'history', 'events', 'manifest'] as const;
type TabId = (typeof TABS)[number];

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ textTransform: 'uppercase', letterSpacing: 0.5 }}
      >
        {label}
      </Typography>
      <Box sx={{ mt: 0.25, wordBreak: 'break-word' }}>{children}</Box>
    </Box>
  );
}

function RevisionLink({ repoURL, revision }: { repoURL?: string; revision?: string }) {
  const url = commitURL(repoURL, revision);
  const text = <Mono>{shortRevision(revision)}</Mono>;
  return url ? (
    <MuiLink href={url} target="_blank" rel="noopener noreferrer">
      {text}
    </MuiLink>
  ) : (
    text
  );
}

function RepoLink({ url }: { url?: string }) {
  const https = url?.replace(/^git@([^:]+):/, 'https://$1/').replace(/\.git$/, '');
  return https && /^https:\/\//.test(https) ? (
    <MuiLink href={https} target="_blank" rel="noopener noreferrer">
      {shortRepo(url)}
    </MuiLink>
  ) : (
    <span>{shortRepo(url)}</span>
  );
}

function Summary({ app, parent }: { app: ApplicationJson; parent?: Application }) {
  const sources = sourcesOf(app.spec);
  const op = app.status?.operationState;
  const owner = owningAppSet(app);
  const automated = app.spec?.syncPolicy?.automated;
  const images = app.status?.summary?.images || [];
  const urls = app.status?.summary?.externalURLs || [];
  return (
    <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr', lg: 'repeat(4, 1fr)' },
          gap: 2,
        }}
      >
        <Fact label={sources.length > 1 ? `Sources (${sources.length})` : 'Source'}>
          {sources.map((s, i) => (
            <Box key={i}>
              <RepoLink url={s.repoURL} />
              <Typography variant="body2" color="text.secondary">
                {s.chart ? `chart ${s.chart}` : s.path || (s.ref ? `ref: ${s.ref}` : '.')} @{' '}
                {s.targetRevision || 'HEAD'}
              </Typography>
            </Box>
          ))}
        </Fact>
        <Fact label="Destination">
          <Typography variant="body2">{destinationLabel(app.spec?.destination)}</Typography>
        </Fact>
        <Fact label="Project">
          <MuiLink
            component={RouterLink}
            to={Router.createRouteURL(ROUTES.project, {
              namespace: app.metadata.namespace || 'argocd',
              name: app.spec?.project || 'default',
            })}
          >
            {app.spec?.project || 'default'}
          </MuiLink>
          {owner && (
            <Typography variant="body2" color="text.secondary">
              from ApplicationSet{' '}
              <MuiLink
                component={RouterLink}
                to={Router.createRouteURL(ROUTES.appSet, {
                  namespace: app.metadata.namespace || 'argocd',
                  name: owner,
                })}
              >
                {owner}
              </MuiLink>
            </Typography>
          )}
          {parent && (
            <Typography variant="body2" color="text.secondary">
              part of{' '}
              <MuiLink
                component={RouterLink}
                to={appURL(parent.metadata.name, parent.metadata.namespace, parent.cluster)}
              >
                {parent.metadata.name}
              </MuiLink>
            </Typography>
          )}
        </Fact>
        <Fact label="Sync policy">
          <Typography variant="body2">
            {automated
              ? ['Automated', automated.prune && 'prune', automated.selfHeal && 'self-heal']
                  .filter(Boolean)
                  .join(' · ')
              : 'Manual'}
          </Typography>
          {app.spec?.syncPolicy?.retry && (
            <Typography variant="body2" color="text.secondary">
              {retryText(app.spec.syncPolicy.retry)}
            </Typography>
          )}
          {(app.spec?.syncPolicy?.syncOptions || []).length > 0 && (
            <Typography variant="body2" color="text.secondary">
              {(app.spec?.syncPolicy?.syncOptions || []).join(', ')}
            </Typography>
          )}
        </Fact>
        <Fact label="Synced to">
          {sources.length > 1 ? (
            (app.status?.sync?.revisions || []).map((r, i) => (
              <Box key={i}>
                <RevisionLink repoURL={sources[i]?.repoURL} revision={r} />
              </Box>
            ))
          ) : (
            <RevisionLink repoURL={sources[0]?.repoURL} revision={app.status?.sync?.revision} />
          )}
        </Fact>
        <Fact label="Last sync">
          {op?.finishedAt || op?.startedAt ? (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <OperationChip phase={op.phase} />
              <DateLabel date={op.finishedAt || op.startedAt!} format="mini" />
            </Box>
          ) : (
            '-'
          )}
          {op?.operation && (
            <Typography variant="body2" color="text.secondary">
              by {appInitiator(app)}
            </Typography>
          )}
        </Fact>
        <Fact label="Reconciled">
          {app.status?.reconciledAt ? (
            <DateLabel date={app.status.reconciledAt} format="mini" />
          ) : (
            '-'
          )}
        </Fact>
        {(images.length > 0 || urls.length > 0) && (
          <Fact label={urls.length > 0 ? 'Links & images' : 'Images'}>
            {urls.map(u => (
              <Box key={u}>
                <MuiLink href={u} target="_blank" rel="noopener noreferrer">
                  {u}
                </MuiLink>
              </Box>
            ))}
            {images.slice(0, 4).map(i => (
              <Box key={i}>
                <Mono>{i}</Mono>
              </Box>
            ))}
            {images.length > 4 && (
              <Typography variant="caption" color="text.secondary">
                +{images.length - 4} more
              </Typography>
            )}
          </Fact>
        )}
      </Box>
    </Paper>
  );
}

function retryText(retry: object): string {
  const r = retry as { limit?: number; backoff?: { duration?: string; maxDuration?: string } };
  const parts = [`retry ${r.limit === undefined ? '' : `×${r.limit}`}`.trim()];
  if (r.backoff?.duration) parts.push(`backoff ${r.backoff.duration}`);
  if (r.backoff?.maxDuration) parts.push(`max ${r.backoff.maxDuration}`);
  return parts.join(' · ');
}

function appInitiator(app: ApplicationJson): string {
  const op = app.status?.operationState as
    | { operation?: { initiatedBy?: { username?: string; automated?: boolean } } }
    | undefined;
  const by = op?.operation?.initiatedBy;
  return by?.automated ? 'automated sync' : by?.username || 'unknown';
}

function OperationChip({ phase }: { phase?: string }) {
  const color =
    phase === 'Succeeded'
      ? 'success'
      : phase === 'Running' || phase === 'Terminating'
      ? 'info'
      : 'error';
  return <Chip size="small" color={color} variant="outlined" label={phase || 'Unknown'} />;
}

function OperationBanner({ item }: { item: Application }) {
  const app = item.jsonData as ApplicationJson;
  const canPatch = useAppPermission(item, 'patch');
  const { enqueueSnackbar } = useSnackbar();
  const op = app.status?.operationState;
  if (!op) return null;
  const failed = (op.syncResult?.resources || []).filter(
    r => r.status && !['Synced', 'Pruned', 'PruneSkipped'].includes(r.status)
  );
  const retryCount = (op as { retryCount?: number }).retryCount;
  if (op.phase === 'Running' || op.phase === 'Terminating') {
    const total = op.syncResult?.resources?.length || 0;
    return (
      <Alert severity="info" sx={{ mb: 2 }} icon={<Icon icon="mdi:sync" />}>
        <AlertTitle>
          {op.phase === 'Terminating' ? 'Terminating sync' : 'Sync in progress'}
          {retryCount ? ` (retry ${retryCount})` : ''}
        </AlertTitle>
        {op.message}
        {total > 0 && ` · ${total} resources processed`}
        <LinearProgress sx={{ mt: 1 }} />
      </Alert>
    );
  }
  if (op.phase === 'Failed' || op.phase === 'Error') {
    const patch = retryPatch(app);
    const retry = async () => {
      try {
        await item.patch(patch!);
        enqueueSnackbar(`Retrying the sync of ${app.metadata.name}`, { variant: 'success' });
      } catch (err) {
        enqueueSnackbar((err as Error).message || String(err), { variant: 'error' });
      }
    };
    return (
      <Alert
        severity="error"
        sx={{ mb: 2 }}
        action={
          patch && canPatch ? (
            <Button
              color="inherit"
              size="small"
              startIcon={<Icon icon="mdi:refresh" />}
              onClick={retry}
            >
              Retry
            </Button>
          ) : undefined
        }
      >
        <AlertTitle>
          Last sync {op.phase.toLowerCase()}
          {op.finishedAt ? ` · ${age(op.finishedAt)} ago` : ''}
          {retryCount ? ` after ${retryCount} retries` : ''}
        </AlertTitle>
        {op.message}
        {failed.slice(0, 8).map(r => (
          <Box key={`${r.kind}/${r.namespace}/${r.name}`} sx={{ mt: 0.5 }}>
            <strong>
              {r.kind} {r.namespace ? `${r.namespace}/` : ''}
              {r.name}
            </strong>
            : {r.message || r.status}
          </Box>
        ))}
        {failed.length > 8 && (
          <Box sx={{ mt: 0.5 }}>…and {failed.length - 8} more (see History)</Box>
        )}
      </Alert>
    );
  }
  return null;
}

function Conditions({ app }: { app: ApplicationJson }) {
  const conditions = app.status?.conditions || [];
  return (
    <>
      {conditions.map(c => (
        <Alert
          key={c.type + c.message}
          severity={/Error/.test(c.type) ? 'error' : /Warning/.test(c.type) ? 'warning' : 'info'}
          sx={{ mb: 2 }}
        >
          <strong>{c.type}</strong>: {c.message}
        </Alert>
      ))}
    </>
  );
}

function ResourcesTab({ tree, local }: { tree: Tree; local: boolean }) {
  const rows = tree.nodes.get(tree.root)!.children.map(id => tree.nodes.get(id)!);
  return (
    <SimpleTable
      data={rows}
      emptyMessage="Argo CD reports no resources for this application yet."
      columns={[
        {
          label: 'Kind',
          getter: (r: TreeNode) => <KindChip kind={r.kind} />,
          sort: (r: TreeNode) => r.kind,
        },
        {
          label: 'Name',
          getter: (r: TreeNode) =>
            local ? <ResourceLink kind={r.kind} name={r.name} namespace={r.namespace} /> : r.name,
          sort: (r: TreeNode) => r.name,
        },
        {
          label: 'Namespace',
          getter: (r: TreeNode) => r.namespace || '-',
          sort: (r: TreeNode) => r.namespace || '',
        },
        {
          label: 'Sync',
          getter: (r: TreeNode) => (
            <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
              <SyncBadge status={r.sync} />
              {r.requiresPruning && (
                <Chip size="small" color="error" variant="outlined" label="prune" />
              )}
            </Box>
          ),
          sort: (r: TreeNode) => r.sync || '',
        },
        {
          label: 'Health',
          getter: (r: TreeNode) =>
            r.health ? <HealthBadge status={r.health} message={r.healthMessage} /> : '-',
          sort: (r: TreeNode) => r.health || '',
        },
        {
          label: 'Status',
          getter: (r: TreeNode) => (
            <Typography variant="body2" color="text.secondary">
              {[...r.info, r.healthMessage].filter(Boolean).join(' · ')}
            </Typography>
          ),
        },
      ]}
    />
  );
}

/** Result of the last sync per resource, as the Argo CD UI's "Sync status" panel shows it. */
function LastSyncResult({ app }: { app: ApplicationJson }) {
  const op = app.status?.operationState;
  const results = op?.syncResult?.resources || [];
  if (!op || results.length === 0) return null;
  return (
    <SectionBox
      title={`Last sync: ${op.phase || 'Unknown'}${
        op.finishedAt ? ` · ${age(op.finishedAt)} ago` : ''
      }`}
    >
      {op.message && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          {op.message}
        </Typography>
      )}
      <SimpleTable
        data={results}
        columns={[
          { label: 'Kind', getter: (r: SyncResultResource) => <KindChip kind={r.kind || '?'} /> },
          {
            label: 'Name',
            getter: (r: SyncResultResource) => `${r.namespace ? `${r.namespace}/` : ''}${r.name}`,
          },
          {
            label: 'Result',
            getter: (r: SyncResultResource) => (
              <Chip
                size="small"
                variant="outlined"
                color={
                  r.status === 'Synced' || r.status === 'Pruned'
                    ? 'success'
                    : r.status === 'PruneSkipped'
                    ? 'default'
                    : 'error'
                }
                label={r.status || '-'}
              />
            ),
          },
          {
            label: 'Phase',
            getter: (r: SyncResultResource) =>
              [r.syncPhase, r.hookPhase].filter(Boolean).join(' / ') || '-',
          },
          {
            label: 'Message',
            getter: (r: SyncResultResource) => (
              <Typography variant="body2" color="text.secondary">
                {r.message || ''}
              </Typography>
            ),
          },
        ]}
      />
    </SectionBox>
  );
}

function HistoryTab({ item }: { item: Application }) {
  const app = item.jsonData as ApplicationJson;
  const [rollback, setRollback] = React.useState<HistoryEntry | null>(null);
  const canPatch = useAppPermission(item, 'patch');
  const history = [...(app.status?.history || [])].reverse();
  const auto = isAutoSync(app);
  const current = app.status?.sync?.revision;
  return (
    <>
      <LastSyncResult app={app} />
      <SectionBox title={`Deployments (${history.length})`}>
        <SimpleTable
          data={history}
          emptyMessage="No syncs yet."
          columns={[
            { label: 'ID', getter: (h: HistoryEntry) => h.id },
            {
              label: 'Revision',
              getter: (h: HistoryEntry) => {
                const src = h.source || h.sources?.[0];
                return (
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <RevisionLink
                      repoURL={src?.repoURL}
                      revision={h.revision || h.revisions?.[0]}
                    />
                    {h.revision && h.revision === current && h === history[0] && (
                      <Chip size="small" color="primary" variant="outlined" label="current" />
                    )}
                  </Box>
                );
              },
            },
            {
              label: 'Source',
              getter: (h: HistoryEntry) =>
                (h.sources || (h.source ? [h.source] : [])).map(sourceLabel).join(', ') || '-',
            },
            {
              label: 'Deployed',
              getter: (h: HistoryEntry) => (h.deployedAt ? <DateLabel date={h.deployedAt} /> : '-'),
            },
            {
              label: 'Duration',
              getter: (h: HistoryEntry) =>
                h.deployStartedAt && h.deployedAt
                  ? `${Math.max(
                      0,
                      Math.round((Date.parse(h.deployedAt) - Date.parse(h.deployStartedAt)) / 1000)
                    )}s`
                  : '-',
            },
            {
              label: 'Initiated by',
              getter: (h: HistoryEntry) =>
                h.initiatedBy?.automated ? 'automated' : h.initiatedBy?.username || '-',
            },
            {
              label: '',
              getter: (h: HistoryEntry) => {
                if (!canPatch) return null;
                const rev = historyRevision(h);
                const reason = auto
                  ? 'Turn off automated sync first, or Argo CD returns to the target revision right away.'
                  : isOperationRunning(app)
                  ? 'An operation is running; wait for it to finish.'
                  : h === history[0]
                  ? 'This is the latest deployment.'
                  : '';
                return (
                  <Tooltip title={reason || `Roll back to ${shortRevision(rev)}`}>
                    <span>
                      <Button
                        size="small"
                        startIcon={<Icon icon="mdi:undo-variant" />}
                        disabled={!!reason || !rev}
                        onClick={() => setRollback(h)}
                      >
                        Roll back
                      </Button>
                    </span>
                  </Tooltip>
                );
              },
            },
          ]}
        />
      </SectionBox>
      {rollback && (
        <RollbackDialog item={item} entry={rollback} onClose={() => setRollback(null)} />
      )}
    </>
  );
}

function ManifestTab({ item }: { item: Application }) {
  const json = item.jsonData as ApplicationJson;
  const text = React.useMemo(() => {
    const rest: Record<string, unknown> = { ...json };
    delete rest.status;
    const meta = { ...json.metadata } as Record<string, unknown>;
    delete meta.managedFields;
    delete meta.resourceVersion;
    delete meta.generation;
    delete meta.uid;
    return yaml.dump({ ...rest, metadata: meta }, { noRefs: true, lineWidth: 120 });
  }, [json]);
  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, mb: 1 }}>
        <Button
          size="small"
          startIcon={<Icon icon="mdi:content-copy" />}
          onClick={() => navigator.clipboard?.writeText(text)}
        >
          Copy
        </Button>
        <EditButton item={item} />
      </Box>
      <Box
        component="pre"
        sx={{
          m: 0,
          p: 2,
          borderRadius: 1,
          overflow: 'auto',
          maxHeight: '65vh',
          fontSize: '0.8rem',
          bgcolor: theme =>
            theme.palette.mode === 'dark' ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.04)',
        }}
      >
        {text}
      </Box>
    </Box>
  );
}

const remoteNote = (wanted: string) =>
  `This application deploys to "${wanted}", which matches no cluster in Headlamp (by name or API server URL), so the tree shows the objects Argo CD tracks but not their live state or pods. Add that cluster to Headlamp under the same name to inspect them here.`;

export function AppDetail() {
  const { namespace, name } = useParams<{ namespace: string; name: string }>();
  const location = useLocation();
  const history = useHistory();
  // Read through the namespace list: list watches are reliable where single-object watches are
  // not, and every other page already shares this list.
  const { items, error } = useApplications(namespace);
  const item = React.useMemo(
    () => (items || []).find(i => i.metadata.name === name) || null,
    [items, name]
  );
  const app = item ? (item.jsonData as ApplicationJson) : null;
  const tabFromHash = location.hash.replace('#', '') as TabId;
  const tab: TabId = TABS.includes(tabFromHash) ? tabFromHash : 'tree';
  const selectTab = (t: TabId) => history.replace({ ...location, hash: `#${t}` });

  // Live objects come from the destination cluster when Headlamp knows it, which may not be the
  // cluster the Application itself lives on.
  const clustersConf = K8s.useClustersConf();
  const known = React.useMemo<KnownCluster[]>(
    () =>
      Object.values(clustersConf || {}).map(c => ({
        name: c.name,
        server: typeof c.server === 'string' ? c.server : undefined,
      })),
    [clustersConf]
  );
  const viewed = Utils.getCluster() || '';
  const target = destinationCluster(app?.spec?.destination, item?.cluster || viewed, known);
  const local = !!target.cluster;
  const targetCluster = target.cluster || '';
  const remote = remoteNote(target.wanted);
  const nsKey = (app?.status?.resources || [])
    .map(r => r.namespace)
    .filter(Boolean)
    .sort()
    .join(',');
  const namespaces = React.useMemo(
    () => (local && nsKey ? [...new Set(nsKey.split(','))] : []),
    [local, nsKey]
  );
  const { loaders, live } = useLiveObjects(namespaces, targetCluster);
  const windows = useSyncWindows(item);
  const tree = React.useMemo(() => {
    if (!app) return null;
    const t = buildTree(app, local ? live : null);
    // App of apps: child Applications get their own health and sync, which Argo CD 3.x does
    // not keep in the parent's resource list.
    for (const n of t.nodes.values()) {
      if (n.kind !== 'Application' || n.id === t.root) continue;
      const child = (items || []).find(
        i => i.metadata.name === n.name && (i.metadata.namespace || '') === (n.namespace || '')
      )?.jsonData as ApplicationJson | undefined;
      if (!child) continue;
      n.health = child.status?.health?.status || n.health;
      n.healthMessage = child.status?.health?.message || n.healthMessage;
      n.sync = child.status?.sync?.status || n.sync;
    }
    return t;
  }, [app, live, local, items]);
  // The app of apps that deployed this one, when it is in the same list.
  const parentName = app ? trackingApp(app.metadata) : undefined;
  const parent =
    parentName && parentName !== app?.metadata.name
      ? (items || []).find(i => i.metadata.name === parentName)
      : undefined;

  if (error && !items?.length) {
    return (
      <SectionBox title={name}>
        {isNotFound(error) ? (
          <NotInstalled route={ROUTES.apps} />
        ) : (
          <Alert severity="error">
            Could not load the application:{' '}
            {(error as { message?: string }).message || String(error)}
          </Alert>
        )}
      </SectionBox>
    );
  }
  if (!items) return <Loader title="Loading application" />;
  if (!item || !app || !tree) {
    return (
      <Box sx={{ p: 2 }}>
        <Alert
          severity="warning"
          action={
            <Button color="inherit" component={RouterLink} to={Router.createRouteURL(ROUTES.apps)}>
              All applications
            </Button>
          }
        >
          Application {namespace}/{name} was not found. It may have been deleted.
        </Alert>
      </Box>
    );
  }
  const tracked = tree.nodes.get(tree.root)!.children.map(id => tree.nodes.get(id)!);
  const outOfSync = tracked.filter(r => r.sync === 'OutOfSync').length;
  const unhealthy = tracked.filter(r => r.health && r.health !== 'Healthy').length;
  const podCount = [...tree.nodes.values()].filter(n => n.kind === 'Pod').length;
  const loading = local && namespaces.length > 0 && !live;

  return (
    <Box sx={{ p: { xs: 1, sm: 2 } }}>
      {loaders}
      <MuiLink
        component={RouterLink}
        to={Router.createRouteURL(ROUTES.apps)}
        sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, mb: 1 }}
      >
        <Icon icon="mdi:arrow-left" /> Applications
      </MuiLink>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, mb: 2 }}>
        <Box sx={{ color: '#ef7b4d', display: 'flex' }}>
          <Icon icon="simple-icons:argo" width={36} />
        </Box>
        <Box sx={{ flex: 1, minWidth: 220 }}>
          <Typography variant="h4" component="h1" sx={{ wordBreak: 'break-all' }}>
            {app.metadata.name}
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, mt: 0.5 }}>
            <HealthBadge
              status={app.status?.health?.status}
              message={app.status?.health?.message}
            />
            <SyncBadge status={app.status?.sync?.status} />
            {outOfSync > 0 && (
              <Typography variant="body2" color="warning.main">
                {outOfSync} out of sync
              </Typography>
            )}
            {unhealthy > 0 && (
              <Typography variant="body2" color="error.main">
                {unhealthy} not healthy
              </Typography>
            )}
            <Typography variant="body2" color="text.secondary">
              namespace {app.metadata.namespace}
            </Typography>
            {app.metadata.deletionTimestamp && (
              <Chip
                size="small"
                color="error"
                icon={<Icon icon="mdi:delete-outline" />}
                label="Deleting"
              />
            )}
          </Box>
        </Box>
        <AppActions item={item} />
      </Box>
      <OperationBanner item={item} />
      <SyncWindowNote state={windows} />
      <Conditions app={app} />
      <Summary app={app} parent={parent} />
      <TargetClusterContext.Provider value={target.cluster}>
        <Paper variant="outlined" sx={{ p: { xs: 1, sm: 2 } }}>
          {local && targetCluster !== viewed && (
            <Alert severity="info" icon={<Icon icon="mdi:server-network" />} sx={{ mb: 1 }}>
              Live objects, pods, logs and events come from cluster <strong>{targetCluster}</strong>
              , where this application deploys.
            </Alert>
          )}
          <Tabs
            value={tab}
            onChange={(_, v) => selectTab(v)}
            variant="scrollable"
            sx={{ mb: 2, borderBottom: 1, borderColor: 'divider' }}
          >
            <Tab
              value="tree"
              label="Tree"
              icon={<Icon icon="mdi:sitemap-outline" />}
              iconPosition="start"
            />
            <Tab
              value="pods"
              label={local ? `Pods (${podCount})` : 'Pods'}
              icon={<Icon icon="mdi:cube-outline" />}
              iconPosition="start"
            />
            <Tab
              value="resources"
              label={`Resources (${tracked.length})`}
              icon={<Icon icon="mdi:format-list-bulleted" />}
              iconPosition="start"
            />
            <Tab
              value="history"
              label="History"
              icon={<Icon icon="mdi:history" />}
              iconPosition="start"
            />
            <Tab
              value="events"
              label="Events"
              icon={<Icon icon="mdi:calendar-text-outline" />}
              iconPosition="start"
            />
            <Tab
              value="manifest"
              label="Manifest"
              icon={<Icon icon="mdi:code-braces" />}
              iconPosition="start"
            />
          </Tabs>
          {loading && (tab === 'tree' || tab === 'pods' || tab === 'resources') && (
            <LinearProgress sx={{ mb: 1 }} />
          )}
          {tab === 'tree' && (
            <ResourceTree
              tree={tree}
              appItem={item}
              live={live}
              home={{ cluster: item.cluster || viewed, namespace: app.metadata.namespace || '' }}
              partial={local ? undefined : remote}
            />
          )}
          {tab === 'pods' &&
            (local ? (
              <PodsTab tree={tree} namespaces={namespaces} />
            ) : (
              <Alert severity="info">{remote}</Alert>
            ))}
          {tab === 'resources' && <ResourcesTab tree={tree} local={local} />}
          {tab === 'history' && <HistoryTab item={item} />}
          {tab === 'events' && <ObjectEventList object={item} />}
          {tab === 'manifest' && <ManifestTab item={item} />}
        </Paper>
      </TargetClusterContext.Provider>
    </Box>
  );
}

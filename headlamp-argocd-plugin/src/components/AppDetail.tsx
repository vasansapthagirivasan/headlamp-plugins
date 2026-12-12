/**
 * Application page: status header with actions, a summary of source / destination / last sync,
 * the running or failed operation, and tabs for the resource tree, the resource list, the sync
 * history, events and the manifest.
 */
import { Icon } from '@iconify/react';
import { Router } from '@kinvolk/headlamp-plugin/lib';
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
import React from 'react';
import { Link as RouterLink, useParams } from 'react-router-dom';
import {
  commitURL,
  deploysHere,
  destinationLabel,
  historyRevision,
  isAutoSync,
  owningAppSet,
  shortRepo,
  shortRevision,
  sourceLabel,
  sourcesOf,
} from '../model/app';
import { buildTree } from '../model/tree';
import { ApplicationJson, HistoryEntry, ResourceStatus } from '../model/types';
import { Application, ROUTES } from '../resources';
import { AppActions, SyncDialog } from './Actions';
import {
  HealthBadge,
  isNotFound,
  KindChip,
  Mono,
  ResourceLink,
  SyncBadge,
  useLiveObjects,
} from './common';
import { ResourceTree } from './ResourceTree';

const TABS = ['tree', 'resources', 'history', 'events', 'manifest'] as const;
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

function Summary({ app }: { app: ApplicationJson }) {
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
        </Fact>
        <Fact label="Sync policy">
          <Typography variant="body2">
            {automated
              ? ['Automated', automated.prune && 'prune', automated.selfHeal && 'self-heal']
                  .filter(Boolean)
                  .join(' · ')
              : 'Manual'}
          </Typography>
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

function OperationBanner({ app }: { app: ApplicationJson }) {
  const op = app.status?.operationState;
  if (!op) return null;
  const failed = (op.syncResult?.resources || []).filter(
    r => r.status && !['Synced', 'Pruned', 'PruneSkipped'].includes(r.status)
  );
  if (op.phase === 'Running' || op.phase === 'Terminating') {
    const total = op.syncResult?.resources?.length || 0;
    return (
      <Alert severity="info" sx={{ mb: 2 }} icon={<Icon icon="mdi:sync" />}>
        <AlertTitle>
          {op.phase === 'Terminating' ? 'Terminating sync' : 'Sync in progress'}
        </AlertTitle>
        {op.message}
        {total > 0 && ` · ${total} resources processed`}
        <LinearProgress sx={{ mt: 1 }} />
      </Alert>
    );
  }
  if (op.phase === 'Failed' || op.phase === 'Error') {
    return (
      <Alert severity="error" sx={{ mb: 2 }}>
        <AlertTitle>Last sync {op.phase.toLowerCase()}</AlertTitle>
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

function ResourcesTab({ app, local }: { app: ApplicationJson; local: boolean }) {
  return (
    <SimpleTable
      data={app.status?.resources || []}
      emptyMessage="Argo CD reports no resources for this application yet."
      columns={[
        {
          label: 'Kind',
          getter: (r: ResourceStatus) => <KindChip kind={r.kind || '?'} />,
          sort: (r: ResourceStatus) => r.kind,
        },
        {
          label: 'Name',
          getter: (r: ResourceStatus) =>
            local && r.kind && r.name ? (
              <ResourceLink kind={r.kind} name={r.name} namespace={r.namespace} />
            ) : (
              r.name
            ),
          sort: (r: ResourceStatus) => r.name,
        },
        { label: 'Namespace', getter: (r: ResourceStatus) => r.namespace || '-' },
        {
          label: 'Sync',
          getter: (r: ResourceStatus) => (
            <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
              <SyncBadge status={r.status} />
              {r.requiresPruning && (
                <Chip size="small" color="error" variant="outlined" label="prune" />
              )}
            </Box>
          ),
          sort: (r: ResourceStatus) => r.status,
        },
        {
          label: 'Health',
          getter: (r: ResourceStatus) =>
            r.health?.status ? (
              <HealthBadge status={r.health.status} message={r.health.message} />
            ) : (
              '-'
            ),
          sort: (r: ResourceStatus) => r.health?.status || '',
        },
        {
          label: 'Message',
          getter: (r: ResourceStatus) => (
            <Typography variant="body2" color="text.secondary">
              {r.health?.message || ''}
            </Typography>
          ),
        },
      ]}
    />
  );
}

function HistoryTab({ item }: { item: Application }) {
  const app = item.jsonData as ApplicationJson;
  const [redeploy, setRedeploy] = React.useState<string | null>(null);
  const history = [...(app.status?.history || [])].reverse();
  const auto = isAutoSync(app);
  const current = app.status?.sync?.revision;
  return (
    <>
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
                  <RevisionLink repoURL={src?.repoURL} revision={h.revision || h.revisions?.[0]} />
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
              const rev = historyRevision(h);
              const multi = (h.revisions || []).length > 1;
              const reason = auto
                ? 'Turn off automated sync first, or Argo CD returns to the target revision right away.'
                : multi
                ? 'Multi-source revisions cannot be redeployed from here.'
                : '';
              return (
                <Tooltip title={reason || `Sync to ${shortRevision(rev)}`}>
                  <span>
                    <Button
                      size="small"
                      startIcon={<Icon icon="mdi:undo-variant" />}
                      disabled={!!reason || !rev}
                      onClick={() => setRedeploy(rev)}
                    >
                      Redeploy
                    </Button>
                  </span>
                </Tooltip>
              );
            },
          },
        ]}
      />
      {redeploy && <SyncDialog item={item} revision={redeploy} onClose={() => setRedeploy(null)} />}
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

function TreeTab({ app }: { app: ApplicationJson }) {
  const local = deploysHere(app.spec?.destination);
  const namespaces = React.useMemo(() => {
    if (!local) return [];
    const set = new Set(
      (app.status?.resources || []).map(r => r.namespace).filter((n): n is string => !!n)
    );
    return [...set].sort();
  }, [app.status?.resources, local]);
  const { loaders, live } = useLiveObjects(namespaces);
  const tree = React.useMemo(() => buildTree(app, local ? live : null), [app, live, local]);
  const loading = local && namespaces.length > 0 && !live;
  return (
    <>
      {loaders}
      {loading && <LinearProgress sx={{ mb: 1 }} />}
      <ResourceTree
        tree={tree}
        partial={
          local
            ? undefined
            : 'This application deploys to another cluster, so the tree shows the objects Argo CD tracks but not their pods. Add that cluster to Headlamp to inspect them there.'
        }
      />
    </>
  );
}

export function AppDetail() {
  const { namespace, name } = useParams<{ namespace: string; name: string }>();
  const [item, error] = Application.useGet(name, namespace);
  const [tab, setTab] = React.useState<TabId>(() => {
    const h = window.location.hash.replace('#', '') as TabId;
    return TABS.includes(h) ? h : 'tree';
  });
  const selectTab = (t: TabId) => {
    setTab(t);
    window.history.replaceState(null, '', `#${t}`);
  };

  if (error) {
    return (
      <SectionBox title={name}>
        <Alert severity={isNotFound(error) ? 'warning' : 'error'}>
          {isNotFound(error)
            ? `Application ${namespace}/${name} was not found.`
            : `Could not load the application: ${(error as { message?: string }).message || error}`}
        </Alert>
      </SectionBox>
    );
  }
  if (!item) return <Loader title="Loading application" />;
  const app = item.jsonData as ApplicationJson;
  const local = deploysHere(app.spec?.destination);
  const resources = app.status?.resources || [];
  const outOfSync = resources.filter(r => r.status === 'OutOfSync').length;
  const unhealthy = resources.filter(r => r.health?.status && r.health.status !== 'Healthy').length;

  return (
    <Box sx={{ p: { xs: 1, sm: 2 } }}>
      <MuiLink
        component={RouterLink}
        to={Router.createRouteURL(ROUTES.apps)}
        sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, mb: 1 }}
      >
        <Icon icon="mdi:arrow-left" /> Applications
      </MuiLink>
      <Box
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 2,
          mb: 2,
        }}
      >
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
              <Typography variant="body2" color="text.secondary">
                {outOfSync} out of sync
              </Typography>
            )}
            {unhealthy > 0 && (
              <Typography variant="body2" color="text.secondary">
                {unhealthy} not healthy
              </Typography>
            )}
            <Typography variant="body2" color="text.secondary">
              namespace {app.metadata.namespace}
            </Typography>
          </Box>
        </Box>
        <AppActions item={item} />
      </Box>
      <OperationBanner app={app} />
      <Conditions app={app} />
      <Summary app={app} />
      <Paper variant="outlined" sx={{ p: { xs: 1, sm: 2 } }}>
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
            value="resources"
            label={`Resources (${resources.length})`}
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
        {tab === 'tree' && <TreeTab app={app} />}
        {tab === 'resources' && <ResourcesTab app={app} local={local} />}
        {tab === 'history' && <HistoryTab item={item} />}
        {tab === 'events' && <ObjectEventList object={item} />}
        {tab === 'manifest' && <ManifestTab item={item} />}
      </Paper>
    </Box>
  );
}

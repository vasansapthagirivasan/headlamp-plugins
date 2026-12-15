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
  healthOf,
  historyRevision,
  isAutoSync,
  isOperationRunning,
  owningAppSet,
  retryPatch,
  shortRevision,
  sourceLabel,
  sourcesOf,
} from '../model/app';
import { destinationCluster, KnownCluster } from '../model/destination';
import {
  appIssues,
  imageShort,
  lastChange,
  Problem,
  repoName,
  resultPhase,
  sourceShort,
} from '../model/display';
import { httpsOf, repoWebURL } from '../model/git';
import { trackingApp } from '../model/tracking';
import { buildTree, Tree, TreeNode } from '../model/tree';
import { ApplicationJson, HistoryEntry, SyncResultResource } from '../model/types';
import { age } from '../model/units';
import { shortName } from '../model/view';
import { Application, ROUTES } from '../resources';
import { AppActions, RollbackDialog } from './Actions';
import { LastChangeCell } from './AppCells';
import { ResourceWarnings } from './AppEvents';
import {
  appURL,
  errorText,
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
  warningText,
} from './common';
import { PodsTab } from './Pods';
import { ResourceTree } from './ResourceTree';

const TABS = ['tree', 'pods', 'resources', 'history', 'events', 'manifest'] as const;
type TabId = (typeof TABS)[number];

/** One group of the summary: a small icon and name over a few one-line rows. */
function Group({
  icon,
  title,
  wide,
  children,
}: {
  icon: string;
  title: string;
  /** Takes two columns until the five groups fit in one row. */
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Box
      component="section"
      aria-label={title}
      sx={{
        minWidth: 0,
        px: 2,
        borderLeft: 1,
        borderColor: 'divider',
        ...(wide && {
          [ABOVE.two]: { gridColumn: 'span 2' },
          [ABOVE.five]: { gridColumn: 'auto' },
        }),
      }}
    >
      <Box
        sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mb: 0.5, color: 'text.secondary' }}
      >
        <Icon icon={icon} width={15} />
        <Typography sx={{ fontSize: '0.75rem', fontWeight: 600, lineHeight: 1.6 }}>
          {title}
        </Typography>
      </Box>
      {children}
    </Box>
  );
}

/** Text cut to the width it has, in full on hover. */
function Cut({
  title,
  muted,
  children,
}: {
  title?: string;
  muted?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Box
      component="span"
      title={title}
      sx={{
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        color: muted ? 'text.secondary' : undefined,
      }}
    >
      {children}
    </Box>
  );
}

/** A row of a summary group: an optional label, then its value on one line. */
function Line({ label, children }: { label?: string; children: React.ReactNode }) {
  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 0.75,
        minHeight: 24,
        minWidth: 0,
        fontSize: '0.82rem',
      }}
    >
      {label && (
        <Typography
          component="span"
          sx={{ fontSize: '0.75rem', color: 'text.secondary', width: 74, flexShrink: 0 }}
        >
          {label}
        </Typography>
      )}
      {children}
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
  // The product's web page for the repository (a Gerrit clone URL is not one), else its https form.
  const https = url ? repoWebURL(url) || httpsOf(url) : undefined;
  return https ? (
    <MuiLink href={https} target="_blank" rel="noopener noreferrer" title={url}>
      {repoName(url)}
    </MuiLink>
  ) : (
    <span title={url}>{repoName(url)}</span>
  );
}

/** Why the application is not healthy: its deepest unhealthy objects, each opening in the tree. */
function ProblemsBanner({
  app,
  problems,
  onOpen,
}: {
  app: ApplicationJson;
  problems: Problem[];
  onOpen: (nodeId: string) => void;
}) {
  if (!problems.length) return null;
  const healthy = healthOf(app) === 'Healthy';
  const severity = problems.some(p => p.node.health === 'Degraded') ? 'error' : 'warning';
  return (
    <Alert severity={severity} sx={{ mb: 2 }}>
      <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
        {healthy
          ? `${app.metadata.name} is healthy for Argo CD, but has things to look at`
          : `Why ${app.metadata.name} is ${healthOf(app).toLowerCase()}`}
      </Typography>
      {problems.slice(0, 5).map(p => (
        <Box
          key={p.node.id}
          sx={{
            display: 'flex',
            flexWrap: 'wrap',
            // One part per line on a phone, left-aligned; side by side where there is room.
            flexDirection: { xs: 'column', sm: 'row' },
            alignItems: 'flex-start',
            columnGap: 0.75,
            mb: { xs: 0.75, sm: 0 },
          }}
        >
          <MuiLink
            component="button"
            variant="body2"
            onClick={() => onOpen(p.node.id)}
            sx={{ textAlign: 'left' }}
          >
            {p.node.kind} {shortName(p.node.name, [app.metadata.name], 48)}
          </MuiLink>
          {p.owner && (
            <Typography variant="body2" color="text.secondary">
              of {p.owner.kind} {shortName(p.owner.name, [app.metadata.name], 40)}
            </Typography>
          )}
          <Typography variant="body2">
            — {p.reason}
            {p.since ? ` (${age(p.since)} old)` : ''}
          </Typography>
        </Box>
      ))}
      {problems.length > 5 && (
        <Typography variant="caption">
          +{problems.length - 5} more in the tree (Problems only)
        </Typography>
      )}
    </Alert>
  );
}

const MAX_IMAGES = 3;

/**
 * The summary in one line (source, destination, project, sync policy, synced commits), for when
 * the side panel leaves the page little room. Everything is one click away.
 */
function SummaryBar({ app, onExpand }: { app: ApplicationJson; onExpand: () => void }) {
  const sources = sourcesOf(app.spec);
  const dest = app.spec?.destination;
  const automated = app.spec?.syncPolicy?.automated;
  const revisions = app.status?.sync?.revisions?.length
    ? app.status.sync.revisions
    : app.status?.sync?.revision
    ? [app.status.sync.revision]
    : [];
  const first = sources[0];
  const items: Array<{ icon: string; text: string; title?: string }> = [
    ...(first
      ? [
          {
            icon: 'mdi:source-branch',
            text: `${sourceShort(first)}${sources.length > 1 ? ` +${sources.length - 1}` : ''}`,
            title: sources.map(s => `${s.repoURL || ''}\n${sourceLabel(s)}`).join('\n\n'),
          },
        ]
      : []),
    {
      icon: 'mdi:target',
      text: destinationLabel(dest),
      title: dest?.server || dest?.name,
    },
    { icon: 'mdi:folder-cog-outline', text: app.spec?.project || 'default' },
    {
      icon: 'mdi:sync',
      text: automated
        ? ['Automated', automated.prune && 'prune', automated.selfHeal && 'self-heal']
            .filter(Boolean)
            .join(' · ')
        : 'Manual',
    },
    ...(revisions.length
      ? [{ icon: 'mdi:source-commit', text: revisions.map(shortRevision).join(', ') }]
      : []),
  ];
  return (
    <Paper
      variant="outlined"
      sx={{
        px: 2,
        py: 0.5,
        mb: 1.5,
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        columnGap: 2.5,
      }}
    >
      {items.map(i => (
        <Box
          key={i.icon}
          title={i.title}
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 0.5,
            minWidth: 0,
            maxWidth: '100%',
            fontSize: '0.82rem',
            height: 28,
          }}
        >
          <Box sx={{ display: 'flex', color: 'text.secondary' }}>
            <Icon icon={i.icon} width={15} />
          </Box>
          <Cut>{i.text}</Cut>
        </Box>
      ))}
      <Box sx={{ flex: 1 }} />
      <Button
        size="small"
        color="inherit"
        onClick={onExpand}
        endIcon={<Icon icon="mdi:chevron-down" />}
        sx={{ color: 'text.secondary' }}
      >
        Details
      </Button>
    </Paper>
  );
}

/** Summary layouts by the width of the panel itself, whatever the window and sidebar. */
const ABOVE = {
  two: '@container (min-width: 640px)',
  three: '@container (min-width: 1000px)',
  five: '@container (min-width: 1350px)',
};

/**
 * Where the app comes from and goes, how it syncs, its last sync and its links and images, as
 * five groups side by side on wide screens. Long repository paths, options, links and image
 * names stay on one line, in full on hover; more than a few images open on request.
 */
function Summary({
  app,
  parent,
  compact,
}: {
  app: ApplicationJson;
  parent?: Application;
  /** One line while the side panel is open; the full summary on request. */
  compact?: boolean;
}) {
  const [allImages, setAllImages] = React.useState(false);
  const [expanded, setExpanded] = React.useState(false);
  const sources = sourcesOf(app.spec);
  const op = app.status?.operationState;
  const owner = owningAppSet(app);
  const policy = app.spec?.syncPolicy;
  const automated = policy?.automated;
  const images = app.status?.summary?.images || [];
  const urls = app.status?.summary?.externalURLs || [];
  const dest = app.spec?.destination;
  const ns = app.metadata.namespace || 'argocd';
  const revisions =
    sources.length > 1
      ? app.status?.sync?.revisions || []
      : app.status?.sync?.revision
      ? [app.status.sync.revision]
      : [];
  const shownImages = allImages ? images : images.slice(0, MAX_IMAGES);
  const link = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
  if (compact && !expanded) return <SummaryBar app={app} onExpand={() => setExpanded(true)} />;
  return (
    <Paper
      variant="outlined"
      sx={{ py: 1.25, mb: 1.5, overflow: 'hidden', containerType: 'inline-size' }}
    >
      {compact && (
        <Box sx={{ display: 'flex', justifyContent: 'flex-end', px: 1, mb: 0.5 }}>
          <Button
            size="small"
            color="inherit"
            onClick={() => setExpanded(false)}
            endIcon={<Icon icon="mdi:chevron-up" />}
            sx={{ color: 'text.secondary' }}
          >
            Hide details
          </Button>
        </Box>
      )}
      <Box
        sx={{
          display: 'grid',
          // One column on a phone; two, then three with Links and images across two; all five
          // in one row on a wide panel.
          gridTemplateColumns: '1fr',
          [ABOVE.two]: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
          [ABOVE.three]: { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
          [ABOVE.five]: {
            gridTemplateColumns:
              'minmax(0, 1.3fr) minmax(0, 0.9fr) minmax(0, 1.1fr) minmax(0, 1.1fr) minmax(0, 1.4fr)',
          },
          rowGap: 1.5,
          // The first group of each row tucks its divider under the panel's edge.
          ml: '-1px',
        }}
      >
        <Group
          icon="mdi:source-branch"
          title={sources.length > 1 ? `Sources (${sources.length})` : 'Source'}
        >
          {sources.map((s, i) => (
            <Line key={i}>
              <Box component="span" sx={{ fontWeight: 600, flexShrink: 0 }}>
                <RepoLink url={s.repoURL} />
              </Box>
              <Cut title={`${s.repoURL || ''}\n${sourceLabel(s)}`}>
                {s.chart
                  ? `chart ${s.chart}`
                  : s.path
                  ? `› ${s.path}`
                  : s.ref
                  ? `ref: ${s.ref}`
                  : '› .'}
                <Box component="span" sx={{ color: 'text.secondary' }}>
                  {' '}
                  @ {s.targetRevision || 'HEAD'}
                </Box>
              </Cut>
            </Line>
          ))}
        </Group>
        <Group icon="mdi:target" title="Destination">
          <Line label="Cluster">
            <Cut title={dest?.server || dest?.name}>{destinationLabel(dest).split(' / ')[0]}</Cut>
          </Line>
          <Line label="Namespace">
            <Cut>{dest?.namespace || '-'}</Cut>
          </Line>
        </Group>
        <Group icon="mdi:folder-cog-outline" title="Project and sync policy">
          <Line label="Project">
            <MuiLink
              component={RouterLink}
              to={Router.createRouteURL(ROUTES.project, {
                namespace: ns,
                name: app.spec?.project || 'default',
              })}
              sx={{ flexShrink: 0 }}
            >
              {app.spec?.project || 'default'}
            </MuiLink>
          </Line>
          {owner && (
            <Line label="From">
              <MuiLink
                component={RouterLink}
                to={Router.createRouteURL(ROUTES.appSet, { namespace: ns, name: owner })}
                title={`ApplicationSet ${owner}`}
                sx={link}
              >
                {owner}
              </MuiLink>
            </Line>
          )}
          {parent && (
            <Line label="Part of">
              <MuiLink
                component={RouterLink}
                to={appURL(parent.metadata.name, parent.metadata.namespace, parent.cluster)}
                title={parent.metadata.name}
                sx={link}
              >
                {parent.metadata.name}
              </MuiLink>
            </Line>
          )}
          <Line label="Sync">
            <Cut>
              {automated
                ? ['Automated', automated.prune && 'prune', automated.selfHeal && 'self-heal']
                    .filter(Boolean)
                    .join(' · ')
                : 'Manual'}
            </Cut>
          </Line>
          {policy?.retry && (
            <Line label="Retry">
              <Cut title={retryText(policy.retry)}>
                {retryText(policy.retry).replace(/^retry /, '')}
              </Cut>
            </Line>
          )}
          {(policy?.syncOptions || []).length > 0 && (
            <Line label="Options">
              <Cut title={(policy?.syncOptions || []).join('\n')}>
                {(policy?.syncOptions || []).join(', ')}
              </Cut>
            </Line>
          )}
        </Group>
        <Group icon="mdi:sync" title="Sync status">
          <Line label="Synced to">
            {revisions.length === 0 && <Cut muted>-</Cut>}
            <Cut>
              {revisions.map((r, i) => (
                <React.Fragment key={i}>
                  {i > 0 && ', '}
                  <RevisionLink repoURL={sources[i]?.repoURL} revision={r} />
                  {sources.length > 1 && (
                    <Box component="span" sx={{ color: 'text.secondary', fontSize: '0.75rem' }}>
                      {' '}
                      {repoName(sources[i]?.repoURL)}
                    </Box>
                  )}
                </React.Fragment>
              ))}
            </Cut>
          </Line>
          <Line label="Last sync">
            {op?.finishedAt || op?.startedAt ? (
              <>
                <OperationChip phase={op.phase} />
                <DateLabel date={op.finishedAt || op.startedAt!} format="mini" />
                {op.operation && <Cut muted>by {appInitiator(app)}</Cut>}
              </>
            ) : lastChange(app)?.kind === 'deploy' ? (
              <LastChangeCell app={app} />
            ) : (
              <Cut muted title="Argo CD recorded no sync">
                none recorded
              </Cut>
            )}
          </Line>
          <Line label="Reconciled">
            {app.status?.reconciledAt ? (
              <DateLabel date={app.status.reconciledAt} format="mini" />
            ) : (
              <Cut muted>-</Cut>
            )}
          </Line>
        </Group>
        {(images.length > 0 || urls.length > 0) && (
          <Group
            icon="mdi:link-variant"
            title={urls.length > 0 ? 'Links and images' : 'Images'}
            wide
          >
            {urls.map(u => (
              <Line key={u}>
                <Box
                  component="span"
                  sx={{ display: 'flex', color: 'text.secondary', flexShrink: 0 }}
                >
                  <Icon icon="mdi:open-in-new" width={14} />
                </Box>
                <MuiLink href={u} target="_blank" rel="noopener noreferrer" title={u} sx={link}>
                  {u.replace(/^https?:\/\//, '').replace(/\/$/, '')}
                </MuiLink>
              </Line>
            ))}
            {images.length > 0 && (
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mt: urls.length ? 0.5 : 0 }}>
                {shownImages.map(i => (
                  <Tooltip key={i} title={i}>
                    <Chip
                      size="small"
                      variant="outlined"
                      label={imageShort(i)}
                      sx={{ height: 22, fontSize: '0.72rem', maxWidth: 200 }}
                    />
                  </Tooltip>
                ))}
                {images.length > MAX_IMAGES && (
                  <Chip
                    size="small"
                    label={allImages ? 'Fewer' : `+${images.length - MAX_IMAGES}`}
                    onClick={() => setAllImages(v => !v)}
                    aria-expanded={allImages}
                    title={allImages ? undefined : images.slice(MAX_IMAGES).join('\n')}
                    sx={{ height: 22, fontSize: '0.72rem' }}
                  />
                )}
              </Box>
            )}
          </Group>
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
          cellProps: { style: { minWidth: 260 } },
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
            cellProps: { style: { minWidth: 240, wordBreak: 'break-word' } },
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
            getter: (r: SyncResultResource) => resultPhase(r),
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
  // The resource panel covers the right of the page; make room for it on wide screens.
  const [panel, setPanel] = React.useState(false);
  const [focus, setFocus] = React.useState<{ id: string; seq: number } | null>(null);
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

  const problems = local ? appIssues(app, tree, live) : [];
  return (
    <Box
      sx={{
        p: { xs: 1, sm: 2 },
        pr: { md: panel && tab === 'tree' ? '664px' : undefined },
        transition: 'padding 150ms',
      }}
    >
      {loaders}
      <Box
        component="header"
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          columnGap: 2,
          rowGap: 1,
          mb: 1.5,
        }}
      >
        <Box
          sx={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            columnGap: 1.5,
            rowGap: 0.5,
            flex: 1,
            minWidth: 280,
          }}
        >
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
            <Box sx={{ color: '#ef7b4d', display: 'flex' }}>
              <Icon icon="simple-icons:argo" width={28} />
            </Box>
            <MuiLink
              component={RouterLink}
              to={Router.createRouteURL(ROUTES.apps)}
              underline="hover"
              sx={{ color: 'text.secondary', fontSize: '0.95rem', whiteSpace: 'nowrap' }}
            >
              Applications
            </MuiLink>
            <Typography color="text.secondary" aria-hidden>
              /
            </Typography>
            <Typography
              variant="h5"
              component="h1"
              sx={{ fontWeight: 600, wordBreak: 'break-all', lineHeight: 1.25 }}
            >
              {app.metadata.name}
            </Typography>
          </Box>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5 }}>
            <HealthBadge
              status={app.status?.health?.status}
              message={app.status?.health?.message}
            />
            <SyncBadge status={app.status?.sync?.status} />
            {outOfSync > 0 && (
              <Typography variant="body2" sx={{ color: warningText }}>
                {outOfSync} out of sync
              </Typography>
            )}
            {unhealthy > 0 && (
              <Typography variant="body2" sx={{ color: errorText }}>
                {unhealthy} not healthy
              </Typography>
            )}
            <Typography variant="body2" color="text.secondary" title="Namespace of the Application">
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
      <ProblemsBanner
        app={app}
        problems={problems}
        onOpen={id => {
          selectTab('tree');
          setFocus({ id, seq: Date.now() });
        }}
      />
      <SyncWindowNote state={windows} />
      <Conditions app={app} />
      <Summary app={app} parent={parent} compact={panel && tab === 'tree'} />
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
            // Icon and label side by side need no more than a plain tab's height.
            sx={{
              mb: 1.5,
              minHeight: 44,
              borderBottom: 1,
              borderColor: 'divider',
              '& .MuiTab-root': { minHeight: 44, py: 1 },
            }}
          >
            <Tab
              value="tree"
              label="Topology"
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
              onPanel={setPanel}
              focus={focus}
              onOpenPods={() => selectTab('pods')}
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
          {tab === 'events' && (
            <>
              {local && <ResourceWarnings tree={tree} namespaces={namespaces} />}
              <ObjectEventList object={item} />
            </>
          )}
          {tab === 'manifest' && <ManifestTab item={item} />}
        </Paper>
      </TargetClusterContext.Provider>
    </Box>
  );
}

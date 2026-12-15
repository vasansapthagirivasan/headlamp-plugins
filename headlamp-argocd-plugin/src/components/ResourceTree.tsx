/**
 * Argo CD style resource tree: Application → tracked resources → ReplicaSets / Jobs → Pods, laid
 * out left to right. Supporting objects are grouped by category (Config, Access, Policy collapsed
 * to one node with a count), pods are shown as status squares inside the workload that owns them,
 * and dashed lines show traffic (Ingress → Service → pods). Nodes are HTML cards on top of an SVG
 * layer with the edges. Clicking a node opens a drawer with its summary, live YAML, events and,
 * for ConfigMaps and Secrets, the workloads that use them.
 */
import { Icon } from '@iconify/react';
import { K8s } from '@kinvolk/headlamp-plugin/lib';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Divider,
  Drawer,
  FormControlLabel,
  IconButton,
  InputAdornment,
  Tab,
  Tabs,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import yaml from 'js-yaml';
import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { isOperationRunning, syncPatch } from '../model/app';
import { FieldOwner, fieldOwners, ManagedFieldsEntry, suspectChanges } from '../model/changes';
import { usedBy } from '../model/destination';
import { eventCount, EventJson, eventTime, newestFirst } from '../model/events';
import { layoutLanes, relatedIds, RelatedObject, relatedObjects } from '../model/lanes';
import { trackingApp } from '../model/tracking';
import { layoutTraffic, problemsOnlyTraffic, trafficModel } from '../model/traffic';
import { filterTree, isProblem, LiveObjects, Tree, TreeNode } from '../model/tree';
import { ApplicationJson, KubeJson } from '../model/types';
import { age } from '../model/units';
import {
  CATEGORIES,
  categoriesMatching,
  Category,
  CATEGORY_LABEL,
  categoryOf,
  DEFAULT_COLLAPSED,
  networkEdges,
  shortName,
  viewTree,
} from '../model/view';
import { Application } from '../resources';
import { ConfirmDialog, useRun } from './Actions';
import {
  appURL,
  getFromCluster,
  HEALTH,
  HealthBadge,
  kindIcon,
  kindShort,
  ResourceLink,
  resourceURL,
  SyncBadge,
  TargetClusterContext,
  Toggle,
  useAppPermission,
  useLiveCluster,
  useTargetCluster,
  warningText,
} from './common';
import { LogsDialog } from './Logs';
import { ConditionsSection, ContainersSection, EnvSection, RelatedSection } from './NodeDetails';
import { usePodMetrics } from './Pods';
import { COLOR, TrafficView } from './TrafficView';
import { CATEGORY_ICON, RailSectionView } from './TreeRail';

const SIZE = { w: 260, h: 60, colGap: 64, rowGap: 12 };
const SQUARE = 14;
const SQUARE_GAP = 4;
const PER_ROW = Math.floor((SIZE.w - 20 + SQUARE_GAP) / (SQUARE + SQUARE_GAP));
const NAME_CHARS = 26;

/** Height of a node: workloads showing pod squares grow one row per PER_ROW pods. */
const heightOf = (n: TreeNode) =>
  SIZE.h + (n.pods?.length ? Math.ceil(n.pods.length / PER_ROW) * (SQUARE + SQUARE_GAP) + 4 : 0);

// ----- Remembered view settings (per browser) -----

interface TreePrefs {
  collapsed: Category[];
  foldPods: boolean;
  network: boolean;
  /** Which picture of the app: traffic (Ingress → Service → workload → pods) or the tree. */
  view: 'traffic' | 'tree';
  /** Moving dashes on the lines that carry traffic. */
  animate: boolean;
}

const PREFS_KEY = 'argocd-gitops.tree';
const DEFAULT_PREFS: TreePrefs = {
  collapsed: DEFAULT_COLLAPSED,
  foldPods: true,
  network: true,
  view: 'traffic',
  animate: true,
};

function readPrefs(): TreePrefs {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
    if (p && Array.isArray(p.collapsed)) return { ...DEFAULT_PREFS, ...p };
  } catch {
    // Storage may be unavailable or hold something else: use the defaults.
  }
  return DEFAULT_PREFS;
}

function usePrefs(): [TreePrefs, (p: Partial<TreePrefs>) => void] {
  const [prefs, setPrefs] = React.useState<TreePrefs>(readPrefs);
  const update = (p: Partial<TreePrefs>) =>
    setPrefs(prev => {
      const next = { ...prev, ...p };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        // Not persisted; the choice lasts for this visit.
      }
      return next;
    });
  return [prefs, update];
}

// ----- Node card -----

function PodSquares({
  pods,
  selectedId,
  onSelect,
}: {
  pods: TreeNode[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const theme = useTheme();
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: `${SQUARE_GAP}px`, px: 1.25, pb: 0.75 }}>
      {pods.map(p => {
        const restarts = (p.pod?.status?.containerStatuses || []).reduce(
          (n, c) => n + (c.restartCount || 0),
          0
        );
        const color = HEALTH[p.health || 'Unknown']?.color || theme.palette.text.disabled;
        return (
          <Tooltip
            key={p.id}
            title={
              <>
                <div>{p.name}</div>
                <div>{[p.healthMessage, ...p.info].filter(Boolean).join(' · ')}</div>
              </>
            }
          >
            <Box
              role="button"
              tabIndex={0}
              aria-label={`Pod ${p.name}`}
              onClick={e => {
                e.stopPropagation();
                onSelect(p.id);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  onSelect(p.id);
                }
              }}
              sx={{
                width: SQUARE,
                height: SQUARE,
                borderRadius: '3px',
                bgcolor: color,
                cursor: 'pointer',
                // A ring marks pods whose containers restarted.
                outline:
                  p.id === selectedId
                    ? `2px solid ${theme.palette.primary.main}`
                    : restarts > 0
                    ? `2px solid ${theme.palette.warning.main}`
                    : 'none',
                outlineOffset: 1,
              }}
            />
          </Tooltip>
        );
      })}
    </Box>
  );
}

function NodeCard({
  node,
  prefixes,
  selected,
  related,
  selectedId,
  dimmed,
  onSelect,
  onSelectPod,
}: {
  node: TreeNode;
  /** Names to drop from the start of the node's name (its parent's, the app's). */
  prefixes: string[];
  selected: boolean;
  /** Used by, or exposing, the selected object. */
  related?: boolean;
  selectedId: string | null;
  dimmed: boolean;
  onSelect: () => void;
  onSelectPod: (id: string) => void;
}) {
  const theme = useTheme();
  const group = node.kind === 'Group';
  const bad = isProblem(node);
  const border = selected
    ? theme.palette.primary.main
    : related
    ? theme.palette.info.main
    : bad && node.health && node.health !== 'Healthy'
    ? HEALTH[node.health]?.color || theme.palette.divider
    : theme.palette.divider;
  const created = node.live?.metadata.creationTimestamp;
  return (
    <Box
      sx={{
        width: SIZE.w,
        height: heightOf(node),
        borderRadius: 1.5,
        border: 2,
        borderStyle: group ? 'dashed' : 'solid',
        borderColor: border,
        bgcolor: 'background.paper',
        boxShadow: selected || related ? 4 : 1,
        opacity: dimmed ? 0.35 : 1,
        transition: 'box-shadow .15s, opacity .15s',
        '&:hover': { boxShadow: 4 },
      }}
    >
      <Box
        role="button"
        tabIndex={0}
        aria-label={group ? `${node.name} group, ${node.info[0]}` : `${node.kind} ${node.name}`}
        aria-expanded={group ? false : undefined}
        onClick={onSelect}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect();
          }
        }}
        sx={{
          height: SIZE.h - 4,
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          px: 1,
          cursor: 'pointer',
          borderRadius: 1.5,
          '&:focus-visible': { outline: `2px solid ${theme.palette.primary.main}` },
        }}
      >
        <Box
          sx={{
            width: 40,
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            color: node.kind === 'Application' ? '#ef7b4d' : 'text.secondary',
          }}
        >
          <Icon
            icon={group ? CATEGORY_ICON[node.category || 'other'] : kindIcon(node.kind)}
            width={22}
          />
          <Typography sx={{ fontSize: '0.62rem', lineHeight: 1.2 }} color="text.secondary">
            {group ? 'group' : kindShort(node.kind)}
          </Typography>
        </Box>
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1 }}>
            <Typography
              variant="body2"
              noWrap
              title={node.name}
              sx={{ fontWeight: 500, flex: 1, minWidth: 0, fontSize: '0.82rem' }}
            >
              {group || node.kind === 'Application'
                ? node.name
                : shortName(node.name, prefixes, NAME_CHARS)}
            </Typography>
            {created && (
              <Typography
                variant="caption"
                color="text.secondary"
                title={new Date(created).toLocaleString()}
                sx={{ flexShrink: 0 }}
              >
                {age(created)}
              </Typography>
            )}
            {group && <Icon icon="mdi:chevron-right" width={18} />}
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
            {node.health && (
              <HealthBadge status={node.health} message={node.healthMessage} iconOnly />
            )}
            {node.sync && <SyncBadge status={node.sync} iconOnly />}
            {node.requiresPruning && (
              <Tooltip title="Requires pruning: no longer in Git">
                <Box component="span" sx={{ color: '#e96d76', display: 'inline-flex' }}>
                  <Icon icon="mdi:delete-outline" width={16} />
                </Box>
              </Tooltip>
            )}
            <Typography variant="caption" color="text.secondary" noWrap>
              {node.kind === 'Pod' && node.healthMessage
                ? [node.healthMessage, ...node.info].join(' · ')
                : node.info.join(' · ')}
            </Typography>
          </Box>
        </Box>
      </Box>
      {node.pods && node.pods.length > 0 && (
        <PodSquares pods={node.pods} selectedId={selectedId} onSelect={onSelectPod} />
      )}
    </Box>
  );
}

// ----- Drawer -----

/** Where the Application lives (Argo CD's cluster and namespace), for links to other apps. */
export interface AppHome {
  cluster: string;
  namespace: string;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Box sx={{ minWidth: 0, wordBreak: 'break-word' }}>{children}</Box>
    </>
  );
}

function Summary({
  node,
  related,
  onOpen,
}: {
  node: TreeNode;
  related: RelatedObject[];
  onOpen: (id: string) => void;
}) {
  const pod = node.pod;
  const obj = node.pod || node.live;
  return (
    <>
      <Box sx={{ display: 'grid', gridTemplateColumns: '120px 1fr', columnGap: 2, rowGap: 1.25 }}>
        <Field label="Kind">{[node.group, node.kind].filter(Boolean).join('/')}</Field>
        {node.namespace && <Field label="Namespace">{node.namespace}</Field>}
        {node.live?.metadata.creationTimestamp && (
          <Field label="Created">
            {new Date(node.live.metadata.creationTimestamp).toLocaleString()} (
            {age(node.live.metadata.creationTimestamp)} ago)
          </Field>
        )}
        {node.health && (
          <Field label="Health">
            <HealthBadge status={node.health} />
          </Field>
        )}
        {node.sync && (
          <Field label="Sync">
            <SyncBadge status={node.sync} />
          </Field>
        )}
        {node.healthMessage && node.kind !== 'Pod' && (
          <Field label="Message">{node.healthMessage}</Field>
        )}
        {node.info.length > 0 && (
          <Field label="Status">
            {[node.kind === 'Pod' ? node.healthMessage : null, ...node.info]
              .filter(Boolean)
              .join(' · ')}
          </Field>
        )}
        {pod?.spec?.nodeName && <Field label="Node">{pod.spec.nodeName}</Field>}
        {pod?.status?.podIP && <Field label="Pod IP">{pod.status.podIP}</Field>}
      </Box>
      {node.requiresPruning && (
        <Alert severity="warning" sx={{ mt: 2 }}>
          No longer in Git. A sync with prune deletes it.
        </Alert>
      )}
      <RelatedSection items={related} onOpen={onOpen} />
      {node.kind !== 'Secret' && (
        <>
          <ContainersSection obj={obj} />
          <EnvSection obj={obj} />
          <ConditionsSection obj={obj} />
        </>
      )}
    </>
  );
}

function withoutManagedFields(obj: KubeJson): KubeJson {
  const { managedFields, ...metadata } = obj.metadata as KubeJson['metadata'] & {
    managedFields?: unknown;
  };
  void managedFields;
  return { ...obj, metadata };
}

function YamlView({ obj }: { obj: KubeJson }) {
  const [hideManaged, setHideManaged] = React.useState(true);
  const text = React.useMemo(
    () => yaml.dump(hideManaged ? withoutManagedFields(obj) : obj, { noRefs: true }),
    [obj, hideManaged]
  );
  return (
    <>
      <Box sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
        <FormControlLabel
          control={
            <Checkbox
              size="small"
              checked={hideManaged}
              onChange={e => setHideManaged(e.target.checked)}
            />
          }
          label="Hide managed fields"
        />
        <Box sx={{ flex: 1 }} />
        <Button
          size="small"
          startIcon={<Icon icon="mdi:content-copy" />}
          onClick={() => navigator.clipboard?.writeText(text)}
        >
          Copy
        </Button>
      </Box>
      <Box
        component="pre"
        sx={{
          m: 0,
          p: 1.5,
          borderRadius: 1,
          overflow: 'auto',
          fontSize: '0.78rem',
          lineHeight: 1.45,
          bgcolor: theme => (theme.palette.mode === 'dark' ? '#0d1117' : '#f6f8fa'),
        }}
      >
        {text}
      </Box>
    </>
  );
}

/** Loads an object the tree has not loaded (ConfigMaps, RBAC, …) from the target cluster. */
function FetchedYaml({ node }: { node: TreeNode }) {
  const cluster = useLiveCluster();
  // Headlamp's resource classes are heterogeneous; only useGet is used.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cls = (K8s.ResourceClasses as Record<string, any>)[node.kind];
  const [item, error] = cls.useGet(node.name, node.namespace, cluster ? { cluster } : undefined);
  if (error)
    return (
      <Alert severity="warning">
        Could not load it: {(error as { message?: string }).message || String(error)}
      </Alert>
    );
  if (!item) return <Typography variant="body2">Loading…</Typography>;
  return <YamlView obj={item.jsonData as KubeJson} />;
}

/**
 * Who changed which fields and when (metadata.managedFields), with changes made outside Argo CD
 * after its last apply called out: the usual reason a resource drifts. Not a Git diff.
 */
function NodeChanges({ node }: { node: TreeNode }) {
  const cluster = useLiveCluster();
  // Headlamp's object lists drop managedFields, so read the object itself from the API.
  const [state, setState] = React.useState<{ owners?: FieldOwner[]; error?: string } | null>(null);
  React.useEffect(() => {
    setState(null);
    if (node.kind === 'Secret') return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cls = (K8s.ResourceClasses as Record<string, any>)[node.kind];
    const info = cls?.apiEndpoint?.apiInfo?.[0] as
      | { group: string; version: string; resource: string }
      | undefined;
    if (!info) {
      setState({ error: 'Open the object in Headlamp to see it.' });
      return;
    }
    const base = info.group ? `/apis/${info.group}/${info.version}` : `/api/${info.version}`;
    const ns = node.namespace ? `/namespaces/${encodeURIComponent(node.namespace)}` : '';
    let alive = true;
    getFromCluster(`${base}${ns}/${info.resource}/${encodeURIComponent(node.name)}`, cluster || '')
      .then(obj => {
        const mf = (obj as { metadata?: { managedFields?: ManagedFieldsEntry[] } })?.metadata
          ?.managedFields;
        if (alive) setState({ owners: fieldOwners(mf) });
      })
      .catch(err => alive && setState({ error: (err as Error).message || String(err) }));
    return () => {
      alive = false;
    };
  }, [node.kind, node.name, node.namespace, cluster]);
  if (node.kind === 'Secret')
    return (
      <Alert severity="info">Changes of Secrets are not shown here. Open it in Headlamp.</Alert>
    );
  if (!state) return <Typography variant="body2">Loading…</Typography>;
  if (state.error) return <Alert severity="warning">Could not load it: {state.error}</Alert>;
  return <ChangesView owners={state.owners || []} />;
}

function ChangesView({ owners }: { owners: FieldOwner[] }) {
  return (
    <>
      {(() => {
        const suspects = suspectChanges(owners);
        if (!owners.length)
          return (
            <Typography variant="body2" color="text.secondary">
              The object records no field managers.
            </Typography>
          );
        return (
          <Box>
            {suspects.length > 0 ? (
              <Alert severity="warning" sx={{ mb: 1.5 }}>
                Changed outside Argo CD after its last apply:{' '}
                {suspects
                  .map(
                    s =>
                      `${s.manager} (${s.fields.slice(0, 3).join(', ')}${
                        s.fields.length > 3 ? ', …' : ''
                      })`
                  )
                  .join('; ')}
                . If this resource is out of sync, these are the likely cause.
              </Alert>
            ) : (
              <Alert severity="success" sx={{ mb: 1.5 }}>
                No change by anyone else since Argo CD last applied it.
              </Alert>
            )}
            {owners.map((o, i) => (
              <Box key={i} sx={{ py: 1, borderBottom: 1, borderColor: 'divider' }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    {o.manager}
                  </Typography>
                  {o.argo && (
                    <Chip size="small" label="Argo CD" color="primary" variant="outlined" />
                  )}
                  <Typography variant="caption" color="text.secondary">
                    {[
                      o.operation,
                      o.subresource && `/${o.subresource}`,
                      o.time && `${age(o.time)} ago`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Typography>
                </Box>
                <Typography
                  variant="caption"
                  component="div"
                  sx={{ fontFamily: 'monospace', color: 'text.secondary', wordBreak: 'break-all' }}
                >
                  {o.fields.slice(0, 8).join(', ')}
                  {o.fields.length > 8 ? ` … ${o.fields.length - 8} more` : ''}
                </Typography>
              </Box>
            ))}
            <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>
              From the object&apos;s managed fields; Argo CD&apos;s comparison with Git is not
              available without argocd-server.
            </Typography>
          </Box>
        );
      })()}
    </>
  );
}

function LiveYaml({ node }: { node: TreeNode }) {
  if (node.kind === 'Secret')
    return (
      <Alert severity="info">
        Secret contents are not shown here. Open the Secret in Headlamp, which applies your
        permissions.
      </Alert>
    );
  if (node.live) return <YamlView obj={node.live} />;
  const known = !!(K8s.ResourceClasses as Record<string, unknown>)[node.kind];
  if (!known)
    return (
      <Typography variant="body2" color="text.secondary">
        Open the object in Headlamp to see its YAML.
      </Typography>
    );
  return <FetchedYaml key={node.id} node={node} />;
}

const RESTARTABLE = ['Deployment', 'StatefulSet', 'DaemonSet'];

/** Whether the user may patch this live object in its cluster (SelfSubjectAccessReview). */
function useCanPatchLive(node: TreeNode, cluster: string | undefined): boolean {
  const [allowed, setAllowed] = React.useState(false);
  React.useEffect(() => {
    let alive = true;
    setAllowed(false);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cls = (K8s.ResourceClasses as Record<string, any>)[node.kind];
    if (!cls || !node.live || !RESTARTABLE.includes(node.kind)) return;
    new cls(node.live, cluster)
      .getAuthorization('patch')
      .then((r: { status?: { allowed?: boolean } }) => alive && setAllowed(!!r?.status?.allowed))
      .catch(() => alive && setAllowed(false));
    return () => {
      alive = false;
    };
  }, [node.id, node.kind, node.live, cluster]);
  return allowed;
}

/**
 * Actions on one node, shown only when RBAC allows them: sync just this resource (patch on the
 * Application) and restart a Deployment, StatefulSet or DaemonSet (patch on the workload, in the
 * cluster it runs in). Both ask for confirmation.
 */
function NodeActions({
  node,
  appItem,
  isRoot,
}: {
  node: TreeNode;
  appItem?: Application;
  isRoot: boolean;
}) {
  const cluster = React.useContext(TargetClusterContext) || undefined;
  const run = useRun();
  const canSync = useAppPermission(appItem || null, 'patch');
  const canRestart = useCanPatchLive(node, cluster);
  const [dialog, setDialog] = React.useState<'sync' | 'restart' | null>(null);
  const syncable = !!appItem && node.tracked && !isRoot && canSync;
  const busy = !!appItem && isOperationRunning(appItem.jsonData as ApplicationJson);
  const restartable = RESTARTABLE.includes(node.kind) && !!node.live && canRestart;
  if (!syncable && !restartable) return null;
  const resource = {
    group: node.group,
    kind: node.kind,
    name: node.name,
    namespace: node.namespace,
  };
  const restart = () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cls = (K8s.ResourceClasses as Record<string, any>)[node.kind];
    return new cls(node.live, cluster).patch({
      spec: {
        template: {
          metadata: {
            annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() },
          },
        },
      },
    });
  };
  return (
    <>
      {syncable && (
        <Tooltip title={busy ? 'An operation is running; wait for it to finish' : ''}>
          <span>
            <Button
              size="small"
              variant="outlined"
              startIcon={<Icon icon="mdi:sync" />}
              onClick={() => setDialog('sync')}
              disabled={busy}
            >
              Sync this resource
            </Button>
          </span>
        </Tooltip>
      )}
      {restartable && (
        <Button
          size="small"
          variant="outlined"
          color="warning"
          startIcon={<Icon icon="mdi:restart" />}
          onClick={() => setDialog('restart')}
        >
          Restart
        </Button>
      )}
      {dialog === 'sync' && appItem && (
        <ConfirmDialog
          title={`Sync ${node.kind} ${node.name}`}
          confirmLabel="Sync"
          onClose={() => setDialog(null)}
          onConfirm={() =>
            run(
              () =>
                appItem.patch(
                  syncPatch({
                    resources: [resource],
                    syncOptions: (appItem.jsonData as ApplicationJson).spec?.syncPolicy
                      ?.syncOptions,
                  }) as never
                ),
              `Sync of ${node.kind} ${node.name} started`
            )
          }
        >
          <Typography variant="body2">
            Argo CD applies only this resource from {appItem.metadata.name}&apos;s target revision.
            Other resources are left as they are.
          </Typography>
        </ConfirmDialog>
      )}
      {dialog === 'restart' && (
        <ConfirmDialog
          title={`Restart ${node.kind} ${node.name}`}
          confirmLabel="Restart"
          color="warning"
          onClose={() => setDialog(null)}
          onConfirm={() => run(restart, `Restarting ${node.kind} ${node.name}`)}
        >
          <Typography variant="body2" sx={{ mb: 1.5 }}>
            Its pods are replaced one by one, as <code>kubectl rollout restart</code> does
            {cluster ? ` (cluster ${cluster})` : ''}.
          </Typography>
          <Alert severity="info">
            The restart adds an annotation to the pod template that Git does not have. Argo CD may
            show the {node.kind} as OutOfSync, and with self-heal it removes the annotation again
            (which starts one more rollout).
          </Alert>
        </ConfirmDialog>
      )}
    </>
  );
}

type DrawerTab = 'summary' | 'yaml' | 'changes' | 'events' | 'usedby';

function NodeDrawer({
  node,
  live,
  home,
  appItem,
  isRoot,
  related,
  onOpen,
  onClose,
}: {
  node: TreeNode;
  live?: LiveObjects | null;
  home?: AppHome;
  appItem?: Application;
  isRoot: boolean;
  /** Objects the node uses or is exposed by, and a way to open one. */
  related: RelatedObject[];
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const cluster = React.useContext(TargetClusterContext);
  // The Application itself lives where Argo CD runs; the rest in the destination, which may be a
  // cluster Headlamp does not know (null): then there is nothing live to show or link to.
  const unknown = cluster === null && !isRoot;
  const url = isRoot
    ? resourceURL(node.kind, node.name, node.namespace, home?.cluster)
    : unknown
    ? undefined
    : resourceURL(node.kind, node.name, node.namespace, cluster || undefined);
  const [tab, setTab] = React.useState<DrawerTab>('summary');
  const [logs, setLogs] = React.useState(false);
  React.useEffect(() => setTab('summary'), [node.id]);
  // Escape closes the panel, unless a dialog opened from it is handling the key.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const configLike = node.kind === 'ConfigMap' || node.kind === 'Secret';
  const tabs: Array<{ id: DrawerTab; label: string }> = [
    { id: 'summary', label: 'Summary' },
    ...(node.kind !== 'Application' && !unknown
      ? [{ id: 'yaml' as const, label: 'Live YAML' }]
      : []),
    ...(node.tracked && !isRoot && !unknown && node.kind !== 'Secret'
      ? [{ id: 'changes' as const, label: 'Changes' }]
      : []),
    ...(node.namespace && node.kind !== 'Application' && !unknown
      ? [{ id: 'events' as const, label: 'Events' }]
      : []),
    ...(configLike && live ? [{ id: 'usedby' as const, label: 'Used by' }] : []),
  ];
  return (
    <Drawer
      anchor="right"
      open
      // A side panel, not a modal: the tree stays clickable (another node opens right away) and
      // dialogs opened from here (logs, sync, restart) sit above it.
      variant="persistent"
      PaperProps={{
        // Above Headlamp's app bar (which sits at drawer + 1), below dialogs (modal).
        sx: { width: { xs: '100%', md: 640 }, p: 2, zIndex: theme => theme.zIndex.drawer + 2 },
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
        <Box sx={{ color: 'text.secondary', pt: 0.5 }}>
          <Icon icon={kindIcon(node.kind)} width={26} />
        </Box>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="h6" sx={{ wordBreak: 'break-all', lineHeight: 1.3 }}>
            {node.name}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {node.kind}
            {node.namespace ? ` · ${node.namespace}` : ''}
            {cluster ? ` · ${cluster}` : ''}
          </Typography>
        </Box>
        <Tooltip title="Copy name">
          <IconButton
            size="small"
            aria-label="Copy name"
            onClick={() => navigator.clipboard?.writeText(node.name)}
          >
            <Icon icon="mdi:content-copy" />
          </IconButton>
        </Tooltip>
        <IconButton size="small" aria-label="Close" onClick={onClose}>
          <Icon icon="mdi:close" />
        </IconButton>
      </Box>
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', my: 1.5 }}>
        {node.pod && (
          <Button
            size="small"
            variant="contained"
            startIcon={<Icon icon="mdi:text-box-outline" />}
            onClick={() => setLogs(true)}
          >
            Logs
          </Button>
        )}
        {url && (
          <Button
            size="small"
            variant={node.pod ? 'outlined' : 'contained'}
            component={RouterLink}
            to={url}
            startIcon={<Icon icon={node.kind === 'Pod' ? 'mdi:console' : 'mdi:open-in-new'} />}
          >
            {node.kind === 'Pod' ? 'Open pod (shell, YAML, …)' : `Open ${node.kind}`}
          </Button>
        )}
        <NodeActions key={node.id} node={node} appItem={appItem} isRoot={isRoot} />
      </Box>
      <Tabs
        value={tabs.some(t => t.id === tab) ? tab : 'summary'}
        onChange={(_, v) => setTab(v)}
        sx={{ borderBottom: 1, borderColor: 'divider', mb: 2 }}
      >
        {tabs.map(t => (
          <Tab key={t.id} value={t.id} label={t.label} />
        ))}
      </Tabs>
      {tab === 'summary' && <Summary node={node} related={related} onOpen={onOpen} />}
      {tab === 'yaml' && <LiveYaml node={node} />}
      {tab === 'changes' && <NodeChanges node={node} />}
      {tab === 'events' && node.namespace && (
        <NodeEvents kind={node.kind} name={node.name} namespace={node.namespace} />
      )}
      {tab === 'usedby' && configLike && live && (
        <UsedBy
          kind={node.kind as 'ConfigMap' | 'Secret'}
          name={node.name}
          namespace={node.namespace}
          live={live}
          home={home}
        />
      )}
      {logs && node.pod && <LogsDialog pod={node.pod} onClose={() => setLogs(false)} />}
    </Drawer>
  );
}

/**
 * Workloads and standalone pods in the same namespace that use a ConfigMap or Secret (volumes,
 * envFrom, env, pull secrets), with the Argo CD application that deploys each one. Built from the
 * objects already loaded for the tree; Secret contents are never read.
 */
function UsedBy({
  kind,
  name,
  namespace,
  live,
  home,
}: {
  kind: 'ConfigMap' | 'Secret';
  name: string;
  namespace?: string;
  live: LiveObjects;
  home?: AppHome;
}) {
  const users = usedBy(kind, name, namespace, [
    ...(live.objects || []),
    ...live.jobs,
    ...live.pods,
  ]);
  return (
    <Box>
      {users.length === 0 && (
        <Typography variant="body2" color="text.secondary">
          No Deployment, StatefulSet, DaemonSet, Job or pod in {namespace} uses this {kind}.
        </Typography>
      )}
      {users.map(u => {
        const owner = trackingApp(u.metadata);
        return (
          <Box
            key={`${u.kind}/${u.metadata.name}`}
            sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.75, flexWrap: 'wrap' }}
          >
            <Icon icon={kindIcon(u.kind || '')} width={16} />
            <Typography variant="body2" color="text.secondary">
              {kindShort(u.kind || '')}
            </Typography>
            <ResourceLink kind={u.kind || ''} name={u.metadata.name} namespace={namespace} />
            {owner && (
              <Typography variant="caption" color="text.secondary">
                · app{' '}
                <RouterLink
                  to={appURL(owner, home?.namespace, home?.cluster)}
                  style={{ color: 'inherit' }}
                >
                  {owner}
                </RouterLink>
              </Typography>
            )}
          </Box>
        );
      })}
    </Box>
  );
}

/** Recent events of one object, newest first (polled while the drawer shows them). */
function NodeEvents({ kind, name, namespace }: { kind: string; name: string; namespace: string }) {
  const cluster = useTargetCluster();
  const [events, setEvents] = React.useState<EventJson[] | null>(null);
  React.useEffect(() => {
    let alive = true;
    const selector = encodeURIComponent(`involvedObject.name=${name},involvedObject.kind=${kind}`);
    const load = () =>
      getFromCluster(
        `/api/v1/namespaces/${encodeURIComponent(namespace)}/events?fieldSelector=${selector}`,
        cluster
      )
        .then(res => alive && setEvents((res as { items?: EventJson[] }).items || []))
        .catch(() => alive && setEvents([]));
    setEvents(null);
    load();
    const t = setInterval(load, 15000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [cluster, kind, name, namespace]);
  const when = eventTime;
  const times = eventCount;
  const sorted = [...(events || [])].sort(newestFirst);
  return (
    <Box>
      {events === null && <Typography variant="body2">Loading…</Typography>}
      {events && sorted.length === 0 && (
        <Typography variant="body2" color="text.secondary">
          No recent events. Kubernetes keeps events for about an hour.
        </Typography>
      )}
      {sorted.slice(0, 50).map((e, i) => (
        <Box key={e.metadata.uid || i} sx={{ mb: 1.25 }}>
          <Typography
            variant="caption"
            sx={{
              color: e.type === 'Warning' ? warningText : 'text.secondary',
              fontWeight: 600,
            }}
          >
            {e.reason}
            {times(e) > 1 ? ` ×${times(e)}` : ''} · {age(when(e))} ago
          </Typography>
          <Typography variant="body2" sx={{ wordBreak: 'break-word' }}>
            {e.message}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

// ----- Tree -----

/** Ids of a node and its ancestors in the shown tree, to highlight the path from the app. */
function pathTo(tree: Tree, id: string | null): Set<string> {
  const ids = new Set<string>();
  let cur = id ? tree.nodes.get(id) : undefined;
  while (cur) {
    ids.add(cur.id);
    cur = cur.parent ? tree.nodes.get(cur.parent) : undefined;
  }
  return ids;
}

export function ResourceTree({
  tree,
  live,
  home,
  appItem,
  partial,
  onPanel,
  focus,
  onOpenPods,
}: {
  tree: Tree;
  live?: LiveObjects | null;
  home?: AppHome;
  /** The Application, for actions on single resources. */
  appItem?: Application;
  partial?: string;
  /** Told when the side panel opens or closes, so the page can make room for it. */
  onPanel?: (open: boolean) => void;
  /** Opens the panel for this node (seq changes each time it is asked). */
  focus?: { id: string; seq: number } | null;
  /** Shows the Pods tab (from a workload with many pods). */
  onOpenPods?: () => void;
}) {
  const theme = useTheme();
  const [prefs, setPrefs] = usePrefs();
  const [problemsOnly, setProblemsOnly] = React.useState(false);
  const [search, setSearch] = React.useState('');
  const [zoom, setZoom] = React.useState(1);
  const [autoFit, setAutoFit] = React.useState(true);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (focus) setSelectedId(focus.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.seq]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  React.useEffect(() => () => onPanel?.(false), []);
  const box = React.useRef<HTMLDivElement>(null);
  const q = search.trim().toLowerCase();

  // A search opens the groups that contain a match.
  const collapsed = React.useMemo(() => {
    const open = categoriesMatching(tree, q);
    return new Set(prefs.collapsed.filter(c => !open.has(c)));
  }, [tree, q, prefs.collapsed]);
  const view = React.useMemo(
    () => viewTree(tree, { collapsed, foldPods: prefs.foldPods }),
    [tree, collapsed, prefs.foldPods]
  );
  const visible = React.useMemo(
    () => (problemsOnly ? filterTree(view, isProblem) : null),
    [view, problemsOnly]
  );
  const layout = React.useMemo(() => layoutLanes(view, visible, SIZE, heightOf), [view, visible]);
  // Traffic between the objects of the whole tree relates them, even inside folded groups;
  // the lines drawn are those between objects on screen, when asked for.
  const links = React.useMemo(() => networkEdges(tree, tree, live), [tree, live]);
  const net = React.useMemo(
    () => (prefs.network ? networkEdges(view, tree, live) : []),
    [prefs.network, view, tree, live]
  );
  const highlighted = React.useMemo(() => pathTo(view, selectedId), [view, selectedId]);
  // What the selected object uses or is exposed by, outlined across the lanes.
  const relatedList = React.useMemo(
    () => relatedObjects(tree, links, selectedId),
    [tree, links, selectedId]
  );
  const traffic = prefs.view === 'traffic';
  const trafficFull = React.useMemo(() => trafficModel(tree, live, links), [tree, live, links]);
  const trafficShown = React.useMemo(
    () => (problemsOnly ? problemsOnlyTraffic(trafficFull) : trafficFull),
    [trafficFull, problemsOnly]
  );
  const podNamespaces = React.useMemo(
    () =>
      traffic
        ? [...new Set(trafficFull.workloads.flatMap(w => w.pods.map(p => p.namespace || '')))]
            .filter(Boolean)
            .sort()
        : [],
    [traffic, trafficFull]
  );
  const usage = usePodMetrics(podNamespaces);
  const trafficLayout = React.useMemo(
    () => layoutTraffic(trafficShown, !!usage),
    [trafficShown, usage]
  );
  const relatedFull = React.useMemo(() => new Set(relatedList.map(r => r.id)), [relatedList]);
  const related = React.useMemo(
    () => relatedIds(view, tree, links, selectedId),
    [view, tree, links, selectedId]
  );

  // Fit the width of the tree to the box, never above 100%.
  const canvasWidth = traffic ? trafficLayout.width : layout.width;
  const canvasHeight = traffic ? trafficLayout.height : layout.height;
  const fit = React.useCallback(() => {
    const w = box.current?.clientWidth;
    if (!w || !canvasWidth) return;
    setZoom(Math.max(0.4, Math.min(1, (w - 32) / canvasWidth)));
  }, [canvasWidth]);
  React.useEffect(() => {
    if (autoFit) fit();
  }, [autoFit, fit]);
  // The box narrows when the side panel opens and widens when it closes: refit then too.
  React.useEffect(() => {
    const el = box.current;
    if (!autoFit || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => fit());
    ro.observe(el);
    return () => ro.disconnect();
  }, [autoFit, fit]);
  // Bring the selected card into view sideways (the box scrolls when the canvas is wider than
  // it), once the page has made room for the panel.
  React.useEffect(() => {
    const root = box.current;
    if (!root || !selectedId) return;
    const t = setTimeout(() => {
      const el = [...root.querySelectorAll<HTMLElement>('[data-nid]')].find(
        e => e.dataset.nid === selectedId && e.getClientRects().length > 0
      );
      if (!el) return;
      const r = el.getBoundingClientRect();
      const b = root.getBoundingClientRect();
      if (r.left < b.left || r.right > b.right)
        root.scrollLeft += (r.left + r.right) / 2 - (b.left + b.right) / 2;
    }, 250);
    return () => clearTimeout(t);
  }, [selectedId]);

  const matches = (n: TreeNode): boolean =>
    !q ||
    n.name.toLowerCase().includes(q) ||
    n.kind.toLowerCase().includes(q) ||
    (n.members || []).some(matches) ||
    (n.pods || []).some(matches);
  const counts = React.useMemo(() => {
    const m = new Map<Category, number>();
    for (const id of tree.nodes.get(tree.root)!.children) {
      const c = categoryOf(tree.nodes.get(id)!.kind);
      m.set(c, (m.get(c) || 0) + 1);
    }
    return m;
  }, [tree]);
  const selected = selectedId ? tree.nodes.get(selectedId) : undefined;
  const panelOpen = !!selected;
  React.useEffect(() => {
    onPanel?.(panelOpen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelOpen]);
  const problemCount = [...tree.nodes.values()].filter(isProblem).length;
  const allOpen = prefs.collapsed.length === 0;

  const onSelect = (n: TreeNode) => {
    if (n.kind === 'Group' && n.category) {
      setPrefs({ collapsed: prefs.collapsed.filter(c => c !== n.category) });
      return;
    }
    setSelectedId(n.id === selectedId ? null : n.id);
  };
  const toggleCategory = (c: Category) =>
    setPrefs({
      collapsed: prefs.collapsed.includes(c)
        ? prefs.collapsed.filter(x => x !== c)
        : [...prefs.collapsed, c],
    });
  const appName = tree.nodes.get(tree.root)!.name;

  const edgeColor = theme.palette.mode === 'dark' ? '#5a6270' : '#b8c0cc';
  const netColor = theme.palette.info.main;
  const zoomBy = (d: number) => {
    setAutoFit(false);
    setZoom(z => Math.min(1.5, Math.max(0.4, Math.round((z + d) * 10) / 10)));
  };

  return (
    <Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, mb: 1 }}>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={prefs.view}
          onChange={(_, v) => v && setPrefs({ view: v })}
          aria-label="View"
        >
          <ToggleButton value="traffic" sx={{ px: 1.5, gap: 0.75 }}>
            <Icon icon="mdi:transit-connection-variant" width={18} />
            Traffic
          </ToggleButton>
          <ToggleButton value="tree" sx={{ px: 1.5, gap: 0.75 }}>
            <Icon icon="mdi:file-tree-outline" width={18} />
            Tree
          </ToggleButton>
        </ToggleButtonGroup>
        <TextField
          size="small"
          placeholder="Filter by name or kind"
          value={search}
          onChange={e => setSearch(e.target.value)}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <Icon icon="mdi:magnify" />
              </InputAdornment>
            ),
          }}
          sx={{ minWidth: 240 }}
        />
        <FormControlLabel
          control={
            <Toggle checked={problemsOnly} onChange={e => setProblemsOnly(e.target.checked)} />
          }
          label={`Problems only (${problemCount})`}
        />
        <Box sx={{ flex: 1 }} />
        <Box sx={{ display: 'flex', alignItems: 'center' }}>
          <IconButton aria-label="Zoom out" onClick={() => zoomBy(-0.1)}>
            <Icon icon="mdi:minus" />
          </IconButton>
          <Typography variant="body2" sx={{ width: 44, textAlign: 'center' }}>
            {Math.round(zoom * 100)}%
          </Typography>
          <IconButton aria-label="Zoom in" onClick={() => zoomBy(0.1)}>
            <Icon icon="mdi:plus" />
          </IconButton>
          <Button
            size="small"
            onClick={() => {
              setAutoFit(true);
              fit();
            }}
          >
            Fit
          </Button>
          <Button
            size="small"
            onClick={() => {
              setAutoFit(false);
              setZoom(1);
            }}
          >
            100%
          </Button>
        </Box>
      </Box>
      {traffic && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, mb: 2 }}>
          <FormControlLabel
            control={
              <Toggle
                size="small"
                checked={prefs.animate}
                onChange={e => setPrefs({ animate: e.target.checked })}
              />
            }
            label="Animate traffic"
          />
          {(
            [
              ['networking', 'Networking'],
              ['workloads', 'Workloads'],
              ['config', 'Config'],
              ['secret', 'Secrets'],
              ['storage', 'Storage'],
              ['access', 'Access'],
            ] as const
          ).map(([k, label]) => (
            <Box key={k} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75 }}>
              <Box sx={{ width: 10, height: 10, borderRadius: '2px', bgcolor: COLOR[k] }} />
              <Typography variant="caption" color="text.secondary">
                {label}
              </Typography>
            </Box>
          ))}
          <Typography variant="caption" color="text.secondary">
            Moving lines carry traffic; red dashed lines lead to no ready pod.
          </Typography>
        </Box>
      )}
      <Box
        sx={{
          display: traffic ? 'none' : 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 1,
          mb: 2,
        }}
      >
        <Typography variant="body2" color="text.secondary" sx={{ mr: 0.5 }}>
          Show:
        </Typography>
        {CATEGORIES.filter(c => counts.get(c)).map(c => {
          const open = !prefs.collapsed.includes(c);
          return (
            <Chip
              key={c}
              size="small"
              icon={<Icon icon={CATEGORY_ICON[c]} width={16} />}
              label={`${CATEGORY_LABEL[c]} (${counts.get(c)})`}
              color={open ? 'primary' : 'default'}
              variant={open ? 'filled' : 'outlined'}
              onClick={() =>
                setPrefs({
                  collapsed: open ? [...prefs.collapsed, c] : prefs.collapsed.filter(x => x !== c),
                })
              }
              aria-pressed={open}
            />
          );
        })}
        <Button
          size="small"
          onClick={() => setPrefs({ collapsed: allOpen ? DEFAULT_COLLAPSED : [] })}
        >
          {allOpen ? 'Group supporting objects' : 'Show all'}
        </Button>
        <Divider orientation="vertical" flexItem />
        <FormControlLabel
          control={
            <Toggle
              size="small"
              checked={prefs.foldPods}
              onChange={e => setPrefs({ foldPods: e.target.checked })}
            />
          }
          label="Pods as squares"
        />
        <FormControlLabel
          control={
            <Toggle
              size="small"
              checked={prefs.network}
              onChange={e => setPrefs({ network: e.target.checked })}
            />
          }
          label="Traffic links"
        />
        {layout.rail && (
          <Typography variant="caption" color="text.secondary">
            Click a section on the right to open or fold it.
          </Typography>
        )}
      </Box>
      {partial && (
        <Alert severity="info" sx={{ mb: 2 }}>
          {partial}
        </Alert>
      )}
      <Box
        ref={box}
        sx={{
          overflowX: 'auto',
          overflowY: 'hidden',
          border: 1,
          borderColor: 'divider',
          borderRadius: 1.5,
          p: 2,
          bgcolor: theme.palette.mode === 'dark' ? 'rgba(255,255,255,0.02)' : 'rgba(0,0,0,0.015)',
        }}
      >
        <Box sx={{ position: 'relative', width: canvasWidth * zoom, height: canvasHeight * zoom }}>
          {traffic && (
            <Box
              sx={{
                position: 'absolute',
                inset: 0,
                width: canvasWidth,
                height: canvasHeight,
                transform: `scale(${zoom})`,
                transformOrigin: '0 0',
              }}
            >
              <TrafficView
                model={trafficShown}
                layout={trafficLayout}
                appName={appName}
                selectedId={selectedId}
                related={relatedFull}
                usage={usage}
                query={q}
                animate={prefs.animate}
                onSelect={id => setSelectedId(id === selectedId ? null : id)}
                onOpenPods={onOpenPods}
              />
            </Box>
          )}
          <Box
            sx={{
              display: traffic ? 'none' : 'block',
              position: 'absolute',
              inset: 0,
              width: layout.width,
              height: layout.height,
              transform: `scale(${zoom})`,
              transformOrigin: '0 0',
            }}
          >
            {layout.lanes.map(l => (
              <Box
                key={l.label + l.x}
                sx={{
                  position: 'absolute',
                  left: l.x + 2,
                  top: 0,
                  height: layout.top - 6,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 0.75,
                }}
              >
                <Typography sx={{ fontSize: '0.75rem', fontWeight: 600, color: 'text.secondary' }}>
                  {l.label}
                </Typography>
                {l.count !== undefined && (
                  <Box
                    component="span"
                    sx={{
                      px: 0.75,
                      borderRadius: 8,
                      fontSize: '0.7rem',
                      lineHeight: '18px',
                      color: 'text.secondary',
                      bgcolor: 'action.hover',
                    }}
                  >
                    {l.count}
                  </Box>
                )}
              </Box>
            ))}
            <svg
              width={layout.width}
              height={layout.height}
              style={{ position: 'absolute', inset: 0, overflow: 'visible' }}
              aria-hidden
            >
              {layout.edges.map(({ from, to }) => {
                const x1 = from.x + SIZE.w;
                const y1 = from.y + SIZE.h / 2;
                const x2 = to.x;
                const y2 = to.y + SIZE.h / 2;
                const mx = (x1 + x2) / 2;
                const on = highlighted.has(to.node.id) && highlighted.has(from.node.id);
                return (
                  <path
                    key={`${from.node.id}->${to.node.id}`}
                    d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`}
                    fill="none"
                    stroke={on ? theme.palette.primary.main : edgeColor}
                    strokeWidth={on ? 2.5 : 1.5}
                  />
                );
              })}
              {net.map(({ from, to }) => {
                const a = layout.slots.get(from);
                const b = layout.slots.get(to);
                if (!a || !b) return null;
                const y1 = a.y + a.h / 2;
                const y2 = b.y + b.h / 2;
                // Same column (Ingress → Service in the rail): a loop on its right side.
                // Otherwise from the facing sides: a Service in the rail points back left to the
                // workload it sends traffic to.
                const leftward = b.x < a.x;
                const x1 = leftward ? a.x : a.x + a.w;
                const x2 = leftward ? b.x + b.w : b.x;
                const d =
                  a.x === b.x
                    ? `M${a.x + a.w},${y1} C${a.x + a.w + 36},${y1} ${a.x + a.w + 36},${y2} ${
                        b.x + b.w
                      },${y2}`
                    : `M${x1},${y1} C${(x1 + x2) / 2},${y1} ${(x1 + x2) / 2},${y2} ${x2},${y2}`;
                return (
                  <path
                    key={`net:${from}->${to}`}
                    d={d}
                    fill="none"
                    stroke={netColor}
                    strokeOpacity={0.7}
                    strokeWidth={1.5}
                    strokeDasharray="5 4"
                  />
                );
              })}
            </svg>
            {layout.rail?.sections.map(sec => (
              <RailSectionView
                key={sec.category}
                section={sec}
                x={layout.rail!.x}
                prefixes={[appName]}
                selectedId={selectedId}
                related={related}
                matches={matches}
                onToggle={() => toggleCategory(sec.category)}
                onSelect={n => setSelectedId(n.id === selectedId ? null : n.id)}
              />
            ))}
            {layout.placed.map(p => (
              <Box
                key={p.node.id}
                data-nid={p.node.id}
                sx={{ position: 'absolute', left: p.x, top: p.y }}
              >
                <NodeCard
                  node={p.node}
                  prefixes={[
                    appName,
                    p.node.parent ? view.nodes.get(p.node.parent)?.name || '' : '',
                  ]}
                  selected={p.node.id === selectedId}
                  related={related.has(p.node.id)}
                  selectedId={selectedId}
                  dimmed={!matches(p.node)}
                  onSelect={() => onSelect(p.node)}
                  onSelectPod={id => setSelectedId(id)}
                />
              </Box>
            ))}
          </Box>
        </Box>
      </Box>
      {!traffic && prefs.network && net.length > 0 && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
          Dashed blue lines show traffic: Ingress → Service by backend, Service → pods by label
          selector.
        </Typography>
      )}
      {selected && (
        <NodeDrawer
          node={selected}
          live={live}
          home={home}
          appItem={appItem}
          isRoot={selected.id === tree.root}
          related={relatedList}
          onOpen={id => setSelectedId(id)}
          onClose={() => setSelectedId(null)}
        />
      )}
    </Box>
  );
}

/**
 * Shared UI: status badges, kind icons, links and the hooks that load Argo CD objects and the
 * live objects below them.
 */
import { Icon } from '@iconify/react';
import { ApiProxy, K8s, Router, Utils } from '@kinvolk/headlamp-plugin/lib';
import {
  Alert,
  Box,
  Chip,
  Link as MuiLink,
  Switch,
  SwitchProps,
  Theme,
  Tooltip,
  Typography,
} from '@mui/material';
import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { WindowState, windowState } from '../model/syncwindows';
import { LiveObjects } from '../model/tree';
import {
  ApplicationJson,
  AppProjectJson,
  HealthStatus,
  KubeJson,
  PodJson,
  ReplicaSetJson,
  SyncStatus,
} from '../model/types';
import { Application, AppProject, ROUTES } from '../resources';

// ----- Status -----

export const HEALTH: Record<HealthStatus, { color: string; icon: string }> = {
  Healthy: { color: '#18be94', icon: 'mdi:heart' },
  Progressing: { color: '#0dadea', icon: 'mdi:circle-slice-5' },
  Degraded: { color: '#e96d76', icon: 'mdi:heart-broken' },
  Suspended: { color: '#8a8f98', icon: 'mdi:pause-circle' },
  Missing: { color: '#f4c030', icon: 'mdi:ghost-outline' },
  Unknown: { color: '#8a8f98', icon: 'mdi:help-circle-outline' },
};

/**
 * Text colours for problems that stay readable (at least 4.5:1) on both Headlamp themes: the
 * theme's own error and warning colours are too dark for small text on the dark theme.
 */
export const errorText = (t: Theme) => (t.palette.mode === 'dark' ? '#ff8f8f' : '#b3261e');
export const warningText = (t: Theme) => (t.palette.mode === 'dark' ? '#ffcb52' : '#8a5a00');

export const SYNC: Record<SyncStatus, { color: string; icon: string; label: string }> = {
  Synced: { color: '#18be94', icon: 'mdi:check-circle', label: 'Synced' },
  OutOfSync: { color: '#f4c030', icon: 'mdi:arrow-up-circle', label: 'OutOfSync' },
  Unknown: { color: '#8a8f98', icon: 'mdi:help-circle-outline', label: 'Unknown' },
};

function Badge({
  color,
  icon,
  label,
  tooltip,
  iconOnly,
  spin,
}: {
  color: string;
  icon: string;
  label: string;
  tooltip?: string;
  iconOnly?: boolean;
  spin?: boolean;
}) {
  const content = (
    <Box
      component="span"
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 0.5,
        color,
        fontWeight: 500,
        fontSize: '0.875rem',
        whiteSpace: 'nowrap',
        '& .spin': { animation: 'argocdgitops-spin 2s linear infinite' },
        '@keyframes argocdgitops-spin': { to: { transform: 'rotate(360deg)' } },
      }}
    >
      <Icon
        icon={icon}
        width={18}
        className={spin ? 'spin' : undefined}
        aria-label={iconOnly ? label : undefined}
        aria-hidden={!iconOnly}
      />
      {!iconOnly && label}
    </Box>
  );
  const title = tooltip ? `${label}: ${tooltip}` : iconOnly ? label : '';
  return title ? (
    <Tooltip title={title}>
      <span>{content}</span>
    </Tooltip>
  ) : (
    content
  );
}

export function HealthBadge({
  status,
  message,
  iconOnly,
}: {
  status?: HealthStatus;
  message?: string;
  iconOnly?: boolean;
}) {
  const s = status && HEALTH[status] ? status : 'Unknown';
  return (
    <Badge
      {...HEALTH[s]}
      label={s}
      tooltip={message}
      iconOnly={iconOnly}
      spin={s === 'Progressing'}
    />
  );
}

export function SyncBadge({ status, iconOnly }: { status?: SyncStatus; iconOnly?: boolean }) {
  const s = status && SYNC[status] ? status : 'Unknown';
  return <Badge {...SYNC[s]} iconOnly={iconOnly} />;
}

// ----- Kinds -----

const KIND_ICONS: Record<string, string> = {
  Application: 'simple-icons:argo',
  ApplicationSet: 'mdi:layers-outline',
  AppProject: 'mdi:folder-cog-outline',
  Deployment: 'mdi:rocket-launch-outline',
  StatefulSet: 'mdi:database-outline',
  DaemonSet: 'mdi:server-outline',
  ReplicaSet: 'mdi:content-copy',
  Pod: 'mdi:cube-outline',
  Job: 'mdi:briefcase-outline',
  CronJob: 'mdi:clock-outline',
  Service: 'mdi:lan',
  Ingress: 'mdi:web',
  HTTPRoute: 'mdi:web',
  ConfigMap: 'mdi:file-cog-outline',
  Secret: 'mdi:key-outline',
  PersistentVolumeClaim: 'mdi:harddisk',
  ServiceAccount: 'mdi:account-outline',
  Role: 'mdi:shield-account-outline',
  RoleBinding: 'mdi:shield-account-outline',
  ClusterRole: 'mdi:shield-account-outline',
  ClusterRoleBinding: 'mdi:shield-account-outline',
  Namespace: 'mdi:folder-outline',
};

export function kindIcon(kind: string): string {
  return KIND_ICONS[kind] || 'mdi:circle-outline';
}

/** Short kind label as Argo CD shows it in the tree ("deploy", "svc", …). */
const KIND_SHORT: Record<string, string> = {
  Deployment: 'deploy',
  StatefulSet: 'sts',
  DaemonSet: 'ds',
  ReplicaSet: 'rs',
  Pod: 'pod',
  Service: 'svc',
  Ingress: 'ing',
  ConfigMap: 'cm',
  Secret: 'secret',
  PersistentVolumeClaim: 'pvc',
  ServiceAccount: 'sa',
  CronJob: 'cronjob',
  Job: 'job',
  Application: 'app',
  Namespace: 'ns',
  HorizontalPodAutoscaler: 'hpa',
  NetworkPolicy: 'netpol',
};

export function kindShort(kind: string): string {
  return KIND_SHORT[kind] || kind.toLowerCase();
}

// ----- Target cluster -----

/**
 * The Headlamp cluster that holds an application's live objects (its destination), for the
 * components below the app page: tree, pods, logs, events and links. Undefined (no provider)
 * means the cluster being viewed; null means the destination is a cluster Headlamp does not know,
 * so nothing live can be read or linked.
 */
export const TargetClusterContext = React.createContext<string | null | undefined>(undefined);

/** The cluster holding the live objects, or null when Headlamp does not know it. */
export function useLiveCluster(): string | null {
  const c = React.useContext(TargetClusterContext);
  return c === undefined ? Utils.getCluster() || '' : c;
}

/** The cluster to read live objects from: the app's destination, else the one being viewed. */
export function useTargetCluster(): string {
  return useLiveCluster() || '';
}

/** A raw API GET against the given cluster (the cluster being viewed when empty). */
export function getFromCluster(path: string, cluster: string): Promise<unknown> {
  return cluster ? ApiProxy.clusterRequest(path, { cluster }) : ApiProxy.request(path);
}

// ----- Links -----

export function appURL(name: string, namespace?: string, cluster?: string): string {
  return Router.createRouteURL(ROUTES.app, {
    name,
    namespace: namespace || 'argocd',
    ...(cluster ? { cluster } : {}),
  });
}

/**
 * Headlamp's own detail page for a core kind, or undefined for kinds it does not know. With a
 * cluster, the link opens the object in that cluster.
 */
export function resourceURL(
  kind: string,
  name: string,
  namespace?: string,
  cluster?: string
): string | undefined {
  if (kind === 'Application') return appURL(name, namespace, cluster);
  // Headlamp's resource classes are heterogeneous; only construction and the link are used.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cls = (K8s.ResourceClasses as Record<string, any>)[kind];
  if (!cls) return undefined;
  if (cls.isNamespaced && !namespace) return undefined;
  try {
    const obj = new cls(
      {
        kind,
        apiVersion: Array.isArray(cls.apiVersion) ? cls.apiVersion[0] : cls.apiVersion,
        metadata: { name, ...(cls.isNamespaced ? { namespace } : {}) },
      },
      cluster || undefined
    );
    const url: string = obj.getDetailsLink();
    // Headlamp prefixes every cluster being viewed ("/c/a+b/…"); the object lives in one.
    return cluster ? url.replace(/^\/c\/[^/]+\//, `/c/${encodeURIComponent(cluster)}/`) : url;
  } catch {
    return undefined;
  }
}

export function ResourceLink({
  kind,
  name,
  namespace,
  children,
}: {
  kind: string;
  name: string;
  namespace?: string;
  children?: React.ReactNode;
}) {
  const cluster = React.useContext(TargetClusterContext);
  // An object in a cluster Headlamp does not know has no page to link to.
  const url = cluster === null ? undefined : resourceURL(kind, name, namespace, cluster);
  const text = children ?? name;
  return url ? (
    <MuiLink component={RouterLink} to={url}>
      {text}
    </MuiLink>
  ) : (
    <span>{text}</span>
  );
}

export function KindChip({ kind }: { kind: string }) {
  return (
    <Chip
      size="small"
      variant="outlined"
      icon={<Icon icon={kindIcon(kind)} width={14} />}
      label={kind}
      sx={{ height: 22, fontSize: '0.75rem' }}
    />
  );
}

export function Mono({ children }: { children: React.ReactNode }) {
  return (
    <Typography component="span" sx={{ fontFamily: 'monospace', fontSize: '0.85rem' }}>
      {children}
    </Typography>
  );
}

// ----- Data -----

/**
 * All Applications, live. The list watch keeps it current; the slow refetch is a safety net for
 * setups where watch events do not arrive (some proxies drop them).
 */
export function useApplications(namespace?: string) {
  const [items, error] = Application.useList({
    ...(namespace ? { namespace } : {}),
    refetchInterval: 15000,
  });
  const apps = React.useMemo(
    () =>
      items
        ? items.map(i => {
            if (i.cluster) appCluster.set(i.jsonData, i.cluster);
            return i.jsonData;
          })
        : null,
    [items]
  );
  return { items, apps, error };
}

/** The Headlamp cluster each listed Application's JSON came from (several may be viewed). */
const appCluster = new WeakMap<object, string>();

/** Link to an application's page in the cluster it was listed from. */
export function appLink(app: { metadata: { name: string; namespace?: string } }): string {
  return appURL(app.metadata.name, app.metadata.namespace, appCluster.get(app));
}

/** True when the error means the Argo CD CRDs are not installed. */
export function isNotFound(error: unknown): boolean {
  const e = error as { status?: number; message?: string } | null;
  return !!e && (e.status === 404 || /not found|404/i.test(e.message || ''));
}

// ----- Argo CD on other clusters -----

/** Per-session answer to "does this cluster serve argoproj.io/v1alpha1?". */
const argoServed = new Map<string, Promise<boolean>>();

/**
 * Whether Argo CD's API group is served on a cluster, from Kubernetes API discovery, which every
 * signed-in user may read (no CRD permission needed). Cached for the session.
 */
export function hasArgoCD(cluster: string): Promise<boolean> {
  if (!argoServed.has(cluster)) {
    argoServed.set(
      cluster,
      getFromCluster('/apis/argoproj.io/v1alpha1', cluster)
        .then(r => ((r as { resources?: unknown[] })?.resources || []).length > 0)
        .catch(() => {
          // Maybe the cluster was unreachable for a moment: ask again next time.
          argoServed.delete(cluster);
          return false;
        })
    );
  }
  return argoServed.get(cluster)!;
}

/**
 * The Headlamp clusters that serve Argo CD's API, the one being viewed first; null while checking.
 */
export function useArgoClusters(): string[] | null {
  const viewed = Utils.getCluster() || '';
  const all = Object.keys(K8s.useClustersConf() || {}).sort();
  const key = all.join(',');
  const [found, setFound] = React.useState<string[] | null>(null);
  React.useEffect(() => {
    let alive = true;
    Promise.all(all.map(c => hasArgoCD(c).then(ok => (ok ? c : null)))).then(list => {
      if (!alive) return;
      const withArgo = list.filter((c): c is string => !!c);
      setFound([...withArgo.filter(c => c === viewed), ...withArgo.filter(c => c !== viewed)]);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, viewed]);
  return found;
}

/**
 * Shown when Argo CD is not installed in the cluster being viewed: names the other Headlamp
 * clusters that have it, with links to the same page there.
 */
export function NotInstalled({ route }: { route: string }) {
  const viewed = Utils.getCluster() || '';
  const clusters = Object.keys(K8s.useClustersConf() || {})
    .filter(c => c !== viewed)
    .sort();
  const key = clusters.join(',');
  const [withArgo, setWithArgo] = React.useState<string[] | null>(null);
  React.useEffect(() => {
    let alive = true;
    Promise.all(clusters.map(c => hasArgoCD(c).then(ok => (ok ? c : null)))).then(
      found => alive && setWithArgo(found.filter((c): c is string => !!c))
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return (
    <Alert severity="info">
      Argo CD is not installed in cluster <strong>{viewed}</strong> (the argoproj.io API is not
      served here).
      {withArgo === null && clusters.length > 0 && ' Looking for it in your other clusters…'}
      {withArgo && withArgo.length > 0 && (
        <>
          {' '}
          It is installed in{' '}
          {withArgo.map((c, i) => (
            <React.Fragment key={c}>
              {i > 0 && ', '}
              <MuiLink component={RouterLink} to={Router.createRouteURL(route, { cluster: c })}>
                {c}
              </MuiLink>
            </React.Fragment>
          ))}
          . Applications that deploy here are managed from there, and their pages show this
          cluster&apos;s live objects.
        </>
      )}
      {withArgo && withArgo.length === 0 && ' None of your other clusters in Headlamp has it.'}
    </Alert>
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const classes = () => K8s.ResourceClasses as Record<string, any>;

/**
 * Plain JSON of one kind in one namespace, tagged with its kind (list items carry none). A list
 * the user may not read resolves to an empty list instead of loading forever.
 */
function useNsList<J extends KubeJson>(
  kind: string,
  namespace: string,
  cluster: string
): J[] | null {
  const cls = classes()[kind];
  const [items, error] = cls.useList({
    namespace,
    ...(cluster ? { cluster } : {}),
    refetchInterval: 30000,
  });
  return React.useMemo(() => {
    if (items) return (items as Array<{ jsonData: J }>).map(i => ({ ...i.jsonData, kind }));
    return error ? [] : null;
  }, [items, error, kind]);
}

/** Kinds whose live copies give tracked resources their health and status facts. */
const TRACKED_KINDS = [
  'Deployment',
  'StatefulSet',
  'DaemonSet',
  'Service',
  'PersistentVolumeClaim',
  'Ingress',
];

/** Loads the live objects of one namespace and reports them upwards. */
function NamespaceLoader({
  namespace,
  cluster,
  onData,
}: {
  namespace: string;
  cluster: string;
  onData: (ns: string, data: LiveObjects | null) => void;
}) {
  const pods = useNsList<PodJson>('Pod', namespace, cluster);
  const replicaSets = useNsList<ReplicaSetJson>('ReplicaSet', namespace, cluster);
  const jobs = useNsList<KubeJson>('Job', namespace, cluster);
  // A fixed list of kinds, so the number of hooks never changes.
  const deployments = useNsList<KubeJson>(TRACKED_KINDS[0], namespace, cluster);
  const statefulSets = useNsList<KubeJson>(TRACKED_KINDS[1], namespace, cluster);
  const daemonSets = useNsList<KubeJson>(TRACKED_KINDS[2], namespace, cluster);
  const services = useNsList<KubeJson>(TRACKED_KINDS[3], namespace, cluster);
  const pvcs = useNsList<KubeJson>(TRACKED_KINDS[4], namespace, cluster);
  const ingresses = useNsList<KubeJson>(TRACKED_KINDS[5], namespace, cluster);
  React.useEffect(() => {
    const parts = [
      pods,
      replicaSets,
      jobs,
      deployments,
      statefulSets,
      daemonSets,
      services,
      pvcs,
      ingresses,
    ];
    onData(
      `${cluster}|${namespace}`,
      parts.every(Boolean)
        ? {
            pods: pods!,
            replicaSets: replicaSets!,
            jobs: jobs!,
            objects: [
              ...deployments!,
              ...statefulSets!,
              ...daemonSets!,
              ...services!,
              ...pvcs!,
              ...ingresses!,
            ],
          }
        : null
    );
  }, [
    cluster,
    namespace,
    pods,
    replicaSets,
    jobs,
    deployments,
    statefulSets,
    daemonSets,
    services,
    pvcs,
    ingresses,
    onData,
  ]);
  return null;
}

/**
 * Live objects of the given namespaces, merged. Returns the loader elements to render (one per
 * namespace keeps the hook count stable) and the data once every namespace has loaded.
 */
export function useLiveObjects(
  namespaces: string[],
  cluster: string
): {
  loaders: React.ReactNode;
  live: LiveObjects | null;
} {
  // Keyed by "cluster|namespace", so data from another cluster is never mixed in.
  const [byNs, setByNs] = React.useState<Record<string, LiveObjects | null>>({});
  const onData = React.useCallback((id: string, data: LiveObjects | null) => {
    setByNs(prev => (prev[id] === data ? prev : { ...prev, [id]: data }));
  }, []);
  const key = `${cluster}|${namespaces.join(',')}`;
  const live = React.useMemo(() => {
    if (namespaces.length === 0) return null;
    const parts = namespaces.map(ns => byNs[`${cluster}|${ns}`]);
    if (parts.some(p => !p)) return null;
    return {
      pods: parts.flatMap(p => p!.pods),
      replicaSets: parts.flatMap(p => p!.replicaSets),
      jobs: parts.flatMap(p => p!.jobs),
      objects: parts.flatMap(p => p!.objects || []),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, byNs]);
  const loaders = namespaces.map(ns => (
    <NamespaceLoader key={`${cluster}|${ns}`} namespace={ns} cluster={cluster} onData={onData} />
  ));
  return { loaders, live };
}

// ----- Permissions -----

const permissionCache = new Map<string, Promise<boolean>>();

/**
 * Whether the user may `verb` Applications in the item's namespace. One
 * SelfSubjectAccessReview per namespace and verb, shared by every card on the page, instead of
 * one per application.
 */
export function useAppPermission(item: Application | null | undefined, verb: string): boolean {
  const [allowed, setAllowed] = React.useState(false);
  const key = item ? `${item.cluster}/${verb}/${item.metadata.namespace || ''}` : '';
  // The item object changes on every refetch; only a change of cluster, namespace or verb asks again.
  const itemRef = React.useRef(item);
  itemRef.current = item;
  React.useEffect(() => {
    // Never keep the answer for another namespace while the new one loads.
    setAllowed(false);
    const current = itemRef.current;
    if (!key || !current) return;
    let alive = true;
    if (!permissionCache.has(key)) {
      permissionCache.set(
        key,
        current
          .getAuthorization(verb)
          .then((r: { status?: { allowed?: boolean } }) => !!r?.status?.allowed)
          .catch(() => {
            permissionCache.delete(key);
            return false;
          })
      );
      // Permissions can change: forget the answer after a minute.
      setTimeout(() => permissionCache.delete(key), 60000);
    }
    permissionCache.get(key)!.then(v => alive && setAllowed(v));
    return () => {
      alive = false;
    };
  }, [key, verb]);
  return allowed;
}

// ----- Sync windows -----

/**
 * Whether the sync windows of the application's project block syncing it now; re-evaluated
 * every minute. Null while the project loads or when it cannot be read.
 */
export function useSyncWindows(item: Application | null | undefined): WindowState | null {
  const app = item?.jsonData as ApplicationJson | undefined;
  const [projects] = AppProject.useList({
    namespace: item?.metadata.namespace,
    ...(item?.cluster ? { cluster: item.cluster } : {}),
  });
  const [now, setNow] = React.useState(Date.now());
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);
  const name = app?.spec?.project || 'default';
  const project = (projects || []).find(p => p.metadata.name === name)?.jsonData as
    | AppProjectJson
    | undefined;
  const minute = Math.floor(now / 60000);
  return React.useMemo(
    () => (app && project ? windowState(project.spec?.syncWindows, app, now) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [app, project, minute]
  );
}

const when = (t?: number) =>
  t ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';

/** Warning shown while sync windows block the application. */
export function SyncWindowNote({ state }: { state: WindowState | null }) {
  if (!state?.autoBlocked) return null;
  return (
    <Alert severity={state.manualBlocked ? 'warning' : 'info'} sx={{ mb: 2 }}>
      {state.message}
      {state.until ? `, until ${when(state.until)}` : ''}.{' '}
      {state.manualBlocked
        ? 'Argo CD refuses syncs until then.'
        : 'Automated syncs wait until then.'}
    </Alert>
  );
}

// ----- Toggle -----

/** Green track when on. */
const TOGGLE_ON = '#18be94';

/**
 * A switch whose state reads at a glance: green track when on, grey track and a dimmer knob
 * when off (the default switch looks almost the same either way in a dark theme).
 */
export function Toggle(props: SwitchProps) {
  return (
    <Switch
      {...props}
      sx={{
        '& .MuiSwitch-switchBase.Mui-checked': { color: '#fff' },
        '& .MuiSwitch-switchBase.Mui-checked + .MuiSwitch-track': {
          bgcolor: TOGGLE_ON,
          opacity: 1,
        },
        '& .MuiSwitch-switchBase:not(.Mui-checked) .MuiSwitch-thumb': {
          bgcolor: theme => (theme.palette.mode === 'dark' ? '#8a909a' : '#fafafa'),
        },
        '& .MuiSwitch-track': {
          bgcolor: theme => (theme.palette.mode === 'dark' ? '#3d434c' : '#b8c0cc'),
          opacity: 1,
        },
        ...props.sx,
      }}
    />
  );
}

/**
 * Shared UI: status badges, kind icons, links and the hooks that load Argo CD objects and the
 * live objects below them.
 */
import { Icon } from '@iconify/react';
import { K8s, Router } from '@kinvolk/headlamp-plugin/lib';
import { Box, Chip, Link as MuiLink, Tooltip, Typography } from '@mui/material';
import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { LiveObjects } from '../model/tree';
import { HealthStatus, KubeJson, PodJson, ReplicaSetJson, SyncStatus } from '../model/types';
import { Application, ROUTES } from '../resources';

// ----- Status -----

export const HEALTH: Record<HealthStatus, { color: string; icon: string }> = {
  Healthy: { color: '#18be94', icon: 'mdi:heart' },
  Progressing: { color: '#0dadea', icon: 'mdi:circle-slice-5' },
  Degraded: { color: '#e96d76', icon: 'mdi:heart-broken' },
  Suspended: { color: '#8a8f98', icon: 'mdi:pause-circle' },
  Missing: { color: '#f4c030', icon: 'mdi:ghost-outline' },
  Unknown: { color: '#8a8f98', icon: 'mdi:help-circle-outline' },
};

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

// ----- Links -----

export function appURL(name: string, namespace?: string): string {
  return Router.createRouteURL(ROUTES.app, { name, namespace: namespace || 'argocd' });
}

/** Headlamp's own detail page for a core kind, or undefined for kinds it does not know. */
export function resourceURL(kind: string, name: string, namespace?: string): string | undefined {
  if (kind === 'Application') return appURL(name, namespace);
  // Headlamp's resource classes are heterogeneous; only construction and the link are used.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cls = (K8s.ResourceClasses as Record<string, any>)[kind];
  if (!cls) return undefined;
  if (cls.isNamespaced && !namespace) return undefined;
  try {
    const obj = new cls({
      kind,
      apiVersion: Array.isArray(cls.apiVersion) ? cls.apiVersion[0] : cls.apiVersion,
      metadata: { name, ...(cls.isNamespaced ? { namespace } : {}) },
    });
    return obj.getDetailsLink();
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
  const url = resourceURL(kind, name, namespace);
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
    refetchInterval: 30000,
  });
  const apps = React.useMemo(() => (items ? items.map(i => i.jsonData) : null), [items]);
  return { items, apps, error };
}

/** True when the error means the Argo CD CRDs are not installed. */
export function isNotFound(error: unknown): boolean {
  const e = error as { status?: number; message?: string } | null;
  return !!e && (e.status === 404 || /not found|404/i.test(e.message || ''));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const classes = () => K8s.ResourceClasses as Record<string, any>;

/**
 * Plain JSON of one kind in one namespace, tagged with its kind (list items carry none). A list
 * the user may not read resolves to an empty list instead of loading forever.
 */
function useNsList<J extends KubeJson>(kind: string, namespace: string): J[] | null {
  const cls = classes()[kind];
  const [items, error] = cls.useList({ namespace, refetchInterval: 30000 });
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
];

/** Loads the live objects of one namespace and reports them upwards. */
function NamespaceLoader({
  namespace,
  onData,
}: {
  namespace: string;
  onData: (ns: string, data: LiveObjects | null) => void;
}) {
  const pods = useNsList<PodJson>('Pod', namespace);
  const replicaSets = useNsList<ReplicaSetJson>('ReplicaSet', namespace);
  const jobs = useNsList<KubeJson>('Job', namespace);
  // A fixed list of kinds, so the number of hooks never changes.
  const deployments = useNsList<KubeJson>(TRACKED_KINDS[0], namespace);
  const statefulSets = useNsList<KubeJson>(TRACKED_KINDS[1], namespace);
  const daemonSets = useNsList<KubeJson>(TRACKED_KINDS[2], namespace);
  const services = useNsList<KubeJson>(TRACKED_KINDS[3], namespace);
  const pvcs = useNsList<KubeJson>(TRACKED_KINDS[4], namespace);
  React.useEffect(() => {
    const parts = [pods, replicaSets, jobs, deployments, statefulSets, daemonSets, services, pvcs];
    onData(
      namespace,
      parts.every(Boolean)
        ? {
            pods: pods!,
            replicaSets: replicaSets!,
            jobs: jobs!,
            objects: [...deployments!, ...statefulSets!, ...daemonSets!, ...services!, ...pvcs!],
          }
        : null
    );
  }, [
    namespace,
    pods,
    replicaSets,
    jobs,
    deployments,
    statefulSets,
    daemonSets,
    services,
    pvcs,
    onData,
  ]);
  return null;
}

/**
 * Live objects of the given namespaces, merged. Returns the loader elements to render (one per
 * namespace keeps the hook count stable) and the data once every namespace has loaded.
 */
export function useLiveObjects(namespaces: string[]): {
  loaders: React.ReactNode;
  live: LiveObjects | null;
} {
  const [byNs, setByNs] = React.useState<Record<string, LiveObjects | null>>({});
  const onData = React.useCallback((ns: string, data: LiveObjects | null) => {
    setByNs(prev => (prev[ns] === data ? prev : { ...prev, [ns]: data }));
  }, []);
  const key = namespaces.join(',');
  const live = React.useMemo(() => {
    if (namespaces.length === 0) return null;
    const parts = namespaces.map(ns => byNs[ns]);
    if (parts.some(p => !p)) return null;
    return {
      pods: parts.flatMap(p => p!.pods),
      replicaSets: parts.flatMap(p => p!.replicaSets),
      jobs: parts.flatMap(p => p!.jobs),
      objects: parts.flatMap(p => p!.objects || []),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, byNs]);
  const loaders = namespaces.map(ns => <NamespaceLoader key={ns} namespace={ns} onData={onData} />);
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
  const ns = item?.metadata.namespace || '';
  React.useEffect(() => {
    if (!item) return;
    let alive = true;
    const key = `${verb}/${ns}`;
    if (!permissionCache.has(key)) {
      permissionCache.set(
        key,
        item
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
  }, [item, verb, ns]);
  return allowed;
}

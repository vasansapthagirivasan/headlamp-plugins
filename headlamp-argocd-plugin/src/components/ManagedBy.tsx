/**
 * Where Headlamp's own pages show which Argo CD application manages an object: a banner at the
 * top of resource pages and an "Argo CD" column in resource lists. Tracking is read from the
 * object itself (annotation or label). The Application may live in another Headlamp cluster
 * (Argo CD deploying to a remote cluster), so it is looked up in every cluster that serves Argo
 * CD's API, the one being viewed first.
 */
import { Icon } from '@iconify/react';
import { Alert, Box, Link as MuiLink, Tooltip } from '@mui/material';
import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { trackingApp } from '../model/tracking';
import { ApplicationJson } from '../model/types';
import { Application } from '../resources';
import { appURL, HEALTH, HealthBadge, SYNC, SyncBadge, useArgoClusters } from './common';

interface Props {
  resource?: {
    kind?: string;
    jsonData?: {
      metadata?: {
        annotations?: Record<string, string>;
        labels?: Record<string, string>;
        namespace?: string;
      };
    };
  } | null;
}

/** The Application named by an object's tracking, in the first Argo CD cluster that has it. */
function useManagingApp(appName: string, clusters: string[]) {
  const [items] = Application.useList({ clusters, refetchInterval: 30000 });
  // Clusters are ordered with the one being viewed first, so a local app wins over a remote one.
  const item = clusters
    .map(c => (items || []).find(i => i.cluster === c && i.metadata.name === appName))
    .find(Boolean);
  return {
    loaded: !!items,
    item,
    app: item?.jsonData as ApplicationJson | undefined,
    url: appURL(appName, item?.metadata.namespace, item?.cluster || clusters[0]),
  };
}

/** What happens to a manual change, from the app's sync policy. */
export function driftNote(app?: ApplicationJson): string {
  const auto = app?.spec?.syncPolicy?.automated;
  if (auto?.selfHeal) return 'Argo CD reverts manual changes automatically (self-heal is on).';
  if (auto)
    return 'Manual changes show as out of sync and are overwritten when the next Git change is synced.';
  return 'Manual changes show as out of sync and are overwritten by the next sync.';
}

function Banner({ appName, clusters }: { appName: string; clusters: string[] }) {
  const { loaded, app, url } = useManagingApp(appName, clusters);
  if (loaded && !app) return null; // label collision with a non-Argo tool, or no access
  return (
    <Alert
      severity="info"
      icon={<Icon icon="simple-icons:argo" width={22} color="#ef7b4d" />}
      sx={{ my: 2, alignItems: 'center' }}
    >
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2 }}>
        <span>
          Managed by Argo CD application{' '}
          <MuiLink component={RouterLink} to={url}>
            <strong>{appName}</strong>
          </MuiLink>
          . {app ? driftNote(app) : ''}
        </span>
        {app && <HealthBadge status={app.status?.health?.status} />}
        {app && <SyncBadge status={app.status?.sync?.status} />}
      </Box>
    </Alert>
  );
}

export function ManagedByArgo({ resource }: Props) {
  const name = trackingApp(resource?.jsonData?.metadata);
  const clusters = useArgoClusters();
  if (!name || resource?.kind === 'Application' || !clusters?.length) return null;
  return <Banner appName={name} clusters={clusters} />;
}

function AppCell({ appName, clusters }: { appName: string; clusters: string[] }) {
  const { loaded, app, url } = useManagingApp(appName, clusters);
  // Helm and Flux set app.kubernetes.io/instance too (Argo CD's older tracking label): show only
  // names that are real Argo CD applications, as the banner does.
  if (!loaded || !app) return null;
  const health = app?.status?.health?.status;
  const sync = app?.status?.sync?.status;
  return (
    <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
      {app && (
        <Tooltip title={`${health || 'Unknown'} · ${sync ? SYNC[sync]?.label || sync : 'Unknown'}`}>
          <Box sx={{ display: 'inline-flex', gap: 0.25 }}>
            <Icon
              icon={HEALTH[health || 'Unknown']?.icon}
              color={HEALTH[health || 'Unknown']?.color}
            />
            {sync && <Icon icon={SYNC[sync]?.icon} color={SYNC[sync]?.color} />}
          </Box>
        </Tooltip>
      )}
      <MuiLink component={RouterLink} to={url}>
        {appName}
      </MuiLink>
    </Box>
  );
}

/** "Argo CD" cell of Headlamp's resource lists: the managing app with its health and sync. */
export function ArgoAppCell({ resource }: Props) {
  const name = trackingApp(resource?.jsonData?.metadata);
  const clusters = useArgoClusters();
  if (!name || !clusters?.length) return null;
  return <AppCell appName={name} clusters={clusters} />;
}

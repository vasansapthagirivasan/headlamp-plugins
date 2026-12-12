/**
 * Banner on Headlamp's own resource pages for objects deployed by Argo CD, linking back to the
 * application. Tracking is read from the object itself (annotation or label), so this costs no
 * extra request.
 */
import { Icon } from '@iconify/react';
import { Alert, Box, Link as MuiLink } from '@mui/material';
import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { trackingApp } from '../model/tracking';
import { ApplicationJson } from '../model/types';
import { appURL, HealthBadge, SyncBadge, useApplications } from './common';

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

function Banner({ appName }: { appName: string }) {
  const { apps } = useApplications();
  const app = ((apps || []) as ApplicationJson[]).find(a => a.metadata.name === appName);
  if (apps && !app) return null; // label collision with a non-Argo tool, or no access
  return (
    <Alert
      severity="info"
      icon={<Icon icon="simple-icons:argo" width={22} color="#ef7b4d" />}
      sx={{ my: 2, alignItems: 'center' }}
    >
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2 }}>
        <span>
          Managed by Argo CD application{' '}
          <MuiLink component={RouterLink} to={appURL(appName, app?.metadata.namespace)}>
            <strong>{appName}</strong>
          </MuiLink>
          . Manual changes may be reverted on the next sync.
        </span>
        {app && <HealthBadge status={app.status?.health?.status} />}
        {app && <SyncBadge status={app.status?.sync?.status} />}
      </Box>
    </Alert>
  );
}

export function ManagedByArgo({ resource }: Props) {
  const name = trackingApp(resource?.jsonData?.metadata);
  if (!name || resource?.kind === 'Application') return null;
  return <Banner appName={name} />;
}

/**
 * AppProjects: what each project allows (repositories, destinations, cluster resources, roles)
 * and the applications that use it.
 */
import { Icon } from '@iconify/react';
import { Router } from '@kinvolk/headlamp-plugin/lib';
import {
  DateLabel,
  EditButton,
  Loader,
  SectionBox,
  SimpleTable,
} from '@kinvolk/headlamp-plugin/lib/CommonComponents';
import { Alert, Box, Chip, Link as MuiLink, Paper, Typography } from '@mui/material';
import React from 'react';
import { Link as RouterLink, useParams } from 'react-router-dom';
import { destinationLabel, healthOf, syncOf } from '../model/app';
import { ApplicationJson, AppProjectJson } from '../model/types';
import { AppProject, ROUTES } from '../resources';
import { appURL, HealthBadge, isNotFound, Mono, SyncBadge, useApplications } from './common';

function projectURL(name: string, namespace?: string) {
  return Router.createRouteURL(ROUTES.project, { name, namespace: namespace || 'argocd' });
}

function appsOfProject(apps: ApplicationJson[], name: string) {
  return apps.filter(a => (a.spec?.project || 'default') === name);
}

function Chips({ items }: { items: string[] }) {
  if (items.length === 0) return <Typography variant="body2">-</Typography>;
  return (
    <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
      {items.map(i => (
        <Chip key={i} size="small" variant="outlined" label={i} />
      ))}
    </Box>
  );
}

export function ProjectList() {
  const [items, error] = AppProject.useList();
  const { apps } = useApplications();
  if (error && !items) {
    return (
      <SectionBox title="Projects">
        <Alert severity={isNotFound(error) ? 'info' : 'error'}>
          {isNotFound(error)
            ? 'The AppProject CRD is not installed in this cluster.'
            : `Could not list projects: ${(error as { message?: string }).message || error}`}
        </Alert>
      </SectionBox>
    );
  }
  if (!items) return <Loader title="Loading projects" />;
  const all = (apps || []) as ApplicationJson[];
  return (
    <SectionBox title="Projects">
      <SimpleTable
        data={items}
        emptyMessage="No projects."
        columns={[
          {
            label: 'Name',
            getter: (p: AppProject) => (
              <MuiLink
                component={RouterLink}
                to={projectURL(p.metadata.name, p.metadata.namespace)}
              >
                {p.metadata.name}
              </MuiLink>
            ),
            sort: (p: AppProject) => p.metadata.name,
          },
          {
            label: 'Description',
            getter: (p: AppProject) => (p.jsonData as AppProjectJson).spec?.description || '-',
          },
          {
            label: 'Source repositories',
            getter: (p: AppProject) => (
              <Chips items={(p.jsonData as AppProjectJson).spec?.sourceRepos || []} />
            ),
          },
          {
            label: 'Destinations',
            getter: (p: AppProject) => (
              <Chips
                items={((p.jsonData as AppProjectJson).spec?.destinations || []).map(d =>
                  destinationLabel(d)
                )}
              />
            ),
          },
          {
            label: 'Applications',
            getter: (p: AppProject) => appsOfProject(all, p.metadata.name).length,
          },
          {
            label: 'Age',
            getter: (p: AppProject) => (
              <DateLabel date={p.metadata.creationTimestamp} format="mini" />
            ),
          },
        ]}
      />
    </SectionBox>
  );
}

export function ProjectDetail() {
  const { namespace, name } = useParams<{ namespace: string; name: string }>();
  const [item, error] = AppProject.useGet(name, namespace);
  const { apps } = useApplications();
  if (error) {
    return (
      <SectionBox title={name}>
        <Alert severity="error">{(error as { message?: string }).message || String(error)}</Alert>
      </SectionBox>
    );
  }
  if (!item) return <Loader title="Loading project" />;
  const p = item.jsonData as AppProjectJson;
  const owned = appsOfProject((apps || []) as ApplicationJson[], name);
  const kinds = (l?: Array<{ group?: string; kind?: string }>) =>
    (l || []).map(k => `${k.group || 'core'}/${k.kind}`);
  return (
    <Box sx={{ p: { xs: 1, sm: 2 } }}>
      <MuiLink
        component={RouterLink}
        to={Router.createRouteURL(ROUTES.projects)}
        sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, mb: 1 }}
      >
        <Icon icon="mdi:arrow-left" /> Projects
      </MuiLink>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 2, flexWrap: 'wrap' }}>
        <Icon icon="mdi:folder-cog-outline" width={36} />
        <Box sx={{ flex: 1 }}>
          <Typography variant="h4" component="h1">
            {p.metadata.name}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {p.spec?.description || `namespace ${p.metadata.namespace}`}
          </Typography>
        </Box>
        <EditButton item={item} />
      </Box>
      <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 2 }}>
          <Box>
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
              Source repositories
            </Typography>
            <Chips items={p.spec?.sourceRepos || []} />
          </Box>
          <Box>
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
              Destinations
            </Typography>
            <Chips items={(p.spec?.destinations || []).map(d => destinationLabel(d))} />
          </Box>
          <Box>
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
              Cluster resources allowed
            </Typography>
            <Chips items={kinds(p.spec?.clusterResourceWhitelist)} />
          </Box>
          <Box>
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
              Namespace resources denied
            </Typography>
            <Chips items={kinds(p.spec?.namespaceResourceBlacklist)} />
          </Box>
        </Box>
      </Paper>
      {(p.spec?.roles || []).length > 0 && (
        <SectionBox title="Roles">
          <SimpleTable
            data={p.spec?.roles || []}
            columns={[
              { label: 'Role', datum: 'name' },
              {
                label: 'Description',
                getter: (r: { description?: string }) => r.description || '-',
              },
              {
                label: 'Policies',
                getter: (r: { policies?: string[] }) =>
                  (r.policies || []).map(pol => (
                    <Box key={pol}>
                      <Mono>{pol}</Mono>
                    </Box>
                  )),
              },
            ]}
          />
        </SectionBox>
      )}
      {(p.spec?.syncWindows || []).length > 0 && (
        <SectionBox title="Sync windows">
          <SimpleTable
            data={p.spec?.syncWindows || []}
            columns={[
              { label: 'Kind', getter: (w: { kind?: string }) => w.kind || '-' },
              {
                label: 'Schedule',
                getter: (w: { schedule?: string }) => <Mono>{w.schedule}</Mono>,
              },
              { label: 'Duration', getter: (w: { duration?: string }) => w.duration || '-' },
            ]}
          />
        </SectionBox>
      )}
      <SectionBox title={`Applications (${owned.length})`}>
        <SimpleTable
          data={owned}
          emptyMessage="No application uses this project."
          columns={[
            {
              label: 'Name',
              getter: (a: ApplicationJson) => (
                <MuiLink component={RouterLink} to={appURL(a.metadata.name, a.metadata.namespace)}>
                  {a.metadata.name}
                </MuiLink>
              ),
            },
            {
              label: 'Health',
              getter: (a: ApplicationJson) => <HealthBadge status={healthOf(a)} />,
            },
            { label: 'Sync', getter: (a: ApplicationJson) => <SyncBadge status={syncOf(a)} /> },
            {
              label: 'Destination',
              getter: (a: ApplicationJson) => destinationLabel(a.spec?.destination),
            },
          ]}
        />
      </SectionBox>
    </Box>
  );
}

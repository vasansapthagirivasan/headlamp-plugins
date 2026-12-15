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
import { Alert, Box, Chip, Link as MuiLink, Paper, Tooltip, Typography } from '@mui/material';
import React from 'react';
import { Link as RouterLink, useParams } from 'react-router-dom';
import { destinationLabel, healthOf, syncOf } from '../model/app';
import { repoName } from '../model/display';
import { ApplicationJson, AppProjectJson } from '../model/types';
import { AppProject, ROUTES } from '../resources';
import {
  appLink,
  HealthBadge,
  isNotFound,
  Mono,
  NotInstalled,
  SyncBadge,
  useApplications,
} from './common';

function projectURL(name: string, namespace?: string) {
  return Router.createRouteURL(ROUTES.project, { name, namespace: namespace || 'argocd' });
}

function appsOfProject(apps: ApplicationJson[], name: string) {
  return apps.filter(a => (a.spec?.project || 'default') === name);
}

const MAX_CHIPS = 3;

/**
 * Chips for a list of strings: `short` makes each one compact (the full text on hover) and more
 * than a few fold into a "+N" chip that lists them all on hover.
 */
function Chips({
  items,
  short = (s: string) => s,
  max = MAX_CHIPS,
}: {
  items: string[];
  short?: (s: string) => string;
  max?: number;
}) {
  if (items.length === 0) return <Typography variant="body2">-</Typography>;
  return (
    <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
      {items.slice(0, max).map(i => (
        <Tooltip key={i} title={i}>
          <Chip
            size="small"
            variant="outlined"
            label={short(i)}
            sx={{ maxWidth: max > MAX_CHIPS ? '100%' : 240 }}
          />
        </Tooltip>
      ))}
      {items.length > max && (
        <Tooltip title={<Box sx={{ whiteSpace: 'pre-line' }}>{items.slice(max).join('\n')}</Box>}>
          <Chip size="small" label={`+${items.length - max}`} />
        </Tooltip>
      )}
    </Box>
  );
}

export function ProjectList() {
  const [items, error] = AppProject.useList();
  const { apps } = useApplications();
  if (error && !items?.length) {
    return (
      <SectionBox title="Projects">
        {isNotFound(error) ? (
          <NotInstalled route={ROUTES.projects} />
        ) : (
          <Alert severity="error">
            Could not list projects: {(error as { message?: string }).message || String(error)}
          </Alert>
        )}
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
            cellProps: { style: { minWidth: 220, maxWidth: 360 } },
          },
          {
            label: 'Source repositories',
            getter: (p: AppProject) => (
              <Chips
                items={(p.jsonData as AppProjectJson).spec?.sourceRepos || []}
                short={r => (/^[a-z+]+:\/\//.test(r) || r.includes('@') ? repoName(r) : r)}
              />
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
            <Chips items={p.spec?.sourceRepos || []} max={100} />
          </Box>
          <Box>
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
              Destinations
            </Typography>
            <Chips items={(p.spec?.destinations || []).map(d => destinationLabel(d))} max={100} />
          </Box>
          <Box>
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
              Cluster resources allowed
            </Typography>
            <Chips items={kinds(p.spec?.clusterResourceWhitelist)} max={100} />
          </Box>
          <Box>
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
              Namespace resources denied
            </Typography>
            <Chips items={kinds(p.spec?.namespaceResourceBlacklist)} max={100} />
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
                <MuiLink component={RouterLink} to={appLink(a)}>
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

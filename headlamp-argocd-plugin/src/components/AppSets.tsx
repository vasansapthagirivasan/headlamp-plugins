/**
 * ApplicationSets: list with generator types and the health of the generated applications,
 * and a detail page with the generators, the template and every generated application.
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
import { Alert, Box, Chip, Link as MuiLink, Paper, Typography } from '@mui/material';
import yaml from 'js-yaml';
import React from 'react';
import { Link as RouterLink, useParams } from 'react-router-dom';
import {
  appsOwnedBy,
  countApps,
  destinationLabel,
  HEALTH_ORDER,
  healthOf,
  sourceLabel,
  sourcesOf,
  syncOf,
} from '../model/app';
import { ApplicationJson, ApplicationSetJson } from '../model/types';
import { ApplicationSet, ROUTES } from '../resources';
import { appURL, HEALTH, HealthBadge, isNotFound, SyncBadge, useApplications } from './common';

export function generatorTypes(spec: ApplicationSetJson['spec']): string[] {
  return (spec?.generators || []).flatMap(g => Object.keys(g));
}

function appSetURL(name: string, namespace?: string) {
  return Router.createRouteURL(ROUTES.appSet, { name, namespace: namespace || 'argocd' });
}

/** Small "3 ♥ 1 💔" summary of the generated applications' health. */
function HealthSummary({ apps }: { apps: ApplicationJson[] }) {
  const c = countApps(apps);
  if (apps.length === 0) return <Typography variant="body2">0</Typography>;
  return (
    <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'center' }}>
      {HEALTH_ORDER.filter(h => c.health[h] > 0).map(h => (
        <Box
          key={h}
          sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, color: HEALTH[h].color }}
          title={h}
        >
          <Icon icon={HEALTH[h].icon} width={16} />
          <Typography variant="body2">{c.health[h]}</Typography>
        </Box>
      ))}
      {c.sync.OutOfSync > 0 && (
        <Chip
          size="small"
          variant="outlined"
          color="warning"
          label={`${c.sync.OutOfSync} out of sync`}
        />
      )}
    </Box>
  );
}

function errorConditions(set: ApplicationSetJson) {
  return (set.status?.conditions || []).filter(
    c => c.status === 'True' && /Error|ParametersGenerated=False/.test(c.type)
  );
}

export function AppSetList() {
  const [items, error] = ApplicationSet.useList();
  const { apps } = useApplications();
  if (error && !items) {
    return (
      <SectionBox title="ApplicationSets">
        <Alert severity={isNotFound(error) ? 'info' : 'error'}>
          {isNotFound(error)
            ? 'The ApplicationSet CRD is not installed in this cluster.'
            : `Could not list ApplicationSets: ${(error as { message?: string }).message || error}`}
        </Alert>
      </SectionBox>
    );
  }
  if (!items) return <Loader title="Loading ApplicationSets" />;
  const allApps = (apps || []) as ApplicationJson[];
  return (
    <SectionBox title="ApplicationSets">
      <SimpleTable
        data={items}
        emptyMessage="No ApplicationSets."
        columns={[
          {
            label: 'Name',
            getter: (s: ApplicationSet) => (
              <MuiLink component={RouterLink} to={appSetURL(s.metadata.name, s.metadata.namespace)}>
                {s.metadata.name}
              </MuiLink>
            ),
            sort: (s: ApplicationSet) => s.metadata.name,
          },
          { label: 'Namespace', getter: (s: ApplicationSet) => s.metadata.namespace },
          {
            label: 'Generators',
            getter: (s: ApplicationSet) => (
              <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
                {generatorTypes((s.jsonData as ApplicationSetJson).spec).map((g, i) => (
                  <Chip key={i} size="small" label={g} variant="outlined" />
                ))}
              </Box>
            ),
          },
          {
            label: 'Applications',
            getter: (s: ApplicationSet) => (
              <HealthSummary apps={appsOwnedBy(allApps, s.metadata.name, s.metadata.namespace)} />
            ),
          },
          {
            label: 'Status',
            getter: (s: ApplicationSet) => {
              const errs = errorConditions(s.jsonData as ApplicationSetJson);
              return errs.length ? (
                <Chip size="small" color="error" label={errs[0].type} title={errs[0].message} />
              ) : (
                <Chip size="small" color="success" variant="outlined" label="OK" />
              );
            },
          },
          {
            label: 'Age',
            getter: (s: ApplicationSet) => (
              <DateLabel date={s.metadata.creationTimestamp} format="mini" />
            ),
          },
        ]}
      />
    </SectionBox>
  );
}

export function AppSetDetail() {
  const { namespace, name } = useParams<{ namespace: string; name: string }>();
  const [item, error] = ApplicationSet.useGet(name, namespace);
  const { apps } = useApplications();
  if (error) {
    return (
      <SectionBox title={name}>
        <Alert severity="error">{(error as { message?: string }).message || String(error)}</Alert>
      </SectionBox>
    );
  }
  if (!item) return <Loader title="Loading ApplicationSet" />;
  const set = item.jsonData as ApplicationSetJson;
  const owned = appsOwnedBy((apps || []) as ApplicationJson[], name, namespace);
  const template = set.spec?.template;
  return (
    <Box sx={{ p: { xs: 1, sm: 2 } }}>
      <MuiLink
        component={RouterLink}
        to={Router.createRouteURL(ROUTES.appSets)}
        sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, mb: 1 }}
      >
        <Icon icon="mdi:arrow-left" /> ApplicationSets
      </MuiLink>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 2, flexWrap: 'wrap' }}>
        <Icon icon="mdi:layers-outline" width={36} />
        <Box sx={{ flex: 1 }}>
          <Typography variant="h4" component="h1">
            {set.metadata.name}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            namespace {set.metadata.namespace} · {owned.length} applications
            {set.spec?.goTemplate ? ' · Go templates' : ''}
          </Typography>
        </Box>
        <EditButton item={item} />
      </Box>
      {(set.status?.conditions || [])
        .filter(c => c.status === 'True' && /Error/.test(c.type))
        .map(c => (
          <Alert key={c.type} severity="error" sx={{ mb: 2 }}>
            <strong>{c.type}</strong>: {c.message}
          </Alert>
        ))}
      <Box
        sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 2, mb: 2 }}
      >
        <Paper variant="outlined" sx={{ p: 2 }}>
          <Typography variant="subtitle2" sx={{ mb: 1 }}>
            Generators
          </Typography>
          <Box component="pre" sx={{ m: 0, fontSize: '0.78rem', overflow: 'auto', maxHeight: 280 }}>
            {yaml.dump(set.spec?.generators || [], { noRefs: true, lineWidth: 100 })}
          </Box>
        </Paper>
        <Paper variant="outlined" sx={{ p: 2 }}>
          <Typography variant="subtitle2" sx={{ mb: 1 }}>
            Template
          </Typography>
          <Typography variant="body2">
            <strong>Name:</strong> {template?.metadata?.name || '-'}
          </Typography>
          <Typography variant="body2">
            <strong>Project:</strong> {template?.spec?.project || 'default'}
          </Typography>
          {sourcesOf(template?.spec).map((s, i) => (
            <Typography key={i} variant="body2">
              <strong>Source:</strong> {sourceLabel(s)}
            </Typography>
          ))}
          <Typography variant="body2">
            <strong>Destination:</strong> {destinationLabel(template?.spec?.destination)}
          </Typography>
          <Typography variant="body2">
            <strong>Sync:</strong> {template?.spec?.syncPolicy?.automated ? 'automated' : 'manual'}
          </Typography>
        </Paper>
      </Box>
      <SectionBox title={`Applications (${owned.length})`}>
        <SimpleTable
          data={owned}
          emptyMessage="This ApplicationSet has not generated any application."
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
      <SectionBox title="Events">
        <ObjectEventList object={item} />
      </SectionBox>
    </Box>
  );
}

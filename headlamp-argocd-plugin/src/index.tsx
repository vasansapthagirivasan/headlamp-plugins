import './common/icons';
import { Icon } from '@iconify/react';
import {
  registerDetailsViewSectionsProcessor,
  registerKindIcon,
  registerMapSource,
  registerPluginSettings,
  registerResourceTableColumnsProcessor,
  registerRoute,
  registerSidebarEntry,
  Router,
} from '@kinvolk/headlamp-plugin/lib';
import { Box, FormControlLabel, Switch, TextField } from '@mui/material';
import React from 'react';
import { useHistory } from 'react-router-dom';
import { AppDetail } from './components/AppDetail';
import { AppList } from './components/AppList';
import { AppSetDetail, AppSetList } from './components/AppSets';
import { ArgoAppCell, ManagedByArgo } from './components/ManagedBy';
import { argoMapSource } from './components/MapSource';
import { ProjectDetail, ProjectList } from './components/Projects';
import { ReleaseList } from './components/Releases';
import { ResourceList } from './components/Resources';
import { InventoryPage } from './inventory/components/InventoryPage';
import { InventorySettings } from './inventory/SettingsSection';
import { GIT_PRODUCTS, parseGitHostRules } from './model/git';
import { DEFAULT_CLIENT_FROM, DEFAULT_SOFTWARE_FROM } from './model/releases';
import { trackingApp } from './model/tracking';
import { BASE, PLUGIN, ROUTES } from './resources';
import { Settings, settings, updateSettings } from './settings';

registerSidebarEntry({
  parent: null,
  name: PLUGIN,
  label: 'Argo CD',
  url: `${BASE}/applications`,
  icon: 'simple-icons:argo',
});

const pages: Array<{
  route: string;
  label?: string;
  path: string;
  component: React.ComponentType;
  sidebar: string;
}> = [
  {
    route: ROUTES.apps,
    label: 'Applications',
    path: '/applications',
    component: AppList,
    sidebar: ROUTES.apps,
  },
  {
    route: ROUTES.app,
    path: '/applications/:namespace/:name',
    component: AppDetail,
    sidebar: ROUTES.apps,
  },
  {
    route: ROUTES.appSets,
    label: 'ApplicationSets',
    path: '/applicationsets',
    component: AppSetList,
    sidebar: ROUTES.appSets,
  },
  {
    route: ROUTES.appSet,
    path: '/applicationsets/:namespace/:name',
    component: AppSetDetail,
    sidebar: ROUTES.appSets,
  },
  {
    route: ROUTES.projects,
    label: 'Projects',
    path: '/projects',
    component: ProjectList,
    sidebar: ROUTES.projects,
  },
  {
    route: ROUTES.resources,
    label: 'Resources',
    path: '/resources',
    component: ResourceList,
    sidebar: ROUTES.resources,
  },
  {
    route: ROUTES.releases,
    label: 'Releases',
    path: '/releases',
    component: ReleaseList,
    sidebar: ROUTES.releases,
  },
  {
    route: ROUTES.inventory,
    label: 'Release inventory',
    path: '/release-inventory',
    component: InventoryPage,
    sidebar: ROUTES.inventory,
  },
  {
    route: ROUTES.project,
    path: '/projects/:namespace/:name',
    component: ProjectDetail,
    sidebar: ROUTES.projects,
  },
];

for (const p of pages) {
  if (p.label) {
    registerSidebarEntry({
      parent: PLUGIN,
      name: p.route,
      label: p.label,
      url: `${BASE}${p.path}`,
    });
  }
  registerRoute({
    path: `${BASE}${p.path}`,
    name: p.route,
    sidebar: p.sidebar,
    exact: true,
    component: () => <p.component />,
  });
}

registerKindIcon(
  'Application',
  { icon: <Icon icon="simple-icons:argo" width="100%" height="100%" />, color: '#ef7b4d' },
  'argoproj.io'
);
registerKindIcon(
  'ApplicationSet',
  { icon: <Icon icon="mdi:layers-outline" width="100%" height="100%" /> },
  'argoproj.io'
);
registerKindIcon(
  'AppProject',
  { icon: <Icon icon="mdi:folder-cog-outline" width="100%" height="100%" /> },
  'argoproj.io'
);

// "/argocd-gitops" alone opens the application list.
function ToApplications() {
  const history = useHistory();
  React.useEffect(() => history.replace(Router.createRouteURL(ROUTES.apps)), [history]);
  return null;
}
registerRoute({
  path: BASE,
  name: `${PLUGIN}-home`,
  sidebar: ROUTES.apps,
  exact: true,
  component: () => <ToApplications />,
});

// ----- Settings (per user, in this browser) -----

const GIT_HOSTS_HELP =
  'Commit and compare links work on their own for GitHub, GitLab, Bitbucket, Azure DevOps, ' +
  'Gitea/Forgejo, Gerrit and SourceHut when the host name says so. For a self-hosted server ' +
  'with another name, add one line per host: "git.example.com = gitlab" (products: ' +
  `${GIT_PRODUCTS.join(', ')}), or link templates: ` +
  '"git.example.com = {web}/commit/{sha} ; {web}/compare/{from}...{to}".';

const PLACES_HELP =
  'Comma-separated, first match wins: label:<key>, annotation:<key>, values:<path in the Helm ' +
  'values>, or a bare label key.';

function SettingsPanel() {
  const [value, setValue] = React.useState(settings);
  const [gitErrors, setGitErrors] = React.useState<string[]>(
    () => parseGitHostRules(settings().gitHosts).errors
  );
  const set = (p: Settings) => {
    setGitErrors(updateSettings(p));
    setValue(settings());
  };
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5, maxWidth: 760 }}>
      <FormControlLabel
        control={
          <Switch
            checked={!!value.listColumn}
            onChange={e => set({ listColumn: e.target.checked })}
          />
        }
        label="Show an Argo CD column (managing application, health, sync) in resource lists"
      />
      <TextField
        label="Git hosts (for commit and compare links)"
        multiline
        minRows={2}
        value={value.gitHosts || ''}
        onChange={e => set({ gitHosts: e.target.value })}
        placeholder="git.example.com = gitlab"
        helperText={gitErrors.length ? gitErrors.join(' · ') : GIT_HOSTS_HELP}
        error={gitErrors.length > 0}
      />
      <TextField
        label="Releases: software name from"
        value={value.softwareFrom || ''}
        onChange={e => set({ softwareFrom: e.target.value })}
        placeholder={DEFAULT_SOFTWARE_FROM.join(', ')}
        helperText={`${PLACES_HELP} Empty: ${DEFAULT_SOFTWARE_FROM.join(
          ', '
        )}; then the chart or repository name.`}
      />
      <TextField
        label="Releases: client name from"
        value={value.clientFrom || ''}
        onChange={e => set({ clientFrom: e.target.value })}
        placeholder={DEFAULT_CLIENT_FROM.join(', ')}
        helperText={`${PLACES_HELP} Empty: ${DEFAULT_CLIENT_FROM.join(
          ', '
        )}. The Client column shows when any application has one.`}
      />
      <InventorySettings value={value} set={set} />
    </Box>
  );
}
registerPluginSettings('headlamp-argocd-plugin', SettingsPanel, false);

// On every Headlamp resource page, near the top: which Argo CD application manages this object.
registerDetailsViewSectionsProcessor({
  id: 'argocd-managed-by',
  processor: (resource, sections) => {
    if (!resource) return sections;
    const id = 'argocd-managed-by';
    if (sections.some(s => (s as { id?: string })?.id === id)) return sections;
    const section = { id, section: <ManagedByArgo resource={resource} /> };
    // Right under the page title, before the details, where it is seen first.
    const at = sections.findIndex(s => (s as { id?: string })?.id === 'METADATA');
    const header = sections.findIndex(s => (s as { id?: string })?.id === 'MAIN_HEADER');
    const next = [...sections];
    next.splice(at >= 0 ? at : header >= 0 ? header + 1 : 0, 0, section);
    return next;
  },
});

// Lists of kinds Argo CD typically deploys get an "Argo CD" column.
const LIST_IDS = new Set(
  [
    'deployments',
    'statefulsets',
    'daemonsets',
    'replicasets',
    'jobs',
    'cronjobs',
    'services',
    'ingresses',
    'configmaps',
    'persistentvolumeclaims',
    'serviceaccounts',
    'roles',
    'rolebindings',
    'networkpolicies',
    'horizontalpodautoscalers',
    'poddisruptionbudgets',
  ].map(k => `headlamp-${k}`)
);
registerResourceTableColumnsProcessor({
  id: 'argocd-app-column',
  processor: ({ id, columns }) => {
    if (!LIST_IDS.has(id) || !settings().listColumn) return columns;
    if (columns.some(c => typeof c === 'object' && c.id === 'argocd-app')) return columns;
    const column = {
      id: 'argocd-app',
      label: 'Argo CD',
      gridTemplate: 'auto',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      getValue: (item: any) => trackingApp(item?.jsonData?.metadata) || '',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      render: (item: any) => <ArgoAppCell resource={item} />,
    } as (typeof columns)[number];
    // Before the age column, which Headlamp keeps last.
    const age = columns.findIndex(c => c === 'age' || (typeof c === 'object' && c.id === 'age'));
    const next = [...columns];
    next.splice(age >= 0 ? age : next.length, 0, column);
    return next;
  },
});

// Applications on Headlamp's Map, linked to what they deploy.
registerMapSource(argoMapSource);

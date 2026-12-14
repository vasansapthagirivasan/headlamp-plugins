import './common/icons';
import { Icon } from '@iconify/react';
import {
  ConfigStore,
  registerDetailsViewSectionsProcessor,
  registerKindIcon,
  registerMapSource,
  registerPluginSettings,
  registerResourceTableColumnsProcessor,
  registerRoute,
  registerSidebarEntry,
  Router,
} from '@kinvolk/headlamp-plugin/lib';
import { FormControlLabel, Switch } from '@mui/material';
import React from 'react';
import { useHistory } from 'react-router-dom';
import { AppDetail } from './components/AppDetail';
import { AppList } from './components/AppList';
import { AppSetDetail, AppSetList } from './components/AppSets';
import { ArgoAppCell, ManagedByArgo } from './components/ManagedBy';
import { argoMapSource } from './components/MapSource';
import { ProjectDetail, ProjectList } from './components/Projects';
import { ResourceList } from './components/Resources';
import { trackingApp } from './model/tracking';
import { BASE, PLUGIN, ROUTES } from './resources';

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

interface Settings {
  /** "Argo CD" column in Headlamp's resource lists. */
  listColumn?: boolean;
}
const store = new ConfigStore<Settings>('headlamp-argocd-plugin');
const settings = (): Settings => ({ listColumn: true, ...(store.get() || {}) });

function SettingsPanel() {
  const [value, setValue] = React.useState(settings);
  const set = (p: Settings) => {
    store.update(p);
    setValue(settings());
  };
  return (
    <FormControlLabel
      control={
        <Switch
          checked={!!value.listColumn}
          onChange={e => set({ listColumn: e.target.checked })}
        />
      }
      label="Show an Argo CD column (managing application, health, sync) in resource lists"
    />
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

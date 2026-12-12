import './common/icons';
import { Icon } from '@iconify/react';
import {
  registerDetailsViewSection,
  registerKindIcon,
  registerRoute,
  registerSidebarEntry,
} from '@kinvolk/headlamp-plugin/lib';
import React from 'react';
import { AppDetail } from './components/AppDetail';
import { AppList } from './components/AppList';
import { AppSetDetail, AppSetList } from './components/AppSets';
import { ManagedByArgo } from './components/ManagedBy';
import { ProjectDetail, ProjectList } from './components/Projects';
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

// On every Headlamp resource page: which Argo CD application manages this object.
registerDetailsViewSection(({ resource }) => <ManagedByArgo resource={resource} />);

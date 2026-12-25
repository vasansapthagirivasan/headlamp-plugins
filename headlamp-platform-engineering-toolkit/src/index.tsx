import './common/icons';
import { registerRoute, registerSidebarEntry } from '@kinvolk/headlamp-plugin/lib';
import React from 'react';
import { Certificates } from './pages/Certificates';
import { DependencyMap } from './pages/DependencyMap';
import { IntentGraph } from './pages/IntentGraph';
import { NetworkExplorer } from './pages/NetworkExplorer';
import { Overview } from './pages/Overview';
import { PodInspector } from './pages/PodInspector';
import { Releases } from './pages/Releases';
import { ServiceTopology } from './pages/ServiceTopology';
import { Storage } from './pages/Storage';
import { Topology } from './pages/Topology';
import { BASE, NAV, PLUGIN, ROUTES } from './resources';

registerSidebarEntry({
  parent: null,
  name: PLUGIN,
  label: 'Platform Toolkit',
  url: BASE,
  icon: 'mdi:toolbox-outline',
});

NAV.forEach(n =>
  registerSidebarEntry({ parent: PLUGIN, name: n.route, label: n.label, url: `${BASE}${n.path}` })
);

const PAGES: Record<string, () => React.ReactElement> = {
  [ROUTES.overview]: () => <Overview />,
  [ROUTES.pods]: () => <PodInspector />,
  [ROUTES.services]: () => <ServiceTopology />,
  [ROUTES.network]: () => <NetworkExplorer />,
  [ROUTES.dependencies]: () => <DependencyMap />,
  [ROUTES.intent]: () => <IntentGraph />,
  [ROUTES.storage]: () => <Storage />,
  [ROUTES.certificates]: () => <Certificates />,
  [ROUTES.topology]: () => <Topology />,
  [ROUTES.releases]: () => <Releases />,
};

NAV.forEach(n =>
  registerRoute({
    path: `${BASE}${n.path}`,
    name: n.route,
    sidebar: n.route,
    exact: true,
    component: PAGES[n.route],
  })
);

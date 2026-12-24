import './common/icons';
import { registerRoute, registerSidebarEntry } from '@kinvolk/headlamp-plugin/lib';
import React from 'react';
import { Capacity } from './pages/Capacity';
import { Dashboard } from './pages/Dashboard';
import { NodeDetail } from './pages/NodeDetail';
import { PendingPods } from './pages/PendingPods';
import { Reliability } from './pages/Reliability';
import { RightSizing } from './pages/RightSizing';
import { Trends } from './pages/Trends';
import { Workloads } from './pages/Workloads';
import { BASE, NAV, PLUGIN, ROUTES } from './resources';

registerSidebarEntry({
  parent: null,
  name: PLUGIN,
  label: 'Node Resource Allocation',
  url: BASE,
  icon: 'mdi:chart-box-outline',
});

NAV.forEach(n =>
  registerSidebarEntry({ parent: PLUGIN, name: n.route, label: n.label, url: `${BASE}${n.path}` })
);

const PAGES: Record<string, () => React.ReactElement> = {
  [ROUTES.dashboard]: () => <Dashboard />,
  [ROUTES.workloads]: () => <Workloads />,
  [ROUTES.pending]: () => <PendingPods />,
  [ROUTES.capacity]: () => <Capacity />,
  [ROUTES.reliability]: () => <Reliability />,
  [ROUTES.rightSizing]: () => <RightSizing />,
  [ROUTES.trends]: () => <Trends />,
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

registerRoute({
  path: `${BASE}/nodes/:name`,
  name: ROUTES.node,
  sidebar: ROUTES.dashboard,
  exact: true,
  component: () => <NodeDetail />,
});

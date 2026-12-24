import './common/icons';
import { registerRoute, registerSidebarEntry } from '@kinvolk/headlamp-plugin/lib';
import React from 'react';
import { Capacity } from './pages/Capacity';
import { Dashboard } from './pages/Dashboard';
import { NodeDetail } from './pages/NodeDetail';
import { PendingPods } from './pages/PendingPods';
import { Reliability } from './pages/Reliability';
import { Workloads } from './pages/Workloads';
import { BASE, PLUGIN, ROUTES } from './resources';

registerSidebarEntry({
  parent: null,
  name: PLUGIN,
  label: 'Node Resource Allocation',
  url: BASE,
  icon: 'mdi:chart-box-outline',
});

registerSidebarEntry({
  parent: PLUGIN,
  name: ROUTES.dashboard,
  label: 'Nodes',
  url: BASE,
});

registerSidebarEntry({
  parent: PLUGIN,
  name: ROUTES.workloads,
  label: 'Workloads',
  url: `${BASE}/workloads`,
});

registerSidebarEntry({
  parent: PLUGIN,
  name: ROUTES.capacity,
  label: 'Capacity',
  url: `${BASE}/capacity`,
});

registerSidebarEntry({
  parent: PLUGIN,
  name: ROUTES.reliability,
  label: 'Reliability',
  url: `${BASE}/reliability`,
});

registerSidebarEntry({
  parent: PLUGIN,
  name: ROUTES.pending,
  label: 'Pending Pods',
  url: `${BASE}/pending`,
});

registerRoute({
  path: BASE,
  name: ROUTES.dashboard,
  sidebar: ROUTES.dashboard,
  exact: true,
  component: () => <Dashboard />,
});

registerRoute({
  path: `${BASE}/nodes/:name`,
  name: ROUTES.node,
  sidebar: ROUTES.dashboard,
  exact: true,
  component: () => <NodeDetail />,
});

registerRoute({
  path: `${BASE}/pending`,
  name: ROUTES.pending,
  sidebar: ROUTES.pending,
  exact: true,
  component: () => <PendingPods />,
});

registerRoute({
  path: `${BASE}/workloads`,
  name: ROUTES.workloads,
  sidebar: ROUTES.workloads,
  exact: true,
  component: () => <Workloads />,
});

registerRoute({
  path: `${BASE}/capacity`,
  name: ROUTES.capacity,
  sidebar: ROUTES.capacity,
  exact: true,
  component: () => <Capacity />,
});

registerRoute({
  path: `${BASE}/reliability`,
  name: ROUTES.reliability,
  sidebar: ROUTES.reliability,
  exact: true,
  component: () => <Reliability />,
});

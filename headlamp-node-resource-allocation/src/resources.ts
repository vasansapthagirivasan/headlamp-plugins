/** Plugin identity and route names. Keep every route string here so links never drift. */
export const PLUGIN = 'node-resource-allocation';
export const BASE = `/${PLUGIN}`;

export const ROUTES = {
  dashboard: `${PLUGIN}-dashboard`,
  node: `${PLUGIN}-node`,
  pending: `${PLUGIN}-pending`,
  workloads: `${PLUGIN}-workloads`,
  capacity: `${PLUGIN}-capacity`,
  reliability: `${PLUGIN}-reliability`,
  rightSizing: `${PLUGIN}-right-sizing`,
  trends: `${PLUGIN}-trends`,
};

/** Plugin pages in navigation order: sidebar children and the tab strip on every page. */
export const NAV: Array<{ route: string; path: string; label: string; icon: string }> = [
  { route: ROUTES.dashboard, path: '', label: 'Nodes', icon: 'mdi:server' },
  {
    route: ROUTES.workloads,
    path: '/workloads',
    label: 'Workloads',
    icon: 'mdi:layers-triple-outline',
  },
  {
    route: ROUTES.pending,
    path: '/pending',
    label: 'Pending Pods',
    icon: 'mdi:clock-alert-outline',
  },
  {
    route: ROUTES.capacity,
    path: '/capacity',
    label: 'Capacity',
    icon: 'mdi:chart-timeline-variant',
  },
  {
    route: ROUTES.reliability,
    path: '/reliability',
    label: 'Reliability',
    icon: 'mdi:heart-pulse',
  },
  {
    route: ROUTES.rightSizing,
    path: '/right-sizing',
    label: 'Right-Sizing',
    icon: 'mdi:tune-variant',
  },
  { route: ROUTES.trends, path: '/trends', label: 'Trends', icon: 'mdi:chart-line' },
];

/** Headlamp's own route names (exact, case-sensitive keys of its router). */
export const HEADLAMP_ROUTES = {
  node: 'node',
  pod: 'Pod',
  namespace: 'namespace',
};

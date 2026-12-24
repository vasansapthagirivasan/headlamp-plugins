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
};

/** Headlamp's own route names (exact, case-sensitive keys of its router). */
export const HEADLAMP_ROUTES = {
  node: 'node',
  pod: 'Pod',
  namespace: 'namespace',
};

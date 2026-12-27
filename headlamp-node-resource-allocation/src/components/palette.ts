/**
 * The resource colour system, identical on every page. HUE identifies the resource (CPU purple,
 * memory blue, ephemeral storage green, node disk orange); the SHAPE inside a bar says which
 * figure it is (tinted = requested, solid = actual usage, striped = usage above request, tick =
 * limit). Never use a resource hue for anything else, and show <Legend /> next to these bars.
 */
export type ResourceKind = 'cpu' | 'memory' | 'ephemeral' | 'disk';

export const RESOURCE_HUE: Record<ResourceKind, string> = {
  cpu: '#A78BFA',
  memory: '#60A5FA',
  ephemeral: '#34D399',
  disk: '#FB923C',
};

/** Lighter tint of each hue, for a second line of the same resource (requests in Trends). */
export const RESOURCE_HUE_LIGHT: Record<ResourceKind, string> = {
  cpu: '#DDD6FE',
  memory: '#BFDBFE',
  ephemeral: '#A7F3D0',
  disk: '#FED7AA',
};

export const RESOURCE_LABEL: Record<ResourceKind, string> = {
  cpu: 'CPU',
  memory: 'Memory',
  ephemeral: 'Ephemeral storage',
  disk: 'Node disk',
};

const STRIPE_ALPHA = 0.55;
const STRIPE_PX = 2;
const STRIPE_GAP_PX = 5;

/** Diagonal stripes drawn over a hue: "used, but beyond what was reserved". */
export const STRIPES = `repeating-linear-gradient(45deg, rgba(255,255,255,${STRIPE_ALPHA}) 0 ${STRIPE_PX}px, transparent ${STRIPE_PX}px ${STRIPE_GAP_PX}px)`;

/** Neutral marks shared by every resource. */
export const RESOURCE_COLOR = {
  /** Limits and allocatable reference lines. */
  limit: '#9CA3AF',
} as const;

export const STATUS_COLOR = {
  ok: '#22C55E',
  info: '#38BDF8',
  warning: '#F59E0B',
  error: '#EF4444',
  neutral: '#9CA3AF',
} as const;

export type StatusTone = keyof typeof STATUS_COLOR;

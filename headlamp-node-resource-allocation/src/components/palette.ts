/**
 * The resource colour system, identical on every page. Never use one of these for anything else,
 * and always show <ResourceLegend /> next to a bar that uses them.
 */
export const RESOURCE_COLOR = {
  /** Actual consumption (metrics.k8s.io or Prometheus). */
  used: '#3B82F6',
  /** Requested: reserved for scheduling whether used or not. */
  requested: '#8B5CF6',
  /** Usage above the request: not reserved, first to be throttled or evicted. */
  excess: '#F59E0B',
  /** Limits, drawn as an outline only. */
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

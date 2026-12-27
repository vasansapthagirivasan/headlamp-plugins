/**
 * User settings (per browser, localStorage): refresh cadence and the optional Prometheus /
 * VictoriaMetrics endpoint. Read through REFRESH (always current) or useSettings() (re-renders on
 * change). Storage can be unavailable (private mode, blocked site data): defaults are used then.
 */
import { useSyncExternalStore } from 'react';

export type PromMode = 'auto' | 'manual' | 'off';

/** Kubelet Summary API (nodes/proxy): 'auto' reads it when RBAC allows, 'off' never asks. */
export type KubeletStatsMode = 'auto' | 'off';

export interface PromEndpoint {
  namespace: string;
  service: string;
  port: string;
  /** Path prefix in front of /api/v1, e.g. "/select/0/prometheus" for vmselect. */
  prefix: string;
}

export interface Settings {
  /** Nodes, Pods and node metrics. */
  listsMs: number;
  /** Cluster-wide PodMetrics (can be thousands of objects). */
  podMetricsMs: number;
  /** Workload controllers, HPAs, PDBs. */
  objectsMs: number;
  /** Kubelet storage stats: one request per node, so slower than the lists. */
  storageMs: number;
  kubeletStats: KubeletStatsMode;
  promMode: PromMode;
  prom: PromEndpoint;
  /** Node grouping chosen per cluster ("auto" when absent). */
  groupBy: Record<string, string>;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const s15 = 15 * SECOND;
const s30 = 30 * SECOND;
const m1 = MINUTE;
const m2 = 2 * MINUTE;
const m5 = 5 * MINUTE;
const m10 = 10 * MINUTE;

export const DEFAULT_SETTINGS: Settings = {
  listsMs: s30,
  podMetricsMs: m2,
  objectsMs: m1,
  storageMs: m2,
  kubeletStats: 'auto',
  groupBy: {},
  promMode: 'auto',
  prom: { namespace: 'monitoring', service: 'prometheus', port: '9090', prefix: '' },
};

/** Choices offered in the settings dialog. */
export const LIST_REFRESH_OPTIONS = [s15, s30, m1, m5];
export const POD_METRICS_REFRESH_OPTIONS = [m1, m2, m5, m10];
export const STORAGE_REFRESH_OPTIONS = [m1, m2, m5, m10];

const STORAGE_KEY = 'headlamp-node-resource-allocation/settings';
const listeners = new Set<() => void>();

function load(): Settings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      prom: { ...DEFAULT_SETTINGS.prom, ...(parsed.prom ?? {}) },
      groupBy: { ...(parsed.groupBy ?? {}) },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

let current: Settings = load();

export function getSettings(): Settings {
  return current;
}

export function saveSettings(next: Settings): void {
  current = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Not persisted (storage blocked); still applies for this session.
  }
  listeners.forEach(l => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSettings(): Settings {
  return useSyncExternalStore(subscribe, getSettings, getSettings);
}

/** Refresh cadence, always reflecting the saved settings. */
export const REFRESH = {
  get listsMs(): number {
    return current.listsMs;
  },
  get podMetricsMs(): number {
    return current.podMetricsMs;
  },
  get objectsMs(): number {
    return current.objectsMs;
  },
  get storageMs(): number {
    return current.storageMs;
  },
};

/**
 * User settings (per browser, localStorage): refresh cadence, topology label keys and whether TLS
 * Secrets may be read for certificate expiry. Storage can be unavailable (private mode, blocked
 * site data): defaults are used then and changes apply to this session only.
 */
import { useSyncExternalStore } from 'react';

export interface Settings {
  /** Pods, Services, EndpointSlices and the other core lists. */
  listsMs: number;
  /** Rarely changing lists: StorageClasses, CSIDrivers, Issuers, CRD discovery. */
  slowMs: number;
  /**
   * Read the public certificate (tls.crt / ca.crt) of kubernetes.io/tls Secrets to show expiry.
   * The private key is dropped in the fetch callback and never stored, rendered or logged.
   */
  readTlsSecrets: boolean;
  /** Node label holding the zone. */
  zoneLabel: string;
  /** Node labels tried in order for the rack (or other sub-zone failure domain). */
  rackLabels: string[];
  /** Cluster DNS domain (kubelet --cluster-domain); not visible in the API. */
  clusterDomain: string;
  /**
   * Decode Helm release records (Secrets of type helm.sh/release.v1) to show chart versions and
   * manifest changes. User-supplied values are dropped as the response arrives, and Secret
   * objects inside rendered manifests are reduced to key names and value fingerprints.
   */
  readHelmReleases: boolean;
}

const s15 = 15_000;
const s30 = 30_000;
const m1 = 60_000;
const m2 = 120_000;
const m5 = 300_000;

export const DEFAULT_SETTINGS: Settings = {
  listsMs: s30,
  slowMs: m2,
  readTlsSecrets: true,
  zoneLabel: 'topology.kubernetes.io/zone',
  rackLabels: ['topology.kubernetes.io/rack', 'topology.kubernetes.io/subzone', 'rack'],
  clusterDomain: 'cluster.local',
  readHelmReleases: true,
};

export const LIST_REFRESH_OPTIONS = [s15, s30, m1, m5];
export const SLOW_REFRESH_OPTIONS = [m1, m2, m5];

const STORAGE_KEY = 'headlamp-platform-engineering-toolkit/settings';
const listeners = new Set<() => void>();

function load(): Settings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      rackLabels: Array.isArray(parsed.rackLabels)
        ? parsed.rackLabels.filter(l => typeof l === 'string' && l.trim())
        : DEFAULT_SETTINGS.rackLabels,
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

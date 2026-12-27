import { ApiProxy, K8s } from '@kinvolk/headlamp-plugin/lib';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { podKey } from '../model/aggregate';
import { mapLimit } from '../model/concurrency';
import { classifyApiError, storageUnavailableReason } from '../model/errors';
import {
  NetRate,
  netRate,
  NodeStorage,
  RawStatsSummary,
  StorageMap,
  toNodeStorage,
} from '../model/storage';
import { REFRESH, useSettings } from '../settings';
import { PATHS } from './paths';

/** Kubelet requests in flight at once: each one is a proxied connection to a node. */
const MAX_IN_FLIGHT = 6;

/** Throughput between the last two rounds: per node, and per Pod ("namespace/name"). */
export interface NetRates {
  node: Map<string, NetRate>;
  pods: Map<string, NetRate & { node: string }>;
}

export interface StorageStats {
  /** Per-node storage; null when nothing could be read (or the source is off). */
  storage: StorageMap;
  /** null until two rounds have completed. */
  rates: NetRates | null;
  /** Why storage usage is missing, for the banner; null when every node answered. */
  note: string | null;
  /** Nodes asked but not answered (not counting a global 403, which `note` explains). */
  failedNodes: string[];
  off: boolean;
  updatedAt: number | null;
  loading: boolean;
  refresh: () => void;
}

interface Snapshot {
  storage: StorageMap;
  rates: NetRates | null;
  note: string | null;
  failedNodes: string[];
  updatedAt: number | null;
  /** When the last round finished, successful or not: drives the freshness check. */
  fetchedAt: number;
}

const EMPTY: Snapshot = {
  storage: null,
  rates: null,
  note: null,
  failedNodes: [],
  updatedAt: null,
  fetchedAt: 0,
};

/**
 * A round younger than this share of the interval is reused. Every hook instance has its own
 * timer (several components call useClusterData), so without it each would start its own round.
 */
const FRESH_SHARE = 0.9;

/** Last result per cluster + node set, shared by every hook instance and page visit. */
const cache = new Map<string, Snapshot>();
/** The round in flight per key: concurrent callers await the same requests. */
const inFlight = new Map<string, Promise<Snapshot>>();
/** Instances to tell when a round for their key completes. */
const listeners = new Set<(key: string, snap: Snapshot) => void>();

type Outcome =
  | { node: string; ok: true; value: NodeStorage }
  | { node: string; ok: false; err: unknown }
  | { node: string; ok: false; skipped: true };

/** One polling round: every node once, at most MAX_IN_FLIGHT at a time, stopping at a 403. */
async function fetchRound(key: string, names: string[]): Promise<Snapshot> {
  let forbidden: unknown = null;
  const outcomes = await mapLimit<string, Outcome>(names, MAX_IN_FLIGHT, async node => {
    if (forbidden) return { node, ok: false, skipped: true };
    try {
      const raw = (await ApiProxy.request(
        PATHS.nodeStats(node),
        {},
        false,
        true
      )) as RawStatsSummary;
      return { node, ok: true, value: toNodeStorage(raw) };
    } catch (err) {
      if (classifyApiError(err) === 'forbidden') forbidden = err;
      return { node, ok: false, err };
    }
  });
  const good = outcomes.filter((o): o is Extract<Outcome, { ok: true }> => o.ok);
  const failed = outcomes.filter(o => !o.ok && !('skipped' in o)).map(o => o.node);
  const firstErr = outcomes.find((o): o is Extract<Outcome, { err: unknown }> => 'err' in o);
  const now = Date.now();
  const storage: StorageMap = good.length ? new Map(good.map(o => [o.node, o.value])) : null;
  const next: Snapshot = {
    storage,
    rates: ratesBetween(cache.get(key)?.storage ?? null, storage),
    note: forbidden || firstErr ? storageUnavailableReason(forbidden ?? firstErr?.err) : null,
    failedNodes: forbidden ? [] : failed,
    updatedAt: good.length ? now : cache.get(key)?.updatedAt ?? null,
    fetchedAt: now,
  };
  cache.set(key, next);
  listeners.forEach(l => l(key, next));
  return next;
}

/** Rates from the previous round to this one; counter resets are skipped, never negative. */
function ratesBetween(prev: StorageMap, next: StorageMap): NetRates | null {
  if (!prev || !next) return null;
  const node = new Map(
    [...next.entries()]
      .map(([n, s]) => [n, netRate(prev.get(n)?.net ?? null, s.net)] as const)
      .filter((e): e is readonly [string, NetRate] => e[1] !== null)
  );
  const pods = new Map(
    [...next.entries()].flatMap(([n, s]) => {
      const before = new Map(
        (prev.get(n)?.pods ?? []).map(p => [podKey(p.namespace, p.name), p.net] as const)
      );
      return s.pods
        .map(p => {
          const k = podKey(p.namespace, p.name);
          const r = netRate(before.get(k) ?? null, p.net);
          return r ? ([k, { ...r, node: n }] as const) : null;
        })
        .filter((e): e is readonly [string, NetRate & { node: string }] => e !== null);
    })
  );
  return node.size || pods.size ? { node, pods } : null;
}

/** Reuses a fresh result or the round already in flight; `force` (manual refresh) skips freshness. */
async function sharedRound(key: string, names: string[], force: boolean): Promise<Snapshot> {
  const cached = cache.get(key);
  if (!force && cached && Date.now() - cached.fetchedAt < REFRESH.storageMs * FRESH_SHARE) {
    return cached;
  }
  const running = inFlight.get(key);
  if (running) return running;
  const round = fetchRound(key, names);
  inFlight.set(key, round);
  try {
    return await round;
  } finally {
    inFlight.delete(key);
  }
}

/**
 * Polls the kubelet Summary API of each listed node (pass only Ready nodes: NotReady kubelets
 * would just time out). The first 403 stops the round, since RBAC on nodes/proxy is cluster-wide.
 * Skips ticks while the tab is hidden, like every other poller in the plugin. All instances with
 * the same node set share one round per interval.
 */
export function useStorageStats(nodeNames: string[]): StorageStats {
  const settings = useSettings();
  const cluster = K8s.useCluster() ?? '';
  const off = settings.kubeletStats === 'off';
  // A stable key, so a new array with the same names does not restart polling.
  const namesKey = useMemo(() => [...nodeNames].sort().join(','), [nodeNames]);
  const key = `${cluster}|${namesKey}`;
  const [snap, setSnap] = useState<Snapshot>(cache.get(key) ?? EMPTY);
  const [loading, setLoading] = useState(false);
  const [nonce, setNonce] = useState(0);
  const handledNonce = useRef(0);
  const refresh = useCallback(() => setNonce(n => n + 1), []);

  useEffect(() => {
    setSnap(cache.get(key) ?? EMPTY);
    const onRound = (k: string, next: Snapshot) => {
      if (k === key) setSnap(next);
    };
    listeners.add(onRound);
    return () => {
      listeners.delete(onRound);
    };
  }, [key]);

  useEffect(() => {
    if (off || !namesKey) {
      setLoading(false);
      return;
    }
    const names = namesKey.split(',');
    let cancelled = false;

    const load = async (force: boolean) => {
      setLoading(true);
      try {
        const next = await sharedRound(key, names, force);
        if (!cancelled) setSnap(next);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    const force = nonce !== handledNonce.current;
    handledNonce.current = nonce;
    load(force);
    const timer = window.setInterval(() => {
      if (!document.hidden) load(false);
    }, REFRESH.storageMs);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [off, namesKey, key, nonce, settings.storageMs]);

  return {
    storage: off ? null : snap.storage,
    rates: off ? null : snap.rates,
    note: off ? null : snap.note,
    failedNodes: off ? [] : snap.failedNodes,
    off,
    updatedAt: off ? null : snap.updatedAt,
    loading,
    refresh,
  };
}

/**
 * Loads what the page shows for one scope (a namespace, or all of them): the release objects,
 * then only the workload lists those releases need. The last good answer stays on screen while
 * a refresh runs and when it fails.
 */
import React from 'react';
import {
  allowedNamespaces,
  Counter,
  errorText,
  httpStatus,
  listReleases,
  listWorkloads,
  MAX_NAMESPACES,
  pool,
  releaseVersion,
} from '../api';
import { listsNeeded } from '../model/inventory';
import { ReleaseJson } from '../model/types';
import { indexWorkloads, LoadState, WorkloadIndex } from '../model/workloads';

/** The scope "every namespace". */
export const ALL = '*';

export interface InventoryData {
  scope: string;
  version: string;
  releases: ReleaseJson[];
  index: WorkloadIndex;
  fetchedAt: number;
  /** API calls this load sent (cache hits not counted). */
  calls: number;
  /** Namespaces whose release list answered 403 (All namespaces without cluster-wide access). */
  forbidden: string[];
  /** Namespaces whose workloads were not read because of the namespace cap. */
  skipped: string[];
  /** Workload lists that failed for another reason than permission. */
  failed: string[];
  truncated: boolean;
  /** Release lists were read per namespace, because the cluster-wide list was refused. */
  perNamespace: boolean;
}

export interface Inventory {
  data?: InventoryData;
  loading: boolean;
  /** The kind is not served by this cluster. */
  noKind: boolean;
  /** The last load failed; data, if any, is from before. */
  error?: string;
  /** The scope's release list was refused. */
  denied?: boolean;
}

async function load(
  cluster: string,
  scope: string,
  force: boolean,
  workloads: boolean,
  everyNamespace: boolean
): Promise<InventoryData | 'nokind'> {
  const counter: Counter = { n: 0 };
  const version = await releaseVersion(cluster, counter);
  if (!version) return 'nokind';
  const forbidden: string[] = [];
  let releases: ReleaseJson[] = [];
  let truncated = false;
  let fetchedAt = Date.now();
  let perNamespace = false;
  try {
    const l = await listReleases(
      cluster,
      version,
      scope === ALL ? undefined : scope,
      force,
      counter
    );
    releases = l.items;
    truncated = l.truncated;
    fetchedAt = l.fetchedAt;
  } catch (e) {
    const allowed = allowedNamespaces(cluster);
    if (scope !== ALL || httpStatus(e) !== 403 || !allowed.length) throw e;
    // No cluster-wide access: read the namespaces Headlamp is set to show, one by one.
    perNamespace = true;
    const lists = await pool(allowed.slice(0, MAX_NAMESPACES), ns =>
      listReleases(cluster, version, ns, force, counter).then(
        l => l.items,
        err => {
          if (httpStatus(err) === 403) forbidden.push(ns);
          else throw err;
          return [] as ReleaseJson[];
        }
      )
    );
    releases = lists.flat();
  }
  const needs = workloads ? listsNeeded(releases) : [];
  const namespaces = [...new Set(needs.map(n => n.namespace))];
  // The busiest namespaces first, when not all are read.
  const weight = new Map<string, number>();
  for (const r of releases) {
    const ns = r.spec?.targetNamespace || r.metadata.namespace || '';
    weight.set(ns, (weight.get(ns) || 0) + 1);
  }
  namespaces.sort((a, b) => (weight.get(b) || 0) - (weight.get(a) || 0) || a.localeCompare(b));
  const read = new Set(everyNamespace ? namespaces : namespaces.slice(0, MAX_NAMESPACES));
  const skipped = namespaces.filter(n => !read.has(n));
  const results = await pool(needs, n =>
    read.has(n.namespace)
      ? listWorkloads(cluster, n.kind, n.namespace, n.labels, force, counter).then(r => ({
          ...n,
          ...r,
        }))
      : Promise.resolve({ ...n, state: 'skipped' as LoadState, items: [] })
  );
  return {
    scope,
    version,
    releases,
    index: indexWorkloads(results),
    fetchedAt,
    calls: counter.n,
    forbidden,
    skipped,
    failed: [...new Set(results.filter(r => r.state === 'error').map(r => r.namespace))],
    truncated,
    perNamespace,
  };
}

/**
 * The inventory of a scope. `nonce` changes on Refresh (which bypasses the cache);
 * `workloads` false reads only the release objects (to choose a namespace first).
 */
export function useInventory(
  cluster: string,
  scope: string | undefined,
  nonce: number,
  workloads = true,
  everyNamespace = false
): Inventory {
  const [state, setState] = React.useState<Inventory>({ loading: true, noKind: false });
  const lastNonce = React.useRef(nonce);
  React.useEffect(() => {
    if (!cluster || scope === undefined) return;
    let live = true;
    const force = nonce !== lastNonce.current;
    lastNonce.current = nonce;
    setState(s => ({ ...s, loading: true }));
    load(cluster, scope, force, workloads, everyNamespace).then(
      d => {
        if (!live) return;
        if (d === 'nokind') setState({ loading: false, noKind: true });
        else setState({ data: d, loading: false, noKind: false });
      },
      e => {
        if (!live) return;
        setState(s => ({
          // Data of another scope is not shown as if it were this one.
          data: s.data?.scope === scope ? s.data : undefined,
          loading: false,
          noKind: false,
          error: errorText(e),
          denied: httpStatus(e) === 403,
        }));
      }
    );
    return () => {
      live = false;
    };
  }, [cluster, scope, nonce, workloads, everyNamespace]);
  return state;
}

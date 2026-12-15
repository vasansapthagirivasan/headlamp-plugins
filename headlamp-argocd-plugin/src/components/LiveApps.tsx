/**
 * Live state of many applications at once, for list pages: each application's resource tree
 * (health, pods, restarts) and its pods' CPU and memory. Objects are listed once per cluster and
 * namespace however many applications share them, from the cluster each application deploys to.
 */
import { K8s } from '@kinvolk/headlamp-plugin/lib';
import React from 'react';
import { appKey } from '../model/app';
import { destinationCluster, KnownCluster } from '../model/destination';
import { buildTree, LiveObjects, Tree } from '../model/tree';
import { ApplicationJson } from '../model/types';
import { useLiveObjects } from './common';
import { Usage, usePodMetrics } from './Pods';

export interface AppLive {
  tree: Tree;
  /** The live objects the tree was built from (for checks and traffic links). */
  objects: LiveObjects | null;
  /** Pod CPU / memory by "namespace/name", when the metrics API answers. */
  usage: Usage | null;
}

/** What is known live about one application. */
export type LiveState =
  | { state: 'off' }
  | { state: 'unknown' } // deploys to a cluster Headlamp does not know
  | { state: 'loading' }
  | ({ state: 'ready' } & AppLive);

function ClusterLive({
  cluster,
  apps,
  metrics,
  onData,
}: {
  cluster: string;
  apps: ApplicationJson[];
  metrics: boolean;
  onData: (cluster: string, data: Map<string, AppLive> | null) => void;
}) {
  const nsKey = [
    ...new Set(
      apps.flatMap(a => (a.status?.resources || []).map(r => r.namespace || '').filter(Boolean))
    ),
  ]
    .sort()
    .join(',');
  const namespaces = React.useMemo(() => (nsKey ? nsKey.split(',') : []), [nsKey]);
  const { loaders, live } = useLiveObjects(namespaces, cluster);
  const usage = usePodMetrics(metrics ? namespaces : [], cluster);
  React.useEffect(() => {
    if (namespaces.length && !live) {
      onData(cluster, null);
      return;
    }
    onData(
      cluster,
      new Map(
        apps.map(a => [
          appKey(a),
          {
            tree: buildTree(a, namespaces.length ? live : null),
            objects: namespaces.length ? live : null,
            usage,
          },
        ])
      )
    );
  }, [cluster, apps, live, usage, namespaces.length, onData]);
  return <>{loaders}</>;
}

/**
 * Loads the live state of the given applications (home = the Headlamp cluster each Application
 * was read from). Render `loaders` somewhere on the page; `liveOf` answers per application.
 */
export function useLiveApps(
  items: Array<{ app: ApplicationJson; home: string }>,
  enabled: boolean,
  metrics = true
): { loaders: React.ReactNode; liveOf: (app: ApplicationJson) => LiveState } {
  const clustersConf = K8s.useClustersConf();
  const known = React.useMemo<KnownCluster[]>(
    () =>
      Object.values(clustersConf || {}).map(c => ({
        name: c.name,
        server: typeof c.server === 'string' ? c.server : undefined,
      })),
    [clustersConf]
  );
  const { groups, targetOf } = React.useMemo(() => {
    const by = new Map<string, ApplicationJson[]>();
    const target = new Map<string, string | null>();
    if (enabled)
      for (const { app, home } of items) {
        const cluster = destinationCluster(app.spec?.destination, home, known).cluster;
        target.set(appKey(app), cluster);
        if (cluster) by.set(cluster, [...(by.get(cluster) || []), app]);
      }
    return { groups: [...by.entries()], targetOf: target };
  }, [items, enabled, known]);
  const [byCluster, setByCluster] = React.useState<Record<string, Map<string, AppLive> | null>>({});
  const onData = React.useCallback((cluster: string, data: Map<string, AppLive> | null) => {
    setByCluster(prev => (prev[cluster] === data ? prev : { ...prev, [cluster]: data }));
  }, []);
  const liveOf = React.useCallback(
    (app: ApplicationJson): LiveState => {
      if (!enabled) return { state: 'off' };
      const cluster = targetOf.get(appKey(app));
      if (cluster === undefined) return { state: 'loading' };
      if (cluster === null) return { state: 'unknown' };
      const got = byCluster[cluster]?.get(appKey(app));
      return got ? { state: 'ready', ...got } : { state: 'loading' };
    },
    [enabled, targetOf, byCluster]
  );
  const loaders = groups.map(([cluster, apps]) => (
    <ClusterLive key={cluster} cluster={cluster} apps={apps} metrics={metrics} onData={onData} />
  ));
  return { loaders, liveOf };
}

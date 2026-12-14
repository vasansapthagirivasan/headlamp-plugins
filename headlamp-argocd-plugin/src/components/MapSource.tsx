/**
 * "Argo CD" source for Headlamp's Map: each Application as a node, linked to the workloads,
 * Services and Ingresses it tracks, so the map shows which app owns what next to pods, nodes and
 * storage. Lists go through Headlamp's own hooks (shared with the map's other sources).
 */
import { Icon } from '@iconify/react';
import { K8s, Utils } from '@kinvolk/headlamp-plugin/lib';
import React from 'react';
import { destinationCluster, KnownCluster } from '../model/destination';
import { ApplicationJson } from '../model/types';
import { Application } from '../resources';

/** Kinds linked to their application on the map; a fixed list keeps the hook count stable. */
const KINDS = ['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Service', 'Ingress'];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = any;

function useKindList(kind: string): Obj[] | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cls = (K8s.ResourceClasses as Record<string, any>)[kind];
  const [items] = cls.useList();
  return items || null;
}

const STATUS: Record<string, 'success' | 'warning' | 'error'> = {
  Healthy: 'success',
  Progressing: 'warning',
  Suspended: 'warning',
  Missing: 'warning',
  Degraded: 'error',
};

function useArgoGraph() {
  const [apps] = Application.useList();
  const lists = KINDS.map(useKindList);
  const clustersConf = K8s.useClustersConf();
  const viewed = Utils.getCluster() || '';
  return React.useMemo(() => {
    if (!apps) return null;
    const known: KnownCluster[] = Object.values(clustersConf || {}).map(c => ({
      name: c.name,
      server: typeof c.server === 'string' ? c.server : undefined,
    }));
    const index = new Map<string, Obj>();
    KINDS.forEach((kind, i) => {
      for (const o of lists[i] || [])
        index.set(`${o.cluster}|${kind}|${o.metadata.namespace || ''}|${o.metadata.name}`, o);
    });
    const nodes: Obj[] = [];
    const edges: Obj[] = [];
    for (const item of apps) {
      const app = item.jsonData as ApplicationJson;
      const uid = item.metadata.uid;
      if (!uid) continue;
      nodes.push({
        id: uid,
        kubeObject: item,
        status: STATUS[app.status?.health?.status || ''],
        weight: 1100,
      });
      const target = destinationCluster(
        app.spec?.destination,
        item.cluster || viewed,
        known
      ).cluster;
      if (!target) continue;
      for (const r of app.status?.resources || []) {
        if (!KINDS.includes(r.kind || '')) continue;
        const o = index.get(`${target}|${r.kind}|${r.namespace || ''}|${r.name}`);
        const ouid = o?.metadata?.uid;
        if (!ouid) continue;
        // The object itself too, so the edge never points at a node that is not on the map.
        nodes.push({ id: ouid, kubeObject: o });
        edges.push({ id: `argocd-${uid}-${ouid}`, source: uid, target: ouid });
      }
    }
    return { nodes, edges };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apps, clustersConf, viewed, ...lists]);
}

export const argoMapSource = {
  id: 'argocd-applications',
  label: 'Argo CD applications',
  icon: <Icon icon="simple-icons:argo" width="100%" height="100%" color="#ef7b4d" />,
  isEnabledByDefault: true,
  useData: useArgoGraph,
};

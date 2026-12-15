/**
 * Kubernetes events of an application's resources: when and how often each happened (core/v1
 * events keep both in count/lastTimestamp, events.k8s.io repeats in series), and the warnings
 * that belong to objects of the application's tree.
 * Pure: no Headlamp imports.
 */
import { Tree } from './tree';

export interface EventJson {
  type?: string;
  reason?: string;
  message?: string;
  count?: number;
  lastTimestamp?: string;
  eventTime?: string;
  /** Repeats of an events.k8s.io event: count and last time live here, not in count/lastTimestamp. */
  series?: { count?: number; lastObservedTime?: string };
  involvedObject?: { kind?: string; name?: string; namespace?: string };
  metadata: { uid?: string; creationTimestamp?: string; namespace?: string };
}

export const eventTime = (e: EventJson) =>
  e.series?.lastObservedTime || e.lastTimestamp || e.eventTime || e.metadata.creationTimestamp;

export const eventCount = (e: EventJson) => e.series?.count || e.count || 1;

export const newestFirst = (a: EventJson, b: EventJson) =>
  (eventTime(b) || '').localeCompare(eventTime(a) || '');

/**
 * Warning events of the objects in the application's tree (tracked resources and the
 * ReplicaSets, Jobs and pods below them), newest first.
 */
export function treeWarnings(events: EventJson[], tree: Tree): EventJson[] {
  const ids = new Set<string>();
  for (const n of tree.nodes.values())
    if (n.id !== tree.root) ids.add(`${n.kind}/${n.namespace || ''}/${n.name}`);
  return events
    .filter(e => e.type === 'Warning')
    .filter(e => {
      const o = e.involvedObject;
      return !!o && ids.has(`${o.kind}/${o.namespace || e.metadata.namespace || ''}/${o.name}`);
    })
    .sort(newestFirst);
}

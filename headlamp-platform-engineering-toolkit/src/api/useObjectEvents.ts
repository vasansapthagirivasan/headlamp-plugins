import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { useMemo } from 'react';
import { eventContainer } from '../model/lifecycle';
import { KubeEvent } from '../model/types';
import { useSettings } from '../settings';
import { usePolled } from './usePolled';

export interface EventRow {
  type: string;
  reason: string;
  message: string;
  count: number;
  last: number;
  first: number;
  source: string;
  /** The container the event is about (from involvedObject.fieldPath), when it names one. */
  container?: string;
}

const time = (e: KubeEvent): number =>
  Date.parse(
    e.series?.lastObservedTime ?? e.lastTimestamp ?? e.eventTime ?? e.firstTimestamp ?? ''
  ) || 0;

export function toEventRows(items: KubeEvent[]): EventRow[] {
  return items
    .map(e => ({
      type: e.type ?? 'Normal',
      reason: e.reason ?? '',
      message: e.message ?? '',
      count: e.series?.count ?? e.count ?? 1,
      last: time(e),
      first: Date.parse(e.firstTimestamp ?? e.eventTime ?? '') || time(e),
      source: e.reportingComponent || e.source?.component || '',
      container: eventContainer(e.involvedObject?.fieldPath),
    }))
    .sort((a, b) => b.last - a.last);
}

/** Events of one object (fieldSelector on involvedObject), newest first. */
export function useObjectEvents(kind: string, namespace: string | undefined, name: string | null) {
  const cluster = K8s.useCluster();
  const settings = useSettings();
  const selector = name ? `involvedObject.kind=${kind},involvedObject.name=${name}` : '';
  const base = namespace
    ? `/api/v1/namespaces/${encodeURIComponent(namespace)}/events`
    : '/api/v1/events';
  const path = name ? `${base}?fieldSelector=${encodeURIComponent(selector)}` : null;
  const q = usePolled<{ items?: KubeEvent[] }>(path, settings.listsMs, cluster);
  const rows = useMemo(() => toEventRows(q.data?.items ?? []), [q.data]);
  return { rows, error: q.error, loading: q.loading && !q.data };
}

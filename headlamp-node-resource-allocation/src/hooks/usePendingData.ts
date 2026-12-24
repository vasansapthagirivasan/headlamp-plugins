import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { useCallback, useMemo } from 'react';
import { toEvent } from '../model/adapters';
import { classifyApiError } from '../model/errors';
import { buildPendingRows } from '../model/pendingInsight';
import { RawEvent, RawList } from '../model/raw';
import { REFRESH } from '../settings';
import { PATHS } from './paths';
import { useClusterData } from './useClusterData';
import { usePolled } from './usePolled';

/** Cluster data plus FailedScheduling events (1 extra request per refresh). */
export function usePendingData() {
  const cluster = K8s.useCluster();
  const base = useClusterData();
  const eventsQ = usePolled<RawList<RawEvent>>(PATHS.failedScheduling, REFRESH.listsMs, cluster);
  const events = useMemo(() => (eventsQ.data?.items ?? []).map(toEvent), [eventsQ.data]);
  const rows = useMemo(() => buildPendingRows(base.pending, events), [base.pending, events]);

  const refreshAll = useCallback(() => {
    base.refresh();
    eventsQ.refresh();
  }, [base.refresh, eventsQ.refresh]);

  return {
    ...base,
    rows,
    events,
    eventsError: eventsQ.error,
    eventsErrorKind: eventsQ.error ? classifyApiError(eventsQ.error) : null,
    refresh: refreshAll,
  };
}

const eventTime = (e: { lastTimestamp?: string; creationTimestamp?: string }): number =>
  Date.parse(e.lastTimestamp ?? e.creationTimestamp ?? '') || 0;

/** All events for one Pod, fetched only while its dialog is open (path=null disables polling). */
export function usePodEvents(namespace: string | null, name: string | null) {
  const cluster = K8s.useCluster();
  const path = namespace && name ? PATHS.podEvents(namespace, name) : null;
  const q = usePolled<RawList<RawEvent>>(path, REFRESH.listsMs, cluster);
  const events = useMemo(
    () => (q.data?.items ?? []).map(toEvent).sort((a, b) => eventTime(b) - eventTime(a)),
    [q.data]
  );
  return { events, error: q.error, loading: q.loading };
}

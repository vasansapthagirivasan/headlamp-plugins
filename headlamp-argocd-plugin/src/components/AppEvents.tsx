/**
 * Warning events of an application's resources (tracked objects and the ReplicaSets, Jobs and
 * pods below them), read from the cluster the application deploys to. The Application object's
 * own events rarely say why it is degraded; its pods' events usually do.
 */
import { SectionBox, SimpleTable } from '@kinvolk/headlamp-plugin/lib/CommonComponents';
import { Box, Typography } from '@mui/material';
import React from 'react';
import { eventCount, EventJson, eventTime, treeWarnings } from '../model/events';
import { Tree } from '../model/tree';
import { age } from '../model/units';
import { getFromCluster, KindChip, ResourceLink, useTargetCluster, warningText } from './common';

export function ResourceWarnings({ tree, namespaces }: { tree: Tree; namespaces: string[] }) {
  const cluster = useTargetCluster();
  const [events, setEvents] = React.useState<EventJson[] | null>(null);
  const nsKey = namespaces.join(',');
  React.useEffect(() => {
    let alive = true;
    const selector = encodeURIComponent('type=Warning');
    const load = () =>
      Promise.all(
        namespaces.map(ns =>
          getFromCluster(
            `/api/v1/namespaces/${encodeURIComponent(ns)}/events?fieldSelector=${selector}`,
            cluster
          )
            .then(res => (res as { items?: EventJson[] }).items || [])
            // A namespace whose events the user may not read is left out.
            .catch(() => [] as EventJson[])
        )
      ).then(lists => alive && setEvents(lists.flat()));
    setEvents(null);
    load();
    const t = setInterval(load, 30000);
    return () => {
      alive = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cluster, nsKey]);
  const rows = React.useMemo(() => (events ? treeWarnings(events, tree) : null), [events, tree]);
  if (!namespaces.length) return null;
  return (
    <SectionBox title={`Warnings of the application's resources${rows ? ` (${rows.length})` : ''}`}>
      {rows === null ? (
        <Typography variant="body2">Loading…</Typography>
      ) : (
        <SimpleTable
          data={rows}
          emptyMessage="No warnings. Kubernetes keeps events for about an hour."
          columns={[
            {
              label: 'Object',
              getter: (e: EventJson) => (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <KindChip kind={e.involvedObject?.kind || '?'} />
                  <ResourceLink
                    kind={e.involvedObject?.kind || ''}
                    name={e.involvedObject?.name || ''}
                    namespace={e.involvedObject?.namespace || e.metadata.namespace}
                  />
                </Box>
              ),
            },
            {
              label: 'Reason',
              getter: (e: EventJson) => (
                <Typography variant="body2" sx={{ color: warningText, fontWeight: 600 }}>
                  {e.reason}
                  {eventCount(e) > 1 ? ` ×${eventCount(e)}` : ''}
                </Typography>
              ),
            },
            {
              label: 'Message',
              getter: (e: EventJson) => (
                <Typography variant="body2" sx={{ wordBreak: 'break-word' }}>
                  {e.message}
                </Typography>
              ),
            },
            {
              label: 'Last seen',
              getter: (e: EventJson) => `${age(eventTime(e))} ago`,
              sort: (e: EventJson) => eventTime(e) || '',
            },
          ]}
        />
      )}
    </SectionBox>
  );
}

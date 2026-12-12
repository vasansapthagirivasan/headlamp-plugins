/**
 * Pods tab of an application: every pod of its workloads with container states, restarts and the
 * reason of the last crash, CPU / memory from the metrics API (when installed), node and age.
 */
import { Icon } from '@iconify/react';
import { ApiProxy } from '@kinvolk/headlamp-plugin/lib';
import { SimpleTable } from '@kinvolk/headlamp-plugin/lib/CommonComponents';
import { Box, Chip, IconButton, Tooltip, Typography } from '@mui/material';
import React from 'react';
import { podStatus, Tree, TreeNode } from '../model/tree';
import { PodJson } from '../model/types';
import { age, cpuMillis, formatCpu, formatMem, memBytes } from '../model/units';
import { HealthBadge, ResourceLink } from './common';
import { LogsDialog } from './Logs';

interface PodRow {
  pod: PodJson;
  node: TreeNode;
  workload?: TreeNode;
}

/** Pods of the tree with the tracked workload each one belongs to. */
export function podRows(tree: Tree): PodRow[] {
  const rows: PodRow[] = [];
  for (const node of tree.nodes.values()) {
    if (node.kind !== 'Pod' || !node.pod) continue;
    let w: TreeNode | undefined = node;
    while (w && !w.tracked) w = w.parent ? tree.nodes.get(w.parent) : undefined;
    rows.push({ pod: node.pod, node, workload: w && w.kind !== 'Application' ? w : undefined });
  }
  return rows.sort((a, b) => a.pod.metadata.name.localeCompare(b.pod.metadata.name));
}

type Usage = Record<string, { cpu: number; mem: number }>;

/**
 * CPU / memory per pod from metrics.k8s.io, refreshed every 15 s. The metrics API has no watch,
 * so this polls; when metrics-server is missing or forbidden it returns null and the columns hide.
 */
export function usePodMetrics(namespaces: string[]): Usage | null {
  const [usage, setUsage] = React.useState<Usage | null>(null);
  const key = namespaces.join(',');
  React.useEffect(() => {
    if (!namespaces.length) return;
    let alive = true;
    let failed = false;
    const load = async () => {
      const next: Usage = {};
      for (const ns of namespaces) {
        try {
          const res = (await ApiProxy.request(
            `/apis/metrics.k8s.io/v1beta1/namespaces/${encodeURIComponent(ns)}/pods`
          )) as {
            items?: Array<{
              metadata: { name: string; namespace: string };
              containers?: Array<{ usage?: { cpu?: string; memory?: string } }>;
            }>;
          };
          for (const m of res.items || []) {
            next[`${m.metadata.namespace}/${m.metadata.name}`] = {
              cpu: (m.containers || []).reduce((n, c) => n + cpuMillis(c.usage?.cpu), 0),
              mem: (m.containers || []).reduce((n, c) => n + memBytes(c.usage?.memory), 0),
            };
          }
        } catch {
          failed = true;
        }
      }
      if (alive) setUsage(failed && Object.keys(next).length === 0 ? null : next);
    };
    load();
    const t = setInterval(load, 15000);
    return () => {
      alive = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return usage;
}

function lastTermination(pod: PodJson): string | undefined {
  for (const c of pod.status?.containerStatuses || []) {
    const t = (
      c as {
        lastState?: { terminated?: { reason?: string; exitCode?: number; finishedAt?: string } };
      }
    ).lastState?.terminated;
    if (t)
      return `${c.name}: ${t.reason || 'Terminated'} (exit ${t.exitCode ?? '?'})${
        t.finishedAt ? `, ${age(t.finishedAt)} ago` : ''
      }`;
  }
  return undefined;
}

function ContainerChips({ pod }: { pod: PodJson }) {
  const statuses = pod.status?.containerStatuses || [];
  const images = new Map((pod.spec?.containers || []).map(c => [c.name, c.image]));
  return (
    <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
      {statuses.map(c => {
        const waiting = c.state?.waiting?.reason;
        const term = c.state?.terminated?.reason;
        const color = c.ready ? 'success' : waiting || term ? 'error' : 'warning';
        return (
          <Tooltip
            key={c.name}
            title={
              <>
                <div>{images.get(c.name || '')}</div>
                {waiting && <div>Waiting: {waiting}</div>}
                {c.state?.waiting?.message && <div>{c.state.waiting.message}</div>}
                {term && <div>Terminated: {term}</div>}
              </>
            }
          >
            <Chip
              size="small"
              variant="outlined"
              color={color}
              label={`${c.name}${waiting ? ` · ${waiting}` : ''}`}
            />
          </Tooltip>
        );
      })}
    </Box>
  );
}

export function PodsTab({ tree, namespaces }: { tree: Tree; namespaces: string[] }) {
  const rows = React.useMemo(() => podRows(tree), [tree]);
  const usage = usePodMetrics(rows.length ? namespaces : []);
  const [logsOf, setLogsOf] = React.useState<PodJson | null>(null);
  const key = (p: PodJson) => `${p.metadata.namespace}/${p.metadata.name}`;

  return (
    <>
      <SimpleTable
        data={rows}
        emptyMessage="No pods belong to this application's workloads."
        columns={[
          {
            label: 'Pod',
            getter: (r: PodRow) => (
              <Box>
                <ResourceLink
                  kind="Pod"
                  name={r.pod.metadata.name}
                  namespace={r.pod.metadata.namespace}
                />
                {r.workload && (
                  <Typography variant="caption" color="text.secondary" display="block">
                    {r.workload.kind} {r.workload.name}
                  </Typography>
                )}
              </Box>
            ),
            sort: (r: PodRow) => r.pod.metadata.name,
          },
          {
            label: 'Status',
            getter: (r: PodRow) => (
              <HealthBadge status={r.node.health} message={podStatus(r.pod)} />
            ),
            sort: (r: PodRow) => r.node.health || '',
          },
          {
            label: 'Containers',
            getter: (r: PodRow) => <ContainerChips pod={r.pod} />,
          },
          {
            label: 'Restarts',
            getter: (r: PodRow) => {
              const n = (r.pod.status?.containerStatuses || []).reduce(
                (s, c) => s + (c.restartCount || 0),
                0
              );
              const last = lastTermination(r.pod);
              return n > 0 && last ? (
                <Tooltip title={last}>
                  <Typography variant="body2" color="error.main" sx={{ cursor: 'help' }}>
                    {n}
                  </Typography>
                </Tooltip>
              ) : (
                n
              );
            },
            sort: (r: PodRow) =>
              (r.pod.status?.containerStatuses || []).reduce(
                (s, c) => s + (c.restartCount || 0),
                0
              ),
          },
          ...(usage
            ? [
                {
                  label: 'CPU',
                  getter: (r: PodRow) =>
                    usage[key(r.pod)] ? formatCpu(usage[key(r.pod)].cpu) : '-',
                  sort: (r: PodRow) => usage[key(r.pod)]?.cpu || 0,
                },
                {
                  label: 'Memory',
                  getter: (r: PodRow) =>
                    usage[key(r.pod)] ? formatMem(usage[key(r.pod)].mem) : '-',
                  sort: (r: PodRow) => usage[key(r.pod)]?.mem || 0,
                },
              ]
            : []),
          { label: 'Node', getter: (r: PodRow) => r.pod.spec?.nodeName || '-' },
          {
            label: 'Age',
            getter: (r: PodRow) => age(r.pod.metadata.creationTimestamp),
            sort: (r: PodRow) => r.pod.metadata.creationTimestamp || '',
          },
          {
            label: '',
            getter: (r: PodRow) => (
              <Tooltip title="Logs">
                <IconButton
                  size="small"
                  aria-label={`Logs of ${r.pod.metadata.name}`}
                  onClick={() => setLogsOf(r.pod)}
                >
                  <Icon icon="mdi:text-box-outline" />
                </IconButton>
              </Tooltip>
            ),
          },
        ]}
      />
      {logsOf && <LogsDialog pod={logsOf} onClose={() => setLogsOf(null)} />}
    </>
  );
}

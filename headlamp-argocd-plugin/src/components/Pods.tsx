/**
 * Pods tab of an application: every pod of its workloads with container states, restarts and the
 * reason of the last crash, CPU / memory from the metrics API (when installed), node and age.
 */
import { Icon } from '@iconify/react';
import { SimpleTable } from '@kinvolk/headlamp-plugin/lib/CommonComponents';
import {
  Box,
  Chip,
  FormControlLabel,
  IconButton,
  LinearProgress,
  Tooltip,
  Typography,
} from '@mui/material';
import React from 'react';
import { podStatus, Tree, TreeNode } from '../model/tree';
import { PodJson } from '../model/types';
import {
  age,
  cpuMillis,
  formatCpu,
  formatMem,
  memBytes,
  podResources,
  sizingHint,
} from '../model/units';
import {
  errorText,
  getFromCluster,
  HealthBadge,
  ResourceLink,
  Toggle,
  useTargetCluster,
  warningText,
} from './common';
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

export type Usage = Record<string, { cpu: number; mem: number }>;

/**
 * CPU / memory per pod from metrics.k8s.io, refreshed every 15 s. The metrics API has no watch,
 * so this polls; when metrics-server is missing or forbidden it returns null and the columns hide.
 */
export function usePodMetrics(namespaces: string[], clusterOverride?: string): Usage | null {
  const context = useTargetCluster();
  const cluster = clusterOverride ?? context;
  const [usage, setUsage] = React.useState<Usage | null>(null);
  const key = `${cluster}|${namespaces.join(',')}`;
  React.useEffect(() => {
    if (!namespaces.length) return;
    let alive = true;
    let failed = false;
    const load = async () => {
      const next: Usage = {};
      for (const ns of namespaces) {
        try {
          const res = (await getFromCluster(
            `/apis/metrics.k8s.io/v1beta1/namespaces/${encodeURIComponent(ns)}/pods`,
            cluster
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
  const reported = pod.status?.containerStatuses || [];
  const images = new Map((pod.spec?.containers || []).map(c => [c.name, c.image]));
  // Containers of a pod that is not scheduled or started yet have no status: show them as not ready.
  const statuses = [
    ...reported,
    ...(pod.spec?.containers || [])
      .filter(c => !reported.some(s => s.name === c.name))
      .map(c => ({ name: c.name, ready: false, state: undefined, restartCount: 0 })),
  ];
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
                {!c.state && <div>Not started yet</div>}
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

interface NodeUsage {
  cpu?: number;
  mem?: number;
  cpuTotal?: number;
  memTotal?: number;
}

/**
 * CPU and memory of a node: usage from metrics.k8s.io, allocatable from the Node. Either part is
 * missing when the user may not read it (nodes are cluster-scoped and often not readable).
 */
function useNodeUsage(name: string): NodeUsage {
  const cluster = useTargetCluster();
  const [usage, setUsage] = React.useState<NodeUsage>({});
  React.useEffect(() => {
    if (!name) return;
    let alive = true;
    const load = async () => {
      const next: NodeUsage = {};
      try {
        const m = (await getFromCluster(
          `/apis/metrics.k8s.io/v1beta1/nodes/${encodeURIComponent(name)}`,
          cluster
        )) as { usage?: { cpu?: string; memory?: string } };
        next.cpu = cpuMillis(m.usage?.cpu);
        next.mem = memBytes(m.usage?.memory);
      } catch {
        // No metrics-server, or no permission: leave usage out.
      }
      try {
        const n = (await getFromCluster(`/api/v1/nodes/${encodeURIComponent(name)}`, cluster)) as {
          status?: { allocatable?: { cpu?: string; memory?: string } };
        };
        next.cpuTotal = cpuMillis(n.status?.allocatable?.cpu);
        next.memTotal = memBytes(n.status?.allocatable?.memory);
      } catch {
        // Nodes are cluster-scoped; many roles may not read them.
      }
      if (alive) setUsage(next);
    };
    load();
    const t = setInterval(load, 30000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [name, cluster]);
  return usage;
}

function UsageBar({
  label,
  used,
  total,
  fmt,
}: {
  label: string;
  used?: number;
  total?: number;
  fmt: (n: number) => string;
}) {
  if (used === undefined) return null;
  const pct = total ? Math.min(100, (used / total) * 100) : undefined;
  return (
    <Box sx={{ minWidth: 160 }}>
      <Typography variant="caption" color="text.secondary">
        {label} {fmt(used)}
        {total ? ` / ${fmt(total)} (${Math.round(pct!)}%)` : ''}
      </Typography>
      {pct !== undefined && (
        <LinearProgress
          variant="determinate"
          value={pct}
          color={pct > 85 ? 'error' : pct > 65 ? 'warning' : 'primary'}
          sx={{ height: 6, borderRadius: 3 }}
        />
      )}
    </Box>
  );
}

function NodeHeader({ name, count }: { name: string; count: number }) {
  const u = useNodeUsage(name);
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 3, flexWrap: 'wrap', mt: 2, mb: 1 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Icon icon="mdi:server" width={20} />
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
          {name ? <ResourceLink kind="Node" name={name} /> : 'Not scheduled'}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {count} pod{count === 1 ? '' : 's'}
        </Typography>
      </Box>
      {name && <UsageBar label="CPU" used={u.cpu} total={u.cpuTotal} fmt={formatCpu} />}
      {name && <UsageBar label="Memory" used={u.mem} total={u.memTotal} fmt={formatMem} />}
    </Box>
  );
}

/** One resource of the app: used now against requested (and the limit), with a sizing hint. */
function UsageFact({
  label,
  used,
  requested,
  limit,
  format,
}: {
  label: string;
  used?: number;
  requested: number;
  limit: number;
  format: (v: number) => string;
}) {
  const hint = used === undefined ? undefined : sizingHint(used, requested);
  const pct = requested && used !== undefined ? Math.round((used / requested) * 100) : undefined;
  return (
    <Box sx={{ minWidth: 220, flex: 1 }}>
      <Typography variant="caption" color="text.secondary">
        {label}
      </Typography>
      <Typography variant="body2">
        {used === undefined ? '-' : format(used)} used · {requested ? format(requested) : 'no'}{' '}
        requested{pct !== undefined ? ` (${pct}%)` : ''}
        {limit ? ` · limit ${format(limit)}` : ''}
      </Typography>
      {requested > 0 && used !== undefined && (
        <LinearProgress
          variant="determinate"
          value={Math.min(100, (used / requested) * 100)}
          color={used > requested ? 'warning' : 'primary'}
          sx={{ my: 0.5, height: 6, borderRadius: 3 }}
        />
      )}
      {hint && (
        <Typography
          variant="caption"
          sx={{ color: hint === 'above request' ? warningText : 'text.secondary' }}
        >
          {hint}
        </Typography>
      )}
    </Box>
  );
}

export function PodsTab({ tree, namespaces }: { tree: Tree; namespaces: string[] }) {
  const rows = React.useMemo(() => podRows(tree), [tree]);
  const usage = usePodMetrics(rows.length ? namespaces : []);
  const [logsOf, setLogsOf] = React.useState<PodJson | null>(null);
  const key = (p: PodJson) => `${p.metadata.namespace}/${p.metadata.name}`;

  const [byNode, setByNode] = React.useState(false);
  // The app's requests and limits against what its pods use now (metrics API).
  const totals = React.useMemo(() => {
    const running = rows.map(r => r.pod).filter(p => p.status?.phase === 'Running');
    let cpuUsed = 0;
    let memUsed = 0;
    for (const p of running) {
      const u = usage?.[key(p)];
      cpuUsed += u?.cpu || 0;
      memUsed += u?.mem || 0;
    }
    return { req: podResources(running), cpuUsed, memUsed };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, usage]);
  const groups = React.useMemo(() => {
    const m = new Map<string, PodRow[]>();
    for (const r of rows) {
      const n = r.pod.spec?.nodeName || '';
      m.set(n, [...(m.get(n) || []), r]);
    }
    // Unscheduled pods first: they are the ones that need attention.
    return [...m.entries()].sort(
      (a, b) => (a[0] ? 1 : 0) - (b[0] ? 1 : 0) || a[0].localeCompare(b[0])
    );
  }, [rows]);
  const columns = [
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
      // The longest column: a generated pod name must not wrap over five lines.
      cellProps: { style: { minWidth: 240 } },
    },
    {
      label: 'Status',
      getter: (r: PodRow) => <HealthBadge status={r.node.health} message={podStatus(r.pod)} />,
      sort: (r: PodRow) => r.node.health || '',
    },
    {
      label: 'Containers',
      getter: (r: PodRow) => <ContainerChips pod={r.pod} />,
      cellProps: { style: { minWidth: 170 } },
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
            <Typography variant="body2" sx={{ color: errorText, cursor: 'help' }}>
              {n}
            </Typography>
          </Tooltip>
        ) : (
          n
        );
      },
      sort: (r: PodRow) =>
        (r.pod.status?.containerStatuses || []).reduce((s, c) => s + (c.restartCount || 0), 0),
    },
    ...(usage
      ? [
          {
            label: 'CPU',
            getter: (r: PodRow) => (usage[key(r.pod)] ? formatCpu(usage[key(r.pod)].cpu) : '-'),
            sort: (r: PodRow) => usage[key(r.pod)]?.cpu || 0,
          },
          {
            label: 'Memory',
            getter: (r: PodRow) => (usage[key(r.pod)] ? formatMem(usage[key(r.pod)].mem) : '-'),
            sort: (r: PodRow) => usage[key(r.pod)]?.mem || 0,
          },
        ]
      : []),
    {
      label: 'Node',
      getter: (r: PodRow) => r.pod.spec?.nodeName || '-',
      cellProps: { style: { minWidth: 130 } },
    },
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
  ];

  return (
    <>
      {rows.length > 0 && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 3, mb: 2 }}>
          <UsageFact
            label="CPU (all pods)"
            used={usage ? totals.cpuUsed : undefined}
            requested={totals.req.cpu}
            limit={totals.req.cpuLimit}
            format={formatCpu}
          />
          <UsageFact
            label="Memory (all pods)"
            used={usage ? totals.memUsed : undefined}
            requested={totals.req.mem}
            limit={totals.req.memLimit}
            format={formatMem}
          />
        </Box>
      )}
      <FormControlLabel
        control={
          <Toggle size="small" checked={byNode} onChange={e => setByNode(e.target.checked)} />
        }
        label={`Group by node (${groups.filter(g => g[0]).length})`}
        sx={{ mb: 1 }}
      />
      {byNode ? (
        groups.map(([node, list]) => (
          <Box key={node || '-'}>
            <NodeHeader name={node} count={list.length} />
            <SimpleTable data={list} columns={columns} />
          </Box>
        ))
      ) : (
        <SimpleTable
          data={rows}
          emptyMessage="No pods belong to this application's workloads."
          columns={columns}
        />
      )}
      {logsOf && <LogsDialog pod={logsOf} onClose={() => setLogsOf(null)} />}
    </>
  );
}
